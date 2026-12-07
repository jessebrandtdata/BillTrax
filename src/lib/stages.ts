/**
 * A bill's legislative stage. The ladder and its keys match the spicygov
 * warehouse's `congress_bills.stage` (spicy-docs `interpretation/bill_stage.py`,
 * itself a port of this file): ten rungs in order, plus two outcomes that sit
 * beside the ladder rather than on it, since a failed vote may later pass and a
 * veto may be overridden.
 */
export type BillStage =
  | "introduced"
  | "committee"
  | "calendared"
  | "passed_chamber"
  | "other_chamber"
  | "passed_both"
  | "conference"
  | "cleared"
  | "presented"
  | "law"

export type OutcomeStage = "failed" | "vetoed"

/** Any stage value a bill row can carry. */
export type StageValue = BillStage | OutcomeStage

export const STAGES: { key: BillStage; label: string; short: string }[] = [
  { key: "introduced",     label: "Introduced",            short: "Intro" },
  { key: "committee",      label: "In committee",          short: "Cmte"  },
  { key: "calendared",     label: "On calendar",           short: "Cal"   },
  { key: "passed_chamber", label: "Passed chamber",        short: "Pass"  },
  { key: "other_chamber",  label: "Other chamber",         short: "Other" },
  { key: "passed_both",    label: "Passed both chambers",  short: "Both"  },
  { key: "conference",     label: "Conference",            short: "Conf"  },
  { key: "cleared",        label: "Cleared Congress",      short: "Clrd"  },
  { key: "presented",      label: "Presented to President",short: "Pres"  },
  { key: "law",            label: "Signed into law",       short: "Law"   },
]

export const OUTCOME_STAGES: { key: OutcomeStage; label: string; short: string }[] = [
  { key: "failed", label: "Passage failed", short: "Failed" },
  { key: "vetoed", label: "Vetoed",         short: "Veto"   },
]

export function stageIndex(stage: BillStage): number {
  return STAGES.findIndex((s) => s.key === stage)
}

export function stageProgress(stage: BillStage): number {
  return stageIndex(stage) / (STAGES.length - 1)
}

type ChamberName = "House" | "Senate"

/** The bill's own chamber and the other one, from its type (HR, sjres...). */
function chambers(billType: string): { origin: ChamberName; other: ChamberName } {
  return billType.toLowerCase().startsWith("s")
    ? { origin: "Senate", other: "House" }
    : { origin: "House", other: "Senate" }
}

/** Simple resolutions end in their own chamber; concurrent ones in Congress; the rest at the President. */
function track(billType: string): "simple" | "concurrent" | "full" {
  const t = billType.toLowerCase()
  if (t === "hres" || t === "sres") return "simple"
  if (t === "hconres" || t === "sconres") return "concurrent"
  return "full"
}

const RANK = new Map(STAGES.map((s, i) => [s.key as string, i]))

/** The ladder rungs a bill of this type can reach, in order. */
export function ladderFor(billType: string): BillStage[] {
  const keys = STAGES.map((s) => s.key)
  switch (track(billType)) {
    case "simple":
      return keys.slice(0, RANK.get("passed_chamber")! + 1)
    case "concurrent":
      return keys.slice(0, RANK.get("cleared")! + 1)
    default:
      return keys
  }
}

/** A rung's label for this bill, naming its chambers where the rung is about one. */
export function rungLabel(stage: BillStage, billType: string): string {
  const { origin, other } = chambers(billType)
  if (stage === "passed_chamber") return `Passed ${origin}`
  if (stage === "other_chamber") return `In the ${other}`
  return STAGES.find((s) => s.key === stage)!.label
}

export interface Milestone {
  key: "introduced" | "committee" | "passed_origin" | "passed_other" | "president" | "law"
  label: string
}

