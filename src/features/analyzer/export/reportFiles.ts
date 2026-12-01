import type { Severity } from '../../bugs/types'
import type { IgnoreRecord } from '../ignores/store'
import type { AnalyzerFinding, AnalyzerReport } from '../types'
import { MAX_EXPORT_BYTES } from '../archive/limits'
import {
  codeFenceFor,
  escapeMarkdown,
  sanitizeCodeForDisplay,
  sanitizeForDisplay,
} from '../sanitize/display'

const SNIPPET_EXCLUDED_NOTE = 'Evidence quotes were excluded from this export because code snippets were not included.'

/** The per-finding marker shape. Named `ignore`, never `suppress`: `truncated.suppressed` already means "the hit cap dropped this finding". */
export interface ExportedIgnore {
  reason: string
  at: string
  ruleId: string
}

export interface ExportedFinding extends AnalyzerFinding {
  ignored?: true
  ignore?: ExportedIgnore
}

export interface ExportedReport extends Omit<AnalyzerReport, 'findings'> {
  findings: ExportedFinding[]
}

export type IgnoreMap = ReadonlyMap<string, IgnoreRecord>

const utf8Encoder = new TextEncoder()

function utf8Bytes(text: string): number {
  return utf8Encoder.encode(text).length
}

/**
 * The map is keyed by the finding `fingerprint`, the content identity the store records as its event
 * `id` (§2a), so an ignore survives the rename or move that changes `finding.id`. Two findings that
 * share a rule, language and span text therefore share one ignore: that is what content identity buys,
 * and it is stated here rather than left to chance.
 */
function ignoreOf(finding: AnalyzerFinding, ignores?: IgnoreMap): ExportedIgnore | null {
  const record = ignores?.get(finding.fingerprint)
  if (record) return { reason: record.reason, at: record.at, ruleId: record.ruleId }
  return (finding as ExportedFinding).ignore ?? null
}

/**
 * The on-screen report keeps evidence so findings can be checked in place. An export only
 * keeps it when the user ticked the snippet box; otherwise every evidence quote is dropped.
 * An ignored finding gains the `ignored`/`ignore` marker and stays in the list: a dismissal has
 * to be visible in the data, and a live finding gains no key at all so an unmarked export cannot
 * be read as "everything was reviewed and kept".
 */
export function reportForExport(
  report: AnalyzerReport,
  includeSnippets: boolean,
  ignores?: IgnoreMap,
): ExportedReport {
  const marked = ignores !== undefined && ignores.size > 0
  const findings: ExportedFinding[] = !marked
    ? includeSnippets
      ? report.findings
      : report.findings.map((finding) => ({ ...finding, evidence: [] }))
    : report.findings.map((finding) => {
        const record = ignores.get(finding.fingerprint)
        const stamped: ExportedFinding = record
          ? { ...finding, ignored: true, ignore: { reason: record.reason, at: record.at, ruleId: record.ruleId } }
          : { ...finding }
        return includeSnippets ? stamped : { ...stamped, evidence: [] }
      })
  return {
    ...report,
    includeSnippets,
    findings,
    limitations: includeSnippets ? report.limitations : [...report.limitations, SNIPPET_EXCLUDED_NOTE],
  }
}

/**
 * The outbound byte budget (P-3). Distinct from `report.truncated`, which is about the hit cap in
 * the stored report: this one states that the FILE stopped, how many findings it carries, how many
 * matched, and the budget. It appears once per exported file, at the top of the findings area.
 */
export interface ExportTruncation {
  format: 'markdown' | 'json' | 'sarif'
  budgetBytes: number
  findingsRendered: number
  findingsNotRendered: number
  note: string
}

export function exportTruncationNote(
  format: ExportTruncation['format'],
  budgetBytes: number,
  rendered: number,
  notRendered: number,
): string {
  return (
    `This ${format} export reached its ${budgetBytes.toLocaleString('en-US')}-byte budget: ` +
    `${rendered.toLocaleString('en-US')} finding(s) are included and ` +
    `${notRendered.toLocaleString('en-US')} matched finding(s) are not in this file. ` +
    'The stored report keeps every finding.'
  )
}

