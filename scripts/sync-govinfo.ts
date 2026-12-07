#!/usr/bin/env tsx
/**
 * Bulk govinfo BILLSTATUS importer.
 *
 * Downloads per-congress BILLSTATUS ZIP files from govinfo.gov (no API key,
 * no rate limits) and ingests matching bills into BillTrax. Dramatically
 * faster than the per-bill congress.gov API approach.
 *
 * Usage (always via Docker):
 *   docker compose exec web npm run sync:govinfo -- --congress 119 --types hr
 *   docker compose exec web npm run sync:govinfo -- --congress 119 --types hr,s --filter appropriations
 *   docker compose exec web npm run sync:govinfo -- --congress 119 --types hr --limit 10 --dry-run
 *   docker compose exec web npm run sync:govinfo -- --congress 119 --types hr --no-summaries
 */

import AdmZip from "adm-zip"
import { XMLParser } from "fast-xml-parser"
import { ensureDb, pool, query } from "@/lib/db"
import { ingestCatalogBill, addVersionToCatalogBill } from "@/lib/bills"
import { inferChamber, inferStageFromAction, formatBillNumber } from "@/lib/congress-api"
import { getOrExtractSections } from "@/lib/section-parser"
import { isWarehouseBill } from "@/lib/warehouse-map"
import { enqueueDiffJob } from "@/lib/diff-queue"
import { generateBillSummary } from "@/lib/bill-summaries"
import { recordEvent } from "@/lib/public-activity"
import { classifyMoneyBill } from "@/lib/money-bills"
import type { BillMetadata } from "@/lib/congress-api"

// ---------------------------------------------------------------------------
// Govinfo BILLSTATUS bulk URL pattern
// ZIP contains one XML per bill: BILLSTATUS-{congress}{type}{number}.xml
// ---------------------------------------------------------------------------
function zipUrl(congress: number, type: string): string {
  const t = type.toLowerCase()
  return `https://www.govinfo.gov/bulkdata/BILLSTATUS/${congress}/${t}/BILLSTATUS-${congress}-${t}.zip`
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

// fast-xml-parser can return objects for mixed-content elements; always coerce to string
function textOf(val: unknown): string {
  if (val == null) return ""
  if (typeof val === "string") return val
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>
    if ("#text" in obj) return String(obj["#text"] ?? "")
  }
  return String(val)
}

