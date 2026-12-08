import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { mkdtempSync, mkdirSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { DuckDBInstance } from "@duckdb/node-api"
import { resolveSource, readCongress, closeWarehouse, duckdbConfig } from "./warehouse-source"
import type { WarehouseBill } from "./warehouse-map"

let dir: string

// A two-bill warehouse in the bill-family layout:
//   119-hr-1: an introduced version (importable), a public-law version (not imported) and a
//             reported version whose only row is a heading with no body (not imported)
//   119-s-2:  one version with no body (body_version_id NULL), so the bill is not imported
//   119-hr-3: failed on the House floor after being placed on the calendar; one version
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "warehouse-"))
  mkdirSync(join(dir, "bill_sections", "congress=119"), { recursive: true })
  const db = await DuckDBInstance.create(":memory:")
  const c = await db.connect()
  await c.run(`COPY (SELECT * FROM (VALUES
      ('119-hr-1', '119', 'hr', '1', 'An Act', NULL, 'Rep. A', '2025-01-03', 'Placed on the Union Calendar.', 'calendared',
       NULL, NULL, NULL, NULL, NULL, NULL),
      ('119-s-2', '119', 's', '2', 'A bill', NULL, 'Sen. B', '2025-01-04', 'Referred.', 'committee',
       NULL, NULL, NULL, NULL, NULL, NULL),
      ('119-hr-3', '119', 'hr', '3', 'A failed bill', NULL, 'Rep. C', '2025-01-05', 'Failed of passage.', 'failed',
       NULL, NULL, NULL, NULL, NULL, NULL)
    ) t(bill_id, congress, bill_type, bill_number, title, short_title, sponsor_full_name, introduced_date,
        latest_action_text, stage, money_bill_kind, fiscal_year, appropriations_subcommittee, public_law_number,
        statutes_at_large_cite, signed_date))
    TO '${join(dir, "congress_bills.parquet")}' (FORMAT parquet)`)
  await c.run(`COPY (SELECT * FROM (VALUES
      ('119-hr-1', 'introduced-in-house', 'printing:a', 'Introduced in House', '2025-01-03T05:00:00Z', 'full_text', 'BILLS-119hr1ih', 'body:a'),
      ('119-hr-1', 'public-law', 'printing:b', 'Public Law', '2025-06-01T04:00:00Z', 'full_text', NULL, 'body:b'),
      ('119-hr-1', 'reported-in-house', 'printing:d', 'Reported in House', '2025-02-01T05:00:00Z', 'full_text', NULL, 'body:d'),
      ('119-s-2', 'introduced-in-senate', 'printing:c', 'Introduced in Senate', '2025-01-04T05:00:00Z', 'full_text', NULL, NULL),
      ('119-hr-3', 'introduced-in-house', 'printing:e', 'Introduced in House', '2025-01-05T05:00:00Z', 'full_text', NULL, 'body:e')
    ) t(bill_id, version_code, printing_id, label, version_date, kind, package_id, body_version_id))
    TO '${join(dir, "bill_versions.parquet")}' (FORMAT parquet)`)
  await c.run(`COPY (SELECT * FROM (VALUES
      ('119-hr-1', 'printing:a', 0, ['front matter', 'masthead'], []::VARCHAR[], '', '', '119th CONGRESS', ''),
      ('119-hr-1', 'printing:a', 1, ['sec. 1'], ['Sec. 1'], 'Sec. 1', 'Short title', '', ''),
      ('119-hr-1', 'printing:a', 2, ['sec. 1', '(a)'], ['Sec. 1', '(a)'], 'Sec. 1', 'In general', 'This Act may be cited.', 'This Act may be cited.'),
      ('119-hr-1', 'printing:a', 3, ['blank'], []::VARCHAR[], '', '', '', ''),
      ('119-hr-1', 'printing:d', 0, ['sec. 1'], ['Sec. 1'], 'Sec. 1', 'Short title', '', ''),
      ('119-hr-1', 'printing:b', 0, ['sec. 1'], ['Sec. 1'], 'Sec. 1', 'Short title', 'Law text.', 'Law text.'),
      ('119-hr-3', 'printing:e', 0, ['sec. 1'], ['Sec. 1'], 'Sec. 1', 'Short title', 'Failed text.', 'Failed text.')
    ) t(bill_id, printing_id, seq, match_path, display_path, section_number, heading, body, display_text))
    TO '${join(dir, "bill_sections", "congress=119", "part-000000.parquet")}' (FORMAT parquet)`)
  await c.run(`COPY (SELECT * FROM (VALUES
      ('119-hr-1', 0, 'calendared'),
      ('119-hr-3', 0, 'failed'),
      ('119-hr-3', 1, 'introduced'),
      ('119-hr-3', 2, 'calendared'),
      ('119-hr-3', 3, 'committee'),
      ('119-hr-3', 4, 'introduced')
    ) t(bill_id, action_index, stage))
    TO '${join(dir, "bill_actions.parquet")}' (FORMAT parquet)`)
  c.closeSync()
  db.closeSync()
}, 30_000)

