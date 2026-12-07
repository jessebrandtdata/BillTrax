/**
 * Reads the spicygov warehouse's bill tables (Parquet) with DuckDB, one
 * Congress at a time, and yields one bill with its versions and sections at a
 * time. The source is the live warehouse (its publication pointer) or a local
 * copy in the same layout.
 */
import { existsSync, readFileSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api"
import type { WarehouseBill, WarehouseSection, WarehouseVersion } from "./warehouse-map"

export const DEFAULT_POINTER_URL = "https://data.spicygov.ai/publication.v2.json"
const FAMILY = "bill-family"

/** Where the tables the import reads live, as paths or URLs. */
export interface WarehouseLayout {
  congressBills: string
  billVersions: string
  billActions: string
  sectionsFor(congress: number): string[]
  remote: boolean
}

interface Pointer {
  families: Record<string, { prefix: string }>
}

interface MembersManifest {
  members: { objectKey: string }[]
}

async function fetchJson<T>(url: string): Promise<T> {
  let res: Response
  try {
    res = await fetch(url)
  } catch (err) {
    throw remoteError(url, err)
  }
  if (!res.ok) throw remoteError(url, new Error(`HTTP ${res.status}`))
  return (await res.json()) as T
}

function remoteError(what: string, err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err)
  return new Error(
    `Reading the warehouse over HTTP failed at ${what}: ${msg}. ` +
      `Mirror the bill-family generation locally and pass --source <dir> instead.`
  )
}

/**
 * Resolve a source to table locations. No source or an http(s) URL: a
 * publication pointer, followed to the bill-family generation and its member
 * list. A directory: a generation directory, or a mirror root that holds
 * publication.v2.json (followed to the generation it names).
 */
export async function resolveSource(source?: string): Promise<WarehouseLayout> {
  const src = source ?? DEFAULT_POINTER_URL
  if (/^https?:\/\//.test(src)) {
    const pointer = await fetchJson<Pointer>(src)
    const prefix = pointer.families[FAMILY]?.prefix
    if (!prefix) throw new Error(`No ${FAMILY} family in the pointer at ${src}`)
    const base = `${new URL(src).origin}/${prefix}`
    const manifest = await fetchJson<MembersManifest>(`${base}/members.json`)
    const keys = manifest.members.map((m) => m.objectKey)
    return {
      congressBills: `${base}/congress_bills.parquet`,
      billVersions: `${base}/bill_versions.parquet`,
      billActions: `${base}/bill_actions.parquet`,
      sectionsFor: (congress) =>
        keys.filter((k) => k.startsWith(`bill_sections/congress=${congress}/`)).map((k) => `${base}/${k}`),
      remote: true,
    }
  }

  let dir = src
  const pointerFile = join(dir, "publication.v2.json")
  if (existsSync(pointerFile)) {
    const pointer = JSON.parse(readFileSync(pointerFile, "utf8")) as Pointer
    const prefix = pointer.families[FAMILY]?.prefix
    if (!prefix) throw new Error(`No ${FAMILY} family in ${pointerFile}`)
    dir = join(dir, prefix)
  }
  return {
    congressBills: join(dir, "congress_bills.parquet"),
    billVersions: join(dir, "bill_versions.parquet"),
    billActions: join(dir, "bill_actions.parquet"),
    sectionsFor: (congress) => [join(dir, "bill_sections", `congress=${congress}`, "*.parquet")],
    remote: false,
  }
}

let instance: DuckDBInstance | null = null

/**
 * DuckDB settings: a memory cap, and a spill directory under the system temp
 * directory (DuckDB's default is ".tmp" in the working directory, the repo).
 */
export function duckdbConfig(): { memory_limit: string; temp_directory: string } {
  return { memory_limit: "1GB", temp_directory: join(tmpdir(), "billtrax-duckdb") }
}

async function connect(): Promise<DuckDBConnection> {
  instance ??= await DuckDBInstance.create(":memory:", duckdbConfig())
  return instance.connect()
}

/** Close the DuckDB instance so the process can exit. */
export function closeWarehouse(): void {
  instance?.closeSync()
  instance = null
}

function sqlString(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}

function parquet(files: string | string[]): string {
  const list = Array.isArray(files) ? files : [files]
  return `read_parquet([${list.map(sqlString).join(", ")}])`
}

/**
 * Yield the importable bills of one Congress: bills with at least one version
 * that has a body and is not the public-law printing, each with those versions
 * and their rows in warehouse order. A version's rows are its sections with a
 * body plus its heading-only rows (sections whose text sits in subsections);
 * a version with no row that has a body is left out. `limit` counts bills.
 */