function stripMarkup(raw: string): string {
  return raw
    .replace(/<\?xml[\s\S]*?\?>/g, " ")
    .replace(/<!DOCTYPE[\s\S]*?>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#\d+;/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

async function fetchBuffer(url: string, timeoutMs = 120_000): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`)
  return Buffer.from(await res.arrayBuffer())
}

async function fetchText(url: string, timeoutMs = 30_000): Promise<string> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return ""
    return res.text()
  } catch {
    return ""
  }
}

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------
function parseArgs(argv: string[]): {
  congress: number | null
  types: string[]
  filter: string | null
  limit: number | null
  dryRun: boolean
  noSummaries: boolean
} {
  const args = argv.slice(2)
  let congress: number | null = null
  let types: string[] = []
  let filter: string | null = null
  let limit: number | null = null
  let dryRun = false
  let noSummaries = false

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--congress" && args[i + 1]) {
      congress = parseInt(args[++i])
    } else if (args[i] === "--types" && args[i + 1]) {
      types = args[++i].split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
    } else if (args[i] === "--filter" && args[i + 1]) {
      filter = args[++i].toLowerCase()
    } else if (args[i] === "--limit" && args[i + 1]) {
      limit = parseInt(args[++i])
    } else if (args[i] === "--dry-run") {
      dryRun = true
    } else if (args[i] === "--no-summaries") {
      noSummaries = true
    }
  }

  // Default to both chambers if not specified
  if (types.length === 0) types = ["hr", "s"]

  return { congress, types, filter, limit, dryRun, noSummaries }
}

// ---------------------------------------------------------------------------
// BILLSTATUS XML types (after fast-xml-parser; all "item" elements are arrays)
// ---------------------------------------------------------------------------
interface GviFormat {
  url?: string
  type?: string
}

interface GviCommittee {
  name?: unknown
  systemCode?: unknown
}

interface GviTitle {
  titleType?: unknown
  title?: unknown
}

interface GviTextVersion {
  type?: unknown
  date?: unknown
  formats?: { item?: GviFormat[] }
}

interface GviLaw {
  type?: unknown
  number?: unknown
}

interface GviAction {
  type?: unknown
  actionDate?: unknown
  text?: unknown
}

interface GviBill {
  number?: unknown
  type?: unknown
  congress?: unknown
  introducedDate?: unknown
  title?: unknown
  originChamber?: unknown
  sponsors?: { item?: Array<{ fullName?: unknown }> }
  committees?: { item?: GviCommittee[] }
  textVersions?: { item?: GviTextVersion[] }
  latestAction?: { text?: unknown; actionDate?: unknown }
  titles?: { item?: GviTitle[] }
  /** Phase O — Public Law metadata */
  laws?: { item?: GviLaw[] }
  actions?: { item?: GviAction[] }
}

// ---------------------------------------------------------------------------
// XML parsing helpers
// ---------------------------------------------------------------------------
function safeArr<T>(x: T[] | T | null | undefined): T[] {
  if (!x) return []
  return Array.isArray(x) ? x : [x]
}

function parseBillstatusXml(xmlText: string, parser: XMLParser): GviBill | null {
  try {
    const root = parser.parse(xmlText)
    return (root?.billStatus?.bill ?? null) as GviBill | null
  } catch {
    return null
  }
}

function getCommitteeNames(bill: GviBill): string[] {
  return safeArr(bill.committees?.item).map((c) => textOf(c.name).toLowerCase())
}

function pickShortTitle(bill: GviBill): string | null {
  const titles = safeArr(bill.titles?.item)
  const displayTitle = titles.find((t) => textOf(t.titleType) === "Display Title")
  if (displayTitle) return textOf(displayTitle.title) || null
  const shortTitle = titles.find((t) => textOf(t.titleType).toLowerCase().startsWith("short title"))
  return shortTitle ? textOf(shortTitle.title) || null : null
}

/**
 * Phase O — Extract publicLawNumber from BILLSTATUS <laws> element.
 * Returns e.g. "118-31" when present, null otherwise.
 */
export function extractPublicLawNumber(bill: GviBill | null | undefined): string | null {
  if (!bill) return null
  const laws = safeArr(bill.laws?.item)
  const plEntry = laws.find((l) => textOf(l.type).toLowerCase().includes("public"))
  return plEntry ? textOf(plEntry.number) || null : null
}

/**
 * Phase O — Extract signed date from BILLSTATUS <actions> where text matches
 * "became.*public law" (case-insensitive). Returns ISO date string or null.
 */
export function extractSignedDate(bill: GviBill | null | undefined): string | null {
  if (!bill) return null
  const actions = safeArr(bill.actions?.item)
  const signingAction = actions.find((a) =>
    /became.*public law/i.test(textOf(a.text))
  )
  return signingAction ? textOf(signingAction.actionDate) || null : null
}

function buildBillMetadata(bill: GviBill, congress: number, billTypeStr: string): BillMetadata {
  const type = textOf(bill.type ?? billTypeStr).toUpperCase() || billTypeStr.toUpperCase()
  const num = Number(bill.number ?? 0)
  const rawStatus = textOf(bill.latestAction?.text ?? "Introduced")
  return {
    title: textOf(bill.title) || formatBillNumber(type, num),
    shortTitle: pickShortTitle(bill),
    sponsor: textOf(safeArr(bill.sponsors?.item)[0]?.fullName) || null,
    introduced: textOf(bill.introducedDate) || null,
    congress: Number(bill.congress ?? congress),
    chamber: inferChamber(type),
    billType: type,
    billNumber: num,
    displayNumber: formatBillNumber(type, num),
    status: rawStatus.slice(0, 100),
    // Phase O — PL metadata
    publicLawNumber: extractPublicLawNumber(bill) ?? undefined,
    signedDate: extractSignedDate(bill) ?? undefined,
  }
}

function pickVersionUrls(tv: GviTextVersion): {
  xmlUrl: string | null
  bestUrl: string | null
} {
  const fmts = safeArr(tv.formats?.item)
  const xmlUrl =
    fmts.find((f) => f.type === "Formatted XML")?.url ??
    fmts.find((f) => f.url?.endsWith(".xml"))?.url ??
    null
  const textUrl = fmts.find((f) => f.type === "Formatted Text")?.url ?? null
  const anyUrl = fmts.find((f) => f.url)?.url ?? null
  const bestUrl = xmlUrl ?? textUrl ?? anyUrl
  return { xmlUrl, bestUrl }
}

// ---------------------------------------------------------------------------
// Ingest one bill from its parsed BILLSTATUS data
// ---------------------------------------------------------------------------
async function ingestFromBillstatus(
  bill: GviBill,
  congress: number,
  billTypeStr: string,
  opts: { dryRun: boolean; noSummaries: boolean }
): Promise<void> {
  const type = (String(bill.type ?? billTypeStr)).toUpperCase()
  const num = String(bill.number ?? "")
  const label = `${congress}/${type}-${num}`

  if (!num || num === "0") return

  if (opts.dryRun) {
    console.log(`  [dry-run] ${label}: ${bill.title ?? "(no title)"}`)
    return
  }

  const metadata = buildBillMetadata(bill, congress, billTypeStr)
  const committees = getCommitteeNames(bill)
  const fromAppropriation = committees.some((c) => c.includes("appropriations"))
  const fromBudget = committees.some((c) => c.includes("budget"))
  const fromArmedServices = committees.some((c) => c.includes("armed services"))

  const classification = classifyMoneyBill({
    metadata,
    fromAppropriationsCommittee: fromAppropriation,
    fromBudgetCommittee: fromBudget,
    fromArmedServicesCommittee: fromArmedServices,
  })

  const existing = await query<{ id: string; stage: string; classified_by: string | null }>(
    "SELECT id, stage, classified_by FROM bills WHERE congress = ? AND bill_type = ? AND number = ?",
    [congress, type, num]
  )
  const oldStage = existing[0]?.stage ?? null
  const newStage = inferStageFromAction(metadata.status)

  const billId = await ingestCatalogBill({
    congress,
    billType: type,
    number: num,
    title: metadata.title,
    shortTitle: metadata.shortTitle,
    chamber: metadata.chamber,
    sponsor: metadata.sponsor,
    introduced: metadata.introduced,
    status: metadata.status,
    stage: newStage,
    moneyBillKind: classification.kind,
    fiscalYear: classification.fiscalYear,
    appropriationsSubcommittee: classification.subcommittee,
    classifiedBy: classification.kind ? "auto" : null,
    // Phase O — persist PL metadata from BILLSTATUS when available
    publicLawNumber: metadata.publicLawNumber ?? null,
    signedDate: metadata.signedDate ?? null,
  })

  if (!existing[0]) {
    await recordEvent(billId, "bill_added", {
      moneyBillKind: classification.kind,
      title: metadata.title,
      displayNumber: metadata.displayNumber,
    })
  } else if (oldStage && oldStage !== newStage && !isWarehouseBill(existing[0].classified_by)) {
    await recordEvent(billId, "stage_changed", {
      fromStage: oldStage,
      toStage: newStage,
      action: metadata.status,
    })
  }

  // Ingest versions
  const textVersions = safeArr(bill.textVersions?.item)
  let added = 0
  let skipped = 0

  for (const tv of textVersions) {
    const versionType = textOf(tv.type) || "Unknown"
    const versionCode = slugify(versionType)
    if (!versionCode || versionCode === "unknown") continue

    // Phase O — §1b posture: skip Public Law versions (same content as ENR,
    // different Statutes-at-Large layout that breaks the section parser).
    // PL metadata is already stored on the bills row via ingestCatalogBill above.
    if (versionCode === "public-law") {
      console.log(`[sync-govinfo] Skipping PL version per §1b posture: ${congress}-${type}-${num}`)
      skipped++
      continue
    }

    const dup = await query<{ id: string }>(
      "SELECT id FROM bill_versions WHERE bill_id = ? AND version_code = ?",
      [billId, versionCode]
    )
    if (dup.length > 0) {
      skipped++
      continue
    }

    const { xmlUrl, bestUrl } = pickVersionUrls(tv)
    const [xmlRaw, textRaw] = await Promise.all([
      xmlUrl ? fetchText(xmlUrl) : Promise.resolve(""),
      bestUrl && bestUrl !== xmlUrl ? fetchText(bestUrl) : Promise.resolve(""),
    ])

    // Prefer dedicated text download; fall back to stripping the XML
    const text = textRaw ? stripMarkup(textRaw) : xmlRaw ? stripMarkup(xmlRaw) : ""

    const versionId = await addVersionToCatalogBill({
      billId,
      versionCode,
      label: versionType,
      date: textOf(tv.date) || null,
      text,
      xml: xmlRaw || null,
      source: "congress",
      congressUrl: bestUrl,
    })
    added++

    await recordEvent(billId, "version_added", {
      versionId,
      versionLabel: versionType,
      versionCode,
      versionDate: textOf(tv.date) || null,
    })
  }

  // Extract sections + compute diffs for newly added versions
  if (added > 0) {
    // Note: LIMIT with a prepared-statement placeholder fails in some mysql2 versions.
    // Inline the integer value directly (safe — `added` is a non-negative integer).
    const newVersions = await query<{ id: string }>(
      `SELECT id FROM bill_versions WHERE bill_id = ? ORDER BY created_at DESC LIMIT ${added}`,
      [billId]
    )
    for (const v of newVersions) {
      try {
        const sections = await getOrExtractSections(v.id)
        console.log(`    sections=${sections.length} v=${v.id.slice(0, 8)}`)
      } catch (err) {
        console.warn(`    sections failed v=${v.id.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    const allVersions = await query<{ id: string }>(
      `SELECT id FROM bill_versions WHERE bill_id = ?
       ORDER BY IFNULL(NULLIF(date, ''), '9999') ASC, version_code ASC`,
      [billId]
    )
    for (let i = 1; i < allVersions.length; i++) {
      try {
        // Background priority — bulk sync work shouldn't compete with user requests
        await enqueueDiffJob({
          fromVersion: allVersions[i - 1].id,
          toVersion: allVersions[i].id,
          source: "poll",
          priority: 200,
        })
      } catch (err) {
        console.warn(`    enqueue failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    if (process.env.AI_API_KEY && !opts.noSummaries) {
      try {
        const latest = await query<{ id: string }>(
          `SELECT id FROM bill_versions WHERE bill_id = ?
           ORDER BY IFNULL(NULLIF(date, ''), '0') DESC, version_code DESC LIMIT 1`,
          [billId]
        )
        if (latest[0]) await generateBillSummary(latest[0].id)
      } catch (err) {
        console.warn(`    summary failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  console.log(`  ok ${label} +${added} versions (${skipped} skipped)`)
}

// ---------------------------------------------------------------------------
// Download + process one BILLSTATUS ZIP
// ---------------------------------------------------------------------------
async function syncType(
  congress: number,
  type: string,
  filter: string | null,
  limit: number | null,
  dryRun: boolean,
  noSummaries: boolean
): Promise<void> {
  const url = zipUrl(congress, type)
  console.log(`\nFetching ${url}`)

  const buf = await fetchBuffer(url)
  console.log(`  ${(buf.byteLength / 1024 / 1024).toFixed(1)} MB downloaded`)

  const zip = new AdmZip(buf)
  const entries = zip.getEntries().filter((e) => !e.isDirectory && e.entryName.endsWith(".xml"))
  console.log(`  ${entries.length} entries in ZIP`)

  const parser = new XMLParser({
    isArray: (name) => name === "item",
    ignoreDeclaration: true,
    parseTagValue: false,
  })

  let processed = 0
  let filterSkipped = 0
  let errors = 0

  for (const entry of entries) {
    if (limit !== null && processed >= limit) {
      console.log(`  limit of ${limit} reached`)
      break
    }

    const xmlText = entry.getData().toString("utf8")
    const bill = parseBillstatusXml(xmlText, parser)
    if (!bill) continue

    // Apply filter
    if (filter === "appropriations") {
      const committees = getCommitteeNames(bill)
      if (!committees.some((c) => c.includes("appropriations"))) {
        filterSkipped++
        continue
      }
    }

    try {
      await ingestFromBillstatus(bill, congress, type, { dryRun, noSummaries })
      processed++
    } catch (err) {
      console.warn(`  error ${entry.entryName}: ${err instanceof Error ? err.message : String(err)}`)
      errors++
    }
  }

  console.log(
    `\n  ${type} done: processed=${processed} filter-skipped=${filterSkipped} errors=${errors}`
  )
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main(): Promise<void> {
  const { congress, types, filter, limit, dryRun, noSummaries } = parseArgs(process.argv)

  if (!congress) {
    console.error(
      "Usage: npm run sync:govinfo -- --congress <N> [--types hr,s] [--filter appropriations] [--limit N] [--dry-run] [--no-summaries]"
    )
    process.exit(1)
  }

  console.log(
    `sync-govinfo congress=${congress} types=${types.join(",")} filter=${filter ?? "none"} limit=${limit ?? "none"} dry-run=${dryRun}`
  )

  await ensureDb()

  for (const type of types) {
    await syncType(congress, type, filter, limit, dryRun, noSummaries)
  }

  await pool.end()
}

// Only run main() when this file is executed directly (not when imported by tests)
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"))) {
  main().catch((err) => {
    console.error("Fatal:", err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
