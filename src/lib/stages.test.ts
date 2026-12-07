import { describe, it, expect } from "vitest"
import { STAGES, ladderPosition, stageLabel } from "./stages"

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

  it("places ladder stages at their rung", () => {
    expect(ladderPosition("calendared")).toEqual({ index: 2, outcome: null })
    expect(ladderPosition("law").index).toBe(9)
  })

  it("places outcomes at rung 0 and names the outcome", () => {
    expect(ladderPosition("vetoed")).toEqual({ index: 0, outcome: { key: "vetoed", label: "Vetoed" } })
  })

  it("places an unknown value at rung 0 with no outcome", () => {
    expect(ladderPosition("bogus")).toEqual({ index: 0, outcome: null })
  })

  it("labels new rungs and outcomes with the warehouse's labels", () => {
    expect(stageLabel("passed_both")).toBe("Passed both chambers")
    expect(stageLabel("failed")).toBe("Passage failed")
  })
})