export function makeExportTruncation(
  format: ExportTruncation['format'],
  budgetBytes: number,
  rendered: number,
  total: number,
): ExportTruncation {
  const notRendered = total - rendered
  return {
    format,
    budgetBytes,
    findingsRendered: rendered,
    findingsNotRendered: notRendered,
    note: exportTruncationNote(format, budgetBytes, rendered, notRendered),
  }
}

/**
 * Bytes a chunk of lines adds to a `join('\n')` that already has content: one newline per line.
 * The first chunk of a document owns one newline fewer, because `join` puts none before it.
 */
function chunkCost(lines: readonly string[]): number {
  let cost = lines.length
  for (const line of lines) cost += utf8Bytes(line)
  return cost
}

function tierCell(available: boolean, ran: boolean, reason: string, label: string): string {
  if (!available) return 'not available'
  return ran ? 'ran' : `not run (${escapeMarkdown(label)}: ${escapeMarkdown(reason)})`
}

function codeSpan(value: string): string {
  return `\`${sanitizeForDisplay(value).replace(/`/g, '\\`')}\``
}

type Push = (line?: string) => void

/** One finding, verbatim as it has always rendered, plus the two ignore lines when it is ignored. */
function pushFindingBlock(push: Push, finding: AnalyzerFinding, ignore: ExportedIgnore | null): void {
  push(`#### ${escapeMarkdown(finding.severity)}: ${escapeMarkdown(finding.message)}`)
  push()
  push(`- Rule: ${codeSpan(finding.ruleId)}`)
  push(`- Tier: ${escapeMarkdown(finding.tier)}`)
  push(`- Analyzer: ${escapeMarkdown(finding.analyzer)}`)
  push(`- Confidence: ${escapeMarkdown(finding.confidence.level)} — ${escapeMarkdown(finding.confidence.reason)}`)
  push(`- Location: line ${finding.range.startLine}${finding.range.startColumn ? `, column ${finding.range.startColumn}` : ''}`)
  push(`- Finding id: ${codeSpan(finding.id)}`)
  if (ignore) {
    push(`- Ignored: ${escapeMarkdown(ignore.reason)}`)
    push(`- Ignore recorded: ${escapeMarkdown(ignore.at)} (rule ${codeSpan(ignore.ruleId)})`)
  }
  push()
  push(escapeMarkdown(finding.explanation))
  push()
  if (finding.evidence.length > 0) {
    push('Evidence:')
    push()
    for (const evidence of finding.evidence) {
      const location = evidence.lineNumber === undefined ? '' : ` (line ${evidence.lineNumber})`
      push(`${escapeMarkdown(evidence.label)}${location}:`)
      push()
      const fence = codeFenceFor(evidence.quote)
      push(fence)
      push(sanitizeCodeForDisplay(evidence.quote))
      push(fence)
      push()
    }
  }
  if (finding.fix) {
    push(`Suggested direction (${escapeMarkdown(finding.fix.riskClass)}, not applied): ${escapeMarkdown(finding.fix.explanation)}`)
    push()
    push(`Where it may apply: ${escapeMarkdown(finding.fix.whereItMayApply)}`)
    push()
    push(`Risk: ${escapeMarkdown(finding.fix.riskReason)}`)
    push()
  } else {
    push('No automatic fix is suggested for this finding.')
    push()
  }
  if (finding.verificationSteps.length > 0) {
    push('Verification steps:')
    push()
    for (const step of finding.verificationSteps) push(`1. ${escapeMarkdown(step)}`)
    push()
  }
  if (finding.limitations.length > 0) {
    push('Finding limitations:')
    push()
    for (const limitation of finding.limitations) push(`- ${escapeMarkdown(limitation)}`)
    push()
  }
}

/** One finding plus the `### file` heading that `pushFindings` used to emit on a file change. */
function findingChunk(
  finding: AnalyzerFinding,
  ignore: ExportedIgnore | null,
  fileChanged: boolean,
): string[] {
  const chunk: string[] = []
  const push: Push = (line = '') => {
    chunk.push(line)
  }
  if (fileChanged) {
    push(`### ${escapeMarkdown(finding.file)}`)
    push()
  }
  pushFindingBlock(push, finding, ignore)
  return chunk
}

