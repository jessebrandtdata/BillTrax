#!/usr/bin/env tsx
/**
 * Manual ingestion CLI.
 *
 * Usage (always via Docker compose):
 *   docker compose run --rm web npm run ingest -- --congress 119 --bill hr-4366
 *   docker compose run --rm web npm run ingest -- --congress 119 --all-appropriations
 *   docker compose run --rm web npm run ingest -- --reextract-all
 */

import { ensureDb, pool } from "@/lib/db"
import {
  ingestCatalogBill,
  addVersionToCatalogBill,
  saveAmendments,
  listBillsForStageRefresh,
  listReextractableVersionIds,
} from "@/lib/bills"
import {
  fetchBillVersions,
  fetchBillMetadata,
  fetchAmendments,
  downloadVersionText,
  downloadVersionXml,
  inferChamber,
  inferStageFromAction,
} from "@/lib/congress-api"
import { getOrExtractSections } from "@/lib/section-parser"
import { isWarehouseBill } from "@/lib/warehouse-map"
import { getOrComputeSectionDiff } from "@/lib/section-diff"
import { pollFeeds } from "@/lib/press-releases"
import { queueVersionAlerts } from "@/lib/notifications"
import { recordEvent } from "@/lib/public-activity"
import { classifyMoneyBill } from "@/lib/money-bills"
import { generateBillSummary } from "@/lib/bill-summaries"

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------
function parseArgs(argv: string[]): {
  congress: number | null
  bill: string | null
  allAppropiations: boolean
  reextractAll: boolean
  restageAll: boolean
  discoverMoneyBills: boolean
  dryRun: boolean
  yes: boolean
  noSummaries: boolean
  onlyKinds: string[] | null
} {
  const args = argv.slice(2)
  let congress: number | null = null
  let bill: string | null = null
  let allAppropiations = false
  let reextractAll = false
  let restageAll = false
  let discoverMoneyBills = false
  let dryRun = false
  let yes = false
  let noSummaries = false
  let onlyKinds: string[] | null = null

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--congress" && args[i + 1]) {
      congress = parseInt(args[++i])
    } else if (args[i] === "--bill" && args[i + 1]) {
      bill = args[++i]
    } else if (args[i] === "--all-appropriations") {
      allAppropiations = true
    } else if (args[i] === "--reextract-all") {
      reextractAll = true
    } else if (args[i] === "--restage-all") {
      restageAll = true
    } else if (args[i] === "--discover-money-bills") {
      discoverMoneyBills = true
    } else if (args[i] === "--dry-run") {
      dryRun = true
    } else if (args[i] === "--yes") {
      yes = true
    } else if (args[i] === "--no-summaries") {
      noSummaries = true
    } else if (args[i] === "--only" && args[i + 1]) {
      onlyKinds = args[++i].split(",").map((s) => s.trim()).filter(Boolean)
    }
  }

  return {
    congress, bill, allAppropiations, reextractAll, restageAll,
    discoverMoneyBills, dryRun, yes, noSummaries, onlyKinds,
  }
}

// ---------------------------------------------------------------------------
// Bill reference parser: "hr-4366" → { billType: "hr", billNumber: "4366" }
// ---------------------------------------------------------------------------
function parseBillRef(ref: string): { billType: string; billNumber: string } {
  const match = ref.match(/^([a-z]+)-?(\d+)$/i)
  if (!match) throw new Error(`Invalid bill reference: "${ref}". Expected format: hr-4366`)
  return { billType: match[1].toLowerCase(), billNumber: match[2] }
}