afterAll(() => closeWarehouse())

async function collect(gen: AsyncGenerator<WarehouseBill>): Promise<WarehouseBill[]> {
  const out: WarehouseBill[] = []
  for await (const b of gen) out.push(b)
  return out
}

describe("readCongress", () => {
  it("yields only bills with an importable version, without public-law versions, versions with no body or blank rows", async () => {
    const bills = await collect(readCongress(await resolveSource(dir), { congress: 119 }))

    expect(bills.map((b) => b.billId)).toEqual(["119-hr-1", "119-hr-3"])
    const [b] = bills
    expect(b).toMatchObject({ congress: 119, billType: "hr", billNumber: "1", stage: "calendared" })
    expect(b.versions.map((v) => v.versionCode)).toEqual(["introduced-in-house"])
    const v = b.versions[0]
    expect(v).toMatchObject({ label: "Introduced in House", packageId: "BILLS-119hr1ih", kind: "full_text" })
    // The heading-only row stays (it heads the version text); the blank row does not.
    expect(v.sections.map((s) => s.body)).toEqual(["119th CONGRESS", "", "This Act may be cited."])
    expect(v.sections[1]).toMatchObject({ sectionNumber: "Sec. 1", heading: "Short title" })
    expect(v.sections[2]).toMatchObject({ matchPath: ["sec. 1", "(a)"], displayPath: ["Sec. 1", "(a)"], heading: "In general" })
  })

  it("reads the action stages of a failed or vetoed bill, and of no other", async () => {
    const bills = await collect(readCongress(await resolveSource(dir), { congress: 119 }))
    const byId = Object.fromEntries(bills.map((b) => [b.billId, b]))
    expect([...byId["119-hr-3"].actionStages].sort()).toEqual(["calendared", "committee", "failed", "introduced"])
    expect(byId["119-hr-1"].actionStages).toEqual([])
  })

  it("filters by bill type", async () => {
    expect(await collect(readCongress(await resolveSource(dir), { congress: 119, types: ["s"] }))).toEqual([])
  })

  it("stops at the bill limit", async () => {
    expect(await collect(readCongress(await resolveSource(dir), { congress: 119, limit: 0 }))).toEqual([])
  })
})

describe("resolveSource", () => {
  it("names --source <dir> when the remote pointer cannot be read", async () => {
    await expect(resolveSource("http://127.0.0.1:9/publication.v2.json")).rejects.toThrow("--source <dir>")
  })
})

describe("duckdbConfig", () => {
  it("spills to the system temp directory, not the working directory", () => {
    expect(duckdbConfig().temp_directory.startsWith(tmpdir())).toBe(true)
    expect(duckdbConfig().memory_limit).toBe("1GB")
  })
})
