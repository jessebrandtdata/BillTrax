export type { BillStage } from "@/lib/stages"

export type Chamber = "house" | "senate"
export type BillType = "HR" | "S" | "HJRES" | "SJRES" | "HCONRES" | "SCONRES"

export type TopicTag = {
  id: string
  name: string
  matches: number
}

export type { VersionKind } from "@/lib/version-kind"

export type BillVersion = {
  id: string
  label: string
  date: string
  text: string
  versionCode?: string | null
  kind?: import("@/lib/version-kind").VersionKind | null
  isBase?: boolean
  isNew?: boolean
  source?: "congress" | "upload" | "govinfo" | "govinfo-pdf"
  congressUrl?: string | null
  uploadedByUserId?: string | null
  alignedToCongressBillId?: string | null
  /** For govinfo-pdf rows: the XML version this PDF was rendered from. */
  equivalentXmlVersionId?: string | null
}

export type Amendment = {
  id: string
  number: string
  sponsor: string
  party: "D" | "R" | "I"
  date: string
  status: "Proposed" | "Adopted" | "Rejected"
  text: string
  congressId?: string
}

export type Bill = {
  id: string
  number: string
  title: string
  shortTitle: string
  congress: number
  chamber: Chamber
  billType: BillType
  sponsor: string
  introduced: string
  status: string
  stage: import("@/lib/stages").StageValue
  /** For a failed or vetoed bill, the furthest stage it reached before that outcome. */
  stageReached?: string
  summary: string
  relatedBillId?: string
  previousYearBillId?: string
  /** Phase O — Public Law metadata. Present only when the bill was signed into law. */
  publicLawNumber?: string
  /** e.g. "137 Stat. 136" */
  statutesAtLargeCite?: string
  /** ISO date string — the day the President signed */
  signedDate?: string
  versions: BillVersion[]
  topics: TopicTag[]
  amendments: Amendment[]
}

export type Note = {
  id: string
  billId?: string
  title: string
  excerpt: string
  date: string
}

export type CommitteeReport = {
  id: string
  billId: string
  chamber: "house" | "senate" | "conference"
  label: string
  date: string | null
  source: "upload" | "api"
  sections: ReportSection[]
}

export type ReportSection = {
  id: string
  reportId: string
  seq: number
  agencyLabel: string
  body: string
}

export type SectionClassification = {
  sectionId: string
  label: "funding_opportunity" | "directive" | "deadline" | "restriction" | "other"
  confidence: number
}

export type InterestArea = {
  id: string
  name: string
  keywords: string[]
}

export type PressRelease = {
  id: string
  billId?: string
  sourceUrl: string
  sourceName: string
  title: string
  excerpt: string
  publishedAt: string
}