const IGNORED_HEADING_LINES: readonly string[] = [
  '## Ignored findings',
  '',
  'These findings were dismissed on purpose. The reason below is the reviewer’s claim, not a verdict that the code is correct.',
  '',
]

/**
 * Everything above the findings list: title, hit-cap and partial notices, the header bullets, the
 * summary table and the `## Findings` heading. `withFindingIntro` is false only when a truncation
 * note replaces the «all stored findings are listed» sentence it would otherwise contradict.
 */
function headLines(report: AnalyzerReport, ignoredCount: number, liveCount: number, withFindingIntro: boolean): string[] {
  const lines: string[] = []
  const push: Push = (line = '') => {
    lines.push(line)
  }

  push('# BugPilot code analysis report')
  push()
  if (report.truncated) {
    const truncated = report.truncated
    push(
      `> **TRUNCATED FINDINGS LIST.** The report stores the first ${truncated.stored.toLocaleString('en-US')} findings; ` +
        `${truncated.suppressed.toLocaleString('en-US')} more matched but are not stored. Per rule: ` +
        Object.entries(truncated.perRule)
          .sort((left, right) => right[1] - left[1])
          .map(([rule, count]) => `${codeSpan(rule)}: ${count.toLocaleString('en-US')}`)
          .join(', '),
    )
    push()
  }
  if (report.session.partial) {
    const partial = report.session.partial
    push(`> **PARTIAL REPORT.** ${escapeMarkdown(partial.message)}`)
    push('>')
    push(
      `> ${partial.analysedFiles} of ${partial.plannedFiles} planned file(s) were analysed; ` +
        `${partial.unreachedFiles} file(s) were not reached. The coverage table names every file.`,
    )
    push()
  }
  push(`Generated: ${report.generatedAt}`)
  push()
  push(`- Files analysed: ${report.session.analysedCount} of ${report.session.fileCount}`)
  push(`- Files skipped: ${report.session.skippedCount}`)
  push(`- Archive bytes: ${report.session.archiveBytes}`)
  push(`- Findings: ${report.summary.findings}`)
  if (ignoredCount > 0) push(`- Ignored: ${ignoredCount}`)
  push(`- Code snippets in this export: ${report.includeSnippets ? 'yes' : 'no'}`)
  push()

  push('## Summary')
  push()
  push('| Severity | Findings |')
  push('| --- | ---: |')
  for (const severity of ['Critical', 'High', 'Medium', 'Low'] as const) {
    push(`| ${severity} | ${report.summary.bySeverity[severity]} |`)
  }
  push()

  push('## Findings')
  push()
  if (withFindingIntro && report.findings.length === 0) {
    push('No rule matched. That does not prove the files are correct; see the limitations below.')
    push()
  } else if (withFindingIntro && liveCount === 0) {
    push(
      `No un-ignored finding remains: all ${ignoredCount} stored finding(s) are listed under "Ignored findings". ` +
        'That does not prove the files are correct; see the limitations below.',
    )
    push()
  }
  return lines
}

/** Everything after the findings list: coverage table, skipped entries and limitations. Never trimmed. */
function tailLines(report: AnalyzerReport): string[] {
  const lines: string[] = []
  const push: Push = (line = '') => {
    lines.push(line)
  }

  push('## Coverage')
  push()
  push('| File | Status | Language | Findings | Syntax | Pattern |')
  push('| --- | --- | --- | ---: | --- | --- |')
  for (const file of report.coverage) {
    const syntax = file.tiers.find((tier) => tier.tier === 'syntax')
    const pattern = file.tiers.find((tier) => tier.tier === 'pattern')
    const status = file.status === 'skipped' ? `skipped: ${escapeMarkdown(file.skipReason ?? 'no reason recorded')}` : 'analysed'
    push(
      `| ${escapeMarkdown(file.file)} | ${status} | ${escapeMarkdown(file.languageLabel)} | ${file.findings} | ${
        syntax ? tierCell(syntax.available, syntax.ran, syntax.reason, 'Syntax') : 'not available'
      } | ${pattern ? tierCell(pattern.available, pattern.ran, pattern.reason, 'Pattern') : 'not available'} |`,
    )
  }
  push()

  if (report.session.skipped.length > 0) {
    push('### Skipped entries')
    push()
    for (const item of report.session.skipped) push(`- ${escapeMarkdown(item.file)}: ${escapeMarkdown(item.reason)}`)
    push()
  }

  push('## Limitations')
  push()
  for (const limitation of report.limitations) push(`- ${escapeMarkdown(limitation)}`)
  push()
  return lines
}