// ---------------------------------------------------------------------------
// Ingest a single bill
// ---------------------------------------------------------------------------
async function ingestBill(
  congress: number,
  billType: string,
  billNumber: string,
  opts?: {
    fromAppropriationsCommittee?: boolean
    fromBudgetCommittee?: boolean
    fromArmedServicesCommittee?: boolean
    skipSummary?: boolean
  }
): Promise<void> {
  const label = `${billType}-${billNumber}`

  const [allVersions, metadata] = await Promise.all([
    fetchBillVersions(congress, billType, billNumber),
    fetchBillMetadata(congress, billType, billNumber),
  ])

  // Pre-fetch: does this bill already exist, and if so what's its current stage?
  const { query: q1 } = await import("@/lib/db")
  const existingBill = await q1<{ id: string; stage: string; classified_by: string | null }>(
    "SELECT id, stage, classified_by FROM bills WHERE congress = ? AND bill_type = ? AND number = ?",
    [metadata.congress, metadata.billType, String(metadata.billNumber)]
  )
  const oldStage = existingBill[0]?.stage ?? null

  // Classify as a money bill (uses committee-discovery context if provided)
  const classification = classifyMoneyBill({
    metadata,
    fromAppropriationsCommittee: opts?.fromAppropriationsCommittee,
    fromBudgetCommittee: opts?.fromBudgetCommittee,
    fromArmedServicesCommittee: opts?.fromArmedServicesCommittee,
  })

  const newStage = inferStageFromAction(metadata.status)

  const billId = await ingestCatalogBill({
    congress: metadata.congress,
    billType: metadata.billType,
    number: String(metadata.billNumber),
    title: metadata.title,
    shortTitle: metadata.shortTitle,
    chamber: inferChamber(metadata.billType),
    sponsor: metadata.sponsor,
    introduced: metadata.introduced,
    status: metadata.status,
    stage: newStage,
    moneyBillKind: classification.kind,
    fiscalYear: classification.fiscalYear,
    appropriationsSubcommittee: classification.subcommittee,
    classifiedBy: classification.kind ? "auto" : null,
    // Phase O — persist PL metadata when available; COALESCE in SQL preserves
    // any previously stored value if the current fetch doesn't return one.
    publicLawNumber: metadata.publicLawNumber ?? null,
    signedDate: metadata.signedDate ?? null,
  })

  // Record events: bill_added if new, stage_changed if stage moved
  if (!existingBill[0]) {
    await recordEvent(billId, "bill_added", {
      moneyBillKind: classification.kind,
      title: metadata.title,
      displayNumber: metadata.displayNumber,
    })
  } else if (oldStage && oldStage !== newStage && !isWarehouseBill(existingBill[0].classified_by)) {
    await recordEvent(billId, "stage_changed", {
      fromStage: oldStage,
      toStage: newStage,
      action: metadata.status,
    })
  }

  let added = 0
  let skipped = 0

  for (const version of allVersions) {
    // Phase O — §1b posture: PL versions are NOT ingested as bill_versions rows.
    // ENR is the canonical content of what became law; PL is metadata + a link.
    // The PL HTM uses a Statutes-at-Large layout that breaks the section parser
    // (1 section from 2.8 MB) and causes asymmetric-pair O(N×M) diff timeouts.
    // PL metadata (public_law_number, signed_date) is already stored on the
    // bills row above via ingestCatalogBill. Existing PL rows in the DB are left
    // in place (harmless; diff-worker and getBestDiffPair now skip them).
    if (version.typeSlug === "public-law") {
      console.log(`  skip public-law version (§1b posture — PL is metadata only)`)
      skipped++
      continue
    }

    // Check if already ingested
    const { query } = await import("@/lib/db")
    const existing = await query<{ id: string }>(
      "SELECT id FROM bill_versions WHERE bill_id = ? AND version_code = ?",
      [billId, version.typeSlug]
    )
    if (existing.length > 0) {
      skipped++
      continue
    }

    // Download XML and plain text in parallel
    const [xml, text] = await Promise.all([
      downloadVersionXml(version),
      downloadVersionText(version),
    ])

    const newVersionId = await addVersionToCatalogBill({
      billId,
      versionCode: version.typeSlug,
      label: version.type,
      date: version.date,
      text,
      xml,
      source: "congress",
      congressUrl: version.selectedUrl,
    })
    added++

    // Public activity event
    await recordEvent(billId, "version_added", {
      versionId: newVersionId,
      versionLabel: version.type,
      versionCode: version.typeSlug,
      versionDate: version.date,
    })

    // Queue version-alert emails to subscribers
    try {
      await queueVersionAlerts(billId, newVersionId)
    } catch (err) {
      console.warn(`  alerts failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // Extract sections for newly added versions
  if (added > 0) {
    const { query } = await import("@/lib/db")
    // Note: LIMIT with a prepared-statement placeholder fails in some mysql2 versions.
    // Inline the integer value directly (safe — `added` is a non-negative integer).
    const newVersions = await query<{ id: string }>(
      `SELECT id FROM bill_versions WHERE bill_id = ? ORDER BY created_at DESC LIMIT ${added}`,
      [billId]
    )
    for (const v of newVersions) {
      try {
        const sections = await getOrExtractSections(v.id)
        console.log(`  sections ok version=${v.id} count=${sections.length}`)
      } catch (err) {
        console.warn(`  sections failed version=${v.id}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // Generate plain-language summary for the LATEST version only.
    // Cost guard: ~$0.40 per bill at Sonnet 4.6 pricing.
    // Skipped if AI_API_KEY unset OR --no-summaries / opts.skipSummary set.
    if (process.env.AI_API_KEY && !opts?.skipSummary) {
      try {
        const { query: q } = await import("@/lib/db")
        const latest = await q<{ id: string }>(
          `SELECT id FROM bill_versions WHERE bill_id = ?
           ORDER BY IFNULL(NULLIF(date, ''), '0') DESC, version_code DESC LIMIT 1`,
          [billId]
        )
        if (latest[0]) {
          const summary = await generateBillSummary(latest[0].id)
          if (summary) {
            console.log(`  summary ok version=${latest[0].id.slice(0, 8)}`)
            await recordEvent(billId, "summary_generated", {
              versionId: latest[0].id,
            })
          }
        }
      } catch (err) {
        console.warn(`  summary failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  // Fetch amendments
  try {
    const amendments = await fetchAmendments(congress, billType, billNumber)
    if (amendments.length > 0) {
      await saveAmendments(
        billId,
        amendments.map((a) => ({
          number: a.number,
          sponsor: a.sponsor,
          party: a.party,
          date: a.date,
          status: "Proposed",
          description: a.latestAction,
          congressId: a.congressId,
        }))
      )
      console.log(`  amendments ok count=${amendments.length}`)
    }
  } catch (err) {
    console.warn(`  amendments failed: ${err instanceof Error ? err.message : String(err)}`)
  }

  // Pre-compute section diffs between consecutive version pairs (caches results
  // so the Sections + Financial tabs load instantly on first visit)
  if (added > 0) {
    const { query } = await import("@/lib/db")
    const allBillVersions = await query<{ id: string }>(
      `SELECT id FROM bill_versions WHERE bill_id = ?
       ORDER BY IFNULL(NULLIF(date, ''), '9999') ASC, version_code ASC`,
      [billId]
    )
    for (let i = 1; i < allBillVersions.length; i++) {
      const fromId = allBillVersions[i - 1].id
      const toId = allBillVersions[i].id
      try {
        await getOrComputeSectionDiff(fromId, toId)
        console.log(`  diff ok from=${fromId.slice(0, 8)} to=${toId.slice(0, 8)}`)
      } catch (err) {
        console.warn(`  diff failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  // Poll press releases for new mentions of this bill
  try {
    const { ingested, matched } = await pollFeeds()
    if (ingested > 0) console.log(`  press-releases ingested=${ingested} matched=${matched}`)
  } catch (err) {
    console.warn(`  press-releases failed: ${err instanceof Error ? err.message : String(err)}`)
  }

  console.log(`ingest ok bill=${label} versions=+${added} (skipped ${skipped})`)
}

// ---------------------------------------------------------------------------
// NDAA / appropriations bill numbers by congress (expand as needed)
// ---------------------------------------------------------------------------
const APPROPRIATIONS_BILLS: Record<number, { type: string; number: string }[]> = {
  119: [
    { type: "hr", number: "4366" },
    // Add more FY2025 / FY2026 appropriations bills here
  ],
  118: [
    { type: "hr", number: "4366" },
  ],
}

// ---------------------------------------------------------------------------
// Restage all bills: re-fetch metadata only and update stage/status. Cheap.
// ---------------------------------------------------------------------------
async function restageAllBills(congress: number | null): Promise<void> {
  const { execute } = await import("@/lib/db")
  const bills = await listBillsForStageRefresh(congress ?? undefined)
  console.log(`Restage: ${bills.length} bills`)

  let updated = 0
  for (const b of bills) {
    try {
      const metadata = await fetchBillMetadata(b.congress, b.bill_type, b.number)
      const newStage = inferStageFromAction(metadata.status)
      // Phase O — also update PL metadata on restage (COALESCE so existing values
      // are preserved if the API doesn't return them on this call).
      await execute(
        `UPDATE bills SET status = ?, stage = ?,
           public_law_number = COALESCE(?, public_law_number),
           signed_date = COALESCE(?, signed_date)
         WHERE id = ?`,
        [metadata.status, newStage, metadata.publicLawNumber ?? null, metadata.signedDate ?? null, b.id]
      )
      console.log(`  ${b.bill_type}-${b.number} → ${newStage} (${metadata.status.slice(0, 60)})`)
      updated++
    } catch (err) {
      console.warn(`  ${b.bill_type}-${b.number} failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  console.log(`Restage done: updated=${updated}`)
}

// ---------------------------------------------------------------------------
// Reextract sections for all existing versions
// ---------------------------------------------------------------------------
async function reextractAll(): Promise<void> {
  const { execute } = await import("@/lib/db")
  const versionIds = await listReextractableVersionIds()
  console.log(`Reextract: ${versionIds.length} versions`)
  for (const id of versionIds) {
    await execute("DELETE FROM bill_sections WHERE version_id = ?", [id])
    try {
      const sections = await getOrExtractSections(id)
      console.log(`  version=${id} sections=${sections.length}`)
    } catch (err) {
      console.warn(`  version=${id} failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main(): Promise<void> {
  const {
    congress,
    bill,
    allAppropiations,
    reextractAll: doReextract,
    restageAll: doRestage,
    discoverMoneyBills,
    dryRun,
    yes,
    noSummaries,
    onlyKinds,
  } = parseArgs(process.argv)

  await ensureDb()

  if (doReextract) {
    await reextractAll()
    await pool.end()
    return
  }

  if (doRestage) {
    await restageAllBills(congress)
    await pool.end()
    return
  }

  if (!congress) {
    console.error("Error: --congress <number> is required")
    process.exit(1)
  }

  if (bill) {
    const { billType, billNumber } = parseBillRef(bill)
    await ingestBill(congress, billType, billNumber)
  } else if (discoverMoneyBills) {
    const { discoverAndIngestMoneyBills } = await import("./discover-money-bills")
    await discoverAndIngestMoneyBills(congress, {
      dryRun,
      yes,
      noSummaries,
      onlyKinds,
      ingestBill,
    })
  } else if (allAppropiations) {
    const bills = APPROPRIATIONS_BILLS[congress] ?? []
    if (bills.length === 0) {
      console.log(`No appropriations bills configured for congress ${congress}`)
    }
    let failed = false
    for (const b of bills) {
      try {
        await ingestBill(congress, b.type, b.number)
      } catch (err) {
        console.error(`Error ingesting ${b.type}-${b.number}:`, err instanceof Error ? err.message : err)
        failed = true
      }
    }
    if (failed) process.exit(1)
  } else {
    console.error("Error: provide --bill <type-number>, --discover-money-bills, --all-appropriations, --reextract-all, or --restage-all")
    process.exit(1)
  }

  await pool.end()
}

main().catch((err) => {
  console.error("Fatal:", err instanceof Error ? (err.stack ?? err.message) : err)
  process.exit(1)
})
