import { describe, it, expect } from "vitest"
import {
  isWarehouseBill,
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
    actionStages: [],
    versions: [],
    ...overrides,
  }
}

function sec(overrides: Partial<WarehouseSection>): WarehouseSection {
  return { matchPath: [], displayPath: [], sectionNumber: "", heading: "", body: "", displayText: "", ...overrides }
}

describe("toCatalogBill", () => {
  it("uppercases the type, defaults a missing stage, and marks the warehouse as the source", () => {
    const row = toCatalogBill(bill())
    expect(row.billType).toBe("HJRES")
    expect(row.number).toBe("7")
    expect(row.stage).toBe("introduced")
    expect(row.source).toBe("spicygov")
    expect(row.chamber).toBe(inferChamber("hjres"))
    expect(row.status).toBe("Referred to the House Committee on the Judiciary.")
  })

  it("keeps the warehouse's stage", () => {
    expect(toCatalogBill(bill({ stage: "calendared" })).stage).toBe("calendared")
  })

  it("credits the warehouse with the money-bill kind only when it states one", () => {
    expect(toCatalogBill(bill()).classifiedBy).toBeNull()
    expect(toCatalogBill(bill({ moneyBillKind: "omnibus" })).classifiedBy).toBe("spicygov")
  })

  it("stores how far a failed or vetoed bill got, from its actions", () => {
    const actionStages = ["introduced", "committee", "calendared", "failed"]
    expect(toCatalogBill(bill({ stage: "failed", actionStages })).stageReached).toBe("calendared")
    expect(toCatalogBill(bill({ stage: "vetoed", actionStages: ["presented", "vetoed"] })).stageReached).toBe("presented")
    expect(toCatalogBill(bill({ stage: "calendared", actionStages })).stageReached).toBeNull()
  })

  it("cuts title, short title, latest action and sponsor to the bills table's column widths", () => {
    const row = toCatalogBill(bill({
      title: "t".repeat(4000),
      shortTitle: "s".repeat(1200),
      latestActionText: "a".repeat(4873),
      sponsorFullName: "p".repeat(300),
    }))
    expect(row.title).toHaveLength(1000)
    expect(row.shortTitle).toHaveLength(1000)
    expect(row.status).toHaveLength(500)
    expect(row.sponsor).toHaveLength(255)
  })

  it("never cuts a character in half", () => {
    const row = toCatalogBill(bill({ latestActionText: "a".repeat(499) + "😀😀" }))
    expect(Array.from(row.status!)).toHaveLength(500)
    expect(row.status!.endsWith("😀")).toBe(true)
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

describe("isWarehouseBill", () => {
  it("is true only for the warehouse import's marker", () => {
    expect(isWarehouseBill("spicygov")).toBe(true)
    expect(isWarehouseBill("auto")).toBe(false)
    expect(isWarehouseBill(null)).toBe(false)
    expect(isWarehouseBill(undefined)).toBe(false)
  })
})

describe("heading-only rows", () => {
  const rows = [
    sec({ sectionNumber: "Sec. 202", heading: "Application assistance", body: "", displayText: "" }),
    sec({ sectionNumber: "(a)", heading: "In general", body: "The Director shall…", displayText: "The Director shall…" }),
  ]

  it("head the version text without an empty line of their own", () => {
    expect(versionText(rows)).toBe("Sec. 202. Application assistance\n\n(a). In general\nThe Director shall…")
  })

  it("are not stored as sections", () => {
    expect(toBillSections(rows).map((s) => s.heading)).toEqual(["In general"])
  })
})
