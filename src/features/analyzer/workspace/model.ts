import type { Severity } from '../../bugs/types'
import type { SessionPhase, SessionProgress, SessionStatus } from '../analysis/session'
import type { ArchiveEntry } from '../archive/guard'
import type { FixPlan } from '../fixes/plan'
import type { FixCandidate } from '../fixes/types'
import type { AnalyzerFinding, FileCoverage, FileRange } from '../types'

/**
 * Pure presentation helpers for the Version 2 workspace screen.
 *
 * Every value here is derived from what the analyzer actually returned. Nothing in this module
 * invents a percentage, a line number, a language label or a fix: when the analyzer did not say
 * something, these helpers report the gap instead of filling it.
 */

/** Lines of unchanged source shown above and below a reported range. */
export const INSPECTOR_CONTEXT_LINES = 8

/** Upper bound on the source lines one inspector view paints for a very wide range. */
export const INSPECTOR_MAX_LINES = 400

/** Upper bound on the source lines painted when there is no reliable range to centre on. */
export const INSPECTOR_HEAD_LINES = 60

export const PHASE_LABELS: Record<SessionPhase, string> = {
  reading: 'Reading the upload',
  rules: 'Running BugPilot rules',
  engines: 'Running deep analysis engines',
  typescript: 'Checking TypeScript syntax',
}

export const STATUS_LABELS: Record<SessionStatus, string> = {
  completed: 'Scan completed',
  partial: 'Scan incomplete — partial result kept',
  cancelled: 'Scan cancelled',
  refused: 'Upload refused',
  error: 'Scan failed',
}

export const SEVERITY_ORDER: readonly Severity[] = ['Critical', 'High', 'Medium', 'Low']

export function severityRank(severity: Severity): number {
  const index = SEVERITY_ORDER.indexOf(severity)
  // An unlisted severity sorts last rather than first, so it stays visible instead of hiding
  // above the findings a reviewer needs to see.
  return index === -1 ? SEVERITY_ORDER.length : index
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown size'
  if (bytes < 1_024) return `${bytes} B`
  if (bytes < 1_048_576) return `${Math.round(bytes / 1_024)} KiB`
  const mebibytes = bytes / 1_048_576
  if (mebibytes < 1_024) {
    return `${mebibytes < 10 ? mebibytes.toFixed(1) : Math.round(mebibytes)} MiB`
  }
  const gibibytes = mebibytes / 1_024
  return `${gibibytes < 10 ? gibibytes.toFixed(1) : Math.round(gibibytes)} GiB`
}

/**
 * A progress caption built only from the reader's own counters and detail string. It never
 * estimates a share of work that the analyzer did not report.
 */
export function progressCaption(progress: SessionProgress | null): string {
  if (!progress) return 'Waiting for the analyzer to report'
  const phase = PHASE_LABELS[progress.phase] ?? progress.phase
  const detail = progress.detail?.trim()
  if (detail) return `${phase} — ${detail}`
  if (progress.filesTotal > 0) {
    return `${phase} — ${progress.filesDone} of ${progress.filesTotal} file(s) read`
  }
  return phase
}

/**
 * The completed/known share of files, or `null` when the analyzer has not reported a total yet.
 * A null here means the screen shows an indeterminate state instead of a made-up bar.
 */
export function progressRatio(progress: SessionProgress | null): number | null {
  if (!progress || progress.filesTotal <= 0) return null
  const done = Math.max(0, Math.min(progress.filesDone, progress.filesTotal))
  return done / progress.filesTotal
}