interface MarkdownFit {
  liveKept: number
  ignoredKept: number
  headingKept: boolean
}

/**
 * Walks the findings in render order and keeps the longest prefix that leaves room for the tail.
 * The walk stops at the first finding that does not fit: a truncated file must end on a finding
 * boundary, never mid-block. The ignored section is only attempted after the live list is complete,
 * and its heading is kept only when at least one ignored finding fits under it.
 */
function fitMarkdownItems(
  live: readonly AnalyzerFinding[],
  ignored: readonly AnalyzerFinding[],
  ignores: IgnoreMap | undefined,
  startUsed: number,
  tailCost: number,
  budgetBytes: number,
): { fit: MarkdownFit; used: number } {
  let used = startUsed
  let liveKept = 0
  let currentFile = ''
  for (const finding of live) {
    const cost = chunkCost(findingChunk(finding, ignoreOf(finding, ignores), finding.file !== currentFile))
    if (used + cost + tailCost > budgetBytes) break
    used += cost
    liveKept += 1
    currentFile = finding.file
  }

  let ignoredKept = 0
  let headingKept = false
  if (liveKept === live.length && ignored.length > 0) {
    const headingCost = chunkCost(IGNORED_HEADING_LINES)
    if (used + headingCost + tailCost <= budgetBytes) {
      let usedWithHeading = used + headingCost
      let currentIgnoredFile = ''
      for (const finding of ignored) {
        const cost = chunkCost(findingChunk(finding, ignoreOf(finding, ignores), finding.file !== currentIgnoredFile))
        if (usedWithHeading + cost + tailCost > budgetBytes) break
        usedWithHeading += cost
        ignoredKept += 1
        currentIgnoredFile = finding.file
      }
      if (ignoredKept > 0) {
        headingKept = true
        used = usedWithHeading
      }
    }
  }
  return { fit: { liveKept, ignoredKept, headingKept }, used }
}

function assembleMarkdown(
  head: readonly string[],
  noteLines: readonly string[],
  live: readonly AnalyzerFinding[],
  ignored: readonly AnalyzerFinding[],
  ignores: IgnoreMap | undefined,
  fit: MarkdownFit,
  tail: readonly string[],
): string {
  const lines: string[] = [...head, ...noteLines]
  let currentFile = ''
  for (const finding of live.slice(0, fit.liveKept)) {
    lines.push(...findingChunk(finding, ignoreOf(finding, ignores), finding.file !== currentFile))
    currentFile = finding.file
  }
  if (fit.headingKept) {
    lines.push(...IGNORED_HEADING_LINES)
    let currentIgnoredFile = ''
    for (const finding of ignored.slice(0, fit.ignoredKept)) {
      lines.push(...findingChunk(finding, ignoreOf(finding, ignores), finding.file !== currentIgnoredFile))
      currentIgnoredFile = finding.file
    }
  }
  lines.push(...tail)
  return lines.join('\n')
}

/**
 * The markdown report, bounded to `budgetBytes` of UTF-8. The budget is `MAX_EXPORT_BYTES` unless a
 * caller (the clean export, which reserves room for its own section) passes another one. Below the
 * budget the bytes are exactly what this renderer produced before the budget existed; above it the
 * findings list stops on a finding boundary, `## Coverage` and `## Limitations` stay intact, and one
 * note states the budget, the counts and the format. The note is part of the counted bytes.
 * `noteBudgetBytes` is the budget the note quotes; it differs from the enforced one only in the
 * clean export, whose fixed section is reserved out before this renderer runs.
 */
