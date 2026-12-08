/**
 * Integration tests for POST /api/catalog/import against a real MySQL instance.
 * Mocks auth and the Congress.gov fetches.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"
import { pool, ensureDb, execute, query } from "@/lib/db"
import { ingestCatalogBill, addVersionToCatalogBill } from "@/lib/bills"
import { POST } from "./route"

vi.mock("@/../auth", () => ({ auth: vi.fn() }))
import { auth } from "@/../auth"

vi.mock("@/lib/congress-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/congress-api")>()
  return {
    ...actual,
    fetchBillVersions: vi.fn(),
    fetchBillMetadata: vi.fn(),
    downloadVersionText: vi.fn().mockResolvedValue("text from congress.gov"),
    downloadVersionXml: vi.fn().mockResolvedValue("<bill/>"),
  }
})
import { fetchBillVersions, fetchBillMetadata } from "@/lib/congress-api"

// Test rows live in a Congress no real bill has, and are removed afterwards.
const TEST_CONGRESS = 996
let userId: string

beforeAll(async () => {
  await ensureDb()
  userId = crypto.randomUUID()
  await execute(
    "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?,?,?,?,?)",
    [userId, `catalog-import-test-${userId}@example.com`, "Import Test User", "hash", Date.now()]
  )
}, 30_000)

afterAll(async () => {
  await execute("DELETE FROM user_subscriptions WHERE user_id = ?", [userId])
  await execute("DELETE v FROM bill_versions v JOIN bills b ON b.id = v.bill_id WHERE b.congress = ?", [TEST_CONGRESS])
  await execute("DELETE FROM bills WHERE congress = ?", [TEST_CONGRESS])
  await execute("DELETE FROM users WHERE id = ?", [userId])
  await pool.end()
})

describe("POST /api/catalog/import", () => {
  it("does not add a second copy of a version the warehouse import already stored", async () => {
    const billId = await ingestCatalogBill({
      congress: TEST_CONGRESS, billType: "HR", number: "1", title: "Imported", classifiedBy: "spicygov",
    })
    await addVersionToCatalogBill({
      billId, versionCode: "ih", label: "Introduced in House", text: "from the warehouse", xml: null, source: "govinfo",
    })
    vi.mocked(auth).mockResolvedValue({ user: { id: userId } } as never)
    vi.mocked(fetchBillMetadata).mockResolvedValue({
      congress: TEST_CONGRESS, billType: "HR", billNumber: 1, title: "Imported", shortTitle: null,
      sponsor: null, introduced: null, status: "Introduced in House",
    } as never)
    vi.mocked(fetchBillVersions).mockResolvedValue([
      { index: 0, type: "Introduced in House", typeSlug: "ih", date: "2025-01-03", selectedUrl: "https://example.test/ih.xml" },
    ] as never)

    const res = await POST(new Request("http://test/api/catalog/import", {
      method: "POST",
      body: JSON.stringify({ congress: TEST_CONGRESS, billType: "hr", billNumber: 1, versionIndexes: [0] }),
    }))

    expect(res.status).toBe(201)
    const versions = await query<{ source: string }>("SELECT source FROM bill_versions WHERE bill_id = ?", [billId])
    expect(versions.map((v) => v.source)).toEqual(["govinfo"])
  })
})
