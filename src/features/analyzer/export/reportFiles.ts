import type { Severity } from '../../bugs/types'
import type { IgnoreRecord } from '../ignores/store'
import type { AnalyzerFinding, AnalyzerReport } from '../types'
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

/** Groups consecutive findings under one file heading, so each section re-opens its own grouping. */
function pushFindings(push: Push, findings: readonly AnalyzerFinding[], ignores?: IgnoreMap): void {
  let currentFile = ''
  for (const finding of findings) {
    if (finding.file !== currentFile) {
      currentFile = finding.file
      push(`### ${escapeMarkdown(currentFile)}`)
      push()
    }
    pushFindingBlock(push, finding, ignoreOf(finding, ignores))
  }
}

export function renderReportMarkdown(report: AnalyzerReport, ignores?: IgnoreMap): string {
  const lines: string[] = []
  const push: Push = (line = '') => {
    lines.push(line)
  }
  const ignored = report.findings.filter((finding) => ignoreOf(finding, ignores) !== null)
  const live = report.findings.filter((finding) => ignoreOf(finding, ignores) === null)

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
  if (ignored.length > 0) push(`- Ignored: ${ignored.length}`)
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
  if (report.findings.length === 0) {
    push('No rule matched. That does not prove the files are correct; see the limitations below.')
    push()
  } else if (live.length === 0) {
    push(
      `No un-ignored finding remains: all ${ignored.length} stored finding(s) are listed under "Ignored findings". ` +
        'That does not prove the files are correct; see the limitations below.',
    )
    push()
  }

  pushFindings(push, live, ignores)

  if (ignored.length > 0) {
    push('## Ignored findings')
    push()
    push('These findings were dismissed on purpose. The reason below is the reviewer’s claim, not a verdict that the code is correct.')
    push()
    pushFindings(push, ignored, ignores)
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

  return lines.join('\n')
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

export type DownloadReportFile = (
  format: 'markdown' | 'json',
  report: AnalyzerReport,
  includeSnippets: boolean,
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
): { name: string; text: string } {
  const prepared = reportForExport(report, includeSnippets, ignores)
  return {
    name: `${reportFileStem(report.generatedAt)}.md`,
    // The map was already spent by `reportForExport`, which stamped `ignored`/`ignore` on the findings
    // it marked; `ignoreOf` reads that marker when no map is passed, so the section survives the hand-off.
    // reportFiles.test.ts builds the same report with and without the marker: deleting the fallback in
    // `ignoreOf` fails both of those tests, so this sentence is a test assertion, not a claim.
    text: renderReportMarkdown(prepared),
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

export function downloadReportJson(
  report: AnalyzerReport,
  includeSnippets: boolean,
  ignores?: IgnoreMap,
): void {
  const prepared = reportForExport(report, includeSnippets, ignores)
  downloadTextFile(
    `${reportFileStem(report.generatedAt)}.json`,
    JSON.stringify(prepared, null, 2),
    'application/json;charset=utf-8',
  )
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
 */
export function renderReportSarif(report: AnalyzerReport, ignores?: IgnoreMap): string {
  const ruleIds = Array.from(new Set(report.findings.map((finding) => finding.ruleId))).sort()
  const results = report.findings.map((finding) => {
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
        },
      ],
    },
    null,
    2,
  )
}

/** The SARIF counterpart of {@link buildReportMarkdown}: the same build-without-a-DOM seam. */
export function buildReportSarif(
  report: AnalyzerReport,
  ignores?: IgnoreMap,
): { name: string; text: string } {
  return { name: `${reportFileStem(report.generatedAt)}.sarif`, text: renderReportSarif(report, ignores) }
}

/** Same download flow as the Markdown and JSON exports, with the `.sarif` extension. */
export function downloadReportSarif(report: AnalyzerReport, ignores?: IgnoreMap): void {
  const file = buildReportSarif(report, ignores)
  downloadTextFile(file.name, file.text, 'application/json;charset=utf-8')
}
