import Link from "next/link"
import { BillProgress } from "@/components/bill-progress"
import type { SubcommitteeRow } from "@/lib/bills"

export function AppropriationsGrid({ rows }: { rows: SubcommitteeRow[] }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div className="grid grid-cols-[1.4fr_1fr_1fr] border-b border-border bg-card/50 px-4 py-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        <div>Subcommittee</div>
        <div>House</div>
        <div>Senate</div>
      </div>
      {rows.map((row, i) => (
        <div
          key={row.subcommittee}
          className={`grid grid-cols-[1.4fr_1fr_1fr] items-center gap-3 px-4 py-3 ${
            i % 2 === 0 ? "bg-background" : "bg-card/30"
          }`}
        >
          <div className="text-sm font-medium">{row.subcommittee}</div>
          <ChamberCell bill={row.house} />
          <ChamberCell bill={row.senate} />
        </div>
      ))}
    </div>
  )
}

function ChamberCell({
  bill,
}: {
  bill: { id: string; number: string; bill_type: string; stage: string; stage_reached?: string | null } | null
}) {
  if (!bill) {
    return (
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground/60">
        — not introduced —
      </div>
    )
  }
  const displayNum = `${bill.bill_type.toUpperCase()} ${bill.number}`
  return (
    <Link href={`/bills/${bill.id}`} className="group block hover:opacity-90">
      <div className="font-mono text-xs font-medium text-foreground group-hover:text-gold">{displayNum}</div>
      <div className="mt-1.5">
        <BillProgress billType={bill.bill_type} stage={bill.stage} stageReached={bill.stage_reached} size="sm" showLabels={false} />
      </div>
    </Link>
  )
}
