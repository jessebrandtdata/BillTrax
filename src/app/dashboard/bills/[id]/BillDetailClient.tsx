"use client"

import { useState, useMemo, useRef, useEffect, useCallback } from "react"
import Link from "next/link"
import { useRouter, usePathname, useSearchParams } from "next/navigation"
import {
  ArrowLeft, CalendarDays, Check, ChevronDown, ChevronUp, Download, FileText, GitCompare, Landmark, Layers, Link2, Loader2, MessageSquare, Newspaper, Pencil, Plus, Share2, Sparkles, StickyNote, Tag, Trash2, Upload, User,
} from "lucide-react"
import { toast } from "sonner"
import type { SectionDiff, SectionDiffSummary, SectionDiffItem, DiffOp } from "@/lib/section-diff"
import { Virtuoso } from "react-virtuoso"
import type { DiffSummary } from "@/app/api/bills/[id]/summarize/route"
import { SiteHeader } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { TopicDialog } from "@/components/topic-dialog"
import { BillProgress } from "@/components/bill-progress"
import { diffWords } from "@/lib/diff"
import { formatDate } from "@/lib/utils"
import { SectionDiffEmbed } from "./SectionDiffEmbed"
import type { Bill, BillVersion, TopicTag, PressRelease, SectionClassification } from "@/types"
import { STAGES, ladderFor, outcomeOf, rungLabel, type BillStage } from "@/lib/stages"
import { VERSION_KIND_WARNINGS } from "@/lib/version-kind"
import { pairTypeFor } from "@/lib/pair-type"

// Re-export so tests and other client code can import from either location.
export { pairTypeFor }

interface NoteItem {
  id: string
  title: string
  excerpt: string
  date: string
}

