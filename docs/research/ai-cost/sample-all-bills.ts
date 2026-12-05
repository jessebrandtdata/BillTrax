#!/usr/bin/env tsx
/**
 * A random sample of every bill in a Congress (not only money bills), with each
 * bill's text-version count and the length of its latest version's text, using
 * the same version list and text download as ingest. Also records how many bills
 * the Congress has. Writes data/all-bills-sample-<congress>.json.
 *
 * Usage: CONGRESS_API_KEY=... npx tsx docs/research/ai-cost/sample-all-bills.ts <n> 118 119
 */

import { writeFileSync, mkdirSync } from "node:fs"
import path from "node:path"
import { fetchBillVersions, downloadVersionText } from "@/lib/congress-api"

const API = "https://api.congress.gov/v3"

type BillList = { pagination: { count: number }; bills: Array<{ type: string; number: string }> }

async function get(p: string, params: Record<string, string | number> = {}): Promise<BillList> {
  const url = new URL(API + p)
  url.searchParams.set("api_key", process.env.CONGRESS_API_KEY ?? "DEMO_KEY")
  url.searchParams.set("format", "json")
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v))
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
    if (res.ok) return res.json()
    if (res.status !== 429 && res.status < 500) throw new Error(`${res.status} ${p}`)
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)))
  }
  throw new Error(`gave up on ${p}`)
}

/** Deterministic pseudo-random offsets so a rerun samples the same bills. */
function sampleOffsets(count: number, n: number, seed: number): number[] {
  let s = seed
  const picked = new Set<number>()
  while (picked.size < Math.min(n, count)) {
    s = (s * 1103515245 + 12345) % 2 ** 31
    picked.add(s % count)
  }
  return [...picked].sort((a, b) => a - b)
}

async function sampleCongress(congress: number, n: number) {
  const total: number = (await get(`/bill/${congress}`, { limit: 1 })).pagination.count
  console.log(`congress ${congress}: ${total} bills; sampling ${n}`)
  const rows = []
  for (const offset of sampleOffsets(total, n, congress)) {
    const bill = (await get(`/bill/${congress}`, { limit: 1, offset })).bills[0]
    const billType = String(bill.type).toLowerCase()
    const versions = await fetchBillVersions(congress, billType, bill.number)
    const latest = versions.at(-1)
    rows.push({
      congress, billType, billNumber: String(bill.number), offset,
      versions: versions.length,
      latestType: latest?.type ?? null,
      latestChars: latest ? (await downloadVersionText(latest)).length : 0,
    })
  }
  const out = path.join(__dirname, "data", `all-bills-sample-${congress}.json`)
  mkdirSync(path.dirname(out), { recursive: true })
  writeFileSync(out, JSON.stringify({ congress, totalBills: total, sample: rows }, null, 1) + "\n")
}

async function main() {
  const [n, ...congresses] = process.argv.slice(2).map((a) => parseInt(a))
  for (const c of congresses) await sampleCongress(c, n)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
