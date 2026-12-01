import type { ArchiveEntry } from '../archive/guard'
import { ACTIVE_ANALYZER_RULES } from '../rules/registry'
import { makeRuleFile } from '../rules/context'
import type { AnalyzerRule } from '../rules/types'
import type { AnalyzerFinding } from '../types'
import { makeFinding } from './finding'

export interface AnalysisLimits {
  /** Wall-clock ceiling for all rules on one file. */
  perFileBudgetMs: number
  /** Hard cap on findings kept for one file; the rest are counted, not stored. */
  maxFindingsPerFile: number
}

export const DEFAULT_ANALYSIS_LIMITS: AnalysisLimits = {
  perFileBudgetMs: 1_500,
  maxFindingsPerFile: 200,
}

/**
 * F-AN18S1-2: the per-file budget is a wall clock, and the clock decides which rules get to run, so identical bytes
 * could produce different findings depending on how loaded the machine was. The harm is silent: a secret finding
 * dropped on a contended runner never appears again. It surfaced as the `crlfParity` LF-arm red, where this box
 * cost 11,419 ms for a test file CI ran in 46 ms and the cold LF arm lost rows on `secret-structured.py`.
 *
 * The budget stays — one pathological file must not hold the batch — but it becomes machine-relative: a runner that
 * scans a fixed amount of text slower than the reference gets proportionally more time per file, so a stall buys time
 * instead of removing findings. `PER_FILE_BUDGET_CEILING_MS` is the backstop that keeps a scaled budget finite, and
 * scaling never lowers a budget below the authored value, so a fast runner sees exactly today's behaviour.
 */
export const PER_FILE_BUDGET_CEILING_MS = 60_000

/** Fixed text whose scan stands in for the scanning every rule does. */
const PROBE_CHARS = 1_048_576
/**
 * Cost of one `PROBE_CHARS` scan on the runner the 1,500 ms budget was sized against, measured with `probeScanCostMs`
 * itself in three fresh processes: 0.393 / 0.291 / 0.270 ms. The constant is the slowest of those rounded up, so a
 * healthy machine lands on a ratio of 1 and keeps the authored budget exactly — the budget can only ever grow, never
 * flap between runs because the probe landed a hair above a tighter reference.
 */
export const REFERENCE_PROBE_MS = 0.5
const PROBE_SAMPLES = 3

const PROBE_PATTERN = /y/
let probeSubject: string | null = null

function scanOnceMs(): number {
  if (probeSubject === null) {
    probeSubject = `${'x'.repeat(PROBE_CHARS)}y`
    probeSubject.charCodeAt(probeSubject.length - 1) // force a flat one-byte string outside every timed region
  }
  const text = probeSubject
  const started = performance.now()
  const matched = PROBE_PATTERN.test(text)
  const elapsed = performance.now() - started
  if (!matched) throw new Error('the budget probe scanned nothing, so its timing is meaningless')
  return elapsed
}

/**
 * Exported so `REFERENCE_PROBE_MS` can be re-measured with the shipped instrument instead of a lookalike. The minimum
 * of three scans, not the mean: a transient contention spike or first-call compilation must not inflate a budget,
 * while a genuinely slow runner is slow in all three.
 */
export function probeScanCostMs(): number {
  const samples: number[] = []
  for (let i = 0; i < PROBE_SAMPLES; i += 1) samples.push(scanOnceMs())
  return Math.min(...samples)
}

/**
 * The authored budget, widened when this machine is slower than the reference. Rounds the stall upward so a
 * fractional slowdown cannot lose the allowance the budget already had, and never returns less than `baseMs`.
 */
export function scalePerFileBudgetMs(baseMs: number, probeMs: number, referenceMs: number): number {
  if (!Number.isFinite(probeMs) || !Number.isFinite(referenceMs) || probeMs <= 0 || referenceMs <= 0) return baseMs
  const stalledBy = Math.max(1, Math.ceil(probeMs / referenceMs))
  return Math.min(PER_FILE_BUDGET_CEILING_MS, baseMs * stalledBy)
}

let machineBudgetMs: number | null = null

function defaultPerFileBudgetMs(probeMs?: number): number {
  if (probeMs !== undefined) return scalePerFileBudgetMs(DEFAULT_ANALYSIS_LIMITS.perFileBudgetMs, probeMs, REFERENCE_PROBE_MS)
  if (machineBudgetMs === null) {
    machineBudgetMs = scalePerFileBudgetMs(
      DEFAULT_ANALYSIS_LIMITS.perFileBudgetMs,
      probeScanCostMs(),
      REFERENCE_PROBE_MS,
    )
  }
  return machineBudgetMs
}

/**
 * Resolves the limits a run actually uses. A caller that names `perFileBudgetMs` gets that number untouched, so the
 * deterministic seams (`perFileBudgetMs: 0`, the fake-clock engine tests) stay exact; only the default widens.
 */
export function resolveAnalysisLimits(provided?: Partial<AnalysisLimits>, probeMs?: number): AnalysisLimits {
  if (provided?.perFileBudgetMs !== undefined) return { ...DEFAULT_ANALYSIS_LIMITS, ...provided }
  return { ...DEFAULT_ANALYSIS_LIMITS, ...provided, perFileBudgetMs: defaultPerFileBudgetMs(probeMs) }
}

export interface AnalysisProgress {
  phase: 'rules'
  filesDone: number
  filesTotal: number
  findings: number
}

