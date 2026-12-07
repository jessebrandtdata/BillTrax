import { query, queryOne, execute, pool } from "./db"
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise"
import type { Bill, BillType, Amendment } from "@/types"
import type { StageValue } from "@/lib/stages"
import type { MoneyBillKind } from "@/lib/money-bills"
import { classifyVersionKind, type VersionKind } from "@/lib/version-kind"
import { WAREHOUSE_SOURCE } from "@/lib/warehouse-map"

export interface BillRow {
  id: string
  number: string
  title: string
  short_title: string | null
  congress: number
  chamber: string
  bill_type: string
  sponsor: string | null
  introduced: string | null
  status: string
  stage: string
  summary: string | null
  related_bill_id: string | null
  prev_year_bill_id: string | null
  money_bill_kind: string | null
  fiscal_year: string | null
  appropriations_subcommittee: string | null
  classified_by: string | null
  /** 'spicygov' for a bill the warehouse import wrote (migration 024) */
  source: string | null
  /** For a failed or vetoed bill, the furthest stage it reached (migration 024) */
  stage_reached: string | null
  created_at: number
  // Phase O — Public Law metadata (migration 022)
  public_law_number: string | null
  statutes_at_large_cite: string | null
  signed_date: string | null
}

// Metadata-only row — text and xml are excluded from list queries (lazy-loaded)
export interface VersionRow {
  id: string
  bill_id: string
  label: string
  version_code: string | null
  date: string | null
  source: string
  is_base: number
  congress_url: string | null
  created_at: number
  kind: string | null
  uploaded_by_user_id: string | null
  aligned_to_congress_bill_id: string | null
  equivalent_xml_version_id: string | null
}

const VERSION_META_COLS =
  "id, bill_id, label, version_code, date, source, is_base, congress_url, created_at, kind, uploaded_by_user_id, aligned_to_congress_bill_id, equivalent_xml_version_id"

/**
 * Privacy visibility clause for bill_versions rows.
 *
 * A row is visible if:
 *   - uploaded_by_user_id IS NULL  (public / authoritative version), OR
 *   - uploaded_by_user_id = viewerUserId  (owner viewing their own upload)
 *
 * Pass viewerUserId = null for anonymous visitors (they see only public rows).
 * The table alias defaults to "bv"; override when the query uses a different alias.
 */
function visibilityClause(viewerUserId: string | null, alias = "bv"): { sql: string; params: unknown[] } {
  if (viewerUserId) {
    return {
      sql: `(${alias}.uploaded_by_user_id IS NULL OR ${alias}.uploaded_by_user_id = ?)`,
      params: [viewerUserId],
    }
  }
  return { sql: `${alias}.uploaded_by_user_id IS NULL`, params: [] }
}

function rowsToBill(row: BillRow, versions: VersionRow[]): Bill {
  const today = new Date().toISOString().slice(0, 10)
  const billVersions = versions.map((v) => ({
    id: v.id,
    label: v.label,
    date: v.date ?? row.introduced ?? today,
    text: "",
    versionCode: v.version_code ?? null,
    kind: (v.kind as import("@/lib/version-kind").VersionKind | null) ?? null,
    isBase: v.is_base === 1,
    isNew: versions.length > 1 && v === versions[versions.length - 1],
    source: (v.source as "congress" | "upload" | "govinfo" | "govinfo-pdf") ?? "congress",
    congressUrl: v.congress_url ?? null,
    uploadedByUserId: v.uploaded_by_user_id ?? null,
    alignedToCongressBillId: v.aligned_to_congress_bill_id ?? null,
    equivalentXmlVersionId: v.equivalent_xml_version_id ?? null,
  }))

  return {
    id: row.id,
    number: row.number,
    title: row.title,
    shortTitle: row.short_title ?? row.title,
    congress: row.congress,
    chamber: row.chamber as "house" | "senate",
    billType: row.bill_type as BillType,
    sponsor: row.sponsor ?? "Unknown",
    introduced: row.introduced ?? today,
    status: row.status,
    stage: row.stage as StageValue,
    stageReached: row.stage_reached ?? undefined,
    summary: row.summary ?? "",
    relatedBillId: row.related_bill_id ?? undefined,
    previousYearBillId: row.prev_year_bill_id ?? undefined,
    publicLawNumber: row.public_law_number ?? undefined,
    statutesAtLargeCite: row.statutes_at_large_cite ?? undefined,
    signedDate: row.signed_date ?? undefined,
    versions:
      billVersions.length > 0
        ? billVersions
        : [
            {
              id: "placeholder",
              label: "Introduced",
              date: row.introduced ?? today,
              text: "",
              isBase: true,
            },
          ],
    topics: [],
    amendments: [],
  }
}

