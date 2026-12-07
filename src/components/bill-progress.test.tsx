import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"
import { BillProgress } from "./bill-progress"

function fillWidth(container: HTMLElement): string {
  const fill = container.querySelector<HTMLElement>("[data-testid='progress-fill']")
  if (!fill) throw new Error("no progress fill")
  return fill.style.width
}

describe("BillProgress", () => {
  it("shows a veto as an outcome badge with an empty ladder", () => {
    const { container } = render(<BillProgress stage="vetoed" />)
    expect(screen.getByText("Vetoed")).toBeInTheDocument()
    expect(fillWidth(container)).toBe("0%")
  })

  it("draws an unknown stage as an empty ladder without throwing", () => {
    const { container } = render(<BillProgress stage="bogus" />)
    expect(fillWidth(container)).toBe("0%")
  })
})
