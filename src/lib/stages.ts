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

/**
 * Where to draw a stage on the ladder. Outcomes and unknown values draw at rung
 * 0; an outcome also carries its key and label for a badge beside the ladder.
 */
export function ladderPosition(stage: string): {
  index: number
  outcome: { key: OutcomeStage; label: string } | null
} {
  const index = STAGES.findIndex((s) => s.key === stage)
  if (index >= 0) return { index, outcome: null }
  const outcome = OUTCOME_STAGES.find((s) => s.key === stage)
  return { index: 0, outcome: outcome ? { key: outcome.key, label: outcome.label } : null }
}

/** The display label for a ladder stage or outcome; the raw value otherwise. */
export function stageLabel(stage: string): string {
  return (
    STAGES.find((s) => s.key === stage)?.label ??
    OUTCOME_STAGES.find((s) => s.key === stage)?.label ??
    stage
  )
}