// ---------------------------------------------------------------------------
// Catalog reads (anonymous-accessible)
// ---------------------------------------------------------------------------
export async function getCatalogBills(filter?: {
  congress?: number
  chamber?: string
  query?: string
  viewerUserId?: string | null
  /** Phase O.5 — when true, filter to enacted bills (stage='law' AND public_law_number IS NOT NULL) */
  enactedOnly?: boolean
}): Promise<Bill[]> {
  const viewerUserId = filter?.viewerUserId ?? null
  // Build the visibility clause once — used in both the EXISTS filter and the
  // version batch-fetch below. Alias "bv" matches the subquery below.
  const { sql: visSql, params: visParams } = visibilityClause(viewerUserId)

  // Exclude "empty-shell" bills: bills whose only versions are private uploads
  // belonging to another user.  The viewer must be able to see at least one
  // version or the bill should not appear in their catalog.
  let sql = `SELECT * FROM bills WHERE EXISTS (
    SELECT 1 FROM bill_versions bv
    WHERE bv.bill_id = bills.id AND ${visSql}
  )`
  const params: unknown[] = [...visParams]

  if (filter?.congress) {
    sql += " AND congress = ?"
    params.push(filter.congress)
  }
  if (filter?.chamber) {
    sql += " AND chamber = ?"
    params.push(filter.chamber)
  }
  if (filter?.query) {
    sql += " AND (title LIKE ? OR number LIKE ?)"
    params.push(`%${filter.query}%`, `%${filter.query}%`)
  }
  if (filter?.enactedOnly) {
    // Phase O.5: enacted bills only — stage='law' and a PL number is known
    sql += " AND stage = 'law' AND public_law_number IS NOT NULL"
  }

  sql += " ORDER BY created_at DESC"
  const rows = await query<BillRow>(sql, params)
  if (rows.length === 0) return []

  // Batch-fetch all versions for these bills in a single query to avoid N+1.
  // visSql / visParams reused from the EXISTS filter above (same viewerUserId).
  const placeholders = rows.map(() => "?").join(",")
  const versionRows = await query<VersionRow>(
    `SELECT ${VERSION_META_COLS} FROM bill_versions bv
     WHERE bv.bill_id IN (${placeholders})
       AND ${visSql}
     ORDER BY IFNULL(NULLIF(bv.date, ''), '9999') ASC`,
    [...rows.map((r) => r.id), ...visParams]
  )
  const versionsByBill = new Map<string, VersionRow[]>()
  for (const v of versionRows) {
    if (!versionsByBill.has(v.bill_id)) versionsByBill.set(v.bill_id, [])
    versionsByBill.get(v.bill_id)!.push(v)
  }
  return rows.map((row) => rowsToBill(row, versionsByBill.get(row.id) ?? []))
}

// ---------------------------------------------------------------------------
// Money-bill queries
// ---------------------------------------------------------------------------
export interface MoneyBillSummaryRow {
  id: string
  number: string
  title: string
  congress: number
  chamber: string
  bill_type: string
  stage: string
  stage_reached: string | null
  status: string
  money_bill_kind: MoneyBillKind
  fiscal_year: string | null
  appropriations_subcommittee: string | null
  introduced: string | null
}

export async function getMoneyBills(filter?: {
  congress?: number
  fiscalYear?: string
}): Promise<Record<MoneyBillKind, MoneyBillSummaryRow[]>> {
  let sql = `
    SELECT id, number, title, congress, chamber, bill_type, stage, stage_reached, status,
           money_bill_kind, fiscal_year, appropriations_subcommittee, introduced
    FROM bills
    WHERE money_bill_kind IS NOT NULL
  `
  const params: unknown[] = []
  if (filter?.congress) {
    sql += " AND congress = ?"
    params.push(filter.congress)
  }
  if (filter?.fiscalYear) {
    sql += " AND fiscal_year = ?"
    params.push(filter.fiscalYear)
  }
  sql += " ORDER BY appropriations_subcommittee IS NULL, appropriations_subcommittee, chamber, number"

  const rows = await query<MoneyBillSummaryRow>(sql, params)

  const out: Record<MoneyBillKind, MoneyBillSummaryRow[]> = {
    regular_appropriations: [],
    continuing_resolution: [],
    omnibus: [],
    supplemental: [],
    rescission: [],
    reconciliation: [],
    ndaa: [],
    other_money: [],
  }
  for (const r of rows) {
    out[r.money_bill_kind].push(r)
  }
  return out
}