export function BillDetailClient({
  bill,
  isSubscribed = true,
  backHref = "/dashboard",
  backLabel = "Back to dashboard",
  initialNotes = [],
  initialTopics,
  defaultTab,
  defaultBaseId,
  defaultNewId,
  sponsorParty = null,
  sponsorState = null,
  currentUserId = null,
  defaultPairType: _defaultPairType = "xml-xml",
}: {
  bill: Bill
  isSubscribed?: boolean
  backHref?: string
  backLabel?: string
  initialNotes?: NoteItem[]
  initialTopics?: TopicTag[]
  defaultTab?: "compare" | "sections" | "financial" | "text" | "amendments" | "agency" | "opportunities" | "year-over-year" | "companion" | "lifecycle"
  defaultBaseId?: string
  defaultNewId?: string
  sponsorParty?: string | null
  sponsorState?: string | null
  currentUserId?: string | null
  defaultPairType?: "pdf-pdf" | "pdf-xml" | "xml-xml"
}) {
  const [topics, setTopics] = useState<TopicTag[]>(initialTopics ?? bill.topics)
  const [topicOpen, setTopicOpen] = useState(false)
  const [notes, setNotes] = useState<NoteItem[]>(initialNotes)
  const [noteTitle, setNoteTitle] = useState("")
  const [noteBody, setNoteBody] = useState("")
  const [savingNote, setSavingNote] = useState(false)
  const noteTitleRef = useRef<HTMLInputElement>(null)

  const versions = bill.versions
  const initialBase = versions.find((v) => v.isBase) ?? versions[0]
  const baseIdx = versions.indexOf(initialBase)
  const initialNew = versions[baseIdx + 1] ?? versions[versions.length - 1]

  const [baseId, setBaseIdState] = useState(defaultBaseId ?? initialBase.id)
  const [newId, setNewIdState] = useState(defaultNewId ?? initialNew.id)
  const [activeTab, setActiveTab] = useState<string>(defaultTab ?? "sections")

  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()

  const syncUrl = useCallback((patch: { tab?: string; base?: string; new?: string }) => {
    const sp = new URLSearchParams(searchParams?.toString() ?? "")
    for (const [k, v] of Object.entries(patch)) {
      if (v) sp.set(k, v)
      else sp.delete(k)
    }
    const qs = sp.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }, [router, pathname, searchParams])

  const setBaseId = useCallback((id: string) => { setBaseIdState(id); syncUrl({ base: id }) }, [syncUrl])
  const setNewId = useCallback((id: string) => { setNewIdState(id); syncUrl({ new: id }) }, [syncUrl])
  const [baselineId, setBaselineId] = useState(initialBase.id)
  const [settingBaseline, setSettingBaseline] = useState<string | null>(null)

  // Inline label editing state for own upload versions
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null)
  const [editingLabelValue, setEditingLabelValue] = useState("")
  const [savingLabel, setSavingLabel] = useState(false)
  const [versionLabels, setVersionLabels] = useState<Record<string, string>>({})

  const [diffSummary, setDiffSummary] = useState<SectionDiffSummary | null>(null)
  const [diffItems, setDiffItems] = useState<SectionDiffItem[]>([])
  const [diffHasMore, setDiffHasMore] = useState(false)
  const [diffVersionKey, setDiffVersionKey] = useState<string | null>(null)
  const [sectionDiffLoading, setSectionDiffLoading] = useState(false)
  const [sectionDiffLoadingMore, setSectionDiffLoadingMore] = useState(false)
  const [sectionDiffError, setSectionDiffError] = useState<string | null>(null)

  // Financial summary state
  interface FinRow {
    label: string
    op: string
    netDelta: number
    summary: { fromAmounts: number[]; toAmounts: number[]; amountsChanged: boolean }
  }
  const [finRows, setFinRows] = useState<FinRow[] | null>(null)
  const [finTotal, setFinTotal] = useState<number | null>(null)
  const [finLoading, setFinLoading] = useState(false)
  const [finError, setFinError] = useState<string | null>(null)
  const [finSort, setFinSort] = useState<"label" | "delta">("delta")

  // AI diff summary
  const [aiSummary, setAiSummary] = useState<DiffSummary | null>(null)
  const [aiSummaryLoading, setAiSummaryLoading] = useState(false)
  const [aiSummaryError, setAiSummaryError] = useState<string | null>(null)
  const [aiSummaryOpen, setAiSummaryOpen] = useState(false)

  // Agency view
  const [agencyLabels, setAgencyLabels] = useState<string[] | null>(null)
  const [selectedAgency, setSelectedAgency] = useState<string | null>(null)
  interface AgencyRecurrenceItem { congress: number; billNumber: string; reportLabel: string; excerpt: string }
  interface AgencyData {
    reportSections: { report: { label: string; chamber: string }; section: { body: string } }[]
    billSections: { id: string; heading: string | null; body: string }[]
    recurrence?: { count: number; congresses: AgencyRecurrenceItem[] }
  }
  const [agencyData, setAgencyData] = useState<AgencyData | null>(null)
  const [agencyLoading, setAgencyLoading] = useState(false)

  // Press releases
  const [pressReleases, setPressReleases] = useState<PressRelease[] | null>(null)

  // Roll call votes
  const [rollCallVotes, setRollCallVotes] = useState<{
    id: string; chamber: string; rollNumber: number; question: string | null
    result: string | null; yea: number; nay: number; voteDate: string | null; sourceUrl: string | null
  }[] | null>(null)

  // Opportunities (classifications)
  const [classifications, setClassifications] = useState<SectionClassification[] | null>(null)
  const [classifyLoading, setClassifyLoading] = useState(false)

  // Link bill dialog
  const [linkType, setLinkType] = useState<"companion" | "prev_year" | null>(null)
  const [linkTarget, setLinkTarget] = useState("")
  const [linking, setLinking] = useState(false)

  // Share — B++.4: optimistic "Copied!" tooltip
  const [sharing, setSharing] = useState(false)
  const [shareCopied, setShareCopied] = useState(false)

  // Year-over-year compare
  const [yoyText, setYoyText] = useState<string | null>(null)
  const [yoyLabel, setYoyLabel] = useState<string>("")
  const [yoyLoading, setYoyLoading] = useState(false)

  async function loadYoy() {
    if (yoyText !== null || yoyLoading || !bill.previousYearBillId) return
    setYoyLoading(true)
    try {
      const [textRes, priorRes] = await Promise.all([
        ensureVersionTextAsync(baseId),
        fetch(`/api/bills/${bill.previousYearBillId}/base-text`),
      ])
      void textRes
      if (priorRes.ok) {
        const data = await priorRes.json()
        setYoyText(data.text)
        setYoyLabel(data.label)
      }
    } finally {
      setYoyLoading(false)
    }
  }

  // Companion bill cross-compare
  type CompanionVersion = { id: string; label: string; versionCode: string | null; date: string | null }
  const [companionVersions, setCompanionVersions] = useState<CompanionVersion[] | null>(null)
  const [companionVersionId, setCompanionVersionId] = useState<string>("")
  const [companionText, setCompanionText] = useState<string | null>(null)
  const [companionLoading, setCompanionLoading] = useState(false)

  async function loadCompanionTab() {
    if (companionVersions !== null || !bill.relatedBillId) return
    setCompanionLoading(true)
    try {
      const res = await fetch(`/api/bills/${bill.relatedBillId}/versions`)
      if (res.ok) {
        const data: CompanionVersion[] = await res.json()
        setCompanionVersions(data)
        const defaultV = data.find((v) => v.versionCode === "ih") ?? data[data.length - 1]
        if (defaultV) setCompanionVersionId(defaultV.id)
      }
    } finally {
      setCompanionLoading(false)
    }
  }

  async function loadCompanionText(versionId: string) {
    if (!versionId || !bill.relatedBillId) return
    setCompanionLoading(true)
    try {
      const res = await fetch(`/api/bills/${bill.relatedBillId}/versions/${versionId}`)
      if (res.ok) {
        const { text } = await res.json()
        setCompanionText(text)
      }
    } finally {
      setCompanionLoading(false)
    }
  }

  // Lazy-loaded version text (text blobs are not sent on page load)
  const [versionTexts, setVersionTexts] = useState<Record<string, string>>({})
  const [versionTextLoading, setVersionTextLoading] = useState<Record<string, boolean>>({})

  async function ensureVersionTextAsync(versionId: string): Promise<string> {
    if (versionTexts[versionId] !== undefined) return versionTexts[versionId]
    setVersionTextLoading((p) => ({ ...p, [versionId]: true }))
    try {
      const res = await fetch(`/api/bills/${bill.id}/versions/${versionId}`)
      if (res.ok) {
        const { text } = await res.json()
        setVersionTexts((p) => ({ ...p, [versionId]: text }))
        return text
      }
    } finally {
      setVersionTextLoading((p) => ({ ...p, [versionId]: false }))
    }
    return ""
  }

  function ensureVersionText(versionId: string) {
    void ensureVersionTextAsync(versionId)
  }

  // Load text for the initial default tab only — don't pre-fetch for other tabs
  useEffect(() => {
    const tab = defaultTab ?? "sections"
    if (tab === "compare") {
      ensureVersionText(baseId)
      ensureVersionText(newId)
    } else if (tab === "text") {
      ensureVersionText(newId)
    } else if (tab === "sections") {
      void loadSectionDiff()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const baseV = versions.find((v) => v.id === baseId) ?? initialBase
  const newV = versions.find((v) => v.id === newId) ?? initialNew


  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault()
    if (!noteTitle.trim()) return
    setSavingNote(true)

    // B++.4: Optimistic UI — add a temp note immediately, replace with real note on success.
    const tempId = `__temp_${Date.now()}`
    const optimisticNote: NoteItem = {
      id: tempId,
      title: noteTitle.trim(),
      excerpt: noteBody.slice(0, 160),
      date: new Date().toISOString().slice(0, 10),
    }
    setNotes((prev) => [optimisticNote, ...prev])
    const titleSnapshot = noteTitle.trim()
    const bodySnapshot = noteBody
    setNoteTitle("")
    setNoteBody("")

    try {
      const res = await fetch("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: titleSnapshot, body: bodySnapshot, billId: bill.id }),
      })
      if (res.ok) {
        const { note } = await res.json()
        // Replace temp note with server-confirmed note
        setNotes((prev) => prev.map((n) => n.id === tempId ? note : n))
      } else {
        // Revert on error
        setNotes((prev) => prev.filter((n) => n.id !== tempId))
        setNoteTitle(titleSnapshot)
        setNoteBody(bodySnapshot)
        toast.error("Failed to save note — please try again.")
      }
    } catch {
      // Revert on network error
      setNotes((prev) => prev.filter((n) => n.id !== tempId))
      setNoteTitle(titleSnapshot)
      setNoteBody(bodySnapshot)
      toast.error("Network error — note not saved.")
    } finally {
      setSavingNote(false)
    }
  }

  async function loadSectionDiff() {
    if (baseId === newId) return
    const key = `${baseId}:${newId}`
    if (diffVersionKey === key) return
    setSectionDiffLoading(true)
    setSectionDiffError(null)
    setDiffItems([])
    setDiffSummary(null)
    setDiffHasMore(false)
    setDiffVersionKey(key)
    try {
      const res = await fetch(
        `/api/bills/${bill.id}/diff?from=${encodeURIComponent(baseId)}&to=${encodeURIComponent(newId)}&limit=25&filter=changed`
      )
      const data = await res.json()
      if (!res.ok) {
        setSectionDiffError(data.error ?? "Diff failed")
      } else {
        const d: SectionDiff = data.diff
        if (d.summary) setDiffSummary(d.summary)
        setDiffItems(d.items)
        setDiffHasMore(d.hasMore)
      }
    } catch {
      setSectionDiffError("Network error")
    } finally {
      setSectionDiffLoading(false)
    }
  }

  async function loadMoreDiff() {
    if (!diffHasMore || sectionDiffLoadingMore) return
    setSectionDiffLoadingMore(true)
    try {
      const lastSeq = diffItems[diffItems.length - 1]?.seq ?? 0
      const res = await fetch(
        `/api/bills/${bill.id}/diff?from=${encodeURIComponent(baseId)}&to=${encodeURIComponent(newId)}&after_seq=${lastSeq}&limit=25&filter=changed`
      )
      const data = await res.json()
      if (res.ok) {
        const d: SectionDiff = data.diff
        setDiffItems((prev) => [...prev, ...d.items])
        setDiffHasMore(d.hasMore)
      }
    } catch {
      // silently fail; user can scroll back to retry
    } finally {
      setSectionDiffLoadingMore(false)
    }
  }

  async function loadFinancial() {
    if (baseId === newId) return
    setFinLoading(true)
    setFinError(null)
    try {
      const res = await fetch(
        `/api/bills/${bill.id}/financial?from=${encodeURIComponent(baseId)}&to=${encodeURIComponent(newId)}`
      )
      const data = await res.json()
      if (!res.ok) {
        setFinError(data.error ?? "Financial analysis failed")
      } else {
        setFinRows(data.rows)
        setFinTotal(data.totalNetDelta)
      }
    } catch {
      setFinError("Network error")
    } finally {
      setFinLoading(false)
    }
  }

  async function handleSetBaseline(versionId: string) {
    setSettingBaseline(versionId)
    try {
      await fetch(`/api/bills/${bill.id}/baseline`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId }),
      })
      setBaselineId(versionId)
      setBaseId(versionId)
    } finally {
      setSettingBaseline(null)
    }
  }

  async function handleDeleteNote(id: string) {
    await fetch(`/api/notes/${id}`, { method: "DELETE" })
    setNotes((prev) => prev.filter((n) => n.id !== id))
  }

  async function handleSaveVersionLabel(versionId: string) {
    const newLabel = editingLabelValue.trim()
    if (!newLabel) return
    setSavingLabel(true)
    try {
      const res = await fetch(`/api/bills/${bill.id}/versions/${versionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: newLabel }),
      })
      if (res.ok) {
        setVersionLabels((prev) => ({ ...prev, [versionId]: newLabel }))
        setEditingLabelId(null)
        toast.success("Label updated")
      } else {
        const data = await res.json().catch(() => ({}))
        toast.error(data.error ?? "Failed to update label")
      }
    } catch {
      toast.error("Network error — label not saved")
    } finally {
      setSavingLabel(false)
    }
  }

  async function loadAiSummary() {
    if (baseId === newId) return
    setAiSummaryLoading(true)
    setAiSummaryError(null)
    try {
      const res = await fetch(
        `/api/bills/${bill.id}/summarize?from=${encodeURIComponent(baseId)}&to=${encodeURIComponent(newId)}`
      )
      const data = await res.json()
      if (!res.ok) setAiSummaryError(data.message ?? data.error ?? "Summary failed")
      else setAiSummary(data.summary)
    } catch {
      setAiSummaryError("Network error")
    } finally {
      setAiSummaryLoading(false)
    }
  }

  async function loadAgencyTab() {
    if (agencyLabels !== null) return
    const res = await fetch(`/api/reports/${bill.id}`)
    const data = await res.json()
    setAgencyLabels(data.agencyLabels ?? [])
  }

  async function loadAgencyData(label: string) {
    setSelectedAgency(label)
    setAgencyLoading(true)
    try {
      const res = await fetch(
        `/api/reports/${bill.id}/agency?agency=${encodeURIComponent(label)}`
      )
      const data = await res.json()
      setAgencyData(data)
    } finally {
      setAgencyLoading(false)
    }
  }

  async function loadPressReleases() {
    if (pressReleases !== null) return
    const res = await fetch(`/api/press-releases?billId=${bill.id}`)
    const data = await res.json()
    setPressReleases(data.releases ?? [])
  }

  async function loadRollCallVotes() {
    if (rollCallVotes !== null) return
    const res = await fetch(`/api/roll-call-votes?billId=${bill.id}`)
    const data = await res.json()
    setRollCallVotes(data.votes ?? [])
  }

  async function loadOpportunities() {
    if (classifications !== null) return
    setClassifyLoading(true)
    try {
      const res = await fetch(`/api/bills/${bill.id}/classify`)
      const data = await res.json()
      setClassifications(data.classifications ?? [])
    } finally {
      setClassifyLoading(false)
    }
  }

  async function runClassify() {
    setClassifyLoading(true)
    setClassifications(null)
    try {
      const res = await fetch(`/api/bills/${bill.id}/classify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: newV.id }),
      })
      const data = await res.json()
      setClassifications(data.classifications ?? [])
      toast.success(`Classified ${data.count} sections`)
    } catch {
      toast.error("Classification failed")
    } finally {
      setClassifyLoading(false)
    }
  }

  async function handleLink() {
    if (!linkTarget.trim() || !linkType) return
    setLinking(true)
    try {
      await fetch(`/api/bills/${bill.id}/link`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: linkType, targetBillId: linkTarget.trim() }),
      })
      toast.success("Bill linked")
      setLinkType(null)
      setLinkTarget("")
    } finally {
      setLinking(false)
    }
  }

  async function handleShare() {
    setSharing(true)
    try {
      const res = await fetch("/api/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          billId: bill.id,
          fromVersion: baseId,
          toVersion: newId,
          viewType: "compare",
        }),
      })
      const data = await res.json()
      const url = window.location.origin + data.url
      await navigator.clipboard.writeText(url)
      // B++.4: Show "Copied!" immediately on button after clipboard write succeeds
      setShareCopied(true)
      setTimeout(() => setShareCopied(false), 2000)
      toast.success("Link copied to clipboard")
    } catch {
      toast.error("Could not create share link")
    } finally {
      setSharing(false)
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-6 py-12">
        <Link
          href={backHref}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> {backLabel}
        </Link>

        {/* Phase O.1 — ENACTED banner: shown when the bill has a public law number */}
        {bill.publicLawNumber && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-3 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100">
            <span className="rounded bg-emerald-600 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-white">
              Enacted
            </span>
            <span className="font-serif text-base font-semibold">
              Public Law {bill.publicLawNumber}
            </span>
            {bill.signedDate && (
              <span className="text-sm text-emerald-700 dark:text-emerald-300">
                · signed {formatDate(bill.signedDate, { month: "long", day: "numeric", year: "numeric" })}
              </span>
            )}
            {bill.statutesAtLargeCite && (
              <span className="text-sm text-emerald-700 dark:text-emerald-300">
                · {bill.statutesAtLargeCite}
              </span>
            )}
          </div>
        )}

        <header className="mt-4 grid gap-6 lg:grid-cols-[1fr_auto] lg:items-end">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-medium text-muted-foreground">{bill.number}</span>
              <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
                {bill.chamber === "house" ? "House" : "Senate"}
              </Badge>
              <Badge className="bg-secondary text-secondary-foreground hover:bg-secondary text-[10px] uppercase tracking-wider">
                {bill.status}
              </Badge>
              <Badge className="bg-gold/20 text-gold-foreground hover:bg-gold/20 text-[10px] uppercase tracking-wider border-transparent">
                {bill.congress}th Congress
              </Badge>
            </div>
            <h1 className="mt-3 font-serif text-4xl font-semibold leading-[1.1] tracking-tight md:text-5xl">
              {bill.title}
            </h1>
            <p className="mt-3 max-w-3xl text-muted-foreground">{bill.summary}</p>
            <div className="mt-4 flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <User className="h-4 w-4" /> {bill.sponsor}
                {sponsorParty && sponsorState && (
                  <span className={`ml-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${sponsorParty === "D" ? "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400" : sponsorParty === "R" ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400" : "bg-secondary text-muted-foreground"}`}>
                    {sponsorParty}-{sponsorState}
                  </span>
                )}
              </span>
              <span className="flex items-center gap-1.5">
                <CalendarDays className="h-4 w-4" /> Introduced{" "}
                {formatDate(bill.introduced, { month: "long", day: "numeric", year: "numeric" })}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={handleShare} disabled={sharing}>
              <Share2 className="mr-1.5 h-4 w-4" /> {shareCopied ? "Copied!" : sharing ? "…" : "Share"}
            </Button>
            <Button variant="outline" size="sm" asChild>
              <a href={`/api/bills/${bill.id}/export?format=csv`} download>
                <Download className="mr-1.5 h-4 w-4" /> Export CSV
              </a>
            </Button>
            {/* TODO B++.4: subscribe — currently a Link to /register for anonymous users.
                When authenticated users can subscribe from this page (via POST /api/subscriptions),
                lift isSubscribed to local state and update optimistically on click. */}
            {isSubscribed ? (
              <>
                <Button variant="outline" asChild>
                  <Link href="/dashboard/upload">
                    <Upload className="mr-1.5 h-4 w-4" /> Upload new version
                  </Link>
                </Button>
                <Button onClick={() => setTopicOpen(true)} className="bg-primary text-primary-foreground">
                  <Sparkles className="mr-1.5 h-4 w-4" /> Tag topic
                </Button>
              </>
            ) : (
              <Button asChild className="bg-primary text-primary-foreground">
                <Link href="/register">
                  Subscribe to track
                </Link>
              </Button>
            )}
          </div>
        </header>

        <section className="mt-8 rounded-xl border border-border bg-card p-6 shadow-soft">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Legislative progress
            </h2>
            <span className="text-xs text-muted-foreground">From introduction to law</span>
          </div>
          <BillProgress billType={bill.billType} stage={bill.stage} stageReached={bill.stageReached} />
        </section>

        <div className="mt-10 grid gap-8 lg:grid-cols-[1fr_300px]">
          <div>
            <Tabs value={activeTab} onValueChange={(v) => { setActiveTab(v); syncUrl({ tab: v }) }} className="w-full">
              <TabsList className="flex-wrap">
                <TabsTrigger value="compare" onClick={() => { ensureVersionText(baseId); ensureVersionText(newId) }}>
                  <GitCompare className="mr-1.5 h-4 w-4" /> Compare
                </TabsTrigger>
                <TabsTrigger value="sections" onClick={loadSectionDiff}>
                  <Layers className="mr-1.5 h-4 w-4" /> Sections
                </TabsTrigger>
                <TabsTrigger value="text" onClick={() => ensureVersionText(newId)}>
                  <FileText className="mr-1.5 h-4 w-4" /> Bill text
                </TabsTrigger>
                <TabsTrigger value="amendments">
                  <MessageSquare className="mr-1.5 h-4 w-4" /> Amendments
                </TabsTrigger>
                <TabsTrigger value="financial" onClick={loadFinancial}>
                  <span className="mr-1.5">$</span> Financial
                </TabsTrigger>
                <TabsTrigger value="agency" onClick={loadAgencyTab}>
                  <Landmark className="mr-1.5 h-4 w-4" /> Agency
                </TabsTrigger>
                <TabsTrigger value="opportunities" onClick={loadOpportunities}>
                  <Tag className="mr-1.5 h-4 w-4" /> Opportunities
                </TabsTrigger>
                {bill.previousYearBillId && (
                  <TabsTrigger value="year-over-year" onClick={loadYoy}>
                    <CalendarDays className="mr-1.5 h-4 w-4" /> Year over year
                  </TabsTrigger>
                )}
                {bill.relatedBillId && (
                  <TabsTrigger value="companion" onClick={loadCompanionTab}>
                    <GitCompare className="mr-1.5 h-4 w-4" /> Companion
                  </TabsTrigger>
                )}
                <TabsTrigger value="lifecycle">
                  <Layers className="mr-1.5 h-4 w-4" /> Lifecycle
                </TabsTrigger>
              </TabsList>

              <TabsContent value="compare" className="mt-6">
                <CompareView
                  billId={bill.id}
                  versions={versions}
                  baseId={baseId}
                  newId={newId}
                  onBase={(id) => { setBaseId(id); ensureVersionText(id) }}
                  onNew={(id) => { setNewId(id); ensureVersionText(id) }}
                  baseText={versionTexts[baseId] ?? ""}
                  newText={versionTexts[newId] ?? ""}
                  loading={versionTextLoading[baseId] || versionTextLoading[newId]}
                  pairType={pairTypeFor(baseId, newId, versions)}
                />
                {baseId !== newId && (
                  <AiSummaryPanel
                    loading={aiSummaryLoading}
                    error={aiSummaryError}
                    summary={aiSummary}
                    open={aiSummaryOpen}
                    onOpen={() => { setAiSummaryOpen(true); if (!aiSummary && !aiSummaryLoading) loadAiSummary() }}
                    onClose={() => setAiSummaryOpen(false)}
                  />
                )}
              </TabsContent>

              <TabsContent value="sections" className="mt-6">
                <SectionDiffView
                  loading={sectionDiffLoading}
                  loadingMore={sectionDiffLoadingMore}
                  error={sectionDiffError}
                  summary={diffSummary}
                  items={diffItems}
                  hasMore={diffHasMore}
                  sameVersion={baseId === newId}
                  onLoad={loadSectionDiff}
                  onLoadMore={loadMoreDiff}
                  billId={bill.id}
                />
              </TabsContent>

              <TabsContent value="text" className="mt-6" onFocus={() => ensureVersionText(newId)}>
                <article className="rounded-xl border border-border bg-card p-8 shadow-soft">
                  <div className="mb-4 flex flex-wrap items-center gap-2 text-xs uppercase tracking-[0.18em] text-muted-foreground">
                    <span>{newV.label} · {new Date(newV.date).toLocaleDateString("en-US", { timeZone: "UTC" })}</span>
                    {newV.source === "upload" && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 normal-case tracking-normal text-amber-800 dark:bg-amber-900/40 dark:text-amber-400">
                        Uploaded — not official text
                      </span>
                    )}
                  </div>
                  {versionTextLoading[newId] ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" /> Loading text…
                    </div>
                  ) : (
                    <pre className="whitespace-pre-wrap font-mono text-sm leading-relaxed">{versionTexts[newId] ?? ""}</pre>
                  )}
                </article>
              </TabsContent>

              <TabsContent value="amendments" className="mt-6">
                {bill.amendments.length === 0 ? (
                  <EmptyState
                    icon={<MessageSquare className="h-5 w-5" />}
                    title="No amendments yet"
                    body="Amendments from Congress.gov are fetched during bill ingestion. Run ingest again to refresh."
                  />
                ) : (
                  <ul className="space-y-3">
                    {bill.amendments.map((a) => (
                      <li key={a.id} className="rounded-xl border border-border bg-card p-5 shadow-soft">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-semibold">{a.number}</span>
                          <PartyBadge party={a.party} />
                          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
                            {a.status}
                          </Badge>
                          <span className="ml-auto text-xs text-muted-foreground">
                            {new Date(a.date).toLocaleDateString("en-US", { timeZone: "UTC" })}
                          </span>
                        </div>
                        <p className="mt-2 text-sm font-medium">{a.sponsor}</p>
                        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{a.text}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </TabsContent>
              <TabsContent value="financial" className="mt-6">
                <FinancialSummaryView
                  loading={finLoading}
                  error={finError}
                  rows={finRows}
                  total={finTotal}
                  sort={finSort}
                  onSort={setFinSort}
                  sameVersion={baseId === newId}
                  onLoad={loadFinancial}
                />
                {finRows && finRows.length > 0 && (
                  <div className="mt-4 text-right">
                    <a
                      href={`/api/bills/${bill.id}/export?format=csv&from=${encodeURIComponent(baseId)}&to=${encodeURIComponent(newId)}`}
                      download
                      className="text-sm font-medium text-primary underline-offset-4 hover:underline"
                    >
                      <Download className="mr-1 inline h-3.5 w-3.5" /> Export CSV
                    </a>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="agency" className="mt-6">
                <AgencyView
                  agencyLabels={agencyLabels}
                  selectedAgency={selectedAgency}
                  agencyData={agencyData}
                  agencyLoading={agencyLoading}
                  onSelectAgency={loadAgencyData}
                  billId={bill.id}
                />
              </TabsContent>

              <TabsContent value="opportunities" className="mt-6">
                <OpportunitiesView
                  classifications={classifications}
                  loading={classifyLoading}
                  isSubscribed={isSubscribed}
                  versionId={newV.id}
                  billId={bill.id}
                  onClassify={runClassify}
                />
              </TabsContent>

              {bill.previousYearBillId && (
                <TabsContent value="year-over-year" className="mt-6">
                  {yoyLoading ? (
                    <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-8 text-sm text-muted-foreground shadow-soft">
                      <Loader2 className="h-4 w-4 animate-spin" /> Loading prior year text…
                    </div>
                  ) : yoyText === null ? (
                    <div className="rounded-xl border border-dashed border-border bg-card/50 p-12 text-center text-sm text-muted-foreground">
                      Click the tab to load year-over-year comparison.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <p className="text-xs text-muted-foreground">
                        Comparing prior year base ({yoyLabel}) → current base ({baseV.label})
                      </p>
                      <article className="rounded-xl border border-border bg-card p-8 font-mono text-sm leading-[1.7] shadow-soft">
                        {diffWords(yoyText, versionTexts[baseId] ?? "").map((s, i) =>
                          s.type === "same" ? (
                            <span key={i}>{s.text}</span>
                          ) : s.type === "add" ? (
                            <span key={i} className="rounded-sm bg-diff-add px-0.5 text-diff-add-foreground">{s.text}</span>
                          ) : (
                            <span key={i} className="rounded-sm bg-diff-remove px-0.5 text-diff-remove-foreground line-through">{s.text}</span>
                          )
                        )}
                      </article>
                    </div>
                  )}
                </TabsContent>
              )}

              {bill.relatedBillId && (
                <TabsContent value="companion" className="mt-6">
                  {companionLoading && companionVersions === null ? (
                    <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-8 text-sm text-muted-foreground shadow-soft">
                      <Loader2 className="h-4 w-4 animate-spin" /> Loading companion bill…
                    </div>
                  ) : companionVersions === null ? (
                    <div className="rounded-xl border border-dashed border-border bg-card/50 p-12 text-center text-sm text-muted-foreground">
                      Click the tab to load the companion bill.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-muted-foreground">This bill:</span>
                          <Select value={baseId} onValueChange={(id) => { setBaseId(id); ensureVersionText(id) }}>
                            <SelectTrigger className="h-8 w-48 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {versions.map((v) => (
                                <SelectItem key={v.id} value={v.id} className="text-xs">
                                  {v.label}
                                  {v.kind && VERSION_KIND_WARNINGS[v.kind] && (
                                    <span className="ml-1 italic opacity-70">({VERSION_KIND_WARNINGS[v.kind]})</span>
                                  )}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <span className="text-xs text-muted-foreground">vs</span>
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-muted-foreground">Companion:</span>
                          <Select
                            value={companionVersionId}
                            onValueChange={(id) => { setCompanionVersionId(id); setCompanionText(null) }}
                          >
                            <SelectTrigger className="h-8 w-48 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {companionVersions.map((v) => (
                                <SelectItem key={v.id} value={v.id} className="text-xs">{v.label}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <Button
                          size="sm"
                          className="h-8 text-xs"
                          disabled={companionLoading || !companionVersionId}
                          onClick={() => loadCompanionText(companionVersionId)}
                        >
                          {companionLoading ? <Loader2 className="mr-1.5 h-3 w-3 animate-spin" /> : <GitCompare className="mr-1.5 h-3 w-3" />}
                          Compare
                        </Button>
                      </div>
                      {companionText !== null && (
                        <article className="rounded-xl border border-border bg-card p-8 font-mono text-sm leading-[1.7] shadow-soft">
                          {diffWords(versionTexts[baseId] ?? "", companionText).map((s, i) =>
                            s.type === "same" ? (
                              <span key={i}>{s.text}</span>
                            ) : s.type === "add" ? (
                              <span key={i} className="rounded-sm bg-diff-add px-0.5 text-diff-add-foreground">{s.text}</span>
                            ) : (
                              <span key={i} className="rounded-sm bg-diff-remove px-0.5 text-diff-remove-foreground line-through">{s.text}</span>
                            )
                          )}
                        </article>
                      )}
                    </div>
                  )}
                </TabsContent>
              )}

              <TabsContent value="lifecycle" className="mt-6">
                <LifecycleView bill={bill} versions={versions} />
              </TabsContent>
            </Tabs>
          </div>

          <aside className="space-y-6">
            <SidebarCard title="Versions">
              <ul className="space-y-2">
                {versions.map((v) => {
                  const displayLabel = versionLabels[v.id] ?? v.label
                  const isOwn = currentUserId != null && v.uploadedByUserId === currentUserId
                  const isEditingThis = editingLabelId === v.id
                  return (
                    <li
                      key={v.id}
                      className="group flex items-start justify-between gap-2 rounded-md border border-border bg-background p-3"
                    >
                      <div className="min-w-0 flex-1">
                        {isEditingThis ? (
                          <div className="flex items-center gap-1">
                            <input
                              autoFocus
                              value={editingLabelValue}
                              onChange={(e) => setEditingLabelValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") handleSaveVersionLabel(v.id)
                                else if (e.key === "Escape") setEditingLabelId(null)
                              }}
                              className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5 text-sm font-medium outline-none ring-1 ring-ring"
                            />
                            <button
                              type="button"
                              onClick={() => handleSaveVersionLabel(v.id)}
                              disabled={savingLabel}
                              className="rounded p-0.5 hover:bg-secondary"
                              title="Save label"
                            >
                              {savingLabel ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3 text-green-600" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingLabelId(null)}
                              className="rounded p-0.5 hover:bg-secondary"
                              title="Cancel"
                            >
                              <Upload className="h-3 w-3 text-muted-foreground" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1">
                            <span className="text-sm font-medium">{displayLabel}</span>
                            {isOwn && (
                              <button
                                type="button"
                                onClick={() => { setEditingLabelId(v.id); setEditingLabelValue(displayLabel) }}
                                className="rounded p-0.5 opacity-0 group-hover:opacity-100 hover:bg-secondary transition-opacity"
                                title="Edit label"
                              >
                                <Pencil className="h-3 w-3 text-muted-foreground" />
                              </button>
                            )}
                          </div>
                        )}
                        <div className="text-xs text-muted-foreground">
                          {new Date(v.date).toLocaleDateString("en-US", { timeZone: "UTC" })}
                        </div>
                        {v.source === "upload" && (
                          <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800 dark:bg-amber-900/40 dark:text-amber-400">
                            Uploaded — not official text
                          </span>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1 text-[10px] uppercase tracking-wider">
                        {baselineId === v.id ? (
                          <span className="rounded bg-secondary px-1.5 py-0.5 text-secondary-foreground">gold copy</span>
                        ) : isSubscribed ? (
                          <button
                            onClick={() => handleSetBaseline(v.id)}
                            disabled={settingBaseline === v.id}
                            className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground normal-case"
                          >
                            {settingBaseline === v.id ? "…" : "Set baseline"}
                          </button>
                        ) : null}
                        {newId === v.id && (
                          <span className="rounded bg-gold/20 px-1.5 py-0.5 text-gold-foreground">new</span>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </SidebarCard>

            {isSubscribed && (
              <SidebarCard
                title="Topics of interest"
                action={
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setTopicOpen(true)}>
                    <Plus className="mr-1 h-3 w-3" /> Add
                  </Button>
                }
              >
                {topics.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No topics yet. Tag one to surface every matching passage.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {topics.map((t) => (
                      <li
                        key={t.id}
                        className="flex items-center justify-between rounded-md border border-border bg-background p-3"
                      >
                        <span className="text-sm font-medium">{t.name}</span>
                        <span className="text-xs text-muted-foreground">{t.matches} matches</span>
                      </li>
                    ))}
                  </ul>
                )}
              </SidebarCard>
            )}

            {isSubscribed && (
              <SidebarCard
                title="Notes"
                icon={<StickyNote className="h-3.5 w-3.5" />}
              >
                <form onSubmit={handleAddNote} className="mb-3 space-y-2">
                  <input
                    ref={noteTitleRef}
                    type="text"
                    value={noteTitle}
                    onChange={(e) => setNoteTitle(e.target.value)}
                    placeholder="Note title…"
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                    required
                  />
                  <textarea
                    value={noteBody}
                    onChange={(e) => setNoteBody(e.target.value)}
                    placeholder="Body (optional)"
                    rows={2}
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary resize-none"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    className="w-full bg-primary text-primary-foreground"
                    disabled={savingNote || !noteTitle.trim()}
                  >
                    <Plus className="mr-1 h-3 w-3" /> {savingNote ? "Saving…" : "Add note"}
                  </Button>
                </form>
                {notes.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No notes yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {notes.map((n) => (
                      <li
                        key={n.id}
                        className="rounded-md border border-border bg-background p-3 text-sm"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-medium">{n.title}</span>
                          <button
                            onClick={() => handleDeleteNote(n.id)}
                            className="shrink-0 text-muted-foreground hover:text-destructive"
                            aria-label="Delete note"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {n.excerpt && (
                          <p className="mt-1 text-xs text-muted-foreground">{n.excerpt}</p>
                        )}
                        <p className="mt-1 text-[10px] text-muted-foreground">{n.date}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </SidebarCard>
            )}

            <SidebarCard
              title="Related"
              action={
                isSubscribed ? (
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setLinkType("companion")}>
                    <Link2 className="mr-1 h-3 w-3" /> Link
                  </Button>
                ) : undefined
              }
            >
              <ul className="space-y-2 text-sm">
                {bill.relatedBillId ? (
                  <li>
                    <Link
                      href={`/bills/${bill.relatedBillId}`}
                      className="text-primary underline-offset-4 hover:underline"
                    >
                      Companion bill →
                    </Link>
                  </li>
                ) : (
                  <li className="text-xs text-muted-foreground">No companion bill linked.</li>
                )}
                {bill.previousYearBillId ? (
                  <li>
                    <Link
                      href={`/bills/${bill.previousYearBillId}`}
                      className="text-primary underline-offset-4 hover:underline"
                    >
                      Prior year version →
                    </Link>
                  </li>
                ) : isSubscribed ? (
                  <li>
                    <button
                      className="text-xs text-muted-foreground underline-offset-4 hover:underline"
                      onClick={() => setLinkType("prev_year")}
                    >
                      Link prior year…
                    </button>
                  </li>
                ) : null}
              </ul>
              {linkType && (
                <form
                  className="mt-3 flex gap-2"
                  onSubmit={(e) => { e.preventDefault(); handleLink() }}
                >
                  <input
                    value={linkTarget}
                    onChange={(e) => setLinkTarget(e.target.value)}
                    placeholder="Target bill ID…"
                    className="flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                  <Button size="sm" type="submit" disabled={linking} className="h-7 text-xs">
                    {linking ? "…" : "Link"}
                  </Button>
                  <Button size="sm" variant="ghost" type="button" className="h-7 text-xs" onClick={() => setLinkType(null)}>
                    ✕
                  </Button>
                </form>
              )}
            </SidebarCard>

            <SidebarCard
              title="In the news"
              icon={<Newspaper className="h-3.5 w-3.5" />}
              action={
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={loadPressReleases}>
                  Load
                </Button>
              }
            >
              {pressReleases === null ? (
                <p className="text-xs text-muted-foreground">Click Load to fetch press releases.</p>
              ) : pressReleases.length === 0 ? (
                <p className="text-xs text-muted-foreground">No press releases found for this bill.</p>
              ) : (
                <ul className="space-y-2">
                  {pressReleases.map((pr) => (
                    <li key={pr.id}>
                      <a
                        href={pr.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block rounded-md border border-border bg-background p-2 text-xs hover:bg-secondary/40"
                      >
                        <p className="font-medium leading-snug">{pr.title}</p>
                        <p className="mt-0.5 text-muted-foreground">{pr.sourceName} · {pr.publishedAt}</p>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </SidebarCard>

            <SidebarCard
              title="Roll call votes"
              icon={<Landmark className="h-3.5 w-3.5" />}
              action={
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={loadRollCallVotes}>
                  Load
                </Button>
              }
            >
              {rollCallVotes === null ? (
                <p className="text-xs text-muted-foreground">Click Load to fetch recorded votes.</p>
              ) : rollCallVotes.length === 0 ? (
                <p className="text-xs text-muted-foreground">No recorded votes found for this bill.</p>
              ) : (
                <ul className="space-y-2">
                  {rollCallVotes.map((v) => (
                    <li key={v.id} className="rounded-md border border-border bg-background p-2 text-xs">
                      <div className="flex items-center gap-1.5 mb-0.5">
                        <span className="uppercase tracking-wider text-[10px] text-muted-foreground">{v.chamber}</span>
                        <span className="text-muted-foreground">·</span>
                        <span className="text-muted-foreground">Roll #{v.rollNumber}</span>
                        {v.result && (
                          <span className={`ml-auto rounded px-1.5 py-0.5 text-[10px] font-medium ${v.result === "Passed" ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" : "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400"}`}>
                            {v.result}
                          </span>
                        )}
                      </div>
                      {v.question && <p className="text-muted-foreground line-clamp-2">{v.question}</p>}
                      <div className="flex items-center gap-2 mt-1 text-[10px] text-muted-foreground">
                        {v.yea > 0 && <span className="text-green-600">Y {v.yea}</span>}
                        {v.nay > 0 && <span className="text-red-600">N {v.nay}</span>}
                        {v.voteDate && <span className="ml-auto">{v.voteDate}</span>}
                        {v.sourceUrl && (
                          <a href={v.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">record</a>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </SidebarCard>
          </aside>
        </div>
      </main>

      {isSubscribed && (
        <TopicDialog
          open={topicOpen}
          onOpenChange={setTopicOpen}
          versionId={newV.id}
          billId={bill.id}
          onAdd={(t) => setTopics((prev) => [...prev, t])}
        />
      )}
    </div>
  )
}

function LifecycleView({ bill, versions }: { bill: Bill; versions: BillVersion[] }) {
  // The steps this kind of measure can take (a simple resolution ends in its own
  // chamber). A failed or vetoed bill is done up to the furthest step it reached,
  // and the step its outcome stopped is marked.
  const ladder = ladderFor(bill.billType)
  const outcome = outcomeOf(bill.billType, bill.stage, bill.stageReached)
  const rank = (stage: string) => STAGES.findIndex((s) => s.key === stage)
  const currentIdx = Math.min(Math.max(rank(outcome ? outcome.reached : bill.stage), 0), ladder.length - 1)
  const stoppedIdx = outcome ? rank(outcome.stoppedAt) : -1

  // Map stage keys to version labels that match by name heuristic
  const stageVersions: Record<string, BillVersion | undefined> = {}
  for (const v of versions) {
    const lower = v.label.toLowerCase()
    if (lower.includes("introduced")) stageVersions["introduced"] = v
    else if (lower.includes("reported") || lower.includes("committee")) stageVersions["committee"] = v
    else if (lower.includes("engrossed") || lower.includes("passed")) stageVersions["passed_chamber"] = v
    else if (lower.includes("referred") || lower.includes("senate") || lower.includes("house"))
      stageVersions["other_chamber"] ??= v
    else if (lower.includes("conference") || lower.includes("agreed")) stageVersions["conference"] = v
    else if (lower.includes("enrolled") || lower.includes("presented")) stageVersions["presented"] = v
    else if (lower.includes("public law") || lower.includes("signed")) stageVersions["law"] = v
  }

  const STEP_DESCRIPTIONS: Record<BillStage, string> = {
    introduced: "Bill filed and referred to committee",
    committee: "Subcommittee markup and full committee vote",
    calendared: "Placed on its own chamber's calendar, awaiting floor time",
    passed_chamber: "Floor vote in originating chamber",
    other_chamber: "Referred to and acted on by second chamber",
    passed_both: "Both chambers passed it, not yet in one text",
    conference: "Bicameral negotiation to reconcile differences",
    cleared: "Both chambers agreed to one text",
    presented: "Enrolled bill presented to the President",
    law: "President signs; becomes public law",
  }
  const LIFECYCLE_STAGES = ladder.map((key) => ({
    key,
    label: rungLabel(key, bill.billType),
    desc: STEP_DESCRIPTIONS[key],
  }))

  // Phase O.3 — build govinfo and congress.gov PL links
  const plLinks = bill.publicLawNumber
    ? (() => {
        // publicLawNumber format: "118-31" → congress=118, lawNum=31
        const [congressNum, lawNum] = bill.publicLawNumber.split("-")
        if (!congressNum || !lawNum) return null
        const pdfUrl = `https://www.govinfo.gov/content/pkg/PLAW-${congressNum}publ${lawNum}/pdf/PLAW-${congressNum}publ${lawNum}.pdf`
        const htmUrl = `https://www.congress.gov/${congressNum}/plaws/publ${lawNum}/PLAW-${congressNum}publ${lawNum}.htm`
        return { pdfUrl, htmUrl }
      })()
    : null

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-border bg-card p-6 shadow-soft">
        <h3 className="mb-6 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Appropriations lifecycle
        </h3>
        <ol className="relative space-y-0 border-l border-border/60 pl-6">
          {LIFECYCLE_STAGES.map((stage, i) => {
            const stopped = i === stoppedIdx
            const done = i <= currentIdx
            const active = i === currentIdx && !outcome
            const v = stageVersions[stage.key]
            return (
              <li key={stage.key} className="pb-6 last:pb-0">
                <span
                  className={`absolute -left-2.5 flex h-5 w-5 items-center justify-center rounded-full border-2 ${
                    stopped
                      ? "border-destructive bg-destructive text-destructive-foreground"
                      : done
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card"
                  }`}
                >
                  {stopped && (
                    <svg className="h-3 w-3" viewBox="0 0 12 12" fill="none">
                      <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                    </svg>
                  )}
                  {done && (
                    <svg className="h-3 w-3" viewBox="0 0 12 12" fill="none">
                      <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                  )}
                </span>
                <div className={`ml-1 ${active ? "text-foreground" : done ? "text-foreground/70" : "text-muted-foreground"}`}>
                  <p className={`text-sm font-semibold ${stopped ? "text-destructive" : active ? "text-primary" : ""}`}>{stage.label}</p>
                  {stopped && outcome && (
                    <p className="mt-0.5 text-xs font-semibold uppercase tracking-wider text-destructive">{outcome.label}</p>
                  )}
                  <p className="mt-0.5 text-xs text-muted-foreground">{stage.desc}</p>
                  {v && (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Version: <span className="font-medium">{v.label}</span>
                      {v.date && <span> · {new Date(v.date).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })}</span>}
                      {v.congressUrl && done && (
                        <a href={v.congressUrl} target="_blank" rel="noopener noreferrer" className="ml-2 text-primary underline-offset-2 hover:underline">
                          Congress.gov ↗
                        </a>
                      )}
                    </p>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      </div>

      {/* Phase O.3 — Official Public Law links (shown when PL metadata is available) */}
      {plLinks && bill.publicLawNumber && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-5 dark:border-emerald-800 dark:bg-emerald-950/30">
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
            Official Public Law — {bill.publicLawNumber}
          </h3>
          <p className="mb-4 text-xs text-emerald-700 dark:text-emerald-400">
            The enrolled bill text was signed into law and published by the Office of the Federal Register
            in the Statutes at Large. These links point to the official published form.
          </p>
          <div className="flex flex-wrap gap-3">
            <a
              href={plLinks.pdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
            >
              <FileText className="h-3.5 w-3.5" />
              govinfo PDF
              <span className="text-[10px] opacity-70">↗</span>
            </a>
            <a
              href={plLinks.htmUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-50 dark:border-emerald-700 dark:bg-transparent dark:text-emerald-300 dark:hover:bg-emerald-950/50"
            >
              <FileText className="h-3.5 w-3.5" />
              Congress.gov HTM
              <span className="text-[10px] opacity-70">↗</span>
            </a>
          </div>
          {bill.statutesAtLargeCite && (
            <p className="mt-3 text-[11px] text-emerald-600 dark:text-emerald-500">
              Citation: {bill.statutesAtLargeCite}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function CompareView({
  billId, versions, baseId, newId, onBase, onNew, baseText, newText, loading, pairType = "xml-xml",
}: {
  billId: string
  versions: BillVersion[]
  baseId: string
  newId: string
  onBase: (v: string) => void
  onNew: (v: string) => void
  baseText: string
  newText: string
  loading?: boolean
  pairType?: "pdf-pdf" | "pdf-xml" | "xml-xml"
}) {
  // Filter govinfo-pdf rows from version picker — they are implementation details;
  // getBestDiffPair handles pairing with them transparently.
  const dropdownVersions = versions.filter((v) => v.source !== "govinfo-pdf")
  const [segs, setSegs] = useState<ReturnType<typeof diffWords>>([])
  const [computing, setComputing] = useState(false)
  const [tooLarge, setTooLarge] = useState(false)

  // Word-level LCS is O(n×m) — cap at ~40KB combined to avoid browser freeze
  const WORD_DIFF_MAX_CHARS = 40_000

  useEffect(() => {
    if (!baseText || !newText || baseId === newId) {
      setSegs([])
      setComputing(false)
      setTooLarge(false)
      return
    }
    if (baseText.length + newText.length > WORD_DIFF_MAX_CHARS) {
      setSegs([])
      setComputing(false)
      setTooLarge(true)
      return
    }
    setTooLarge(false)
    setComputing(true)
    setSegs([])
    // setTimeout(0) lets React paint the spinner before the blocking diff computation
    const id = setTimeout(() => {
      setSegs(diffWords(baseText, newText))
      setComputing(false)
    }, 0)
    return () => clearTimeout(id)
  }, [baseText, newText, baseId, newId])

  const stats = useMemo(() => {
    let added = 0, removed = 0
    for (const s of segs) {
      const words = s.text.trim().split(/\s+/).filter(Boolean).length
      if (s.type === "add") added += words
      else if (s.type === "remove") removed += words
    }
    return { added, removed }
  }, [segs])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4 shadow-soft">
        <div className="flex-1 min-w-[180px]">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">Base version</div>
          <Select value={baseId} onValueChange={onBase}>
            <SelectTrigger className="mt-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {dropdownVersions.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.label} · {new Date(v.date).toLocaleDateString("en-US", { timeZone: "UTC" })}
                  {v.kind && VERSION_KIND_WARNINGS[v.kind] && (
                    <span className="ml-2 text-xs italic text-muted-foreground">
                      ({VERSION_KIND_WARNINGS[v.kind]})
                    </span>
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <GitCompare className="mb-2 h-5 w-5 shrink-0 text-muted-foreground" />
        <div className="flex-1 min-w-[180px]">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">New version</div>
          <Select value={newId} onValueChange={onNew}>
            <SelectTrigger className="mt-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {dropdownVersions.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.label} · {new Date(v.date).toLocaleDateString("en-US", { timeZone: "UTC" })}
                  {v.kind && VERSION_KIND_WARNINGS[v.kind] && (
                    <span className="ml-2 text-xs italic text-muted-foreground">
                      ({VERSION_KIND_WARNINGS[v.kind]})
                    </span>
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex gap-2 text-xs">
          <span className="rounded-md bg-diff-add px-2 py-1 font-medium text-diff-add-foreground">
            +{stats.added} added
          </span>
          <span className="rounded-md bg-diff-remove px-2 py-1 font-medium text-diff-remove-foreground">
            −{stats.removed} removed
          </span>
        </div>
      </div>

      {(() => {
        const baseV = versions.find((v) => v.id === baseId)
        const newV  = versions.find((v) => v.id === newId)
        const PROCEDURAL_KINDS = new Set(["procedural_amendments", "procedural_summary"])
        const proceduralSide = PROCEDURAL_KINDS.has(baseV?.kind ?? "") ? baseV : PROCEDURAL_KINDS.has(newV?.kind ?? "") ? newV : null
        if (proceduralSide) {
          return (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
              <span className="font-semibold">⚠ Misleading comparison.</span>{" "}
              &quot;{proceduralSide.label}&quot; is an edit-instructions document, not full bill text.
              The diff measures a full bill against a procedural amendment document — most &quot;removed&quot; sections
              were not deleted; they simply are not present in the amendment file.
              Select two full-text versions to see how the bill actually changed.
            </div>
          )
        }
        return null
      })()}

      {loading ? (
        <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-8 text-sm text-muted-foreground shadow-soft">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading bill text…
        </div>
      ) : computing ? (
        <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-8 text-sm text-muted-foreground shadow-soft">
          <Loader2 className="h-4 w-4 animate-spin" /> Computing diff…
        </div>
      ) : tooLarge ? (
        <SectionDiffEmbed
          billId={billId}
          fromId={baseId}
          toId={newId}
          fromKind={versions.find((v) => v.id === baseId)?.kind ?? null}
          toKind={versions.find((v) => v.id === newId)?.kind ?? null}
          fromLabel={versions.find((v) => v.id === baseId)?.label}
          toLabel={versions.find((v) => v.id === newId)?.label}
          fromSource={versions.find((v) => v.id === baseId)?.source ?? null}
          toSource={versions.find((v) => v.id === newId)?.source ?? null}
          pairType={pairType}
        />
      ) : baseId === newId ? (
        <EmptyState
          icon={<GitCompare className="h-5 w-5" />}
          title="Pick two different versions"
          body="Choose a base and a new version to see what changed."
        />
      ) : (
        <article className="rounded-xl border border-border bg-card p-8 font-mono text-sm leading-[1.7] shadow-soft">
          {segs.map((s, i) =>
            s.type === "same" ? (
              <span key={i}>{s.text}</span>
            ) : s.type === "add" ? (
              <span key={i} className="rounded-sm bg-diff-add px-0.5 text-diff-add-foreground">
                {s.text}
              </span>
            ) : (
              <span key={i} className="rounded-sm bg-diff-remove px-0.5 text-diff-remove-foreground line-through decoration-diff-remove-foreground/40">
                {s.text}
              </span>
            )
          )}
        </article>
      )}
    </div>
  )
}

function PartyBadge({ party }: { party: "D" | "R" | "I" }) {
  if (party === "D") {
    return (
      <Badge className="border-transparent bg-blue-100 text-blue-700 hover:bg-blue-100">D</Badge>
    )
  }
  if (party === "R") {
    return (
      <Badge className="border-transparent bg-red-100 text-red-700 hover:bg-red-100">R</Badge>
    )
  }
  return (
    <Badge className="bg-secondary text-secondary-foreground hover:bg-secondary">I</Badge>
  )
}

function SidebarCard({
  title, children, action, icon,
}: {
  title: string
  children: React.ReactNode
  action?: React.ReactNode
  icon?: React.ReactNode
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-soft">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          {icon}{title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  )
}

function formatDollars(n: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n)
}

function FinancialSummaryView({
  loading, error, rows, total, sort, onSort, sameVersion, onLoad,
}: {
  loading: boolean
  error: string | null
  rows: Array<{ label: string; op: string; netDelta: number; summary: { fromAmounts: number[]; toAmounts: number[] } }> | null
  total: number | null
  sort: "label" | "delta"
  onSort: (s: "label" | "delta") => void
  sameVersion: boolean
  onLoad: () => void
}) {
  if (sameVersion) {
    return (
      <EmptyState
        icon={<span className="text-lg font-bold">$</span>}
        title="Pick two different versions"
        body="Select a base and a new version to compare financial figures."
      />
    )
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-border bg-card p-16">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-muted-foreground" />
        <span className="text-muted-foreground">Analyzing financial changes…</span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-6 text-sm text-destructive">
        {error}
      </div>
    )
  }

  if (!rows) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/50 p-12 text-center gap-3">
        <span className="text-3xl font-bold text-muted-foreground">$</span>
        <p className="text-sm text-muted-foreground">Click to compute financial changes.</p>
        <button
          onClick={onLoad}
          className="text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          Load now
        </button>
      </div>
    )
  }

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<span className="text-xl font-bold">$</span>}
        title="No financial changes found"
        body="No dollar amounts were detected in the changed sections."
      />
    )
  }

  const sorted = [...rows].sort((a, b) =>
    sort === "label" ? a.label.localeCompare(b.label) : b.netDelta - a.netDelta
  )

  return (
    <div className="rounded-xl border border-border bg-card shadow-soft overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-secondary/40">
            <tr>
              <th
                className="cursor-pointer px-4 py-3 text-left font-semibold text-muted-foreground hover:text-foreground"
                onClick={() => onSort("label")}
              >
                Section {sort === "label" && "▴"}
              </th>
              <th className="px-4 py-3 text-right font-semibold text-muted-foreground">From</th>
              <th className="px-4 py-3 text-right font-semibold text-muted-foreground">To</th>
              <th
                className="cursor-pointer px-4 py-3 text-right font-semibold text-muted-foreground hover:text-foreground"
                onClick={() => onSort("delta")}
              >
                Net change {sort === "delta" && "▴"}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {sorted.map((row, i) => {
              const fromSum = row.summary.fromAmounts.reduce((s, v) => s + v, 0)
              const toSum = row.summary.toAmounts.reduce((s, v) => s + v, 0)
              const delta = row.netDelta
              return (
                <tr key={i} className="hover:bg-secondary/20">
                  <td className="px-4 py-3 font-medium">{row.label}</td>
                  <td className="px-4 py-3 text-right font-mono text-muted-foreground">
                    {fromSum ? formatDollars(fromSum) : "—"}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-muted-foreground">
                    {toSum ? formatDollars(toSum) : "—"}
                  </td>
                  <td className={`px-4 py-3 text-right font-mono font-semibold ${delta > 0 ? "text-green-600 dark:text-green-400" : delta < 0 ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>
                    {delta > 0 ? "+" : ""}{formatDollars(delta)}
                  </td>
                </tr>
              )
            })}
          </tbody>
          <tfoot className="bg-secondary/40 font-semibold">
            <tr>
              <td className="px-4 py-3">Net total</td>
              <td />
              <td />
              <td className={`px-4 py-3 text-right font-mono ${total! > 0 ? "text-green-600 dark:text-green-400" : total! < 0 ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>
                {total! > 0 ? "+" : ""}{formatDollars(total ?? 0)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  )
}

const OP_COLORS: Record<DiffOp, string> = {
  added: "border-l-4 border-l-green-500 bg-green-50 dark:bg-green-950/20",
  removed: "border-l-4 border-l-red-500 bg-red-50 dark:bg-red-950/20",
  modified: "border-l-4 border-l-amber-400 bg-amber-50 dark:bg-amber-950/20",
  unchanged: "border-border bg-card",
  moved: "border-l-4 border-l-blue-400 bg-blue-50 dark:bg-blue-950/20",
}

const OP_LABEL: Record<DiffOp, string> = {
  added: "Added",
  removed: "Removed",
  modified: "Modified",
  unchanged: "Unchanged",
  moved: "Moved",
}

function SectionDiffView({
  loading, loadingMore, error, summary, items, hasMore, sameVersion, onLoad, onLoadMore, billId,
}: {
  loading: boolean
  loadingMore: boolean
  error: string | null
  summary: SectionDiffSummary | null
  items: SectionDiffItem[]
  hasMore: boolean
  sameVersion: boolean
  onLoad: () => void
  onLoadMore: () => void
  billId: string
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [fullBodies, setFullBodies] = useState<Record<string, { from: string | null; to: string | null }>>({})

  async function toggle(key: string, fromSectionId: string | null, toSectionId: string | null) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) { next.delete(key); return next }
      next.add(key)
      return next
    })
    if (fullBodies[key]) return
    const params = new URLSearchParams()
    if (fromSectionId) params.set("from", fromSectionId)
    if (toSectionId) params.set("to", toSectionId)
    if (!fromSectionId && !toSectionId) return
    try {
      const res = await fetch(`/api/bills/${billId}/section-bodies?${params}`)
      const data = await res.json()
      setFullBodies((prev) => ({ ...prev, [key]: { from: data.fromBody, to: data.toBody } }))
    } catch {
      // fall back to truncated preview
    }
  }

  if (sameVersion) {
    return (
      <EmptyState
        icon={<Layers className="h-5 w-5" />}
        title="Pick two different versions"
        body="Select a base and a new version to compare sections."
      />
    )
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-border bg-card p-16">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-muted-foreground" />
        <span className="text-muted-foreground">Computing section diff…</span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-6 text-sm text-destructive">
        {error}
      </div>
    )
  }

  if (!summary && items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/50 p-12 text-center gap-3">
        <Layers className="h-8 w-8 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">
          Click the Sections tab to compute a structural diff.
        </p>
        <button
          onClick={onLoad}
          className="text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          Load now
        </button>
      </div>
    )
  }

  if (items.length === 0 && summary) {
    return (
      <EmptyState
        icon={<Layers className="h-5 w-5" />}
        title="No changes detected"
        body="All sections appear identical between the selected versions."
      />
    )
  }

  const renderItem = (item: SectionDiffItem, i: number) => {
    const key = item.id ?? String(i)
    const isOpen = expanded.has(key)
    const sec = item.toSection ?? item.fromSection
    const heading = sec?.heading ?? sec?.matchPath.join(" › ") ?? "Section"
    const preview = sec?.body.slice(0, 200)
    const full = fullBodies[key]
    const fromBody = full?.from ?? item.fromSection?.body ?? null
    const toBody = full?.to ?? item.toSection?.body ?? null
    const bodyLoading = isOpen && !full && (item.fromSectionId || item.toSectionId)

    const precomputedSegs = item.wordSegments

    return (
      <div className="pb-3">
        <div className={`rounded-xl border shadow-soft ${OP_COLORS[item.op]}`}>
          <button
            className="w-full text-left p-4"
            onClick={() => toggle(key, item.fromSectionId ?? null, item.toSectionId ?? null)}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <span className="mb-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider">
                  {OP_LABEL[item.op]}
                  {item.similarity !== null && (
                    <span className="ml-1 font-normal">({Math.round(item.similarity * 100)}% similar)</span>
                  )}
                </span>
                <h4 className="font-serif text-base font-semibold leading-snug">{heading}</h4>
                {item.fromSection?.displayPath && item.op === "moved" && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    From: {item.fromSection.displayPath.join(" › ")}
                  </p>
                )}
                {!isOpen && preview && (
                  <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-muted-foreground">
                    {preview}{sec!.body.length > 200 ? "…" : ""}
                  </p>
                )}
              </div>
              <div className="shrink-0 text-muted-foreground pt-1">
                {isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </div>
            </div>
          </button>

          {isOpen && (
            <div className="border-t border-inherit px-4 pb-4 pt-3">
              {bodyLoading ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading full text…
                </div>
              ) : item.op === "modified" && (precomputedSegs ?? (fromBody && toBody)) ? (
                <div className="rounded-lg bg-muted/40 p-3 text-sm leading-relaxed font-mono whitespace-pre-wrap break-words">
                  {(precomputedSegs ?? diffWords(fromBody!, toBody!)).map((seg, si) => (
                    <span
                      key={si}
                      className={
                        seg.type === "add"
                          ? "bg-green-100 text-green-900 dark:bg-green-900/40 dark:text-green-200"
                          : seg.type === "remove"
                          ? "bg-red-100 text-red-900 line-through dark:bg-red-900/40 dark:text-red-200"
                          : ""
                      }
                    >
                      {seg.text}{" "}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-sm leading-relaxed whitespace-pre-wrap break-words text-foreground">
                  {toBody ?? fromBody}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {/* Summary bar */}
      {summary && (
        <div className="flex flex-wrap gap-2 text-xs">
          {(["added", "removed", "modified", "moved", "unchanged"] as DiffOp[]).map((op) =>
            summary[op] > 0 ? (
              <span key={op} className={`rounded-md px-2 py-1 font-medium ${OP_COLORS[op].replace(/border-l-4 border-l-\S+/, "").trim()}`}>
                {summary[op]} {OP_LABEL[op].toLowerCase()}
              </span>
            ) : null
          )}
        </div>
      )}

      {/* Windowed list — only renders visible rows */}
      <Virtuoso
        useWindowScroll
        data={items}
        endReached={() => { if (hasMore && !loadingMore) onLoadMore() }}
        itemContent={(index, item) => renderItem(item, index)}
        components={{
          Footer: () => loadingMore ? (
            <div className="flex items-center justify-center py-6 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading more sections…
            </div>
          ) : null,
        }}
      />
    </div>
  )
}

function EmptyState({
  icon, title, body,
}: {
  icon: React.ReactNode
  title: string
  body: string
}) {
  return (
    <div className="rounded-xl border border-dashed border-border bg-card/50 p-10 text-center">
      <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-md bg-secondary text-primary">
        {icon}
      </div>
      <h3 className="font-serif text-lg font-semibold">{title}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{body}</p>
    </div>
  )
}

function AiSummaryPanel({
  loading, error, summary, open, onOpen, onClose,
}: {
  loading: boolean
  error: string | null
  summary: DiffSummary | null
  open: boolean
  onOpen: () => void
  onClose: () => void
}) {
  if (!open) {
    return (
      <div className="mt-4">
        <button
          onClick={onOpen}
          className="flex items-center gap-2 text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          <Sparkles className="h-4 w-4" /> Generate AI summary of changes
        </button>
      </div>
    )
  }
  return (
    <div className="mt-4 rounded-xl border border-border bg-card p-5 shadow-soft">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          <Sparkles className="h-3.5 w-3.5" /> AI Summary
        </h3>
        <button onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground">✕</button>
      </div>
      {loading && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Summarizing changes…
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {summary && (
        <div className="space-y-3 text-sm">
          <p className="font-medium">{summary.headline}</p>
          {summary.keyChanges.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Key changes</p>
              <ul className="space-y-1 text-muted-foreground">
                {summary.keyChanges.map((c, i) => <li key={i}>• {c}</li>)}
              </ul>
            </div>
          )}
          {summary.dollarChanges.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Dollar changes</p>
              <ul className="space-y-1 text-muted-foreground">
                {summary.dollarChanges.map((c, i) => <li key={i}>• {c}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function AgencyView({
  agencyLabels, selectedAgency, agencyData, agencyLoading, onSelectAgency, billId: _billId,
}: {
  agencyLabels: string[] | null
  selectedAgency: string | null
  agencyData: {
    reportSections: { report: { label: string; chamber: string }; section: { body: string } }[]
    billSections: { id: string; heading: string | null; body: string }[]
    recurrence?: { count: number; congresses: { congress: number; billNumber: string; reportLabel: string; excerpt: string }[] }
  } | null
  agencyLoading: boolean
  onSelectAgency: (label: string) => void
  billId: string
}) {
  const [showHistory, setShowHistory] = useState(false)

  if (agencyLabels === null) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-border bg-card p-16">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-muted-foreground" />
        <span className="text-muted-foreground">Loading agency index…</span>
      </div>
    )
  }
  if (agencyLabels.length === 0) {
    return (
      <EmptyState
        icon={<Landmark className="h-5 w-5" />}
        title="No committee reports"
        body="Upload a committee report (House, Senate, or Conference) to see agency-level breakdowns."
      />
    )
  }
  return (
    <div className="space-y-4">
      <div className="flex items-end gap-3">
        <div className="flex-1">
          <p className="mb-1 text-xs uppercase tracking-wider text-muted-foreground">Select agency</p>
          <Select value={selectedAgency ?? ""} onValueChange={onSelectAgency}>
            <SelectTrigger>
              <SelectValue placeholder="Choose an agency…" />
            </SelectTrigger>
            <SelectContent>
              {agencyLabels.map((l) => (
                <SelectItem key={l} value={l}>{l}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {agencyLoading && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </div>
      )}

      {agencyData && !agencyLoading && (
        <div className="space-y-4">
          {agencyData.recurrence && agencyData.recurrence.count > 0 && (
            <div className="rounded-lg border border-border bg-secondary/40 px-4 py-3">
              <div className="flex items-center justify-between">
                <p className="text-sm">
                  <span className="font-semibold text-primary">{agencyData.recurrence.count} congress{agencyData.recurrence.count !== 1 ? "es" : ""}</span>
                  <span className="text-muted-foreground"> have report language for this agency.</span>
                </p>
                {agencyData.recurrence.congresses.length > 0 && (
                  <button
                    className="text-xs text-primary underline-offset-4 hover:underline"
                    onClick={() => setShowHistory((v) => !v)}
                  >
                    {showHistory ? "Hide history" : "View history"}
                  </button>
                )}
              </div>
              {showHistory && (
                <div className="mt-3 space-y-2">
                  {agencyData.recurrence.congresses.map((c) => (
                    <div key={c.congress} className="rounded-md border border-border bg-card p-3 text-xs">
                      <p className="font-semibold text-muted-foreground mb-1">{c.congress}th Congress · {c.billNumber} · {c.reportLabel}</p>
                      <p className="leading-relaxed text-muted-foreground">{c.excerpt}…</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Committee report language</p>
              {agencyData.reportSections.length === 0 ? (
                <p className="text-sm text-muted-foreground">No report sections for this agency.</p>
              ) : (
                <div className="space-y-3">
                  {agencyData.reportSections.map((rs, i) => (
                    <div key={i} className="rounded-lg border border-border bg-card p-4 text-sm">
                      <p className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        {rs.report.label} ({rs.report.chamber})
                      </p>
                      <p className="leading-relaxed text-muted-foreground">{rs.section.body.slice(0, 600)}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Bill text sections</p>
              {agencyData.billSections.length === 0 ? (
                <p className="text-sm text-muted-foreground">No matching bill sections found.</p>
              ) : (
                <div className="space-y-3">
                  {agencyData.billSections.map((s) => (
                    <div key={s.id} className="rounded-lg border border-border bg-card p-4 text-sm">
                      {s.heading && <p className="mb-1 font-medium">{s.heading}</p>}
                      <p className="leading-relaxed text-muted-foreground">{s.body.slice(0, 600)}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const CLASS_LABEL: Record<string, string> = {
  funding_opportunity: "Funding Opportunity",
  directive: "Directive",
  deadline: "Deadline",
  restriction: "Restriction",
  other: "Other",
}

const CLASS_COLOR: Record<string, string> = {
  funding_opportunity: "bg-green-50 border-green-200 text-green-800 dark:bg-green-950/30 dark:text-green-300",
  directive: "bg-blue-50 border-blue-200 text-blue-800 dark:bg-blue-950/30 dark:text-blue-300",
  deadline: "bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300",
  restriction: "bg-red-50 border-red-200 text-red-800 dark:bg-red-950/30 dark:text-red-300",
  other: "bg-secondary border-border text-secondary-foreground",
}

function OpportunitiesView({
  classifications, loading, isSubscribed, versionId: _versionId, billId: _billId2, onClassify,
}: {
  classifications: SectionClassification[] | null
  loading: boolean
  isSubscribed: boolean
  versionId: string
  billId: string
  onClassify: () => void
}) {
  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-border bg-card p-16">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-muted-foreground" />
        <span className="text-muted-foreground">Classifying sections with AI…</span>
      </div>
    )
  }

  if (classifications === null) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/50 p-12 text-center gap-3">
        <Tag className="h-8 w-8 text-muted-foreground" />
        <h3 className="font-serif text-lg font-semibold">Classify sections</h3>
        <p className="text-sm text-muted-foreground">
          AI labels each section as a funding opportunity, directive, deadline, or restriction.
        </p>
        {isSubscribed ? (
          <Button onClick={onClassify} className="bg-primary text-primary-foreground">
            <Sparkles className="mr-1.5 h-4 w-4" /> Classify now
          </Button>
        ) : (
          <Button asChild className="bg-primary text-primary-foreground">
            <Link href="/register">Sign up to classify</Link>
          </Button>
        )}
      </div>
    )
  }

  const opportunities = classifications.filter((c) => c.label === "funding_opportunity")
  const others = classifications.filter((c) => c.label !== "funding_opportunity" && c.label !== "other")

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex gap-3 text-xs">
          {Object.entries(CLASS_LABEL).filter(([k]) => k !== "other").map(([k, v]) => {
            const count = classifications.filter((c) => c.label === k).length
            return count > 0 ? (
              <span key={k} className={`rounded-md border px-2 py-1 font-medium ${CLASS_COLOR[k]}`}>
                {count} {v}
              </span>
            ) : null
          })}
        </div>
        {isSubscribed && (
          <Button size="sm" variant="outline" onClick={onClassify}>
            <Sparkles className="mr-1.5 h-3.5 w-3.5" /> Re-classify
          </Button>
        )}
      </div>

      {opportunities.length > 0 && (
        <div>
          <h3 className="mb-3 text-sm font-semibold">Funding opportunities ({opportunities.length})</h3>
          <ClassificationList items={opportunities} />
        </div>
      )}

      {others.length > 0 && (
        <div>
          <h3 className="mb-3 text-sm font-semibold">Other classifications</h3>
          <ClassificationList items={others} />
        </div>
      )}

      {classifications.length === 0 && (
        <EmptyState
          icon={<Tag className="h-5 w-5" />}
          title="No classifications found"
          body="The AI didn't find notable funding opportunities, directives, or restrictions in this version."
        />
      )}
    </div>
  )
}

function ClassificationList({ items }: { items: SectionClassification[] }) {
  return (
    <ul className="space-y-2">
      {items.map((c, i) => (
        <li key={i} className={`rounded-lg border p-3 text-sm ${CLASS_COLOR[c.label]}`}>
          <div className="flex items-center justify-between">
            <span className="font-medium">{CLASS_LABEL[c.label]}</span>
            <span className="text-xs opacity-70">{Math.round(c.confidence * 100)}% confidence</span>
          </div>
          <p className="mt-0.5 text-xs opacity-80 font-mono">{c.sectionId.slice(0, 8)}…</p>
        </li>
      ))}
    </ul>
  )
}
