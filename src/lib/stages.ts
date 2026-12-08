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
  { key: "committee",      label: "Committee",             short: "Cmte"  },
  { key: "calendared",     label: "On calendar",           short: "Cal"   },
  { key: "passed_chamber", label: "Passed chamber",        short: "Pass"  },
  { key: "other_chamber",  label: "In other chamber",      short: "2nd ch." },
  { key: "passed_both",    label: "Passed both chambers",  short: "Both"  },
  { key: "conference",     label: "Conference",            short: "Conf"  },
  { key: "cleared",        label: "Cleared Congress",      short: "Clrd"  },
  { key: "presented",      label: "Presented to President",short: "Pres"  },
  { key: "law",            label: "Signed into law",       short: "Law"   },
]

export const OUTCOME_STAGES: { key: OutcomeStage; label: string; short: string }[] = [
  { key: "failed", label: "Passage failed", short: "Failed" },
  { key: "vetoed", label: "Vetoed",         short: "Vetoed" },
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

const RANK = new Map(STAGES.map((s, i) => [s.key as string, i]))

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
 * A failed or vetoed bill's outcome, placed on the ladder. `reached` is the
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
  /** Index in STAGES of the furthest step reached. */
  current: number
  /** The stage in words; null for a value this file does not know. */
  caption: string | null
  /** For a failed or vetoed bill: the outcome and the step (index in STAGES) it stopped. */
  outcome: { key: OutcomeStage; at: number } | null
}

/** Where a bill stands on the ladder. */
export function progressFor(billType: string, stage: string, reached?: string | null): Progress {
  const outcome = outcomeOf(billType, stage, reached)
  if (outcome) {
    return {
      current: RANK.get(outcome.reached)!,
      caption: outcome.label,
      outcome: { key: outcome.key, at: RANK.get(outcome.stoppedAt)! },
    }
  }
  if (!isRung(stage)) return { current: 0, caption: null, outcome: null }
  return { current: RANK.get(stage)!, caption: STAGES[RANK.get(stage)!].label, outcome: null }
}
