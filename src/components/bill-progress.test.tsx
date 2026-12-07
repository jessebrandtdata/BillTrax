import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"
import { BillProgress } from "./bill-progress"

function fillWidth(container: HTMLElement): string {
  const fill = container.querySelector<HTMLElement>("[data-testid='progress-fill']")
  if (!fill) throw new Error("no progress fill")
  return fill.style.width
}

function states(container: HTMLElement): (string | undefined)[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-step]")).map((m) => m.dataset.state)
}

describe("BillProgress", () => {
  it("draws the warehouse's ten steps", () => {
    const { container } = render(<BillProgress billType="HR" stage="calendared" />)
    expect(states(container)).toEqual(["done", "done", "current", "todo", "todo", "todo", "todo", "todo", "todo", "todo"])
    expect(fillWidth(container)).toBe(`${(2 / 9) * 100}%`)
  })

  it("fills a failed bill up to the vote that failed and marks it", () => {
    const { container } = render(<BillProgress billType="HJRES" stage="failed" stageReached="committee" />)
    expect(screen.getByText("Failed in the House")).toBeInTheDocument()
    expect(states(container)).toEqual(["done", "done", "todo", "stopped", "todo", "todo", "todo", "todo", "todo", "todo"])
    expect(fillWidth(container)).toBe(`${(3 / 9) * 100}%`)
  })

  it("fills a vetoed bill to law and marks it", () => {
    const { container } = render(<BillProgress billType="HR" stage="vetoed" stageReached="presented" />)
    expect(states(container).at(-1)).toBe("stopped")
    expect(fillWidth(container)).toBe("100%")
  })

  it("draws an unknown stage at the start without throwing", () => {
    const { container } = render(<BillProgress billType="HR" stage="bogus" />)
    expect(fillWidth(container)).toBe("0%")
  })
})