export function renderReportMarkdown(
  report: AnalyzerReport,
  ignores?: IgnoreMap,
  budgetBytes: number = MAX_EXPORT_BYTES,
  noteBudgetBytes: number = budgetBytes,
): string {
  const ignored = report.findings.filter((finding) => ignoreOf(finding, ignores) !== null)
  const live = report.findings.filter((finding) => ignoreOf(finding, ignores) === null)
  const total = report.findings.length

  const head = headLines(report, ignored.length, live.length, true)
  const tail = tailLines(report)
  const headCost = chunkCost(head) - 1
  const tailCost = chunkCost(tail)

  const first = fitMarkdownItems(live, ignored, ignores, headCost, tailCost, budgetBytes)
  if (first.fit.liveKept === live.length && first.fit.ignoredKept === ignored.length) {
    return assembleMarkdown(head, [], live, ignored, ignores, first.fit, tail)
  }

  // A note will exist, so it must fit too. Reserve its longest form, and when only ignored findings
  // remain below "## Findings", drop the sentence that would claim they are all listed.
  const reserveText = exportTruncationNote('markdown', noteBudgetBytes, 0, total)
  const noteReserve = chunkCost([`> **EXPORT BOUND REACHED.** ${reserveText}`, '']) + 16
  const headWithNote = live.length === 0 ? headLines(report, ignored.length, live.length, false) : head
  const headCostWithNote = chunkCost(headWithNote) - 1
  const second = fitMarkdownItems(
    live,
    ignored,
    ignores,
    headCostWithNote,
    tailCost,
    budgetBytes - noteReserve,
  )

  let fit = second.fit
  let text = ''
  for (;;) {
    const rendered = fit.liveKept + fit.ignoredKept
    const truncation = makeExportTruncation('markdown', noteBudgetBytes, rendered, total)
    text = assembleMarkdown(
      headWithNote,
      [`> **EXPORT BOUND REACHED.** ${truncation.note}`, ''],
      live,
      ignored,
      ignores,
      fit,
      tail,
    )
    if (utf8Bytes(text) <= budgetBytes || rendered === 0) return text
    // The reserved note was an upper bound; a longer-than-reserved note or digit grouping still lands
    // here rather than over budget. Drop one finding from the end and re-check.
    if (fit.ignoredKept > 0) {
      fit = { ...fit, ignoredKept: fit.ignoredKept - 1, headingKept: fit.ignoredKept - 1 > 0 }
    } else {
      fit = { ...fit, liveKept: fit.liveKept - 1 }
    }
  }
}

export function reportFileStem(generatedAt: string): string {
  return `bugpilot-analysis-${generatedAt.replace(/[:.]/g, '-')}`
}

