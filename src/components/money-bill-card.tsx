import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { BillProgress } from "@/components/bill-progress"
import type { MoneyBillKind } from "@/lib/money-bills"
import { MONEY_BILL_KIND_LABELS } from "@/lib/money-bills"

export interface MoneyBillCardProps {
  id: string
  number: string
  title: string
  chamber: string
  bill_type: string
  stage: string
  stage_reached?: string | null
  money_bill_kind: MoneyBillKind | null
  introduced: string | null
}

export function MoneyBillCard({ bill, showKind = false }: { bill: MoneyBillCardProps; showKind?: boolean }) {
  const displayNum = `${bill.bill_type.toUpperCase()} ${bill.number}`
  return (
    <Link
      href={`/bills/${bill.id}`}
      className="group block rounded-lg border border-border bg-card p-4 shadow-soft transition-all hover:-translate-y-0.5 hover:border-border/80 hover:shadow-elevated"
    >
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-secondary font-mono text-[10px] font-semibold uppercase text-primary">
          {bill.chamber === "house" ? "H" : "S"}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-medium text-muted-foreground">{displayNum}</span>
            {showKind && bill.money_bill_kind && (
              <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
                {MONEY_BILL_KIND_LABELS[bill.money_bill_kind]}
              </Badge>
            )}
          </div>
          <h3 className="mt-0.5 line-clamp-2 text-sm font-medium leading-snug">{bill.title}</h3>
        </div>
      </div>
      <div className="mt-3">
        <BillProgress billType={bill.bill_type} stage={bill.stage} stageReached={bill.stage_reached} size="sm" showLabels={false} />
      </div>
    </Link>
  )
}
