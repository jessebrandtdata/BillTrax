/**
 * Integration tests for importing one warehouse bill.
 * Requires a running MySQL instance (DATABASE_URL pointing at a test database).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { pool, ensureDb, execute, query, queryOne } from "./db"
import { importWarehouseBill } from "./warehouse-import"
import { versionText, type WarehouseBill, type WarehouseSection } from "./warehouse-map"

// Test rows live in a Congress no real bill has (warehouse-db.test.ts uses 997, govinfo-pdf-fetch.test.ts 999),
// and are removed afterwards.
const TEST_CONGRESS = 998

function section(v: string, i: number): WarehouseSection {
  return {
    matchPath: ["sec", String(i)],
    displayPath: ["Sec.", String(i)],
    sectionNumber: `${i}`,
    heading: `Heading ${v}${i}`,
    body: `Body ${v}${i}`,
    displayText: `Display ${v}${i}`,
  }
}

function bill(stage: string): WarehouseBill {
  return {
    billId: `${TEST_CONGRESS}-hr-7`,
    congress: TEST_CONGRESS,
    billType: "hr",
    billNumber: "7",
    title: "Warehouse import test bill",
    shortTitle: null,
    sponsorFullName: "Rep. Test",
    introducedDate: "2025-01-03",
    latestActionText: "Placed on the Union Calendar.",
    stage,
    moneyBillKind: null,
    fiscalYear: null,
    appropriationsSubcommittee: null,
    publicLawNumber: null,
    statutesAtLargeCite: null,
    signedDate: null,
    actionStages: [],
    versions: [
      {
        versionCode: "ih", label: "Introduced in House", versionDate: "2025-01-03",
        kind: "full_text", packageId: `BILLS-${TEST_CONGRESS}hr7ih`,
        sections: [1, 2, 3].map((i) => section("a", i)),
      },
      {
        versionCode: "rh", label: "Reported in House", versionDate: "2025-02-01",
        kind: "full_text", packageId: null,
        sections: [1, 2, 3].map((i) => section("b", i)),
      },
    ],
  }
}

async function counts(billId: string): Promise<{ versions: number; sections: number }> {
  const v = await queryOne<{ n: number }>("SELECT COUNT(*) n FROM bill_versions WHERE bill_id = ?", [billId])
  const s = await queryOne<{ n: number }>(
    "SELECT COUNT(*) n FROM bill_sections s JOIN bill_versions v ON v.id = s.version_id WHERE v.bill_id = ?", [billId]
  )
  return { versions: Number(v?.n), sections: Number(s?.n) }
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

describe("importWarehouseBill", () => {
  it("adds the bill, its versions and their sections on first import", async () => {
    const b = bill("calendared")
    const result = await importWarehouseBill(b)

    expect(result).toMatchObject({ versionsAdded: 2, versionsSkipped: 0, sectionsAdded: 6 })
    const row = await queryOne<{ stage: string; source: string }>(
      "SELECT stage, source FROM bills WHERE id = ?", [result.billId]
    )
    expect(row).toEqual({ stage: "calendared", source: "spicygov" })

    const versions = await query<{ version_code: string; source: string; xml: string | null; text: string; congress_url: string | null }>(
      "SELECT version_code, source, xml, text, congress_url FROM bill_versions WHERE bill_id = ? ORDER BY version_code",
      [result.billId]
    )
    expect(versions.map((v) => v.version_code)).toEqual(["ih", "rh"])
    for (const v of versions) {
      expect(v.source).toBe("govinfo")
      expect(v.xml).toBeNull()
    }
    expect(versions[0].text).toBe(versionText(b.versions[0].sections))
    expect(versions[0].congress_url).toBe(`https://www.govinfo.gov/app/details/BILLS-${TEST_CONGRESS}hr7ih`)
    expect(versions[1].congress_url).toBeNull()
  })

  it("adds nothing when the same bill is imported again", async () => {
    const before = await importWarehouseBill(bill("calendared"))
    const countsBefore = await counts(before.billId)

    const again = await importWarehouseBill(bill("calendared"))

    expect(again).toMatchObject({ versionsAdded: 0, versionsSkipped: 2, sectionsAdded: 0 })
    expect(await counts(again.billId)).toEqual(countsBefore)
    expect(countsBefore).toEqual({ versions: 2, sections: 6 })
  })

  it("updates the bill's stage when the warehouse's stage changed", async () => {
    const result = await importWarehouseBill(bill("passed_chamber"))

    const row = await queryOne<{ stage: string }>("SELECT stage FROM bills WHERE id = ?", [result.billId])
    expect(row?.stage).toBe("passed_chamber")
  })

  it("leaves no version row behind when the version's sections fail to insert", async () => {
    const b = bill("calendared")
    b.billNumber = "8"
    b.billId = `${TEST_CONGRESS}-hr-8`
    // match_path is VARCHAR(1000): an over-long path makes the section insert fail.
    b.versions[1].sections[2] = { ...section("b", 3), matchPath: ["x".repeat(1100)] }

    await expect(importWarehouseBill(b)).rejects.toThrow()

    const row = await queryOne<{ id: string }>(
      "SELECT id FROM bills WHERE congress = ? AND bill_type = 'HR' AND number = '8'", [TEST_CONGRESS]
    )
    expect(await counts(row!.id)).toEqual({ versions: 1, sections: 3 })
  })
})