function downloadTextFile(name: string, text: string, type: string): void {
  const blob = new Blob([text], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // Revoking sooner can cancel a blob download that has not started yet.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/**
 * The download seam the results panel calls. `ignores` is optional because a caller without a live
 * ignore store (the CLI path, an older embed) still exports correctly — the findings simply carry no
 * ignore mark. Every builder below takes the same optional map, so the argument cannot be dropped
 * silently between the panel and the file bytes.
 */
export type DownloadReportFile = (
  format: 'markdown' | 'json' | 'sarif',
  report: AnalyzerReport,
  includeSnippets: boolean,
  ignores?: IgnoreMap,
) => void

/**
 * The markdown file the download flow will receive, built without touching the DOM. This is the seam
 * the tests drive: `downloadReportMarkdown` is otherwise unobservable outside a browser, and the
 * un-observable wrapper is exactly where an argument can go missing.
 */
export function buildReportMarkdown(
  report: AnalyzerReport,
  includeSnippets: boolean,
  ignores?: IgnoreMap,
  budgetBytes: number = MAX_EXPORT_BYTES,
): { name: string; text: string } {
  const prepared = reportForExport(report, includeSnippets, ignores)
  return {
    name: `${reportFileStem(report.generatedAt)}.md`,
    // The map was already spent by `reportForExport`, which stamped `ignored`/`ignore` on the findings
    // it marked; `ignoreOf` reads that marker when no map is passed, so the section survives the hand-off.
    // reportFiles.test.ts builds the same report with and without the marker: deleting the fallback in
    // `ignoreOf` fails both of those tests, so this sentence is a test assertion, not a claim.
    text: renderReportMarkdown(prepared, undefined, budgetBytes),
  }
}

/** Builds one file in the tab and hands it to the browser's download flow. */
export function downloadReportMarkdown(
  report: AnalyzerReport,
  includeSnippets: boolean,
  ignores?: IgnoreMap,
): void {
  const file = buildReportMarkdown(report, includeSnippets, ignores)
  downloadTextFile(file.name, file.text, 'text/markdown;charset=utf-8')
}

function renderReportJson(
  prepared: ExportedReport,
  kept: number,
  truncation: ExportTruncation | null,
): string {
  return JSON.stringify(
    {
      ...prepared,
      findings: prepared.findings.slice(0, kept),
      ...(truncation ? { exportTruncation: truncation } : {}),
    },
    null,
    2,
  )
}

/**
 * Keeps the longest prefix of `total` findings whose rendered document fits `budgetBytes`. The
 * renderer is opaque, so the fit is estimated from a 25-finding sample and then verified, and
 * shrunken proportionally, against real serialisations. The document, including the truncation
 * note it carries, is never returned above the budget except at `kept = 0`, where the empty
 * frame alone is over budget and no smaller document exists.
 */
export function fitJsonExport(
  total: number,
  budgetBytes: number,
  format: ExportTruncation['format'],
  render: (kept: number, truncation: ExportTruncation | null) => string,
): { kept: number; truncation: ExportTruncation | null } {
  const zeroBytes = utf8Bytes(render(0, null))
  if (total === 0) {
    if (zeroBytes <= budgetBytes) return { kept: 0, truncation: null }
    return { kept: 0, truncation: makeExportTruncation(format, budgetBytes, 0, 0) }
  }

  const sampleSize = Math.min(total, 25)
  const sampleBytes = utf8Bytes(render(sampleSize, null))
  if (sampleSize === total && sampleBytes <= budgetBytes) {
    return { kept: total, truncation: null }
  }
  const perFinding = Math.max(1, Math.ceil((sampleBytes - zeroBytes) / sampleSize))
  const reserve = 512
  let kept =
    total > sampleSize
      ? Math.min(total, Math.max(0, Math.floor((budgetBytes - zeroBytes - reserve) / perFinding)))
      : total

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const truncation = kept < total ? makeExportTruncation(format, budgetBytes, kept, total) : null
    const bytes = utf8Bytes(render(kept, truncation))
    if (bytes <= budgetBytes) return { kept, truncation }
    if (kept === 0) return { kept: 0, truncation: makeExportTruncation(format, budgetBytes, 0, total) }
    const room = Math.max(1, budgetBytes - zeroBytes - reserve)
    const next = Math.min(kept - 1, Math.floor((room / Math.max(1, bytes - zeroBytes)) * kept))
    kept = Math.max(0, next)
  }
  return { kept, truncation: kept < total ? makeExportTruncation(format, budgetBytes, kept, total) : null }
}

/** The JSON report, bounded by {@link fitJsonExport}; below budget the bytes are unchanged. */
export function buildReportJson(
  report: AnalyzerReport,
  includeSnippets: boolean,
  ignores?: IgnoreMap,
  budgetBytes: number = MAX_EXPORT_BYTES,
): { name: string; text: string } {
  const prepared = reportForExport(report, includeSnippets, ignores)
  const { kept, truncation } = fitJsonExport(prepared.findings.length, budgetBytes, 'json', (count, note) =>
    renderReportJson(prepared, count, note),
  )
  return {
    name: `${reportFileStem(report.generatedAt)}.json`,
    text: renderReportJson(prepared, kept, truncation),
  }
}

export function downloadReportJson(
  report: AnalyzerReport,
  includeSnippets: boolean,
  ignores?: IgnoreMap,
): void {
  const file = buildReportJson(report, includeSnippets, ignores)
  downloadTextFile(file.name, file.text, 'application/json;charset=utf-8')
}

const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json'

type SarifLevel = 'error' | 'warning' | 'note'

const SARIF_LEVEL_BY_SEVERITY: Record<Severity, SarifLevel> = {
  Critical: 'error',
  High: 'error',
  Medium: 'warning',
  Low: 'note',
}

/**
 * SARIF 2.1.0 mirror of the report. Severities are mapped, never recomputed, and evidence
 * quotes, fixes and limitations stay out of the payload: the JSON export remains the channel
 * that carries the honesty lines. Rule descriptors reuse the rule ids already in the report
 * model; no rule catalog is imported here so the page chunk stays free of the rule modules.
 *
 * An ignored result keeps its place in `results[]` and gains `suppressions[]`, the field the
 * SARIF 2.1.0 spec defines for a dismissed result. The word "suppression" is the standard's, not
 * ours: our own formats use `ignored`/`ignore`, and `truncated.suppressed` still means the hit cap.
 *
 * When the budget stops the results list, the run gains `invocations[0].toolExecutionNotifications`,
 * the spec's channel for a tool-generated notice; the rule descriptors stay complete because they
 * are metadata, cheaper than any result, and a consumer keying `ruleIndex` must still resolve.
 */
function renderReportSarifDocument(
  report: AnalyzerReport,
  ignores: IgnoreMap | undefined,
  ruleIds: readonly string[],
  kept: number,
  truncation: ExportTruncation | null,
): string {
  const results = report.findings.slice(0, kept).map((finding) => {
    const ignore = ignoreOf(finding, ignores)
    return {
      ruleId: finding.ruleId,
      ruleIndex: ruleIds.indexOf(finding.ruleId),
      level: SARIF_LEVEL_BY_SEVERITY[finding.severity],
      message: { text: finding.message },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: finding.file.split('/').map(encodeURIComponent).join('/') },
            region: {
              startLine: finding.range.startLine,
              ...(finding.range.startColumn === undefined ? {} : { startColumn: finding.range.startColumn }),
              endLine: finding.range.endLine,
              ...(finding.range.endColumn === undefined ? {} : { endColumn: finding.range.endColumn }),
            },
          },
        },
      ],
      ...(ignore
        ? {
            suppressions: [
              {
                kind: 'external',
                status: 'accepted',
                justification: `${sanitizeForDisplay(ignore.reason)} (ignored ${ignore.at})`,
              },
            ],
          }
        : {}),
    }
  })
  return JSON.stringify(
    {
      $schema: SARIF_SCHEMA,
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'BugPilot',
              rules: ruleIds.map((id) => ({ id, shortDescription: { text: id } })),
            },
          },
          results,
          ...(truncation
            ? {
                invocations: [
                  {
                    executionSuccessful: true,
                    toolExecutionNotifications: [{ level: 'warning', message: { text: truncation.note } }],
                  },
                ],
              }
            : {}),
        },
      ],
    },
    null,
    2,
  )
}

