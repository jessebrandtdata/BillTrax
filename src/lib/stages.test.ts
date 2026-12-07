import { describe, it, expect } from "vitest"
import { STAGES, progressFor, furthestStage } from "./stages"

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

  it("names the other-chamber step for what it means", () => {
    expect(STAGES.find((s) => s.key === "other_chamber")?.label).toBe("In other chamber")
    expect(STAGES.find((s) => s.key === "committee")?.label).toBe("Committee")
  })
})

describe("progressFor", () => {
  it("puts a ladder stage at its own step", () => {
    expect(progressFor("HR", "other_chamber")).toEqual({ current: 4, caption: "In other chamber", outcome: null })
  })

  it("marks the step a failed vote stopped: the bill's own chamber's passage", () => {
    expect(progressFor("HJRES", "failed", "calendared")).toEqual({
      current: 2,
      caption: "Failed in the House",
      outcome: { key: "failed", at: 3 },
    })
  })

  it("marks passage by both chambers when the second chamber's vote failed", () => {
    expect(progressFor("S", "failed", "other_chamber")).toMatchObject({
      current: 4,
      caption: "Failed in the House",
      outcome: { at: 5 },
    })
  })

  it("marks law for a veto, with the steps through presentment reached", () => {
    expect(progressFor("HR", "vetoed", "presented")).toMatchObject({ current: 8, caption: "Vetoed", outcome: { at: 9 } })
  })

  it("treats a failed bill with no known furthest stage as introduced", () => {
    expect(progressFor("HR", "failed", null)).toMatchObject({ current: 0, outcome: { at: 3 } })
  })

  it("draws an unknown stage at the start with no caption", () => {
    expect(progressFor("HR", "bogus")).toEqual({ current: 0, caption: null, outcome: null })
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
