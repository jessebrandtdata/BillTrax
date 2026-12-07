import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"
import { BillProgress } from "./bill-progress"

function fillWidth(container: HTMLElement): string {
  const fill = container.querySelector<HTMLElement>("[data-testid='progress-fill']")
  if (!fill) throw new Error("no progress fill")
  return fill.style.width
}

function markers(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-milestone]"))
}

describe("BillProgress", () => {
  it("names the milestones by chamber", () => {
    render(<BillProgress billType="S" stage="introduced" />)
    expect(screen.getByText("Passed Senate")).toBeInTheDocument()
    expect(screen.getByText("Passed House")).toBeInTheDocument()
    expect(screen.getByText("Became Law")).toBeInTheDocument()
  })

  it("draws a simple resolution with three milestones", () => {
    const { container } = render(<BillProgress billType="HRES" stage="committee" />)
    expect(markers(container)).toHaveLength(3)
  })

  it("captions where a bill stands between milestones", () => {
    const { container } = render(<BillProgress billType="HR" stage="other_chamber" />)
    expect(screen.getByText("In the Senate")).toBeInTheDocument()
    expect(fillWidth(container)).toBe("40%")
  })

  it("fills a failed bill to where it got and marks the vote that failed", () => {
    const { container } = render(<BillProgress billType="HJRES" stage="failed" stageReached="calendared" />)
    expect(screen.getByText("Failed in the House")).toBeInTheDocument()
    expect(fillWidth(container)).toBe("20%")
    const states = markers(container).map((m) => m.dataset.state)
    expect(states).toEqual(["done", "done", "stopped", "todo", "todo", "todo"])
  })

  it("fills a vetoed bill through the President", () => {
    const { container } = render(<BillProgress billType="HR" stage="vetoed" stageReached="presented" />)
    expect(markers(container).map((m) => m.dataset.state)).toEqual(["done", "done", "done", "done", "done", "stopped"])
  })

  it("draws an unknown stage at the start without throwing", () => {
    const { container } = render(<BillProgress billType="HR" stage="bogus" />)
    expect(fillWidth(container)).toBe("0%")
  })
})