export interface FileAnalysis {
  file: string
  findings: AnalyzerFinding[]
  notes: string[]
  rulesRan: string[]
  stoppedEarly: boolean
}

export interface AnalysisBatchResult {
  files: FileAnalysis[]
  cancelled: boolean
}

export interface AnalyzeEntriesOptions {
  rules?: readonly AnalyzerRule[]
  limits?: Partial<AnalysisLimits>
  /**
   * Stands in for the measured machine cost when no `limits.perFileBudgetMs` was supplied. Test seam only: production
   * leaves it unset and probes. An explicit budget always wins over both.
   */
  probeMs?: number
  signal?: AbortSignal
  onProgress?: (progress: AnalysisProgress) => void
}

const SEVERITY_RANK: Record<AnalyzerFinding['severity'], number> = {
  Critical: 4,
  High: 3,
  Medium: 2,
  Low: 1,
}

function sortFindings(findings: AnalyzerFinding[]): void {
  findings.sort((left, right) => {
    if (left.range.startLine !== right.range.startLine) return left.range.startLine - right.range.startLine
    if ((left.range.startColumn ?? 0) !== (right.range.startColumn ?? 0)) {
      return (left.range.startColumn ?? 0) - (right.range.startColumn ?? 0)
    }
    if (SEVERITY_RANK[left.severity] !== SEVERITY_RANK[right.severity]) {
      return SEVERITY_RANK[right.severity] - SEVERITY_RANK[left.severity]
    }
    return left.ruleId.localeCompare(right.ruleId)
  })
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : 'an unknown error'
}

export interface AnalyzeFileOptions {
  rules: readonly AnalyzerRule[]
  limits: AnalysisLimits
  signal?: AbortSignal
}

/**
 * One file, every applicable rule, each call inside its own try/catch. Returns null only
 * when cancellation arrived before or between rules, so the caller can discard the run.
 */
export function analyzeFile(entry: ArchiveEntry, options: AnalyzeFileOptions): FileAnalysis | null {
  if (options.signal?.aborted) return null

  const started = Date.now()
  const ruleFile = makeRuleFile(entry)
  const findings: AnalyzerFinding[] = []
  const notes: string[] = []
  const rulesRan: string[] = []
  let stoppedEarly = false
  let capNoted = false

  for (const rule of options.rules) {
    if (!rule.languages.includes(ruleFile.language)) continue
    if (options.signal?.aborted) return null
    if (Date.now() - started >= options.limits.perFileBudgetMs) {
      notes.push(
        `Stopped after ${rulesRan.length} rule(s) on this file: the ${options.limits.perFileBudgetMs} ms per-file budget was used up.`,
      )
      stoppedEarly = true
      break
    }

    try {
      const hits = rule.check(ruleFile)
      rulesRan.push(rule.id)
      if (rule.coverageNotes) {
        for (const note of rule.coverageNotes(ruleFile)) {
          if (!notes.includes(note)) notes.push(note)
        }
      }
      for (const hit of hits) {
        if (findings.length >= options.limits.maxFindingsPerFile) {
          if (!capNoted) {
            notes.push(`Only the first ${options.limits.maxFindingsPerFile} findings for this file are kept.`)
            capNoted = true
          }
          stoppedEarly = true
          break
        }
        findings.push(
          makeFinding({
            ruleId: rule.id,
            analyzer: 'bugpilot-rules',
            tier: rule.tier,
            severity: hit.severity ?? rule.severity,
            confidence: hit.confidence,
            file: entry.name,
            range: hit.range,
            evidence: hit.evidence,
            message: hit.message,
            explanation: hit.explanation,
            fix: hit.fix ?? null,
            verificationSteps: hit.verificationSteps ?? [],
            limitations: hit.limitations ?? [],
            language: ruleFile.language,
            sourceText: ruleFile.text,
          }),
        )
      }
      if (findings.length >= options.limits.maxFindingsPerFile) break
    } catch (error) {
      notes.push(
        `The ${rule.title} rule failed on this file (${describeError(error)}); the other rules still ran.`,
      )
    }
  }

  sortFindings(findings)
  return { file: entry.name, findings, notes, rulesRan, stoppedEarly }
}

/**
 * Pure, synchronous analysis of already-decoded files. The archive worker has already
 * enforced every byte cap, so this layer only guards its own time and finding count — and that
 * time guard is machine-relative, so a loaded runner cannot use it to decide the finding set.
 */
export function analyzeEntries(
  entries: readonly ArchiveEntry[],
  options: AnalyzeEntriesOptions = {},
): AnalysisBatchResult {
  const limits = resolveAnalysisLimits(options.limits, options.probeMs)
  const rules = options.rules ?? ACTIVE_ANALYZER_RULES
  const files: FileAnalysis[] = []
  let totalFindings = 0

  if (options.signal?.aborted) return { files: [], cancelled: true }
  options.onProgress?.({ phase: 'rules', filesDone: 0, filesTotal: entries.length, findings: 0 })

  for (const entry of entries) {
    const analysis = analyzeFile(entry, { rules, limits, signal: options.signal })
    if (!analysis) return { files: [], cancelled: true }
    files.push(analysis)
    totalFindings += analysis.findings.length
    options.onProgress?.({
      phase: 'rules',
      filesDone: files.length,
      filesTotal: entries.length,
      findings: totalFindings,
    })
  }

  return { files, cancelled: false }
}
