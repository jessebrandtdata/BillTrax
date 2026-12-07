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

/** True for a bill the warehouse import wrote: its stage comes from the warehouse, not from a guess at its latest action. */
export function isWarehouseBill(classifiedBy: string | null | undefined): boolean {
  return classifiedBy === WAREHOUSE_CLASSIFIER
}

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

/** Widths of the bills columns a warehouse value can overflow (MySQL runs strict, so an over-long value is an error). */
const TITLE_MAX = 1000
const STATUS_MAX = 500
const SPONSOR_MAX = 255

/** Cuts a string to at most `max` characters, never splitting a surrogate pair. */
function clip<T extends string | null>(s: T, max: number): T {
  if (s === null || s.length <= max) return s
  return Array.from(s).slice(0, max).join("") as T
}

export function toCatalogBill(b: WarehouseBill): Parameters<typeof ingestCatalogBill>[0] {
  return {
    congress: b.congress,
    billType: b.billType.toUpperCase(),
    number: b.billNumber,
    title: clip(b.title, TITLE_MAX),
    shortTitle: clip(b.shortTitle, TITLE_MAX),
    chamber: inferChamber(b.billType),
    sponsor: clip(b.sponsorFullName, SPONSOR_MAX),
    introduced: b.introducedDate,
    status: clip(b.latestActionText ?? "", STATUS_MAX),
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
 * A version's full text from its rows: each row's number and heading on a line
 * of their own (when it has either), then its display text (body when there is
 * none), with a blank line between rows. A heading-only row (a section whose
 * text sits in its subsections) contributes just its heading line.
 */
export function versionText(sections: WarehouseSection[]): string {
  return sections
    .map((s) => {
      const header = [s.sectionNumber, s.heading].filter(Boolean).join(". ")
      const text = s.displayText || s.body
      return header && text ? `${header}\n${text}` : header || text
    })
    .filter(Boolean)
    .join("\n\n")
}

/** The rows BillTrax stores in bill_sections: those with a body (heading-only rows only head the text). */
export function toBillSections(sections: WarehouseSection[]): BillSection[] {
  return sections.filter((s) => s.body !== "").map((s) => ({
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