export async function* readCongress(
  layout: WarehouseLayout,
  opts: { congress: number; types?: string[]; limit?: number }
): AsyncGenerator<WarehouseBill> {
  const sectionFiles = layout.sectionsFor(opts.congress)
  if (sectionFiles.length === 0) return
  const conn = await connect()
  try {
    const typeFilter = opts.types?.length
      ? `AND lower(bill_type) IN (${opts.types.map((t) => sqlString(t.toLowerCase())).join(", ")})`
      : ""
    const limit = opts.limit !== undefined ? `LIMIT ${Math.max(0, Math.floor(opts.limit))}` : ""

    await conn.run(`CREATE OR REPLACE TEMP TABLE wv AS
      SELECT bill_id, printing_id, version_code, label, version_date, kind, package_id
      FROM ${parquet(layout.billVersions)}
      WHERE body_version_id IS NOT NULL AND version_code <> 'public-law'
        AND bill_id LIKE ${sqlString(`${opts.congress}-%`)}`)
    await conn.run(`CREATE OR REPLACE TEMP TABLE wb AS
      SELECT bill_id, congress, bill_type, bill_number, title, short_title, sponsor_full_name,
             introduced_date, latest_action_text, stage, money_bill_kind, fiscal_year,
             appropriations_subcommittee, public_law_number, statutes_at_large_cite, signed_date
      FROM ${parquet(layout.congressBills)}
      WHERE congress = ${sqlString(String(opts.congress))} ${typeFilter}
        AND bill_id IN (SELECT bill_id FROM wv)
      ORDER BY bill_id ${limit}`)

    const bills = new Map<string, Record<string, unknown>>()
    for (const row of (await conn.runAndReadAll("SELECT * FROM wb")).getRowObjectsJS()) {
      bills.set(String(row.bill_id), row)
    }
    if (bills.size === 0) return
    // A failed or vetoed bill's action stages show how far it got before the outcome.
    const actionStages = new Map<string, string[]>()
    for (const row of (await conn.runAndReadAll(`
      SELECT bill_id, list(DISTINCT stage) AS stages
      FROM ${parquet(layout.billActions)}
      WHERE bill_id IN (SELECT bill_id FROM wb WHERE stage IN ('failed', 'vetoed')) AND stage IS NOT NULL
      GROUP BY bill_id`)).getRowObjectsJS()) {
      actionStages.set(String(row.bill_id), (row.stages as unknown[]).map(String))
    }
    const versions = new Map<string, Record<string, unknown>>()
    for (const row of (await conn.runAndReadAll(
      "SELECT * FROM wv WHERE bill_id IN (SELECT bill_id FROM wb)"
    )).getRowObjectsJS()) {
      versions.set(`${row.bill_id}\u0000${row.printing_id}`, row)
    }

    const result = await conn.stream(`
      SELECT s.bill_id, s.printing_id, s.match_path, s.display_path, s.section_number, s.heading,
             s.body, s.display_text
      FROM ${parquet(sectionFiles)} s
      JOIN wv USING (bill_id, printing_id)
      WHERE s.bill_id IN (SELECT bill_id FROM wb)
        AND (s.body <> '' OR s.heading <> '' OR s.section_number <> '' OR s.display_text <> '')
      ORDER BY s.bill_id, wv.version_date, s.printing_id, s.seq`)

    let current: WarehouseBill | null = null
    let currentVersion: WarehouseVersion | null = null
    let currentPrinting = ""
    for await (const rows of result.yieldRowObjectJs()) {
      for (const r of rows) {
        const billId = String(r.bill_id)
        if (current && current.billId !== billId) {
          const done = withBodies(current)
          if (done) yield done
          current = null
        }
        if (!current) {
          current = toBill(bills.get(billId)!, actionStages.get(billId) ?? [])
          currentPrinting = ""
        }
        const printing = String(r.printing_id)
        if (printing !== currentPrinting) {
          currentVersion = toVersion(versions.get(`${billId}\u0000${printing}`)!)
          current.versions.push(currentVersion)
          currentPrinting = printing
        }
        currentVersion!.sections.push(toSection(r))
      }
    }
    const last = current && withBodies(current)
    if (last) yield last
  } catch (err) {
    throw layout.remote ? remoteError("a warehouse table", err) : err
  } finally {
    conn.closeSync()
  }
}

/** The bill with only its versions that have a row with a body; null when none has. */
function withBodies(b: WarehouseBill): WarehouseBill | null {
  const versions = b.versions.filter((v) => v.sections.some((s) => s.body !== ""))
  return versions.length ? { ...b, versions } : null
}

function str(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v)
}

function toBill(r: Record<string, unknown>, actionStages: string[]): WarehouseBill {
  return {
    billId: String(r.bill_id),
    congress: Number(r.congress),
    billType: String(r.bill_type),
    billNumber: String(r.bill_number),
    title: String(r.title ?? ""),
    shortTitle: str(r.short_title),
    sponsorFullName: str(r.sponsor_full_name),
    introducedDate: str(r.introduced_date),
    latestActionText: str(r.latest_action_text),
    stage: str(r.stage),
    moneyBillKind: str(r.money_bill_kind),
    fiscalYear: str(r.fiscal_year),
    appropriationsSubcommittee: str(r.appropriations_subcommittee),
    publicLawNumber: str(r.public_law_number),
    statutesAtLargeCite: str(r.statutes_at_large_cite),
    signedDate: str(r.signed_date),
    actionStages,
    versions: [],
  }
}

function toVersion(r: Record<string, unknown>): WarehouseVersion {
  return {
    versionCode: String(r.version_code),
    label: String(r.label ?? ""),
    versionDate: str(r.version_date),
    kind: str(r.kind),
    packageId: str(r.package_id),
    sections: [],
  }
}

function toSection(r: Record<string, unknown>): WarehouseSection {
  return {
    matchPath: ((r.match_path as unknown[] | null) ?? []).map(String),
    displayPath: ((r.display_path as unknown[] | null) ?? []).map(String),
    sectionNumber: String(r.section_number ?? ""),
    heading: String(r.heading ?? ""),
    body: String(r.body ?? ""),
    displayText: String(r.display_text ?? ""),
  }
}
