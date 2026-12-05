#!/usr/bin/env tsx
/**
 * The bills BillTrax's money-bill discovery would ingest for a Congress, with
 * each bill's text versions and the length of its latest version's text.
 *
 * Same steps as scripts/discover-money-bills.ts (committee referrals, manual
 * overrides, classifyMoneyBill), without ingesting anything, plus the version
 * list and text download that ingest would do. Writes data/money-bills-<congress>.json.
 *
 * Usage: CONGRESS_API_KEY=... npx tsx docs/research/ai-cost/list-money-bills.ts 118 119
 */

import { writeFileSync, mkdirSync } from "node:fs"
import path from "node:path"
import {
  fetchCommitteeBills,
  fetchBillMetadata,
  fetchBillVersions,
  downloadVersionText,
} from "@/lib/congress-api"
import { classifyMoneyBill, MANUAL_OVERRIDES } from "@/lib/money-bills"

const COMMITTEES = [
  { chamber: "house", code: "hsap00", source: "appropriations" },
  { chamber: "senate", code: "ssap00", source: "appropriations" },
  { chamber: "house", code: "hsbu00", source: "budget" },
  { chamber: "senate", code: "ssbu00", source: "budget" },
  { chamber: "house", code: "hsas00", source: "armed_services" },
  { chamber: "senate", code: "ssas00", source: "armed_services" },
] as const

async function listCongress(congress: number) {
  const sources = new Map<string, Set<string>>()
  for (const c of COMMITTEES) {
    const refs = await fetchCommitteeBills(c.chamber, c.code, congress)
    for (const r of refs) {
      const key = `${r.billType}-${r.billNumber}`
      if (!sources.has(key)) sources.set(key, new Set())
      sources.get(key)!.add(c.source)
    }
  }
  for (const key of Object.keys(MANUAL_OVERRIDES)) {
    const [c, t, n] = key.split("-")
    if (parseInt(c) === congress && !sources.has(`${t}-${n}`)) sources.set(`${t}-${n}`, new Set())
  }
  console.log(`congress ${congress}: ${sources.size} bills referred to the six committees or overridden`)

  const rows = []
  for (const [key, src] of sources) {
    const [billType, billNumber] = key.split("-")
    try {
      const metadata = await fetchBillMetadata(congress, billType, billNumber)
      const c = classifyMoneyBill({
        metadata,
        fromAppropriationsCommittee: src.has("appropriations"),
        fromBudgetCommittee: src.has("budget"),
        fromArmedServicesCommittee: src.has("armed_services"),
      })
      const row: Record<string, unknown> = {
        congress, billType, billNumber, kind: c.kind, title: metadata.title, sources: [...src],
      }
      if (c.kind) {
        const versions = await fetchBillVersions(congress, billType, billNumber)
        const latest = versions.at(-1)
        row.versions = versions.length
        row.latestType = latest?.type ?? null
        row.latestChars = latest ? (await downloadVersionText(latest)).length : 0
      }
      rows.push(row)
    } catch (err) {
      console.warn(`  ${key}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const money = rows.filter((r) => r.kind)
  console.log(`congress ${congress}: ${money.length} money bills of ${rows.length} classified`)

  const out = path.join(__dirname, "data", `money-bills-${congress}.json`)
  mkdirSync(path.dirname(out), { recursive: true })
  writeFileSync(out, JSON.stringify(rows, null, 1) + "\n")
}

async function main() {
  for (const arg of process.argv.slice(2)) await listCongress(parseInt(arg))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
