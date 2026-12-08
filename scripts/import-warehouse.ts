#!/usr/bin/env tsx
/**
 * Bulk import from the spicygov warehouse (data.spicygov.ai): bills, their
 * text versions and the parsed sections of each version, one Congress at a
 * time. No API key. Re-running adds only what is new and refreshes each bill's
 * metadata (title, stage, latest action).
 *
 * Usage:
 *   npm run import:warehouse -- --congress 119 --types hjres
 *   npm run import:warehouse -- --congress 108-119
 *   npm run import:warehouse -- --congress 118,119 --source ~/data/spicygov --limit 10 --dry-run
 */

import { ensureDb, pool } from "@/lib/db"
import { closeWarehouse, readCongress, resolveSource } from "@/lib/warehouse-source"
import { importWarehouseBill, type ImportResult } from "@/lib/warehouse-import"
import type { WarehouseBill } from "@/lib/warehouse-map"

const ALL_TYPES = ["hr", "s", "hjres", "sjres", "hconres", "sconres", "hres", "sres"]
const FIRST_CONGRESS = 108
const LAST_CONGRESS = 119

const USAGE =
  "Usage: npm run import:warehouse -- [--congress 119 | 118,119 | 108-119] [--types hr,s,...] [--source <url|dir>] [--limit N] [--dry-run]"

export interface ImportArgs {
  congresses: number[]
  types: string[]
  source?: string
  limit?: number
  dryRun: boolean
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i)
}

function parseCongresses(value: string): number[] {
  const out: number[] = []
  for (const part of value.split(",")) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/)
    if (!m) throw new Error(`--congress: cannot read "${part}"`)
    const from = Number(m[1])
    const to = m[2] ? Number(m[2]) : from
    if (to < from) throw new Error(`--congress: range "${part}" runs backwards`)
    out.push(...range(from, to))
  }
  return [...new Set(out)]
}

export function parseArgs(argv: string[]): ImportArgs {
  const args: ImportArgs = { congresses: range(FIRST_CONGRESS, LAST_CONGRESS), types: ALL_TYPES, dryRun: false }
  const rest = argv.slice(2)
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]
    const value = () => {
      const v = rest[++i]
      if (v === undefined) throw new Error(`${flag} needs a value`)
      return v
    }
    switch (flag) {
      case "--congress":
        args.congresses = parseCongresses(value())
        break
      case "--types": {
        const types = value().split(",").map((t) => t.trim().toLowerCase()).filter(Boolean)
        const unknown = types.filter((t) => !ALL_TYPES.includes(t))
        if (unknown.length) throw new Error(`--types: unknown type ${unknown.join(", ")} (known: ${ALL_TYPES.join(",")})`)
        args.types = types
        break
      }
      case "--source":
        args.source = value()
        break
      case "--limit": {
        const v = value()
        if (!/^\d+$/.test(v)) throw new Error(`--limit: expected a whole number, got "${v}"`)
        args.limit = Number(v)
        break
      }
      case "--dry-run":
        args.dryRun = true
        break
      default:
        throw new Error(`unknown flag ${flag}`)
    }
  }
  return args
}

export interface Totals {
  bills: number
  added: number
  skipped: number
  sections: number
  /** Warehouse ids of bills whose import threw; the run carries on past them. */
  failed: string[]
}

/** Imports (or, on a dry run, counts) a stream of bills, logging and counting a bill that fails. */
export async function importBills(
  bills: AsyncIterable<WarehouseBill>,
  dryRun: boolean,
  importOne: (b: WarehouseBill) => Promise<ImportResult> = importWarehouseBill
): Promise<Totals> {
  const t: Totals = { bills: 0, added: 0, skipped: 0, sections: 0, failed: [] }
  for await (const bill of bills) {
    t.bills++
    if (dryRun) {
      t.added += bill.versions.length
      t.sections += bill.versions.reduce((n, v) => n + v.sections.filter((s) => s.body !== "").length, 0)
      continue
    }
    try {
      const r = await importOne(bill)
      t.added += r.versionsAdded
      t.skipped += r.versionsSkipped
      t.sections += r.sectionsAdded
    } catch (err) {
      t.failed.push(bill.billId)
      console.error(`  ${bill.billId} failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return t
}

function line(label: string, t: Totals, dryRun: boolean): string {
  const failed = t.failed.length ? ` failed=${t.failed.length}` : ""
  return dryRun
    ? `${label} bills=${t.bills} versions read=${t.added} sections read=${t.sections} (dry run, nothing written)`
    : `${label} bills=${t.bills} versions added=${t.added} skipped=${t.skipped} sections=${t.sections}${failed}`
}

/** Runs the import; resolves false when any bill failed. */
async function main(): Promise<boolean> {
  let args: ImportArgs
  try {
    args = parseArgs(process.argv)
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    console.error(USAGE)
    process.exit(1)
  }

  const layout = await resolveSource(args.source)
  if (!args.dryRun) await ensureDb()

  const total: Totals = { bills: 0, added: 0, skipped: 0, sections: 0, failed: [] }
  for (const congress of args.congresses) {
    const bills = readCongress(layout, { congress, types: args.types, limit: args.limit })
    const t = await importBills(bills, args.dryRun)
    console.log(line(`congress=${congress}`, t, args.dryRun))
    total.bills += t.bills
    total.added += t.added
    total.skipped += t.skipped
    total.sections += t.sections
    total.failed.push(...t.failed)
  }
  console.log(line("total", total, args.dryRun))
  if (total.failed.length) {
    console.error(`${total.failed.length} bill(s) failed: ${total.failed.slice(0, 20).join(", ")}${total.failed.length > 20 ? ", …" : ""}`)
    return false
  }
  return true
}

// Only run main() when this file is executed directly (not when imported by tests)
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"))) {
  main()
    .then(async (ok) => {
      closeWarehouse()
      await pool.end()
      process.exit(ok ? 0 : 1)
    })
    .catch(async (err) => {
      console.error("Fatal:", err instanceof Error ? err.message : err)
      closeWarehouse()
      await pool.end().catch(() => {})
      process.exit(1)
    })
}