export function formatPercent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`
}

/**
 * Groups the findings of one upload by file so the report reads as a project, not as a flat list.
 * Files sort by their most severe finding, then by name, so the worst work stays at the top without
 * hiding anything.
 */
export interface FindingGroup {
  file: string
  findings: AnalyzerFinding[]
}

export function groupFindingsByFile(findings: readonly AnalyzerFinding[]): FindingGroup[] {
  const groups = new Map<string, AnalyzerFinding[]>()
  for (const item of findings) {
    const existing = groups.get(item.file)
    if (existing) existing.push(item)
    else groups.set(item.file, [item])
  }
  const sorted = [...groups.entries()].map(([file, items]) => ({
    file,
    findings: [...items].sort(compareFindings),
  }))
  sorted.sort((left, right) => {
    const leftRank = severityRank(left.findings[0].severity)
    const rightRank = severityRank(right.findings[0].severity)
    if (leftRank !== rightRank) return leftRank - rightRank
    return left.file.localeCompare(right.file)
  })
  return sorted
}

export function compareFindings(left: AnalyzerFinding, right: AnalyzerFinding): number {
  const bySeverity = severityRank(left.severity) - severityRank(right.severity)
  if (bySeverity !== 0) return bySeverity
  const byFile = left.file.localeCompare(right.file)
  if (byFile !== 0) return byFile
  if (left.range.startLine !== right.range.startLine) {
    return left.range.startLine - right.range.startLine
  }
  return left.id.localeCompare(right.id)
}

export interface WorkspaceFilters {
  severity: Severity | 'all'
  file: string | 'all'
  query: string
}

export const DEFAULT_FILTERS: WorkspaceFilters = {
  severity: 'all',
  file: 'all',
  query: '',
}

export function filtersActive(filters: WorkspaceFilters): boolean {
  return filters.severity !== 'all' || filters.file !== 'all' || filters.query.trim() !== ''
}

/**
 * Applies the reviewer's own filters. The unfiltered set is never mutated, so clearing a filter
 * restores every finding, and a filtered-out count is always stated next to the result.
 */
export function filterFindings(
  findings: readonly AnalyzerFinding[],
  filters: WorkspaceFilters,
): AnalyzerFinding[] {
  const query = filters.query.trim().toLowerCase()
  return findings
    .filter((finding) => {
      if (filters.severity !== 'all' && finding.severity !== filters.severity) return false
      if (filters.file !== 'all' && finding.file !== filters.file) return false
      if (!query) return true
      return (
        finding.message.toLowerCase().includes(query) ||
        finding.ruleId.toLowerCase().includes(query) ||
        finding.file.toLowerCase().includes(query)
      )
    })
    .sort(compareFindings)
}

export interface FileOption {
  file: string
  count: number
}

export function fileListOptions(findings: readonly AnalyzerFinding[]): FileOption[] {
  const counts = new Map<string, number>()
  for (const finding of findings) {
    counts.set(finding.file, (counts.get(finding.file) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([file, count]) => ({ file, count }))
    .sort((left, right) => left.file.localeCompare(right.file))
}

export function severityCounts(
  findings: readonly AnalyzerFinding[],
): Record<Severity, number> {
  const counts: Record<Severity, number> = { Low: 0, Medium: 0, High: 0, Critical: 0 }
  for (const finding of findings) counts[finding.severity] += 1
  return counts
}

/** How many files the report says were analysed, skipped, and why. */
export interface CoverageCounts {
  analysed: number
  skipped: number
  /** Skip reasons in the order the report gave them, most frequent first. */
  reasons: { reason: string; count: number }[]
}

export function coverageCounts(coverage: readonly FileCoverage[]): CoverageCounts {
  let analysed = 0
  let skipped = 0
  const reasons = new Map<string, number>()
  for (const entry of coverage) {
    if (entry.status === 'analysed') analysed += 1
    else skipped += 1
    const reason = entry.skipReason ?? (entry.status === 'analysed' ? null : 'No reason reported')
    if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
  }
  return {
    analysed,
    skipped,
    reasons: [...reasons.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((left, right) => right.count - left.count || left.reason.localeCompare(right.reason)),
  }
}

export interface SourceLookup {
  get: (file: string) => ArchiveEntry | undefined
  size: number
}

/**
 * Indexes the in-memory source text the session kept. Absence from this map is the only honest way
 * to know that BugPilot no longer holds a file's text.
 */
export function indexSources(sources: readonly ArchiveEntry[]): SourceLookup {
  const map = new Map<string, ArchiveEntry>()
  for (const entry of sources) map.set(entry.name, entry)
  return { get: (file) => map.get(file), size: map.size }
}

export interface SourceLine {
  /** 1-based, taken from the position in the held text. */
  number: number
  text: string
  /** True when the reported range covers this line. */
  marked: boolean
}

export interface SourceWindow {
  lines: SourceLine[]
  /** 1-based line number of `lines[0]`. */
  firstLine: number
  totalLines: number
  hiddenBefore: number
  hiddenAfter: number
}

export type InspectorView =
  | { kind: 'idle' }
  | { kind: 'no-source'; file: string }
  | { kind: 'anchored'; file: string; languageLabel: string | null; window: SourceWindow; range: FileRange; columns: string | null }
  | { kind: 'unanchored'; file: string; languageLabel: string | null; window: SourceWindow; note: string }

function splitLines(text: string): string[] {
  // A trailing newline is not an extra line of code.
  const parts = text.split('\n')
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop()
  return parts
}

function windowAround(
  lines: readonly string[],
  centreStart: number,
  centreEnd: number,
  contextLines: number,
  maxLines: number,
): SourceWindow {
  const total = lines.length
  const from = Math.max(1, centreStart - contextLines)
  const to = Math.min(total, centreEnd + contextLines)
  let first = from
  let last = to
  if (last - first + 1 > maxLines) {
    // Keep the reported lines themselves visible and trim the context instead of the finding.
    last = Math.min(total, first + maxLines - 1)
  }
  const painted: SourceLine[] = []
  for (let index = first; index <= last; index += 1) {
    painted.push({
      number: index,
      text: lines[index - 1] ?? '',
      marked: index >= centreStart && index <= centreEnd,
    })
  }
  return {
    lines: painted,
    firstLine: first,
    totalLines: total,
    hiddenBefore: first - 1,
    hiddenAfter: total - last,
  }
}

/**
 * True when the analyzer's range can be pointed at in the text BugPilot actually holds. A range
 * outside the held file, or one with no usable line numbers, is not a location: the inspector says
 * so instead of guessing where the code is.
 */
export function isReliableRange(range: FileRange | null | undefined, totalLines: number): boolean {
  if (!range) return false
  return (
    Number.isInteger(range.startLine) &&
    Number.isInteger(range.endLine) &&
    range.startLine >= 1 &&
    range.endLine >= range.startLine &&
    range.startLine <= totalLines
  )
}

export function describeColumns(range: FileRange): string | null {
  const { startColumn, endColumn } = range
  if (typeof startColumn !== 'number' || startColumn < 1) return null
  if (typeof endColumn !== 'number' || endColumn < startColumn) return `column ${startColumn}`
  return startColumn === endColumn
    ? `column ${startColumn}`
    : `columns ${startColumn}-${endColumn}`
}

export function lineLabel(range: FileRange): string {
  if (range.endLine === range.startLine) return `line ${range.startLine}`
  return `lines ${range.startLine}-${range.endLine}`
}

export function findingLocationLabel(finding: AnalyzerFinding): string {
  const columns = describeColumns(finding.range)
  const at = lineLabel(finding.range)
  return columns ? `${finding.file} · ${at}, ${columns}` : `${finding.file} · ${at}`
}

/**
 * Builds the inspector state for one finding: the real held text, the real reported range, and an
 * explicit statement when either is missing.
 */
export function buildInspectorView(input: {
  finding: AnalyzerFinding | null
  sources: SourceLookup | null
  coverage: readonly FileCoverage[]
  contextLines?: number
  maxLines?: number
}): InspectorView {
  const { finding, sources, coverage } = input
  const contextLines = input.contextLines ?? INSPECTOR_CONTEXT_LINES
  const maxLines = input.maxLines ?? INSPECTOR_MAX_LINES
  if (!finding) return { kind: 'idle' }

  const label = coverage.find((entry) => entry.file === finding.file)?.languageLabel ?? null
  const entry = sources?.get(finding.file)
  if (!entry) return { kind: 'no-source', file: finding.file }

  const lines = splitLines(entry.text)
  if (!isReliableRange(finding.range, lines.length)) {
    const head = windowAround(lines, 1, Math.min(lines.length, INSPECTOR_HEAD_LINES), 0, INSPECTOR_HEAD_LINES)
    return {
      kind: 'unanchored',
      file: finding.file,
      languageLabel: label,
      window: { ...head, lines: head.lines.map((line) => ({ ...line, marked: false })) },
      note: `The analyzer reported ${lineLabel(finding.range)}, which is outside the ${lines.length} line(s) held for this file, so no line is highlighted.`,
    }
  }

  const centreEnd = Math.min(finding.range.endLine, lines.length)
  return {
    kind: 'anchored',
    file: finding.file,
    languageLabel: label,
    window: windowAround(lines, finding.range.startLine, centreEnd, contextLines, maxLines),
    range: finding.range,
    columns: describeColumns(finding.range),
  }
}

/** The matched text, when the analyzer quoted one. */
export function firstEvidenceQuote(finding: AnalyzerFinding): string | null {
  const quote = finding.evidence.find((item) => typeof item.quote === 'string' && item.quote.trim() !== '')
  return quote ? quote.quote : null
}

/** False when the displayed window was clamped so tightly that part of the reported range is hidden. */
export function windowCoversRange(window: SourceWindow, range: FileRange): boolean {
  const last = window.firstLine + window.lines.length - 1
  const reportedEnd = Math.min(range.endLine, window.totalLines)
  return range.startLine >= window.firstLine && reportedEnd <= last
}

export type ProposalState =
  | { kind: 'verified'; candidate: FixCandidate }
  | { kind: 'dropped'; reason: string }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'pending' }
  | { kind: 'none' }

/**
 * Where a finding stands in the correction plan. Verified means the engine re-read the target and
 * the edits applied to it; it never means the file on disk changed.
 */
export function proposalStateFor(findingId: string, plan: FixPlan | null): ProposalState {
  if (!plan) return { kind: 'pending' }
  const candidate = plan.available.find((item) => item.findingId === findingId)
  if (candidate) return { kind: 'verified', candidate }
  const dropped = plan.dropped.find((item) => item.candidate.findingId === findingId)
  if (dropped) return { kind: 'dropped', reason: dropped.reason }
  const reason = plan.unavailable.get(findingId)
  if (reason) return { kind: 'unavailable', reason }
  return { kind: 'none' }
}

/**
 * The project name shown in the workspace header. An archive is named for its file; a folder
 * selection is named for the folder the picked paths share. Nothing here claims a name the browser
 * did not report.
 */
export function projectLabel(input: {
  archiveName: string | null
  sourcePaths: readonly string[]
}): string {
  if (input.archiveName) return input.archiveName.replace(/\.(zip|tar|tar\.gz|tgz|gz)$/i, '')
  const first = input.sourcePaths[0]
  if (!first) return 'No project loaded'
  const segments = first.split('/').filter((part) => part.length > 0)
  if (segments.length > 1) return segments[0]
  return `${first} (${input.sourcePaths.length} file${input.sourcePaths.length === 1 ? '' : 's'})`
}

