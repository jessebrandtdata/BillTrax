import { describe, it, expect } from "vitest"
import {
  toCatalogBill,
  versionText,
  govinfoDetailsUrl,
  toBillSections,
  type WarehouseBill,
  type WarehouseSection,
} from "./warehouse-map"
import { inferChamber } from "./congress-api"

function bill(overrides: Partial<WarehouseBill> = {}): WarehouseBill {
  return {
    billId: "119-hjres-7",
    congress: 119,
    billType: "hjres",
    billNumber: "7",
    title: "A joint resolution",
    shortTitle: null,
    sponsorFullName: "Rep. Example",
    introducedDate: "2025-01-03",
    latestActionText: "Referred to the House Committee on the Judiciary.",
    stage: null,
    moneyBillKind: null,
    fiscalYear: null,
    appropriationsSubcommittee: null,
    publicLawNumber: null,
    statutesAtLargeCite: null,
    signedDate: null,
    versions: [],
    ...overrides,
  }
}

function sec(overrides: Partial<WarehouseSection>): WarehouseSection {
  return { matchPath: [], displayPath: [], sectionNumber: "", heading: "", body: "", displayText: "", ...overrides }
}

describe("toCatalogBill", () => {
  it("uppercases the type, defaults a missing stage, and marks the warehouse as classifier", () => {
    const row = toCatalogBill(bill())
    expect(row.billType).toBe("HJRES")
    expect(row.number).toBe("7")
    expect(row.stage).toBe("introduced")
    expect(row.classifiedBy).toBe("spicygov")
    expect(row.chamber).toBe(inferChamber("hjres"))
    expect(row.status).toBe("Referred to the House Committee on the Judiciary.")
  })

  it("keeps the warehouse's stage", () => {
    expect(toCatalogBill(bill({ stage: "calendared" })).stage).toBe("calendared")
  })
})

describe("versionText", () => {
  it("puts number and heading on their own line and separates sections with a blank line", () => {
    const text = versionText([
      sec({ body: "119th CONGRESS" }),
      sec({ sectionNumber: "Sec. 1", heading: "Short title", body: "This Act…", displayText: "This Act…" }),
    ])
    expect(text).toBe("119th CONGRESS\n\nSec. 1. Short title\nThis Act…")
  })

  it("prefers display text over body", () => {
    const text = versionText([sec({ heading: "Amendments", body: "(1)by striking", displayText: "    (1) by striking" })])
    expect(text).toBe("Amendments\n    (1) by striking")
  })
})

describe("toBillSections", () => {
  it("copies paths, heading and body", () => {
    const [s] = toBillSections([sec({ matchPath: ["sec. 1"], displayPath: ["Sec. 1"], heading: "Short title", body: "B" })])
    expect(s).toMatchObject({ matchPath: ["sec. 1"], displayPath: ["Sec. 1"], heading: "Short title", body: "B", tag: "section" })
  })
})

describe("govinfoDetailsUrl", () => {
  it("links the package's details page", () => {
    expect(govinfoDetailsUrl("BILLS-119hr4366rh")).toBe("https://www.govinfo.gov/app/details/BILLS-119hr4366rh")
  })
})