/**
 * Returns the 12 regular appropriations subcommittees as rows, each with the
 * House and Senate companion bill (if present).
 */
export const APPROPRIATIONS_SUBCOMMITTEES = [
  "Agriculture, Rural Development, FDA",
  "Commerce, Justice, Science",
  "Defense",
  "Energy and Water Development",
  "Financial Services and General Government",
  "Homeland Security",
  "Interior, Environment",
  "Labor, HHS, Education",
  "Legislative Branch",
  "Military Construction, Veterans Affairs",
  "State, Foreign Operations",
  "Transportation, HUD",
] as const

export interface SubcommitteeRow {
  subcommittee: string
  house: MoneyBillSummaryRow | null
  senate: MoneyBillSummaryRow | null
}

export async function getAppropriationsGrid(filter?: {
  congress?: number
  fiscalYear?: string
}): Promise<SubcommitteeRow[]> {
  let sql = `
    SELECT id, number, title, congress, chamber, bill_type, stage, stage_reached, status,
           money_bill_kind, fiscal_year, appropriations_subcommittee, introduced
    FROM bills
    WHERE money_bill_kind = 'regular_appropriations'
  `
  const params: unknown[] = []
  if (filter?.congress) {
    sql += " AND congress = ?"
    params.push(filter.congress)
  }
  if (filter?.fiscalYear) {
    sql += " AND fiscal_year = ?"
    params.push(filter.fiscalYear)
  }
  const rows = await query<MoneyBillSummaryRow>(sql, params)

  return APPROPRIATIONS_SUBCOMMITTEES.map((sub) => ({
    subcommittee: sub,
    house: rows.find((r) => r.appropriations_subcommittee === sub && r.chamber === "house") ?? null,
    senate: rows.find((r) => r.appropriations_subcommittee === sub && r.chamber === "senate") ?? null,
  }))
}

export async function getEnactedAppropriationsCount(filter?: {
  congress?: number
  fiscalYear?: string
}): Promise<{ enacted: number; total: number }> {
  let sql = `
    SELECT stage FROM bills
    WHERE money_bill_kind = 'regular_appropriations'
  `
  const params: unknown[] = []
  if (filter?.congress) { sql += " AND congress = ?"; params.push(filter.congress) }
  if (filter?.fiscalYear) { sql += " AND fiscal_year = ?"; params.push(filter.fiscalYear) }
  const rows = await query<{ stage: string }>(sql, params)
  const enacted = rows.filter((r) => r.stage === "law").length
  return { enacted, total: 12 }
}

export async function getCatalogBillById(
  id: string,
  viewerUserId?: string | null,
  includeRenderingVariants: boolean = false
): Promise<Bill | null> {
  const row = await queryOne<BillRow>("SELECT * FROM bills WHERE id = ?", [id])
  if (!row) return null
  const { sql: visSql, params: visParams } = visibilityClause(viewerUserId ?? null)
  // γ.7.5a: govinfo-pdf rows are rendering variants (implementation detail for
  // the diff engine). Exclude them from the public reading/catalog view by default.
  // The dashboard Compare page passes includeRenderingVariants=true so it can
  // display the govinfo-pdf version when building the diff pair.
  const variantFilter = includeRenderingVariants ? "" : "AND bv.source <> 'govinfo-pdf'"
  const versions = await query<VersionRow>(
    `SELECT ${VERSION_META_COLS} FROM bill_versions bv
     WHERE bv.bill_id = ? AND ${visSql} ${variantFilter}
     ORDER BY IFNULL(NULLIF(bv.date, ''), '9999') ASC`,
    [row.id, ...visParams]
  )
  return rowsToBill(row, versions)
}

