import type { Knex } from "knex"

/**
 * Two columns for bills the spicygov warehouse import writes.
 *
 *   source         Where the bill's catalog row came from: 'spicygov' for the
 *                  warehouse import, NULL for Congress.gov and GovInfo ingests.
 *                  A spicygov bill keeps the warehouse's stage when another
 *                  source upserts it.
 *   stage_reached  For a failed or vetoed bill, the furthest ladder stage its
 *                  actions show before that outcome (the progress bar fills to
 *                  it); NULL otherwise.
 */
export async function up(knex: Knex): Promise<void> {
  const [cols] = await knex.raw(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'bills'
       AND COLUMN_NAME = 'source'`
  )
  if ((cols as unknown[]).length > 0) return

  await knex.raw(`
    ALTER TABLE bills
      ADD COLUMN source VARCHAR(32) NULL,
      ADD COLUMN stage_reached VARCHAR(32) NULL
  `)
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE bills
      DROP COLUMN stage_reached,
      DROP COLUMN source
  `)
}
