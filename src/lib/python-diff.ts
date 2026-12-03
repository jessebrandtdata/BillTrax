/**
 * DeltaTrack bridge — spawns scripts/diff_service.py as a child process.
 * Only runs server-side (Node.js ingest pipeline). Never called from the browser.
 */

import { spawn } from "child_process"
import { existsSync } from "fs"
import path from "path"
import type { BillSection } from "./bill-tree"

export interface DiffSeg {
  type: "same" | "add" | "remove"
  text: string
}

export interface PythonFinancial {
  old_amounts: number[]
  new_amounts: number[]
  amounts_changed: boolean
  has_amendment_annotations: boolean
}

export interface PythonDiffItem {
  op: "added" | "removed" | "modified" | "unchanged" | "moved"
  similarity: number | null
  matchPath: string[]
  displayPathOld: string[]
  displayPathNew: string[]
  heading: string
  sectionNumber: string
  oldText: string | null
  newText: string | null
  wordSegments: DiffSeg[] | null
  financial: PythonFinancial | null
}

const DIFF_TIMEOUT_MS = Number(process.env.DIFF_TIMEOUT_MS ?? 120_000)

// Module-local semaphore — at most MAX_PYTHON_CONCURRENCY DeltaTrack
// subprocesses in flight per Node process. Document: run only ONE worker
// container at this cap to avoid stacking heavy backfill against user load.
const MAX_PYTHON_CONCURRENCY = Math.max(1, Number(process.env.MAX_PYTHON_CONCURRENCY ?? 2))
let active = 0
const waiters: Array<() => void> = []
async function acquireSlot(): Promise<void> {
  if (active < MAX_PYTHON_CONCURRENCY) { active++; return }
  await new Promise<void>((r) => waiters.push(r))
  active++
}
function releaseSlot(): void {
  active--
  const next = waiters.shift()
  if (next) next()
}

export async function computeDiffWithDeltaTrack(
  fromXml: string,
  toXml: string,
): Promise<PythonDiffItem[]> {
  return runService<PythonDiffItem[]>({ from_xml: fromXml, to_xml: toXml })
}

// The version's sections as the engine sees them. These are the rows stored in
// bill_sections; diff items are joined to them by exact body text, so they must
// come from the same engine as the diff.
export async function extractSectionsWithDeltaTrack(xml: string): Promise<BillSection[]> {
  return runService<BillSection[]>({ mode: "sections", xml })
}

// The Python that has the deltatrack package (requirements.txt): DELTATRACK_PYTHON
// if set, else the repo's .venv if one exists, else python3 on PATH.
export function pythonExecutable(): string {
  if (process.env.DELTATRACK_PYTHON) return process.env.DELTATRACK_PYTHON
  const venvPython = path.join(process.cwd(), ".venv", "bin", "python3")
  return existsSync(venvPython) ? venvPython : "python3"
}

async function runService<T>(payload: object): Promise<T> {
  await acquireSlot()
  try {
    return await spawnService<T>(payload)
  } finally {
    releaseSlot()
  }
}

function spawnService<T>(payload: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const script = path.join(process.cwd(), "scripts", "diff_service.py")
    const proc = spawn(pythonExecutable(), [script])

    // Raw chunks, decoded once at the end: decoding each chunk alone can split a
    // multi-byte character across two chunks.
    const out: Buffer[] = []
    const err: Buffer[] = []
    let timedOut = false
    proc.stdout.on("data", (d: Buffer) => out.push(d))
    proc.stderr.on("data", (d: Buffer) => err.push(d))

    const killer = setTimeout(() => {
      timedOut = true
      proc.kill("SIGKILL")
    }, DIFF_TIMEOUT_MS)

    proc.stdin.write(JSON.stringify(payload), "utf8")
    proc.stdin.end()

    proc.on("close", (code) => {
      clearTimeout(killer)
      if (timedOut) {
        reject(new Error(`DeltaTrack diff_service.py timed out after ${DIFF_TIMEOUT_MS}ms`))
        return
      }
      if (code !== 0) {
        const msg = Buffer.concat(err).toString("utf8")
        reject(new Error(`DeltaTrack diff_service.py exited ${code}: ${msg.slice(0, 500)}`))
      } else {
        try {
          resolve(JSON.parse(Buffer.concat(out).toString("utf8")) as T)
        } catch (e) {
          reject(new Error(`DeltaTrack output parse failed: ${e}`))
        }
      }
    })

    proc.on("error", (e) => {
      clearTimeout(killer)
      reject(new Error(`DeltaTrack spawn failed: ${e.message}`))
    })
  })
}