// Pick a "best" default version pair for the bill detail page: the most recent
// cached diff whose to_version is the latest, with at least one non-unchanged
// item. Avoids defaulting users into a pair with zero changes (e.g. when
// Introduced and Engrossed are byte-identical for short bills).
//
// viewerUserId: if provided, uploaded versions owned by that user are eligible
// as pair candidates. Private uploads from other users are excluded.
//
// γ.7.4 — pairType field:
//   "pdf-pdf": viewer has an upload AND a govinfo-pdf version exists for the
//              same logical version → pair them for maximum fidelity.
//   "pdf-xml": viewer has an upload but no govinfo-pdf twin is available →
//              fall back to pairing with the latest XML version.
//   "xml-xml": no viewer upload involved; normal XML↔XML pairing.
export async function getBestDiffPair(
  billId: string,
  viewerUserId?: string | null
): Promise<{ fromId: string; toId: string; isFullTextPair: boolean; pairType: "pdf-pdf" | "pdf-xml" | "xml-xml" } | null> {
  const viewer = viewerUserId ?? null

  // ── γ.7.4: PDF↔PDF preference ─────────────────────────────────────────────
  // If the viewer has their own upload for this bill, prefer pairing it against
  // the govinfo-pdf twin of the latest full-text XML version.
  if (viewer) {
    const uploadRow = await queryOne<{ id: string }>(
      `SELECT id FROM bill_versions
       WHERE bill_id = ? AND source = 'upload' AND uploaded_by_user_id = ?
       ORDER BY created_at DESC
       LIMIT 1`,
      [billId, viewer]
    )
    if (uploadRow) {
      // Check for a govinfo-pdf twin of the latest full-text XML version
      const govinfoPdfRow = await queryOne<{ id: string }>(
        `SELECT bv_pdf.id
         FROM bill_versions bv_pdf
         JOIN bill_versions bv_xml ON bv_xml.id = bv_pdf.equivalent_xml_version_id
         WHERE bv_pdf.bill_id = ?
           AND bv_pdf.source = 'govinfo-pdf'
           AND bv_pdf.uploaded_by_user_id IS NULL
           AND bv_xml.kind = 'full_text'
           AND bv_xml.source IN ('congress', 'govinfo')
           AND bv_xml.uploaded_by_user_id IS NULL
         ORDER BY bv_xml.created_at DESC
         LIMIT 1`,
        [billId]
      )
      if (govinfoPdfRow) {
        return {
          fromId: uploadRow.id,
          toId: govinfoPdfRow.id,
          isFullTextPair: true,
          pairType: "pdf-pdf",
        }
      }
      // govinfo-pdf not available → pair upload with latest XML full-text
      const xmlRow = await queryOne<{ id: string }>(
        `SELECT id FROM bill_versions
         WHERE bill_id = ?
           AND source IN ('congress', 'govinfo')
           AND kind = 'full_text'
           AND uploaded_by_user_id IS NULL
         ORDER BY created_at DESC
         LIMIT 1`,
        [billId]
      )
      if (xmlRow) {
        return {
          fromId: uploadRow.id,
          toId: xmlRow.id,
          isFullTextPair: true,
          pairType: "pdf-xml",
        }
      }
    }
  }

  // ── XML↔XML fallback (original behavior) ──────────────────────────────────
  const PROCEDURAL = ["procedural_amendments", "procedural_summary"]
  const phProcedural = PROCEDURAL.map(() => "?").join(",")
  const { sql: visTo,   params: pTo   } = visibilityClause(viewer, "bv_to")
  const { sql: visFrom, params: pFrom } = visibilityClause(viewer, "bv_from")

  // §1b posture: PL versions are never diff anchors. ENR is the canonical
  // content of what became law; PL is metadata + a link. Excluding PL here
  // prevents the asymmetric-pair O(N×M) timeout surfaced in Task #9 (NDAA
  // 118-hr-2670: enrolled-bill=988 sections vs public-law=1 section).
  const nonProceduralRows = await query<{ from_version: string; to_version: string }>(
    `SELECT sd.from_version, sd.to_version
     FROM section_diffs sd
     JOIN bill_versions bv_to   ON bv_to.id   = sd.to_version
     JOIN bill_versions bv_from ON bv_from.id = sd.from_version
     WHERE bv_to.bill_id = ?
       AND (bv_to.kind   IS NULL OR bv_to.kind   NOT IN (${phProcedural}))
       AND (bv_from.kind IS NULL OR bv_from.kind NOT IN (${phProcedural}))
       AND bv_to.version_code != 'public-law'
       AND bv_from.version_code != 'public-law'
       AND ${visTo}
       AND ${visFrom}
       AND EXISTS (
         SELECT 1 FROM section_diff_items sdi
         WHERE sdi.diff_id = sd.id AND sdi.op <> 'unchanged'
       )
     ORDER BY IFNULL(NULLIF(bv_to.date, ''), '9999') DESC,
              sd.created_at DESC
     LIMIT 1`,
    [billId, ...PROCEDURAL, ...PROCEDURAL, ...pTo, ...pFrom]
  )
  if (nonProceduralRows[0]) {
    return {
      fromId: nonProceduralRows[0].from_version,
      toId: nonProceduralRows[0].to_version,
      isFullTextPair: true,
      pairType: "xml-xml",
    }
  }

  // Fallback: any pair with changes (pre-α behavior, used when no clean pair exists).
  // PL still excluded per §1b posture.
  const { sql: visAny, params: pAny } = visibilityClause(viewer, "bv")
  const anyRows = await query<{ from_version: string; to_version: string }>(
    `SELECT sd.from_version, sd.to_version
     FROM section_diffs sd
     JOIN bill_versions bv ON bv.id = sd.to_version
     JOIN bill_versions bv_f ON bv_f.id = sd.from_version
     WHERE bv.bill_id = ?
       AND bv.version_code != 'public-law'
       AND bv_f.version_code != 'public-law'
       AND ${visAny}
       AND EXISTS (
         SELECT 1 FROM section_diff_items sdi
         WHERE sdi.diff_id = sd.id AND sdi.op <> 'unchanged'
       )
     ORDER BY IFNULL(NULLIF(bv.date, ''), '9999') DESC,
              sd.created_at DESC
     LIMIT 1`,
    [billId, ...pAny]
  )
  return anyRows[0]
    ? { fromId: anyRows[0].from_version, toId: anyRows[0].to_version, isFullTextPair: false, pairType: "xml-xml" }
    : null
}