export function renderReportSarif(
  report: AnalyzerReport,
  ignores?: IgnoreMap,
  budgetBytes: number = MAX_EXPORT_BYTES,
): string {
  const ruleIds = Array.from(new Set(report.findings.map((finding) => finding.ruleId))).sort()
  const { kept, truncation } = fitJsonExport(report.findings.length, budgetBytes, 'sarif', (count, note) =>
    renderReportSarifDocument(report, ignores, ruleIds, count, note),
  )
  return renderReportSarifDocument(report, ignores, ruleIds, kept, truncation)
}

/** The SARIF counterpart of {@link buildReportMarkdown}: the same build-without-a-DOM seam. */
export function buildReportSarif(
  report: AnalyzerReport,
  ignores?: IgnoreMap,
  budgetBytes: number = MAX_EXPORT_BYTES,
): { name: string; text: string } {
  return {
    name: `${reportFileStem(report.generatedAt)}.sarif`,
    text: renderReportSarif(report, ignores, budgetBytes),
  }
}

/** Same download flow as the Markdown and JSON exports, with the `.sarif` extension. */
export function downloadReportSarif(report: AnalyzerReport, ignores?: IgnoreMap): void {
  const file = buildReportSarif(report, ignores)
  downloadTextFile(file.name, file.text, 'application/json;charset=utf-8')
}
