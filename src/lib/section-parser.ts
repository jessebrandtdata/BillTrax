/**
 * Orchestrates section extraction for a bill version.
 *
 * Strategy:
 *   1. If XML is available, take the sections from the DeltaTrack engine — the
 *      same engine that computes XML diffs, whose items are joined to these rows
 *      by exact body text.
 *   2. If the engine fails, parse the XML with bill-tree.ts (an older TypeScript
 *      port of DeltaTrack's parser; its sections will not line up with engine diffs).
 *   3. Fall back to plain-text section detection (line-based heuristics).
 *
 * The returned BillSection[] is ready to be written to bill_sections.
 */

import { parseBillXml, normalizeBodyText, type BillSection } from "./bill-tree"
export type { BillSection } from "./bill-tree"
import { query, execute, withTransaction } from "./db"
import type { PoolConnection } from "mysql2/promise"
import { extractSectionsWithDeltaTrack } from "./python-diff"

interface VersionRow {
  id: string
  xml: string | null
  text: string
}

export async function extractSectionsForVersion(versionId: string): Promise<BillSection[]> {
  const rows = await query<VersionRow>(
    "SELECT id, xml, text FROM bill_versions WHERE id = ?",
    [versionId]
  )
  const row = rows[0]
  if (!row) throw new Error(`Version not found: ${versionId}`)

  if (row.xml?.trim()) {
    try {
      const sections = await extractSectionsWithDeltaTrack(row.xml)
      if (sections.length > 0) return sections
    } catch (e) {
      console.warn(`DeltaTrack section extraction failed for version ${versionId}; using the TypeScript parser: ${e}`)
    }
    try {
      const sections = parseBillXml(row.xml)
      if (sections.length > 0) return sections
    } catch {
      // XML parse failure — fall through to text
    }
  }

  return normalizeBodyText(row.text ?? "")
}

export async function persistSections(versionId: string, sections: BillSection[]): Promise<void> {
  // Clear any existing sections for this version
  await execute("DELETE FROM bill_sections WHERE version_id = ?", [versionId])

  for (let i = 0; i < sections.length; i++) {
    const s = sections[i]
    const id = crypto.randomUUID()
    await execute(
      `INSERT INTO bill_sections
         (id, version_id, match_path, display_path, heading, body, seq, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [
        id,
        versionId,
        s.matchPath.join(" > "),
        s.displayPath.join(" > "),
        s.heading,
        s.body,
        i,
        Date.now(),
      ]
    )
  }
}

export async function getOrExtractSections(versionId: string): Promise<BillSection[]> {
  const existing = await query<{ match_path: string; display_path: string; heading: string; body: string; seq: number }>(
    "SELECT match_path, display_path, heading, body, seq FROM bill_sections WHERE version_id = ? ORDER BY seq ASC",
    [versionId]
  )

  if (existing.length > 0) {
    return existing.map((r) => ({
      matchPath: r.match_path.split(" > ").filter(Boolean),
      displayPath: r.display_path.split(" > ").filter(Boolean),
      tag: "section",
      elementId: "",
      heading: r.heading,
      body: r.body,
      sectionNumber: "",
      divisionLabel: "",
    }))
  }

  const sections = await extractSectionsForVersion(versionId)
  await persistSections(versionId, sections)
  return sections
}

/** Rows per multi-row INSERT in insertSectionsBatch. */
const SECTION_INSERT_CHUNK = 500

/**
 * Insert a version's sections in order, in chunks of SECTION_INSERT_CHUNK rows,
 * inside one transaction. `seq` is the array index. Existing rows for the
 * version are left alone. Returns the number of rows inserted.
 */
export async function insertSectionsBatch(
  versionId: string,
  sections: BillSection[],
  /** Inside the caller's transaction when given; otherwise in a transaction of its own. */
  conn?: PoolConnection
): Promise<number> {
  if (sections.length === 0) return 0
  const now = Date.now()
  const insertAll = async (conn: PoolConnection) => {
    let inserted = 0
    for (let start = 0; start < sections.length; start += SECTION_INSERT_CHUNK) {
      const chunk = sections.slice(start, start + SECTION_INSERT_CHUNK)
      const params: unknown[] = []
      chunk.forEach((s, i) => {
        params.push(
          crypto.randomUUID(),
          versionId,
          s.matchPath.join(" > "),
          s.displayPath.join(" > "),
          s.heading,
          s.body,
          start + i,
          now,
        )
      })
      const placeholders = chunk.map(() => "(?,?,?,?,?,?,?,?)").join(",")
      // query() (text protocol) rather than execute(): a prepared statement caps placeholders at 65,535.
      const [result] = await conn.query(
        `INSERT INTO bill_sections
           (id, version_id, match_path, display_path, heading, body, seq, created_at)
         VALUES ${placeholders}`,
        params
      )
      inserted += (result as { affectedRows: number }).affectedRows
    }
    return inserted
  }
  return conn ? insertAll(conn) : withTransaction(insertAll)
}
