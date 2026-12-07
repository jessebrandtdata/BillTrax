#!/usr/bin/env tsx
/**
 * Background polling job — checks Congress.gov for new versions of every
 * bill already in the catalog and sends version-alert emails to subscribers.
 *
 * Usage:
 *   docker compose run --rm web npm run poll:congress -- --congress 119
 *   docker compose run --rm web npm run poll:congress -- --congress 119 --max 10
 */

import { ensureDb, pool, query, execute } from "@/lib/db"
import { isWarehouseBill } from "@/lib/warehouse-map"
import { pollBillForNewVersions } from "@/lib/poll"
import { queueVersionAlerts } from "@/lib/notifications"
import { fetchBillMetadata, inferStageFromAction } from "@/lib/congress-api"
import { recordEvent } from "@/lib/public-activity"

function parseArgs(argv: string[]): { congress: number | null; max: number | null } {
  const args = argv.slice(2)
  let congress: number | null = null
  let max: number | null = null
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--congress" && args[i + 1]) congress = parseInt(args[++i])
    if (args[i] === "--max" && args[i + 1]) max = parseInt(args[++i])
  }
  return { congress, max }
}

async function main() {
  const { congress, max } = parseArgs(process.argv)

  if (!congress) {
    console.error("Error: --congress <number> is required")
    process.exit(1)
  }

  await ensureDb()

  type BillRef = { id: string; number: string; bill_type: string; stage: string; classified_by: string | null }
  let bills = await query<BillRef>(
    "SELECT id, number, bill_type, stage, classified_by FROM bills WHERE congress = ? ORDER BY created_at ASC",
    [congress]
  )

  if (max) bills = bills.slice(0, max)

  console.log(`Polling ${bills.length} bills for congress ${congress}`)

  let totalAdded = 0
  let totalSkipped = 0
  let totalStageChanges = 0

  for (const bill of bills) {
    const label = `${bill.bill_type}-${bill.number}`
    try {
      const { added, skipped, newVersionIds } = await pollBillForNewVersions(bill.id)
      totalAdded += added
      totalSkipped += skipped

      for (const versionId of newVersionIds) {
        try {
          await queueVersionAlerts(bill.id, versionId)
        } catch (err) {
          console.warn(`  alerts failed bill=${label} version=${versionId.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      // Refresh stage by re-fetching metadata; emit stage_changed if it moved.
      // A warehouse bill's stage comes from the warehouse; the next import refreshes it.
      if (!isWarehouseBill(bill.classified_by)) try {
        const metadata = await fetchBillMetadata(congress, bill.bill_type, bill.number)
        const newStage = inferStageFromAction(metadata.status)
        if (newStage !== bill.stage) {
          await execute(
            "UPDATE bills SET stage = ?, status = ? WHERE id = ?",
            [newStage, metadata.status, bill.id]
          )
          await recordEvent(bill.id, "stage_changed", {
            fromStage: bill.stage,
            toStage: newStage,
            action: metadata.status,
          })
          totalStageChanges++
          console.log(`  stage ${bill.stage} → ${newStage} (${metadata.status.slice(0, 60)})`)
        }
      } catch (err) {
        console.warn(`  stage check failed bill=${label}: ${err instanceof Error ? err.message : String(err)}`)
      }

      console.log(`polled bill=${label} added=${added} skipped=${skipped}`)
    } catch (err) {
      console.error(`poll failed bill=${label}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  console.log(`\nDone. total added=${totalAdded} total skipped=${totalSkipped} stage_changes=${totalStageChanges}`)
  await pool.end()
}

main().catch((err) => {
  console.error("Fatal:", err instanceof Error ? err.message : err)
  process.exit(1)
})
