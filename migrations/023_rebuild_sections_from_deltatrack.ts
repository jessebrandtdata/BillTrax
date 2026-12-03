import type { Knex } from "knex"

/**
 * Clear sections and diffs derived from bill XML, so they are rebuilt by the
 * DeltaTrack engine.
 *
 * Sections for XML versions used to come from src/lib/bill-tree.ts, a TypeScript
 * port of an older DeltaTrack parser. They now come from the engine itself, which
 * also computes the diffs; diff items are joined to stored sections by exact body
 * text, so rows from the old parser would leave diff items with no section.
 *
 * Everything removed here is derived and is recomputed on next use
 * (getOrExtractSections / getOrComputeSectionDiff), or ahead of time with
 * `npm run repair:sections` and `npm run precompute:catalog`. Deleting the sections
 * also deletes their section_classifications (ON DELETE CASCADE).
 *
 * Versions without XML keep their sections: those come from the plain-text parser,
 * which has not changed.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    DELETE sd FROM section_diffs sd
    JOIN bill_versions fv ON fv.id = sd.from_version
    JOIN bill_versions tv ON tv.id = sd.to_version
    WHERE (fv.xml IS NOT NULL AND TRIM(fv.xml) <> '')
       OR (tv.xml IS NOT NULL AND TRIM(tv.xml) <> '')
  `)
  await knex.raw(`
    DELETE bs FROM bill_sections bs
    JOIN bill_versions v ON v.id = bs.version_id
    WHERE v.xml IS NOT NULL AND TRIM(v.xml) <> ''
  `)
}

export async function down(): Promise<void> {
  // Derived data: nothing to restore. The rows are recomputed on next use.
}
