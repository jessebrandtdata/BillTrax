import { describe, it, expect } from "vitest"
import { parseArgs } from "./import-warehouse"

const argv = (...args: string[]) => ["node", "import-warehouse.ts", ...args]

describe("import-warehouse parseArgs", () => {
  it("defaults to Congresses 108-119, all eight types, no limit, writes on", () => {
    const a = parseArgs(argv())
    expect(a.congresses).toEqual([108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119])
    expect(a.types).toEqual(["hr", "s", "hjres", "sjres", "hconres", "sconres", "hres", "sres"])
    expect(a.limit).toBeUndefined()
    expect(a.dryRun).toBe(false)
    expect(a.source).toBeUndefined()
  })

  it("reads a single Congress, a list and a range", () => {
    expect(parseArgs(argv("--congress", "119")).congresses).toEqual([119])
    expect(parseArgs(argv("--congress", "118,119")).congresses).toEqual([118, 119])
    expect(parseArgs(argv("--congress", "117-119")).congresses).toEqual([117, 118, 119])
  })

  it("reads types, source, limit and dry run", () => {
    const a = parseArgs(argv("--types", "HR,sjres", "--source", "/x", "--limit", "5", "--dry-run"))
    expect(a.types).toEqual(["hr", "sjres"])
    expect(a.source).toBe("/x")
    expect(a.limit).toBe(5)
    expect(a.dryRun).toBe(true)
  })

  it("rejects an unknown flag, a bad Congress, an unknown type and a bad limit", () => {
    expect(() => parseArgs(argv("--congres", "119"))).toThrow(/--congres/)
    expect(() => parseArgs(argv("--congress", "11a"))).toThrow(/--congress/)
    expect(() => parseArgs(argv("--congress", "119-117"))).toThrow(/--congress/)
    expect(() => parseArgs(argv("--types", "hr,bill"))).toThrow(/bill/)
    expect(() => parseArgs(argv("--limit", "-1"))).toThrow(/--limit/)
  })
})
