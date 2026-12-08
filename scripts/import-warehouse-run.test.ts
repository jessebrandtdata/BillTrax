import { describe, it, expect, vi } from "vitest"
import { importBills } from "./import-warehouse"
import type { WarehouseBill } from "@/lib/warehouse-map"

function bill(billId: string, sections: number): WarehouseBill {
  return {
    billId, congress: 119, billType: "hr", billNumber: billId.split("-")[2], title: "t", shortTitle: null,
    sponsorFullName: null, introducedDate: null, latestActionText: null, stage: null, moneyBillKind: null,
    fiscalYear: null, appropriationsSubcommittee: null, publicLawNumber: null, statutesAtLargeCite: null,
    signedDate: null,
    actionStages: [],
    versions: [{
      versionCode: "ih", label: "Introduced", versionDate: null, kind: null, packageId: null,
      sections: Array.from({ length: sections }, () => ({
        matchPath: [], displayPath: [], sectionNumber: "", heading: "", body: "b", displayText: "",
      })),
    }],
  }
}

async function* stream(...bills: WarehouseBill[]) {
  yield* bills
}

describe("importBills", () => {
  it("keeps going past a bill that fails and counts it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const importOne = vi.fn(async (b: WarehouseBill) => {
      if (b.billId === "119-hr-2") throw new Error("Data too long for column 'status'")
      return { billId: b.billId, versionsAdded: 1, versionsSkipped: 0, sectionsAdded: 2 }
    })

    const t = await importBills(stream(bill("119-hr-1", 2), bill("119-hr-2", 2), bill("119-hr-3", 2)), false, importOne)

    expect(importOne).toHaveBeenCalledTimes(3)
    expect(t).toEqual({ bills: 3, added: 2, skipped: 0, sections: 4, failed: ["119-hr-2"] })
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("119-hr-2"))
  })

  it("counts without importing on a dry run, leaving out heading-only rows", async () => {
    const importOne = vi.fn()
    const b = bill("119-hr-1", 4)
    b.versions[0].sections[0].body = ""
    const t = await importBills(stream(b), true, importOne)
    expect(importOne).not.toHaveBeenCalled()
    expect(t).toEqual({ bills: 1, added: 1, skipped: 0, sections: 3, failed: [] })
  })
})