/** The milestones a progress bar shows for a bill of this type. */
export function milestonesFor(billType: string): Milestone[] {
  const { origin, other } = chambers(billType)
  const all: Milestone[] = [
    { key: "introduced", label: "Introduced" },
    { key: "committee", label: "Committee" },
    { key: "passed_origin", label: `Passed ${origin}` },
    { key: "passed_other", label: `Passed ${other}` },
    { key: "president", label: "To President" },
    { key: "law", label: "Became Law" },
  ]
  const kind = track(billType)
  return all.slice(0, kind === "simple" ? 3 : kind === "concurrent" ? 4 : 6)
}

/** Which milestone each rung belongs to (index into the full six). */
const MILESTONE_OF: Record<BillStage, number> = {
  introduced: 0,
  committee: 1,
  calendared: 1,
  passed_chamber: 2,
  other_chamber: 2,
  passed_both: 3,
  conference: 3,
  cleared: 3,
  presented: 4,
  law: 5,
}

/** Where a bill stands on its ladder, in words. */
function stageCaption(stage: BillStage, billType: string): string {
  const { origin, other } = chambers(billType)
  switch (stage) {
    case "introduced": return "Introduced"
    case "committee": return "In committee"
    case "calendared": return `On the ${origin} calendar`
    case "passed_chamber": return `Passed the ${origin}`
    case "other_chamber": return `In the ${other}`
    case "passed_both": return "Passed both chambers, in different texts"
    case "conference": return "In conference"
    case "cleared": return "Cleared Congress"
    case "presented": return "Presented to the President"
    case "law": return "Signed into law"
  }
}

function isRung(stage: string | null | undefined): stage is BillStage {
  return stage != null && RANK.has(stage)
}

/** The highest ladder rung among some stage values (a bill's actions); null when none is a rung. */
export function furthestStage(stages: string[]): BillStage | null {
  let best: BillStage | null = null
  for (const s of stages) if (isRung(s) && (best === null || RANK.get(s)! > RANK.get(best)!)) best = s
  return best
}

export interface Outcome {
  key: OutcomeStage
  label: string
  /** The furthest rung the bill reached before the outcome. */
  reached: BillStage
  /** The rung the outcome stopped: a chamber's passage, or law for a veto. */
  stoppedAt: BillStage
}

/**
 * A failed or vetoed bill's outcome, placed on its ladder. `reached` is the
 * furthest rung its actions show (bills.stage_reached); a failed bill that had
 * not passed its own chamber failed there, one that had failed in the other.
 */
export function outcomeOf(billType: string, stage: string, reached?: string | null): Outcome | null {
  if (stage === "vetoed") {
    return { key: "vetoed", label: "Vetoed", reached: isRung(reached) ? reached : "presented", stoppedAt: "law" }
  }
  if (stage !== "failed") return null
  const r: BillStage = isRung(reached) ? reached : "introduced"
  const inOrigin = RANK.get(r)! < RANK.get("passed_chamber")!
  const { origin, other } = chambers(billType)
  return {
    key: "failed",
    label: `Failed in the ${inOrigin ? origin : other}`,
    reached: r,
    stoppedAt: inOrigin ? "passed_chamber" : "passed_both",
  }
}

export interface Progress {
  milestones: Milestone[]
  /** Index of the last milestone reached. */
  current: number
  /** Where the bill stands, in words; null for a stage this file does not know. */
  caption: string | null
  /** For a failed or vetoed bill: the outcome and the milestone it stopped at. */
  outcome: { key: OutcomeStage; at: number } | null
}

/** How to draw a bill on its milestone bar. */
export function progressFor(billType: string, stage: string, reached?: string | null): Progress {
  const milestones = milestonesFor(billType)
  const clamp = (i: number) => Math.min(i, milestones.length - 1)
  const outcome = outcomeOf(billType, stage, reached)
  if (outcome) {
    const at = clamp(MILESTONE_OF[outcome.stoppedAt])
    const current = Math.min(MILESTONE_OF[outcome.reached], at - 1)
    return { milestones, current, caption: outcome.label, outcome: { key: outcome.key, at } }
  }
  if (!isRung(stage)) return { milestones, current: 0, caption: null, outcome: null }
  return { milestones, current: clamp(MILESTONE_OF[stage]), caption: stageCaption(stage, billType), outcome: null }
}
