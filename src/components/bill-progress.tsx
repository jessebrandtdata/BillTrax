import { Check, X } from "lucide-react"
import { progressFor } from "@/lib/stages"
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
  const { milestones, current, caption, outcome } = progressFor(billType, stage, stageReached)
  const total = milestones.length
  const fillPct = total === 1 ? 0 : (current / (total - 1)) * 100
  const isLaw = !outcome && milestones[current]?.key === "law"

  const dot        = size === "sm" ? "h-2.5 w-2.5" : "h-3 w-3"
  const dotDone    = size === "sm" ? "h-3 w-3"     : "h-3.5 w-3.5"
  const dotCurrent = size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"

  // done: reached and passed; current: where the bill stands; stopped: the step a failed vote or veto stopped.
  const stateOf = (i: number): "done" | "current" | "stopped" | "todo" => {
    if (outcome) return i === outcome.at ? "stopped" : i <= current ? "done" : "todo"
    return i < current ? "done" : i === current ? "current" : "todo"
  }

  return (
    <div className="w-full" aria-label={`Progress: ${caption ?? milestones[current].label}`} title={caption ?? undefined}>
      {showLabels && caption && (
        <span
          className={cn(
            "mb-1.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider",
            // No /opacity modifiers: the theme's colours are plain var()s, which Tailwind 3 cannot fade.
            outcome ? "border border-destructive text-destructive" : isLaw ? "border border-success text-success" : "bg-secondary text-foreground",
          )}
        >
          {caption}
        </span>
      )}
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
          {milestones.map((m, i) => {
            const state = stateOf(i)
            return (
              <li key={m.key} data-milestone={m.key} data-state={state} className="relative z-10 flex flex-col items-center">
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
        <ol className="mt-2 flex items-start justify-between text-[10px] uppercase tracking-wider">
          {milestones.map((m, i) => {
            const state = stateOf(i)
            return (
              <li
                key={m.key}
                className={cn(
                  "flex-1 text-center",
                  state === "stopped" ? "font-semibold text-destructive"
                    : state === "current" ? "font-semibold text-foreground"
                    : state === "done" ? "text-muted-foreground"
                    : "text-muted-foreground opacity-60",
                )}
              >
                <span className="hidden sm:inline">{m.label}</span>
                <span className="sm:hidden">{i + 1}</span>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
