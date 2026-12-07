/**
 * Writes one warehouse bill (from warehouse-source.ts) into BillTrax: the bill
 * row, each version not already stored, and that version's sections. Re-running
 * on the same bill refreshes the bill row and adds nothing else.
 */
import { addVersionToCatalogBill, ingestCatalogBill } from "./bills"
import { queryOne, withTransaction } from "./db"
import { insertSectionsBatch } from "./section-parser"
import { VERSION_KIND_LABELS, type VersionKind } from "./version-kind"
import { govinfoDetailsUrl, toBillSections, toCatalogBill, versionText, type WarehouseBill } from "./warehouse-map"

export interface ImportResult {
  billId: string
  versionsAdded: number
  versionsSkipped: number
  sectionsAdded: number
}

function knownKind(kind: string | null): VersionKind | undefined {
  return kind !== null && kind in VERSION_KIND_LABELS ? (kind as VersionKind) : undefined
}

export async function importWarehouseBill(b: WarehouseBill): Promise<ImportResult> {
  const billId = await ingestCatalogBill(toCatalogBill(b))
  const result: ImportResult = { billId, versionsAdded: 0, versionsSkipped: 0, sectionsAdded: 0 }

  for (const v of b.versions) {
    const existing = await queryOne<{ id: string }>(
      "SELECT id FROM bill_versions WHERE bill_id = ? AND version_code = ? LIMIT 1",
      [billId, v.versionCode]
    )
    if (existing) {
      result.versionsSkipped++
      continue
    }
    // One transaction per version, so a run that stops part-way never leaves a
    // version without its sections (a re-run would skip it for good).
    result.sectionsAdded += await withTransaction(async (conn) => {
      const versionId = await addVersionToCatalogBill({
        billId,
        versionCode: v.versionCode,
        label: v.label,
        date: v.versionDate,
        text: versionText(v.sections),
        xml: null,
        source: "govinfo",
        congressUrl: v.packageId ? govinfoDetailsUrl(v.packageId) : null,
        kind: knownKind(v.kind),
      }, conn)
      return insertSectionsBatch(versionId, toBillSections(v.sections), conn)
    })
    result.versionsAdded++
  }
  return result
}
