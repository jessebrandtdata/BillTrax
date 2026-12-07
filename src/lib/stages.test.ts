import { describe, it, expect } from "vitest"
import { STAGES, milestonesFor, progressFor, furthestStage, ladderFor, rungLabel } from "./stages"

describe("stage ladder", () => {
  it("is the warehouse's ten rungs in order", () => {
    expect(STAGES.map((s) => s.key)).toEqual([
      "introduced",
      "committee",
      "calendared",
      "passed_chamber",
      "other_chamber",
      "passed_both",
      "conference",
      "cleared",
      "presented",
      "law",
    ])
  })

  it("stops a simple resolution at its own chamber and a concurrent one at Congress", () => {
    expect(ladderFor("HRES")).toEqual(["introduced", "committee", "calendared", "passed_chamber"])
    expect(ladderFor("sconres").at(-1)).toBe("cleared")
    expect(ladderFor("HJRES")).toHaveLength(10)
  })

  it("names the chambers from the bill type", () => {
    expect(rungLabel("passed_chamber", "S")).toBe("Passed Senate")
    expect(rungLabel("other_chamber", "S")).toBe("In the House")
    expect(rungLabel("other_chamber", "HR")).toBe("In the Senate")
  })
})

describe("milestonesFor", () => {
  it("gives a bill or joint resolution six milestones named by chamber", () => {
    expect(milestonesFor("HJRES").map((m) => m.label)).toEqual([
      "Introduced", "Committee", "Passed House", "Passed Senate", "To President", "Became Law",
    ])
    expect(milestonesFor("s").map((m) => m.label).slice(2, 4)).toEqual(["Passed Senate", "Passed House"])
  })

  it("ends a simple resolution at its own chamber and a concurrent one at the second chamber", () => {
    expect(milestonesFor("hres").map((m) => m.label)).toEqual(["Introduced", "Committee", "Passed House"])
    expect(milestonesFor("SCONRES").map((m) => m.label).at(-1)).toBe("Passed House")
  })
})

describe("progressFor", () => {
  it("puts a bill in the other chamber on its first passage, captioned with where it is", () => {
    expect(progressFor("HR", "other_chamber")).toMatchObject({ current: 2, caption: "In the Senate", outcome: null })
  })

  it("folds calendar, conference and clearance into the milestone they belong to", () => {
    expect(progressFor("HR", "calendared")).toMatchObject({ current: 1, caption: "On the House calendar" })
    expect(progressFor("S", "conference")).toMatchObject({ current: 3, caption: "In conference" })
    expect(progressFor("HR", "cleared")).toMatchObject({ current: 3, caption: "Cleared Congress" })
  })

  it("fills a failed bill up to where it got and marks the failed vote in its own chamber", () => {
    expect(progressFor("HJRES", "failed", "calendared")).toMatchObject({
      current: 1,
      caption: "Failed in the House",
      outcome: { key: "failed", at: 2 },
    })
  })

  it("marks the second chamber's passage when a bill failed there", () => {
    expect(progressFor("HR", "failed", "other_chamber")).toMatchObject({
      current: 2,
      caption: "Failed in the Senate",
      outcome: { key: "failed", at: 3 },
    })
  })

  it("leaves committee empty for a bill that failed on the floor without one", () => {
    expect(progressFor("HR", "failed", "introduced")).toMatchObject({ current: 0, outcome: { at: 2 } })
    expect(progressFor("HR", "failed", null)).toMatchObject({ current: 0, outcome: { at: 2 } })
  })

  it("fills a vetoed bill through the President and marks law", () => {
    expect(progressFor("HR", "vetoed", "presented")).toMatchObject({
      current: 4,
      caption: "Vetoed",
      outcome: { key: "vetoed", at: 5 },
    })
  })

  it("clamps a stage past a short track to its last milestone", () => {
    expect(progressFor("HRES", "law").current).toBe(2)
  })

  it("draws an unknown stage at the start with no caption", () => {
    expect(progressFor("HR", "bogus")).toEqual(expect.objectContaining({ current: 0, caption: null, outcome: null }))
  })
})

describe("furthestStage", () => {
  it("is the highest rung among a bill's action stages, ignoring outcomes", () => {
    expect(furthestStage(["introduced", "failed", "calendared", "committee"])).toBe("calendared")
  })

  it("is null when no action names a rung", () => {
    expect(furthestStage(["failed"])).toBeNull()
    expect(furthestStage([])).toBeNull()
  })
})
