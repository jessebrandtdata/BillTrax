/**
 * Integration tests for the helpers the warehouse import writes through.
 * Requires a running MySQL instance (DATABASE_URL pointing at a test database).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { pool, ensureDb, execute, query, queryOne } from "./db"
import {
  ingestCatalogBill,
  addVersionToCatalogBill,
  listReextractableVersionIds,
  listBillsForStageRefresh,
} from "./bills"
import { insertSectionsBatch, type BillSection } from "./section-parser"

// Test rows live in a Congress no real bill has, and are removed afterwards.
const TEST_CONGRESS = 997

async function newBill(number: string): Promise<string> {
  return ingestCatalogBill({ congress: TEST_CONGRESS, billType: "HR", number, title: `Test bill ${number}` })
}

function section(i: number): BillSection {
  return {
    matchPath: ["a", "b"],
    displayPath: ["A", "B"],
    tag: "section",
    elementId: "",
    heading: `Heading ${i}`,
    body: `Body ${i}`,
    sectionNumber: "",
    divisionLabel: "",
  }
}

beforeAll(async () => {
  await ensureDb()
}, 30_000)

afterAll(async () => {
  await execute(
    "DELETE s FROM bill_sections s JOIN bill_versions v ON v.id = s.version_id JOIN bills b ON b.id = v.bill_id WHERE b.congress = ?",
    [TEST_CONGRESS]
  )
  await execute("DELETE v FROM bill_versions v JOIN bills b ON b.id = v.bill_id WHERE b.congress = ?", [TEST_CONGRESS])
  await execute("DELETE FROM bills WHERE congress = ?", [TEST_CONGRESS])
  await pool.end()
})

describe("ingestCatalogBill statutesAtLargeCite", () => {
  it("stores the cite and keeps it when a later call passes null", async () => {
    const first = await ingestCatalogBill({
      congress: TEST_CONGRESS, billType: "HR", number: "1", title: "Cite test", statutesAtLargeCite: "138 Stat. 25",
    })
    await ingestCatalogBill({
      congress: TEST_CONGRESS, billType: "HR", number: "1", title: "Cite test", statutesAtLargeCite: null,
    })
    const row = await queryOne<{ statutes_at_large_cite: string | null }>(
      "SELECT statutes_at_large_cite FROM bills WHERE id = ?", [first]
    )
    expect(row?.statutes_at_large_cite).toBe("138 Stat. 25")
  })
})

describe("addVersionToCatalogBill kind", () => {
  it("stores the given kind instead of classifying the text", async () => {
    const billId = await newBill("2")
    const versionId = await addVersionToCatalogBill({
      billId, versionCode: "engrossed-in-house", label: "Engrossed in House",
      text: "x".repeat(50_000), kind: "procedural_amendments",
    })
    const row = await queryOne<{ kind: string }>("SELECT kind FROM bill_versions WHERE id = ?", [versionId])
    expect(row?.kind).toBe("procedural_amendments")
  })
})

describe("insertSectionsBatch", () => {
  it("inserts every section in order with seq and joined paths", async () => {
    const billId = await newBill("3")
    const versionId = await addVersionToCatalogBill({ billId, versionCode: "introduced-in-house", label: "Introduced", text: "t" })
    const sections = Array.from({ length: 1201 }, (_, i) => section(i))

    const inserted = await insertSectionsBatch(versionId, sections)

    expect(inserted).toBe(1201)
    const rows = await query<{ seq: number; match_path: string; display_path: string; body: string }>(
      "SELECT seq, match_path, display_path, body FROM bill_sections WHERE version_id = ? ORDER BY seq", [versionId]
    )
    expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: 1201 }, (_, i) => i))
    expect(rows[0].match_path).toBe("a > b")
    expect(rows[0].display_path).toBe("A > B")
    expect(rows[1200].body).toBe("Body 1200")
  })
})

describe("listReextractableVersionIds", () => {
  it("leaves out govinfo versions that have no XML", async () => {
    const billId = await newBill("4")
    const imported = await addVersionToCatalogBill({
      billId, versionCode: "ih", label: "Introduced", text: "t", xml: null, source: "govinfo",
    })
    const fromCongress = await addVersionToCatalogBill({
      billId, versionCode: "rh", label: "Reported", text: "t", xml: "<bill/>", source: "congress",
    })

    const ids = await listReextractableVersionIds()

    expect(ids).toContain(fromCongress)
    expect(ids).not.toContain(imported)
  })
})

describe("listBillsForStageRefresh", () => {
  it("leaves out bills the warehouse import classified", async () => {
    const plain = await newBill("5")
    const imported = await ingestCatalogBill({
      congress: TEST_CONGRESS, billType: "HR", number: "6", title: "Imported", classifiedBy: "spicygov",
    })

    const ids = (await listBillsForStageRefresh(TEST_CONGRESS)).map((b) => b.id)
    const all = (await listBillsForStageRefresh()).map((b) => b.id)

    expect(ids).toContain(plain)
    expect(ids).not.toContain(imported)
    expect(all).toContain(plain)
    expect(all).not.toContain(imported)
  })
})

describe("ingestCatalogBill on a warehouse bill", () => {
  it("keeps the warehouse's stage and marker when another source upserts it", async () => {
    const id = await ingestCatalogBill({
      congress: TEST_CONGRESS, billType: "HR", number: "7", title: "W", stage: "calendared", classifiedBy: "spicygov",
    })
    await ingestCatalogBill({
      congress: TEST_CONGRESS, billType: "HR", number: "7", title: "W2", stage: "other_chamber",
      status: "Referred to the Committee", classifiedBy: "auto",
    })

    const row = await queryOne<{ stage: string; classified_by: string; title: string; status: string }>(
      "SELECT stage, classified_by, title, status FROM bills WHERE id = ?", [id]
    )
    expect(row).toEqual({ stage: "calendared", classified_by: "spicygov", title: "W2", status: "Referred to the Committee" })
  })

  it("still takes a new stage from a later warehouse import, and from any source on other bills", async () => {
    const w = await ingestCatalogBill({
      congress: TEST_CONGRESS, billType: "HR", number: "8", title: "W", stage: "calendared", classifiedBy: "spicygov",
    })
    await ingestCatalogBill({
      congress: TEST_CONGRESS, billType: "HR", number: "8", title: "W", stage: "passed_chamber", classifiedBy: "spicygov",
    })
    const plain = await ingestCatalogBill({ congress: TEST_CONGRESS, billType: "HR", number: "9", title: "P", stage: "introduced" })
    await ingestCatalogBill({ congress: TEST_CONGRESS, billType: "HR", number: "9", title: "P", stage: "committee" })

    expect((await queryOne<{ stage: string }>("SELECT stage FROM bills WHERE id = ?", [w]))?.stage).toBe("passed_chamber")
    expect((await queryOne<{ stage: string }>("SELECT stage FROM bills WHERE id = ?", [plain]))?.stage).toBe("committee")
  })
})
