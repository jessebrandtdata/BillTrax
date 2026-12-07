/**
 * Turns rows from the spicygov warehouse (data.spicygov.ai, bill-family tables)
 * into BillTrax catalog rows. Pure functions: reading is warehouse-source.ts,
 * writing is warehouse-import.ts.
 */
import type { ingestCatalogBill } from "./bills"
import type { BillSection } from "./section-parser"
import { inferChamber } from "./congress-api"

/** Value of bills.classified_by for bills the warehouse import wrote. */
export const WAREHOUSE_CLASSIFIER = "spicygov"

/** One bill_sections row with a body, in warehouse order. */
export interface WarehouseSection {
  matchPath: string[]
  displayPath: string[]
  sectionNumber: string
  heading: string
  body: string
  displayText: string
}

/** One bill_versions row with its sections. */
export interface WarehouseVersion {
  versionCode: string
  label: string
  versionDate: string | null
  kind: string | null
  packageId: string | null
  sections: WarehouseSection[]
}

/** One congress_bills row with its importable versions. */
export interface WarehouseBill {
  billId: string
  congress: number
  billType: string
  billNumber: string
  title: string
  shortTitle: string | null
  sponsorFullName: string | null
  introducedDate: string | null
  latestActionText: string | null
  stage: string | null
  moneyBillKind: string | null
  fiscalYear: string | null
  appropriationsSubcommittee: string | null
  publicLawNumber: string | null
  statutesAtLargeCite: string | null
  signedDate: string | null
  versions: WarehouseVersion[]
}

export function toCatalogBill(b: WarehouseBill): Parameters<typeof ingestCatalogBill>[0] {
  return {
    congress: b.congress,
    billType: b.billType.toUpperCase(),
    number: b.billNumber,
    title: b.title,
    shortTitle: b.shortTitle,
    chamber: inferChamber(b.billType),
    sponsor: b.sponsorFullName,
    introduced: b.introducedDate,
    status: b.latestActionText ?? "",
    stage: b.stage ?? "introduced",
    moneyBillKind: b.moneyBillKind,
    fiscalYear: b.fiscalYear,
    appropriationsSubcommittee: b.appropriationsSubcommittee,
    classifiedBy: WAREHOUSE_CLASSIFIER,
    publicLawNumber: b.publicLawNumber,
    signedDate: b.signedDate,
    statutesAtLargeCite: b.statutesAtLargeCite,
  }
}

/**
 * A version's full text from its sections: each section's number and heading on
 * a line of their own (when it has either), then its display text (body when
 * there is none), with a blank line between sections.
 */
export function versionText(sections: WarehouseSection[]): string {
  return sections
    .map((s) => {
      const header = [s.sectionNumber, s.heading].filter(Boolean).join(". ")
      const text = s.displayText || s.body
      return header ? `${header}\n${text}` : text
    })
    .join("\n\n")
}

export function toBillSections(sections: WarehouseSection[]): BillSection[] {
  return sections.map((s) => ({
    matchPath: s.matchPath,
    displayPath: s.displayPath,
    tag: "section",
    elementId: "",
    heading: s.heading,
    body: s.body,
    sectionNumber: s.sectionNumber,
    divisionLabel: "",
  }))
}

export function govinfoDetailsUrl(packageId: string): string {
  return `https://www.govinfo.gov/app/details/${packageId}`
}