// ---------------------------------------------------------------------------
// Subscription management
// ---------------------------------------------------------------------------
export interface Subscription {
  id: string
  userId: string
  billId: string
  baselineVersionId: string | null
  createdAt: number
}

export async function getSubscribedBillsForUser(userId: string): Promise<Bill[]> {
  const rows = await query<BillRow>(
    `SELECT b.* FROM bills b
     JOIN user_subscriptions us ON us.bill_id = b.id
     WHERE us.user_id = ?
     ORDER BY b.created_at DESC`,
    [userId]
  )

  const { sql: visSql, params: visParams } = visibilityClause(userId)
  return Promise.all(
    rows.map(async (row) => {
      const versions = await query<VersionRow>(
        `SELECT ${VERSION_META_COLS} FROM bill_versions bv
         WHERE bv.bill_id = ? AND ${visSql}
         ORDER BY IFNULL(NULLIF(bv.date, ''), '9999') ASC`,
        [row.id, ...visParams]
      )
      return rowsToBill(row, versions)
    })
  )
}

export async function getSubscriptionForUser(
  userId: string,
  billId: string
): Promise<Subscription | null> {
  const row = await queryOne<{
    id: string
    user_id: string
    bill_id: string
    baseline_version_id: string | null
    created_at: number
  }>(
    "SELECT * FROM user_subscriptions WHERE user_id = ? AND bill_id = ?",
    [userId, billId]
  )
  if (!row) return null
  return {
    id: row.id,
    userId: row.user_id,
    billId: row.bill_id,
    baselineVersionId: row.baseline_version_id,
    createdAt: row.created_at,
  }
}

export async function subscribeUserToBill(userId: string, billId: string): Promise<void> {
  const id = crypto.randomUUID()
  await execute(
    "INSERT IGNORE INTO user_subscriptions (id, user_id, bill_id, created_at) VALUES (?,?,?,?)",
    [id, userId, billId, Date.now()]
  )
}

export async function unsubscribeUserFromBill(userId: string, billId: string): Promise<void> {
  await execute(
    "DELETE FROM user_subscriptions WHERE user_id = ? AND bill_id = ?",
    [userId, billId]
  )
}

