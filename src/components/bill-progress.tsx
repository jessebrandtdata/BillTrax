import { Check, X } from "lucide-react"
import { OUTCOME_STAGES, STAGES, progressFor } from "@/lib/stages"
import { cn } from "@/lib/utils"

export function BillProgress({
  billType,
  stage,
  stageReached,
  size = "md",
  showLabels = true,
}: {
  billType: string
  stage: string
  /** For a failed or vetoed bill, the furthest stage it reached (bills.stage_reached). */
  stageReached?: string | null
  size?: "sm" | "md"
  showLabels?: boolean
}) {
  const { current, caption, outcome } = progressFor(billType, stage, stageReached)
  const total = STAGES.length
  // A failed or vetoed bill fills up to the step its outcome stopped.
  const fillTo = outcome ? outcome.at : current
  const fillPct = total === 1 ? 0 : (fillTo / (total - 1)) * 100
  const isLaw = stage === "law"
  // The stopped step is labelled with the outcome ("Vetoed", "Failed in the House"), not the step's own name.
  const outcomeShort = outcome ? OUTCOME_STAGES.find((o) => o.key === outcome.key)?.short : undefined

  const dot        = size === "sm" ? "h-2.5 w-2.5" : "h-3 w-3"
  const dotDone    = size === "sm" ? "h-3 w-3"     : "h-3.5 w-3.5"
  const dotCurrent = size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"

  // done: reached and passed; current: where the bill stands; stopped: the step a failed vote or veto stopped.
  const stateOf = (i: number): "done" | "current" | "stopped" | "todo" => {
    if (outcome) return i === outcome.at ? "stopped" : i <= current ? "done" : "todo"
    return i < current ? "done" : i === current ? "current" : "todo"
  }

  return (
    <div className="w-full" aria-label={`Progress: ${caption ?? STAGES[current].label}`} title={caption ?? undefined}>
      <div className="relative">
        {/* Track */}
        <div className={cn("absolute left-0 right-0 top-1/2 -translate-y-1/2 rounded-full bg-border", size === "sm" ? "h-1" : "h-1.5")} />
        {/* Fill */}
        <div
          data-testid="progress-fill"
          className={cn(
            "absolute left-0 top-1/2 -translate-y-1/2 rounded-full transition-all",
            isLaw ? "bg-success" : "bg-gold",
            size === "sm" ? "h-1" : "h-1.5",
          )}
          style={{ width: `${fillPct}%` }}
        />
        {/* Markers */}
        <ol className="relative flex items-center justify-between">
          {STAGES.map((s, i) => {
            const state = stateOf(i)
            return (
              <li key={s.key} data-step={s.key} data-state={state} className="relative z-10 flex flex-col items-center">
                <span
                  className={cn(
                    "flex items-center justify-center rounded-full border-2 transition-colors",
                    state === "done" && "border-gold bg-gold text-gold-foreground",
                    state === "current" && !isLaw && "border-gold bg-card text-gold ring-4 ring-gold/20",
                    state === "current" && isLaw && "border-success bg-success text-success-foreground ring-4 ring-success/20",
                    state === "stopped" && "border-destructive bg-destructive text-destructive-foreground",
                    state === "todo" && "border-border bg-card",
                    state === "done" ? dotDone : state === "todo" ? dot : dotCurrent,
                  )}
                >
                  {state === "done" && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
                  {state === "stopped" && <X className="h-2.5 w-2.5" strokeWidth={3} />}
                </span>
              </li>
            )
          })}
        </ol>
      </div>

      {showLabels && (
        <ol className="mt-2 flex items-start justify-between text-[10px] uppercase leading-tight tracking-wider">
          {STAGES.map((s, i) => {
            const state = stateOf(i)
            const label = state === "stopped" && caption ? caption : s.label
            const short = state === "stopped" && outcomeShort ? outcomeShort : s.short
            return (
              <li
                key={s.key}
                data-label={s.key}
                className={cn(
                  "flex-1 px-0.5 text-center",
                  state === "stopped" ? "font-semibold text-destructive"
                    : state === "current" ? "font-semibold text-foreground"
                    : state === "done" ? "text-muted-foreground"
                    : "text-muted-foreground opacity-60",
                )}
              >
                <span className="hidden lg:inline">{label}</span>
                <span className="hidden sm:inline lg:hidden">{short}</span>
                <span className="sm:hidden">{i + 1}</span>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
