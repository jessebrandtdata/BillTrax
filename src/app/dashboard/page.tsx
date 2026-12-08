import Link from "next/link"
import {
  ArrowRight, CalendarDays, FileText, Plus, StickyNote, Upload, Tag, Activity, Bell,
} from "lucide-react"
import { auth } from "@/../auth"
import { SiteHeader } from "@/components/site-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { BillProgress } from "@/components/bill-progress"
import { getBillsForUser } from "@/lib/bills"
import { getUserByEmail } from "@/lib/users"
import { getNotesForUser } from "@/lib/notes"
import { getInterestAreasForUser } from "@/lib/interest-areas"
import { getActivityFeed, getTopicAlerts } from "@/lib/activity"
import { formatDate } from "@/lib/mock-data"
import { progressFor } from "@/lib/stages"
import { InterestAreaPanel } from "./InterestAreaPanel"
import type { Bill } from "@/types"

export default async function DashboardPage() {
  const session = await auth()
  const firstName = session?.user?.name?.split(" ")[0] ?? "there"

  // Prefer id from session token; fall back to DB lookup by email
  let userId = session?.user?.id ?? ""
  if (!userId && session?.user?.email) {
    const userRow = await getUserByEmail(session.user.email)
    userId = userRow?.id ?? ""
  }

  const [bills, notes, interestAreas, activityFeed, topicAlerts] = await Promise.all([
    userId ? getBillsForUser(userId) : Promise.resolve([]),
    userId ? getNotesForUser(userId) : Promise.resolve([]),
    userId ? getInterestAreasForUser(userId) : Promise.resolve([]),
    userId ? getActivityFeed(userId) : Promise.resolve([]),
    userId ? getTopicAlerts(userId) : Promise.resolve([]),
  ])

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-6 py-12">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-sm uppercase tracking-[0.18em] text-muted-foreground">
              Welcome back, {firstName}
            </p>
            <h1 className="mt-1 font-serif text-4xl font-semibold tracking-tight md:text-5xl">
              Your tracked bills
            </h1>
          </div>
          <Button asChild className="bg-primary text-primary-foreground">
            <Link href="/dashboard/upload">
              <Upload className="mr-1.5 h-4 w-4" /> Import bill
            </Link>
          </Button>
        </div>

        <div className="mt-10 grid gap-8 lg:grid-cols-[1fr_320px]">
          <section>
            <SectionHeading
              icon={<FileText className="h-4 w-4" />}
              title="Bills"
              count={bills.length}
            />

            {bills.length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-border bg-card/50 p-12 text-center">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-md bg-secondary text-primary">
                  <FileText className="h-5 w-5" />
                </div>
                <h3 className="font-serif text-xl font-semibold">No bills tracked yet</h3>
                <p className="mt-2 text-sm text-muted-foreground">
                  Import a bill from Congress.gov to start tracking versions, diffs, and topics.
                </p>
                <Button asChild className="mt-6 bg-primary text-primary-foreground">
                  <Link href="/dashboard/upload">
                    <Upload className="mr-1.5 h-4 w-4" /> Import your first bill
                  </Link>
                </Button>
              </div>
            ) : (
              <ul className="mt-4 space-y-4">
                {bills.map((b) => (
                  <li key={b.id}><BillCard bill={b} /></li>
                ))}
                <li>
                  <Link
                    href="/dashboard/upload"
                    className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/40 px-6 py-6 text-sm font-medium text-muted-foreground transition-colors hover:border-border/80 hover:bg-secondary/60 hover:text-foreground"
                  >
                    <Plus className="h-4 w-4" /> Add another bill
                  </Link>
                </li>
              </ul>
            )}
          </section>

          <aside className="space-y-8">
            <div>
              <SectionHeading
                icon={<StickyNote className="h-4 w-4" />}
                title="Notes"
                count={notes.length}
              />
              <ul className="mt-4 space-y-3">
                {notes.map((n) => (
                  <li key={n.id} className="rounded-xl border border-border bg-card p-4 shadow-soft">
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="font-serif text-base font-semibold">{n.title}</h3>
                      <span className="text-xs text-muted-foreground">{formatDate(n.date)}</span>
                    </div>
                    <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{n.excerpt}</p>
                  </li>
                ))}
                {notes.length === 0 && (
                  <li className="rounded-xl border border-dashed border-border bg-card/50 p-6 text-center text-sm text-muted-foreground">
                    No notes yet. Add one from a bill&apos;s detail page.
                  </li>
                )}
              </ul>
            </div>

            <div>
              <SectionHeading
                icon={<Tag className="h-4 w-4" />}
                title="Interest areas"
                count={interestAreas.length}
              />
              <InterestAreaPanel initial={interestAreas} />
            </div>

            {topicAlerts.length > 0 && (
              <div>
                <SectionHeading
                  icon={<Bell className="h-4 w-4" />}
                  title="Topics with activity"
                  count={topicAlerts.length}
                />
                <ul className="mt-4 space-y-3">
                  {topicAlerts.map((alert, i) => (
                    <li key={i}>
                      <Link
                        href={`/dashboard/bills/${alert.billId}`}
                        className="block rounded-xl border border-border bg-card p-4 shadow-soft transition-colors hover:border-border/80 hover:bg-secondary/40"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-primary">
                            {alert.areaName}
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground">{formatDate(alert.date)}</span>
                        </div>
                        <p className="mt-2 font-mono text-xs font-medium text-muted-foreground">{alert.billNumber}</p>
                        {alert.sectionHeading && (
                          <p className="mt-0.5 text-sm font-semibold leading-snug">{alert.sectionHeading}</p>
                        )}
                        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{alert.excerpt}</p>
                        <p className="mt-2 text-[10px] text-muted-foreground/70">{alert.versionLabel}</p>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {activityFeed.length > 0 && (
              <div>
                <SectionHeading
                  icon={<Activity className="h-4 w-4" />}
                  title="Recent activity"
                  count={activityFeed.length}
                />
                <ul className="mt-4 space-y-2">
                  {activityFeed.map((item, i) => (
                    <li key={i} className="flex gap-3 rounded-xl border border-border bg-card p-3 shadow-soft text-xs">
                      <span className="mt-0.5 h-2 w-2 shrink-0 rounded-full bg-primary/60" />
                      <div className="min-w-0">
                        <p className="font-medium">{item.label}</p>
                        <p className="text-muted-foreground">{item.billNumber} · {formatDate(item.date)}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        </div>
      </main>
    </div>
  )
}

function SectionHeading({
  icon, title, count,
}: {
  icon: React.ReactNode
  title: string
  count: number
}) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="flex h-6 w-6 items-center justify-center rounded-md bg-secondary text-primary">
        {icon}
      </span>
      <span className="font-semibold">{title}</span>
      <span className="text-muted-foreground">· {count}</span>
    </div>
  )
}

function BillCard({ bill }: { bill: Bill }) {
  // A stage the bar does not know has no caption; show the latest action then.
  const stageText = progressFor(bill.billType, bill.stage, bill.stageReached).caption ?? bill.status
  return (
    <Link
      href={`/dashboard/bills/${bill.id}`}
      className="group block rounded-xl border border-border bg-card p-5 shadow-soft transition-all hover:-translate-y-0.5 hover:border-border/80 hover:shadow-elevated md:p-6"
    >
      <div className="flex items-start gap-4">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-secondary font-mono text-xs font-semibold text-primary">
          {bill.chamber === "house" ? "H" : "S"}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-medium text-muted-foreground">{bill.number}</span>
            <Badge
              variant="outline"
              className={`text-[10px] uppercase tracking-wider ${
                bill.stage === "law"
                  ? "border-success/40 bg-success/10 text-success"
                  : "border-border"
              }`}
            >
              {stageText}
            </Badge>
            {bill.versions.length > 1 && (
              <Badge className="border-transparent bg-gold/20 text-[10px] uppercase tracking-wider text-gold-foreground hover:bg-gold/20">
                {bill.versions.length} versions
              </Badge>
            )}
          </div>
          <h3 className="mt-1 font-serif text-lg font-semibold leading-snug">{bill.title}</h3>
          <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span>{bill.sponsor}</span>
            <span className="flex items-center gap-1">
              <CalendarDays className="h-3 w-3" /> {formatDate(bill.introduced)}
            </span>
          </div>
        </div>
        <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
      </div>
      <div className="mt-5">
        <BillProgress billType={bill.billType} stage={bill.stage} stageReached={bill.stageReached} />
      </div>
    </Link>
  )
}