// ---------------------------------------------------------------------------
// Catalog ingest (idempotent)
// ---------------------------------------------------------------------------
export async function ingestCatalogBill(data: {
  congress: number
  billType: string
  number: string
  title: string
  shortTitle?: string | null
  chamber?: string
  sponsor?: string | null
  introduced?: string | null
  status?: string
  stage?: string
  summary?: string | null
  moneyBillKind?: string | null
  fiscalYear?: string | null
  appropriationsSubcommittee?: string | null
  classifiedBy?: string | null
  /** 'spicygov' when the warehouse import writes the bill */
  source?: string | null
  /** For a failed or vetoed bill, the furthest stage it reached */
  stageReached?: string | null
  /** Phase O — set when the bill became law */
  publicLawNumber?: string | null
  signedDate?: string | null
  statutesAtLargeCite?: string | null
}): Promise<string> {
  const id = crypto.randomUUID()
  const now = Date.now()
  const classifyTs = data.classifiedBy ? now : null

  await execute(
    `INSERT INTO bills
       (id, number, title, short_title, congress, chamber, bill_type,
        sponsor, introduced, status, stage, summary,
        money_bill_kind, fiscal_year, appropriations_subcommittee,
        classified_by, classified_at, source, stage_reached,
        public_law_number, signed_date, statutes_at_large_cite,
        created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE
       title       = VALUES(title),
       short_title = VALUES(short_title),
       sponsor     = COALESCE(VALUES(sponsor), sponsor),
       introduced  = COALESCE(VALUES(introduced), introduced),
       status      = VALUES(status),
       -- A bill the warehouse import wrote keeps the warehouse's stage until the
       -- next import; other sources only guess the stage. (MySQL applies these
       -- assignments left to right, so both read the row's source before its update.)
       stage         = IF(source <=> ? AND NOT (VALUES(source) <=> ?), stage, VALUES(stage)),
       stage_reached = IF(source <=> ? AND NOT (VALUES(source) <=> ?), stage_reached, VALUES(stage_reached)),
       money_bill_kind             = COALESCE(VALUES(money_bill_kind), money_bill_kind),
       fiscal_year                 = COALESCE(VALUES(fiscal_year), fiscal_year),
       appropriations_subcommittee = COALESCE(VALUES(appropriations_subcommittee), appropriations_subcommittee),
       classified_by               = COALESCE(VALUES(classified_by), classified_by),
       classified_at               = COALESCE(VALUES(classified_at), classified_at),
       source                      = COALESCE(VALUES(source), source),
       public_law_number           = COALESCE(VALUES(public_law_number), public_law_number),
       signed_date                 = COALESCE(VALUES(signed_date), signed_date),
       statutes_at_large_cite      = COALESCE(VALUES(statutes_at_large_cite), statutes_at_large_cite)`,
    [
      id,
      data.number,
      data.title,
      data.shortTitle ?? null,
      data.congress,
      data.chamber ?? "house",
      data.billType,
      data.sponsor ?? null,
      data.introduced ?? null,
      data.status ?? "Introduced",
      data.stage ?? "introduced",
      data.summary ?? null,
      data.moneyBillKind ?? null,
      data.fiscalYear ?? null,
      data.appropriationsSubcommittee ?? null,
      data.classifiedBy ?? null,
      classifyTs,
      data.source ?? null,
      data.stageReached ?? null,
      data.publicLawNumber ?? null,
      data.signedDate ?? null,
      data.statutesAtLargeCite ?? null,
      now,
      WAREHOUSE_SOURCE,
      WAREHOUSE_SOURCE,
      WAREHOUSE_SOURCE,
      WAREHOUSE_SOURCE,
    ]
  )

  const row = await queryOne<{ id: string }>(
    "SELECT id FROM bills WHERE congress = ? AND bill_type = ? AND number = ?",
    [data.congress, data.billType, data.number]
  )
  return row!.id
}

