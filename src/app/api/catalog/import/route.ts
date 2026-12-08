import { NextResponse } from "next/server"
import { auth } from "@/../auth"
import {
  ingestCatalogBill,
  addVersionToCatalogBill,
  subscribeUserToBill,
  getCatalogBillById,
  versionCodeExists,
} from "@/lib/bills"
import { fetchBillVersions, fetchBillMetadata, downloadVersionText, downloadVersionXml, inferChamber } from "@/lib/congress-api"
import { ensureDb } from "@/lib/db"

export async function POST(request: Request) {
  await ensureDb()
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const body = (await request.json()) as {
    congress: number
    billType: string
    billNumber: number
    versionIndexes: number[]
  }

  const { congress, billType, billNumber, versionIndexes } = body
  if (!congress || !billType || !billNumber || !versionIndexes?.length) {
    return NextResponse.json(
      { error: "congress, billType, billNumber, and versionIndexes are required" },
      { status: 400 }
    )
  }

  try {
    const [allVersions, metadata] = await Promise.all([
      fetchBillVersions(congress, billType, billNumber),
      fetchBillMetadata(congress, billType, billNumber),
    ])

    const selected = versionIndexes
      .map((idx) => allVersions.find((v) => v.index === idx))
      .filter((v): v is NonNullable<typeof v> => v !== undefined)
      .sort((a, b) => a.index - b.index)

    if (selected.length === 0) {
      return NextResponse.json({ error: "No valid versions found" }, { status: 404 })
    }

    // Upsert into the shared catalog
    const billId = await ingestCatalogBill({
      congress: metadata.congress,
      billType: metadata.billType,
      number: String(metadata.billNumber),
      title: metadata.title,
      shortTitle: metadata.shortTitle,
      chamber: inferChamber(metadata.billType),
      sponsor: metadata.sponsor,
      introduced: metadata.introduced,
      status: metadata.status,
    })

    // Ingest selected versions, skipping any the bill already has from another
    // source (the unique key includes source, so INSERT IGNORE would not).
    for (const version of selected) {
      if (await versionCodeExists(billId, version.typeSlug)) continue
      const [xml, text] = await Promise.all([
        downloadVersionXml(version),
        downloadVersionText(version),
      ])
      await addVersionToCatalogBill({
        billId,
        versionCode: version.typeSlug,
        label: version.type,
        date: version.date,
        text,
        xml,
        source: "congress",
        congressUrl: version.selectedUrl,
      })
    }

    // Subscribe the user to the catalog bill
    await subscribeUserToBill(userId, billId)

    const bill = await getCatalogBillById(billId)
    const alreadyExisted = !selected.length // they all got ignored
    return NextResponse.json({ billId, bill, alreadyExisted }, { status: 201 })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Import failed"
    return NextResponse.json({ error: message }, { status: 422 })
  }
}