export async function addVersionToCatalogBill(data: {
  billId: string
  versionCode: string
  label: string
  date?: string | null
  text?: string
  xml?: string | null
  source?: "congress" | "upload" | "govinfo" | "govinfo-pdf"
  congressUrl?: string | null
  cleanupApplied?: import("@/lib/pdf-normalize").PdfCleanupRecord | null
  uploadedByUserId?: string | null
  alignedToCongressBillId?: string | null
  /** Stored as given instead of classifying the text (the warehouse states it). */
  kind?: VersionKind
}, conn: Pool | PoolConnection = pool): Promise<string> {
  const id = crypto.randomUUID()
  const kind = data.kind ?? classifyVersionKind({
    version_code: data.versionCode,
    body_bytes: (data.text ?? "").length,
  })
  const [result] = await conn.execute<ResultSetHeader>(
    `INSERT IGNORE INTO bill_versions
       (id, bill_id, label, version_code, date, text, xml, source, is_base, congress_url, created_at, kind, cleanup_applied, uploaded_by_user_id, aligned_to_congress_bill_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      data.billId,
      data.label,
      data.versionCode,
      data.date || null,
      data.text ?? "",
      data.xml ?? null,
      data.source ?? "congress",
      0,
      data.congressUrl ?? null,
      Date.now(),
      kind,
      data.cleanupApplied ? JSON.stringify(data.cleanupApplied) : null,
      data.uploadedByUserId ?? null,
      data.alignedToCongressBillId ?? null,
    ]
  )

  if (result.affectedRows === 0) {
    // Row already existed — use existing ID
    const [rows] = await conn.execute<RowDataPacket[]>(
      "SELECT id FROM bill_versions WHERE bill_id = ? AND version_code = ?",
      [data.billId, data.versionCode]
    )
    return rows[0].id as string
  }
  return id
}

/**
 * Update the label of a bill_versions row that the authenticated user owns.
 * Returns false if the version is not found or is not owned by the user.
 */
export async function updateVersionLabel(
  versionId: string,
  userId: string,
  newLabel: string
): Promise<boolean> {
  const result = await execute(
    "UPDATE bill_versions SET label = ? WHERE id = ? AND uploaded_by_user_id = ?",
    [newLabel, versionId, userId]
  )
  return result.affectedRows > 0
}

export async function setBaselineVersion(billId: string, versionId: string): Promise<void> {
  await execute(
    "UPDATE bill_versions SET is_base = 0 WHERE bill_id = ?",
    [billId]
  )
  await execute(
    "UPDATE bill_versions SET is_base = 1 WHERE id = ? AND bill_id = ?",
    [versionId, billId]
  )
}

// ---------------------------------------------------------------------------
// Per-user queries (legacy — used by existing dashboard until 0B lands)
// ---------------------------------------------------------------------------
export async function getBillsForUser(userId: string): Promise<Bill[]> {
  const rows = await query<BillRow>(
    `SELECT b.* FROM bills b
     JOIN user_subscriptions us ON us.bill_id = b.id
     WHERE us.user_id = ?
     ORDER BY b.created_at DESC`,
    [userId]
  )

  const { sql: visSql, params: visParams } = visibilityClause(userId)
  return Promise.all(
    rows.map(async (row) => {
      const versions = await query<VersionRow>(
        `SELECT ${VERSION_META_COLS} FROM bill_versions bv
         WHERE bv.bill_id = ? AND ${visSql}
         ORDER BY IFNULL(NULLIF(bv.date, ''), '9999') ASC`,
        [row.id, ...visParams]
      )
      return rowsToBill(row, versions)
    })
  )
}

export async function getBillByIdForUser(id: string, userId: string): Promise<Bill | null> {
  const row = await queryOne<BillRow>(
    `SELECT b.* FROM bills b
     JOIN user_subscriptions us ON us.bill_id = b.id
     WHERE b.id = ? AND us.user_id = ?`,
    [id, userId]
  )
  if (!row) return null

  const { sql: visSql, params: visParams } = visibilityClause(userId)
  // Include govinfo-pdf rendering variants so pairTypeFor in BillDetailClient
  // can detect whether a govinfo-pdf twin exists for the selected XML version.
  const versions = await query<VersionRow>(
    `SELECT ${VERSION_META_COLS} FROM bill_versions bv
     WHERE bv.bill_id = ? AND ${visSql}
     ORDER BY IFNULL(NULLIF(bv.date, ''), '9999') ASC`,
    [row.id, ...visParams]
  )
  return rowsToBill(row, versions)
}

// ---------------------------------------------------------------------------
// Mutation helpers (used by the existing import flow until 0F lands)
// ---------------------------------------------------------------------------
export async function createBillWithVersion(data: {
  userId: string
  number: string
  title: string
  shortTitle: string | null
  congress: number
  chamber: "house" | "senate"
  billType: string
  sponsor: string | null
  introduced: string | null
  status: string
  stage: string
  summary: string | null
  relatedBillId: string | null
  prevYearBillId: string | null
  versionLabel: string
  versionCode: string | null
  versionDate: string | null
  versionText: string
  congressUrl: string | null
}): Promise<string> {
  const billId = crypto.randomUUID()
  const versionId = crypto.randomUUID()
  const now = Date.now()

  await execute(
    `INSERT INTO bills
       (id, number, title, short_title, congress, chamber, bill_type,
        sponsor, introduced, status, stage, summary,
        related_bill_id, prev_year_bill_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE id = id`,
    [
      billId,
      data.number,
      data.title,
      data.shortTitle,
      data.congress,
      data.chamber,
      data.billType,
      data.sponsor,
      data.introduced,
      data.status,
      data.stage,
      data.summary,
      data.relatedBillId,
      data.prevYearBillId,
      now,
    ]
  )

  // Get actual bill id in case of duplicate key
  const bill = await queryOne<{ id: string }>(
    "SELECT id FROM bills WHERE congress = ? AND bill_type = ? AND number = ?",
    [data.congress, data.billType, data.number]
  )
  const actualBillId = bill?.id ?? billId

  const versionKind = classifyVersionKind({
    version_code: data.versionCode,
    body_bytes: data.versionText.length,
  })
  await execute(
    `INSERT IGNORE INTO bill_versions
       (id, bill_id, label, version_code, date, text, is_base, congress_url, created_at, kind)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [
      versionId,
      actualBillId,
      data.versionLabel,
      data.versionCode,
      data.versionDate,
      data.versionText,
      1,
      data.congressUrl,
      now,
      versionKind,
    ]
  )

  // Subscribe the user
  const subId = crypto.randomUUID()
  await execute(
    `INSERT IGNORE INTO user_subscriptions (id, user_id, bill_id, created_at)
     VALUES (?, ?, ?, ?)`,
    [subId, data.userId, actualBillId, now]
  )

  return actualBillId
}

export async function addVersionToBill(data: {
  billId: string
  label: string
  versionCode: string | null
  date: string | null
  text: string
  congressUrl: string | null
}): Promise<string> {
  const versionId = crypto.randomUUID()
  const kind = classifyVersionKind({
    version_code: data.versionCode,
    body_bytes: data.text.length,
  })
  await execute(
    `INSERT IGNORE INTO bill_versions
       (id, bill_id, label, version_code, date, text, is_base, congress_url, created_at, kind)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [
      versionId,
      data.billId,
      data.label,
      data.versionCode,
      data.date,
      data.text,
      0,
      data.congressUrl,
      Date.now(),
      kind,
    ]
  )
  return versionId
}

// ---------------------------------------------------------------------------
// Amendments
// ---------------------------------------------------------------------------
export interface AmendmentRow {
  id: string
  bill_id: string
  number: string
  sponsor: string | null
  party: string | null
  date: string | null
  status: string
  description: string | null
  congress_id: string | null
  created_at: number
}

export async function getVersionText(versionId: string): Promise<string> {
  const row = await queryOne<{ text: string }>(
    "SELECT text FROM bill_versions WHERE id = ?",
    [versionId]
  )
  return row?.text ?? ""
}

export async function getAmendmentsForBill(billId: string): Promise<Amendment[]> {
  const rows = await query<AmendmentRow>(
    "SELECT * FROM amendments WHERE bill_id = ? ORDER BY date ASC",
    [billId]
  )
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    sponsor: r.sponsor ?? "Unknown",
    party: (r.party as "D" | "R" | "I") ?? "I",
    date: r.date ?? "",
    status: (r.status as "Proposed" | "Adopted" | "Rejected") ?? "Proposed",
    text: r.description ?? "",
    congressId: r.congress_id ?? undefined,
  }))
}

export async function saveAmendments(
  billId: string,
  amendments: {
    number: string
    sponsor: string | null
    party: string | null
    date: string | null
    status: string
    description: string | null
    congressId: string
  }[]
): Promise<void> {
  for (const a of amendments) {
    await execute(
      `INSERT INTO amendments (id, bill_id, number, sponsor, party, date, status, description, congress_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE sponsor=VALUES(sponsor), party=VALUES(party), status=VALUES(status), description=VALUES(description)`,
      [
        crypto.randomUUID(),
        billId,
        a.number,
        a.sponsor,
        a.party,
        a.date,
        a.status,
        a.description,
        a.congressId,
        Date.now(),
      ]
    )
  }
}

export async function setRelatedBill(billId: string, relatedBillId: string): Promise<void> {
  await execute("UPDATE bills SET related_bill_id = ? WHERE id = ?", [relatedBillId, billId])
}

export async function setPrevYearBill(billId: string, prevYearBillId: string): Promise<void> {
  await execute("UPDATE bills SET prev_year_bill_id = ? WHERE id = ?", [prevYearBillId, billId])
}

/**
 * Versions whose sections can be parsed again from their own text. Versions the
 * warehouse import wrote (govinfo, no XML) are left out: their sections came
 * from the warehouse and re-parsing the plain text would replace them.
 */
export async function listReextractableVersionIds(): Promise<string[]> {
  const rows = await query<{ id: string }>(
    `SELECT id FROM bill_versions
      WHERE NOT (source = 'govinfo' AND (xml IS NULL OR TRIM(xml) = ''))
      ORDER BY created_at ASC`
  )
  return rows.map((r) => r.id)
}

/**
 * Bills whose stage scripts refresh from Congress.gov, optionally one Congress.
 * Bills the warehouse import wrote are left out: their stage comes from
 * the warehouse, and the next import refreshes it.
 */
export async function listBillsForStageRefresh(
  congress?: number
): Promise<{ id: string; congress: number; bill_type: string; number: string; stage: string }[]> {
  const where = congress !== undefined ? "AND congress = ?" : ""
  return query(
    `SELECT id, congress, bill_type, number, stage FROM bills
      WHERE NOT (source <=> ?) ${where}
      ORDER BY created_at ASC`,
    congress !== undefined ? [WAREHOUSE_SOURCE, congress] : [WAREHOUSE_SOURCE]
  )
}

/** True when the bill already has a version with this code, from any source. */
export async function versionCodeExists(billId: string, versionCode: string): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    "SELECT id FROM bill_versions WHERE bill_id = ? AND version_code = ? LIMIT 1",
    [billId, versionCode]
  )
  return row !== null
}
