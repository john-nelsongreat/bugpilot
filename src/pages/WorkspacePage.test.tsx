import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import indexHtml from '../../index.html?raw'
import type {
  AnalysisSessionResult,
  AnalyzeUploadOptions,
  SessionProgress,
  UploadInput,
} from '../features/analyzer/analysis/session'
import type { ArchiveEntry, ArchiveReadStats } from '../features/analyzer/archive/guard'
import type { FixPlan } from '../features/analyzer/fixes/plan'
import type { AnalyzerFinding, AnalyzerReport } from '../features/analyzer/types'
import { getAxeViolations } from '../test/axe'
import { WorkspacePage } from './WorkspacePage'

type AnalyzeFunction = (
  input: UploadInput,
  options: AnalyzeUploadOptions,
) => Promise<AnalysisSessionResult>
type PreparePlan = (
  findings: readonly AnalyzerFinding[],
  sources: readonly ArchiveEntry[],
  signal?: AbortSignal,
) => Promise<FixPlan>

const STATS: ArchiveReadStats = {
  walkedRecords: 4,
  producedBytes: 480,
  entries: 3,
  skipped: 1,
  durationMs: 6,
  peakEntryBytes: 320,
}

/**
 * The AWS documentation's own example key id. It is `AKIA` + 16 characters like a real one, so the column
 * and offset arithmetic below measures the shape the rule reports, and the analyzer treats any value
 * containing `example` as a placeholder (rules/context.ts:135). That matters here: `src/repoSecrets.test.ts`
 * runs BugPilot's own secret rules over every tracked file, so a credential-shaped literal that does not
 * read as fake would trip this repository's ship gate.
 */
const ACCESS_KEY = 'AKIAIOSFODNN7EXAMPLE'
const ACCESS_LITERAL = `"${ACCESS_KEY}"`
/** The masked form the plan carries for that span: first four characters, ellipsis, last four. */
const MASKED_KEY = 'AKIA…MPLE'

/** Twelve numbered lines, so an asserted line number can be checked against its own text. */
const APP_LINES = [
  `const key = "${ACCESS_KEY}"`,
  '',
  'export function load() {',
  '  return fetch("http://example.test/api")',
  '}',
  '// TODO: remove before release',
  'export function later() {',
  '  return 1',
  '}',
  'export const done = true',
  'export const also = 2',
  'export const last = 3',
]
const APP_TEXT = `${APP_LINES.join('\n')}\n`

function entry(name: string, text: string): ArchiveEntry {
  return {
    name,
    text,
    language: 'typescript',
    languageSource: 'extension',
    encoding: 'utf-8',
    bytes: text.length,
  }
}

function finding(
  id: string,
  severity: AnalyzerFinding['severity'],
  file: string,
  range: AnalyzerFinding['range'],
  overrides: Partial<AnalyzerFinding> = {},
): AnalyzerFinding {
  return {
    id,
    fingerprint: `fp-${id}`,
    ruleId: 'bugpilot/generic/todo-marker',
    analyzer: 'bugpilot-rules',
    tier: 'pattern',
    severity,
    confidence: { level: 'medium', reason: 'The marker is at the start of a line.' },
    file,
    range,
    evidence: [{ source: 'code snippet', label: `line ${range.startLine}`, quote: 'todo', lineNumber: range.startLine }],
    message: `message for ${id}`,
    explanation: 'The rule found something a reader may have missed.',
    fix: null,
    verificationSteps: [],
    limitations: [],
    ...overrides,
  }
}

function coverage(file: string, status: 'analysed' | 'skipped', skipReason: string | null = null) {
  return {
    file,
    status,
    language: 'typescript' as const,
    languageSource: 'extension' as const,
    languageLabel: status === 'analysed' ? 'TypeScript' : 'Unrecognised file type',
    encoding: 'utf-8' as const,
    bytes: 20,
    findings: status === 'analysed' ? 1 : 0,
    tiers: [],
    skipReason,
    notes: [],
  }
}

function makeReport(): AnalyzerReport {
  return {
    schemaVersion: 1,
    generatedAt: '2026-02-03T04:05:06.000Z',
    includeSnippets: true,
    session: {
      archiveBytes: 480,
      fileCount: 3,
      analysedCount: 2,
      skippedCount: 1,
      skipped: [{ file: 'assets/logo.png', reason: 'Binary file skipped.' }],
    },
    summary: {
      findings: 3,
      bySeverity: { Low: 0, Medium: 1, High: 1, Critical: 1 },
      byTier: { syntax: 1, pattern: 2, 'type-or-dataflow': 0 },
    },
    findings: [
      finding('f-1', 'Critical', 'src/app.ts', { startLine: 1, startColumn: 13, endLine: 1, endColumn: 35 }, {
        ruleId: 'bugpilot/secret/aws-access-key',
        message: 'Possible AWS access key id.',
        confidence: { level: 'high', reason: 'The value has the fixed prefix AWS issues.' },
        evidence: [
          { source: 'code snippet', label: 'line 1', quote: ACCESS_KEY, lineNumber: 1 },
        ],
      }),
      finding('f-2', 'Medium', 'src/app.ts', { startLine: 4, startColumn: 10, endLine: 4, endColumn: 40 }, {
        ruleId: 'bugpilot/generic/insecure-http-url',
        message: 'Plain HTTP URL to a non-local host.',
        fix: {
          explanation: 'Use HTTPS so the request is not readable in transit.',
          whereItMayApply: 'The fetch call on the reported line.',
          exampleCode: 'fetch("https://example.test/api")',
          riskClass: 'needs-review',
          riskReason: 'The host may only serve plain HTTP.',
        },
      }),
      finding('f-3', 'High', 'src/other.ts', { startLine: 6, endLine: 6 }, {
        ruleId: 'bugpilot/python/bare-except',
        message: 'Bare except hides the failure.',
      }),
    ],
    coverage: [
      coverage('src/app.ts', 'analysed'),
      coverage('src/other.ts', 'analysed'),
      coverage('assets/logo.png', 'skipped', 'Binary file skipped.'),
    ],
    limitations: ['This is a static analysis.'],
  }
}

function completedResult(report: AnalyzerReport, sources: readonly ArchiveEntry[]): AnalysisSessionResult {
  return { status: 'completed', message: null, report, stats: STATS, sources }
}

/** A verified candidate for f-1: the only finding the plan can offer an edit for. */
function makePlan(): FixPlan {
  const start = APP_TEXT.indexOf(ACCESS_LITERAL)
  return {
    available: [
      {
        findingId: 'f-1',
        ruleId: 'bugpilot/secret/aws-access-key',
        file: 'src/app.ts',
        targetStartLine: 1,
        targetEndLine: 1,
        edits: [
          {
            file: 'src/app.ts',
            startOffset: start,
            endOffset: start + ACCESS_LITERAL.length,
            newText: 'process.env.AWS_ACCESS_KEY_ID',
          },
        ],
        description: 'Read the value from the environment instead of embedding it.',
        riskClass: 'needs-review',
        behaviourChange: true,
        warnings: ['The deployment must provide the environment variable.'],
        maskedSpans: [
          { startOffset: start + 1, endOffset: start + 21, maskedText: MASKED_KEY },
        ],
      },
    ],
    unavailable: new Map([['f-2', 'The rule that raised this finding proposes no edit.']]),
    dropped: [
      {
        candidate: {
          findingId: 'f-3',
          ruleId: 'bugpilot/python/bare-except',
          file: 'src/other.ts',
          targetStartLine: 6,
          targetEndLine: 6,
          edits: [],
          description: 'Catch the narrowest exception.',
          riskClass: 'safe',
          behaviourChange: false,
          warnings: [],
          maskedSpans: [],
        },
        reason: 'Another proposal for the same lines was kept.',
      },
    ],
  }
}

function selectArchive(name: string): void {
  const input = screen.getByLabelText('Project archive') as HTMLInputElement
  fireEvent.change(input, { target: { files: [new File(['PK'], name, { type: 'application/zip' })] } })
}

function selectFiles(files: File[]): void {
  const input = screen.getByLabelText('Project files') as HTMLInputElement
  fireEvent.change(input, { target: { files } })
}

function rows(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-finding-row]'))
}

function markedLineNumbers(container: HTMLElement): number[] {
  return Array.from(container.querySelectorAll('.ws-line.is-marked')).map((node) =>
    Number(node.querySelector('.ws-line-num')?.textContent),
  )
}

function shownLineNumbers(container: HTMLElement): number[] {
  return Array.from(container.querySelectorAll('.ws-line')).map((node) =>
    Number(node.querySelector('.ws-line-num')?.textContent),
  )
}

function renderedSource(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('.ws-line')).map(
    (node) => node.querySelector('.ws-line-text')?.textContent ?? '',
  )
}

const shippedLang = /<html\b[^>]*\blang="([^"]*)"/i.exec(indexHtml)?.[1]

beforeAll(() => {
  if (shippedLang) document.documentElement.lang = shippedLang
})

afterAll(() => {
  document.documentElement.removeAttribute('lang')
})

afterEach(() => {
  cleanup()
})

describe('Workspace page', () => {
  it('shows the five panels, an honest ready state, and runs nothing until a project is accepted', async () => {
    const analyze = vi.fn<AnalyzeFunction>()
    render(<WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>()} />)

    expect(screen.getByRole('heading', { name: 'Project workspace', level: 1 })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Workspace', level: 2 })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Scan status', level: 2 })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Findings', level: 2 })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Code inspector', level: 2 })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Proposed corrections', level: 2 })).toBeVisible()

    expect(screen.getByText('No project loaded')).toBeVisible()
    expect(screen.getByText('Ready — no scan run yet')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Run scan' })).toBeDisabled()
    expect(screen.getByText('No scan has produced a report yet.')).toBeVisible()
    expect(screen.getByText('Choose a finding to see the source it points at.')).toBeVisible()
    expect(screen.getByText('Corrections are prepared from the findings of a completed scan.')).toBeVisible()
    expect(screen.getByLabelText('Project folder')).toHaveAttribute('webkitdirectory')
    expect(analyze).not.toHaveBeenCalled()
  })

  it('runs the real analyzer on a loose selection and reports only the progress it was given', async () => {
    let push: ((progress: SessionProgress) => void) | null = null
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const analyze = vi.fn<AnalyzeFunction>(async (_input, options) => {
      push = options.onProgress ?? null
      options.onProgress?.({ phase: 'reading', filesDone: 0, filesTotal: 0, findings: 0, detail: '' })
      await gate
      return completedResult(makeReport(), [entry('src/app.ts', APP_TEXT)])
    })

    render(<WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>(async () => makePlan())} />)
    selectFiles([new File([APP_TEXT], 'app.ts', { type: 'text/plain' })])

    await waitFor(() => expect(analyze).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: 'Scanning' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel scan' })).toBeVisible()
    expect(screen.getByText('Reading the upload')).toBeVisible()
    // No total was reported, so no share of the work may be shown.
    expect(document.querySelector('progress')).toBeNull()
    expect(
      screen.getByText('The analyzer has not reported a file total for this stage yet, so no share of the work is shown.'),
    ).toBeVisible()

    // A total arrives, so a share becomes reportable and the counters the analyzer gave are quoted.
    act(() => {
      push?.({ phase: 'reading', filesDone: 1, filesTotal: 2, findings: 0, detail: '' })
    })
    expect(screen.getByRole('progressbar', { name: 'Files read so far' })).toBeVisible()
    expect(screen.getByText(/1 of 2 file\(s\) read/)).toBeVisible()
    expect(screen.getByText('50% of the files this pass plans to read')).toBeVisible()

    release()
    await screen.findByText('Scan completed')

    const [input, options] = analyze.mock.calls[0]
    expect(input.kind).toBe('files')
    if (input.kind !== 'files') throw new Error('expected a loose file input')
    expect(input.sources.map((source) => source.path)).toEqual(['app.ts'])
    expect(options.archiveBytes).toBe(APP_TEXT.length)
    expect(options.signal).toBeInstanceOf(AbortSignal)
    expect(options.includeGenerated).toBe(false)
    expect(options.maxRetainedBytes).toBeGreaterThan(0)
  })

  it('renders findings, selects the first one, points the inspector at the real line and offers one verified correction', async () => {
    const analyze = vi.fn<AnalyzeFunction>(async () =>
      completedResult(makeReport(), [entry('src/app.ts', APP_TEXT)]),
    )
    const preparePlan = vi.fn<PreparePlan>(async () => makePlan())
    const { container } = render(<WorkspacePage analyze={analyze} preparePlan={preparePlan} />)

    selectArchive('my-project.zip')
    await waitFor(() => expect(analyze).toHaveBeenCalledTimes(1))
    const [input] = analyze.mock.calls[0]
    expect(input.kind).toBe('archive')
    if (input.kind !== 'archive') throw new Error('expected an archive input')
    expect(input.name).toBe('my-project')

    const results = await screen.findByRole('heading', { name: 'Findings' })
    await waitFor(() => expect(results).toHaveFocus())
    expect(screen.getByText('Scan completed')).toBeVisible()
    expect(screen.getByText('3 finding(s) from 2 analysed file(s).')).toBeVisible()

    // The report is grouped by file, worst file first.
    expect(screen.getByRole('heading', { level: 3, name: /src\/app\.ts/ })).toBeVisible()
    expect(rows(container).length).toBe(3)
    expect(within(rows(container)[0]).getByText('Possible AWS access key id.')).toBeVisible()
    expect(rows(container)[0]).toHaveAttribute('aria-current', 'true')
    expect(screen.getByText('Showing 3 of 3')).toBeVisible()
    expect(screen.getByText('Correction ready')).toBeVisible()
    expect(screen.getByText('No correction')).toBeVisible()
    expect(screen.getByText('Set aside')).toBeVisible()
    expect(screen.getByText('2 analysed, 1 skipped with a reason')).toBeVisible()
    expect(screen.getByText('Binary file skipped. (1)')).toBeVisible()

    // The inspector shows the held text for the selected finding, with the reported line marked.
    expect(screen.getByText('line 1, columns 13-35')).toBeVisible()
    expect(markedLineNumbers(container)).toEqual([1])
    expect(renderedSource(container)[0]).toBe(APP_LINES[0])
    expect(screen.getByText(ACCESS_KEY)).toBeVisible()
    expect(screen.getByText(/3 line\(s\) below not shown — this file has 12 line\(s\)/)).toBeVisible()

    // The corrections panel shows original and proposed code for the verified candidate only.
    expect(screen.getByText('Read the value from the environment instead of embedding it.')).toBeVisible()
    expect(screen.getByRole('checkbox', { name: /Select this correction/ })).not.toBeChecked()
    expect(screen.getByText(/Not applied to your file/)).toBeVisible()
    const table = screen.getByRole('table')
    const removed = Array.from(
      container.querySelectorAll('.fix-diff-row--remove .fix-diff-code'),
    ).map((node) => node.textContent)
    const added = Array.from(container.querySelectorAll('.fix-diff-row--add .fix-diff-code')).map(
      (node) => node.textContent,
    )
    // The held line is painted through the candidate's mask, so the diff never re-prints the
    // secret it is removing. The added line is the proposal's own text and carries no secret.
    expect(removed).toEqual([`const key = "${MASKED_KEY}"`])
    expect(added).toEqual(['const key = process.env.AWS_ACCESS_KEY_ID'])
    expect(table.textContent).not.toContain(ACCESS_KEY)
    expect(screen.getByText('The deployment must provide the environment variable.')).toBeVisible()
    expect(preparePlan).toHaveBeenCalledTimes(1)

    const checkbox = screen.getByRole('checkbox', { name: /Select this correction/ })
    await userEvent.setup().click(checkbox)
    expect(checkbox).toBeChecked()
    expect(screen.getByText('1 ready · 1 selected')).toBeVisible()
    expect(screen.getByText(/Selecting a correction does not change any file/)).toBeVisible()

    // Nothing was persisted and nothing was exported.
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)

    // Positive control for the accessibility instrument itself: the same runner must report a
    // violation it can see, so a clean result below is evidence and not a silent no-op.
    const control = document.createElement('div')
    control.innerHTML = '<img src="mask.png"><button type="button"></button>'
    container.appendChild(control)
    const controlViolations = await getAxeViolations(container)
    control.remove()
    expect(controlViolations.map((violation) => violation.id).sort()).toEqual(
      expect.arrayContaining(['button-name', 'image-alt']),
    )

    expect(await getAxeViolations(container)).toEqual([])
  })

  it('switches findings in place, keeps the report, and says when a source or a location is unavailable', async () => {
    const analyze = vi.fn<AnalyzeFunction>(async () =>
      completedResult(makeReport(), [entry('src/app.ts', APP_TEXT)]),
    )
    const { container } = render(
      <WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>(async () => makePlan())} />,
    )
    selectFiles([new File([APP_TEXT], 'app.ts')])
    await screen.findByRole('heading', { name: 'Findings' })

    const user = userEvent.setup()
    await user.click(rows(container)[1])
    expect(rows(container)[1]).toHaveAttribute('aria-current', 'true')
    expect(rows(container)[0]).not.toHaveAttribute('aria-current')
    // The report is still there and the inspector moved to the new line.
    expect(rows(container).length).toBe(3)
    expect(screen.getByText('line 4, columns 10-40')).toBeVisible()
    expect(markedLineNumbers(container)).toEqual([4])
    expect(renderedSource(container)[3]).toBe(APP_LINES[3])

    // No verified correction for this finding: the engine's own reason is shown, not an invented fix.
    expect(screen.getByText('No verified correction')).toBeVisible()
    expect(screen.getByText('The rule that raised this finding proposes no edit.')).toBeVisible()
    expect(screen.getByText('Advisory note from the rule')).toBeVisible()
    expect(screen.getByText(/has not applied it/)).toBeVisible()
    expect(screen.queryByRole('checkbox', { name: /Select this correction/ })).toBeNull()

    // src/other.ts was analysed but its text is not held, so the inspector must not paint anything.
    await user.click(rows(container)[2])
    expect(screen.getByText('Source text not held')).toBeVisible()
    expect(container.querySelector('.ws-line')).toBeNull()
    expect(screen.getByText('Set aside')).toBeInTheDocument()
    expect(screen.getByText('Another proposal for the same lines was kept.')).toBeVisible()
  })

  it('says there is no reliable location instead of highlighting a guessed line', async () => {
    const report = makeReport()
    report.findings[0] = finding('f-1', 'Critical', 'src/app.ts', { startLine: 90, endLine: 95 }, {
      message: 'Possible AWS access key id.',
    })
    const analyze = vi.fn<AnalyzeFunction>(async () =>
      completedResult(report, [entry('src/app.ts', APP_TEXT)]),
    )
    const { container } = render(
      <WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>(async () => makePlan())} />,
    )
    selectFiles([new File([APP_TEXT], 'app.ts')])
    await screen.findByRole('heading', { name: 'Findings' })

    expect(screen.getByText('No reliable location')).toBeVisible()
    expect(screen.getByText(/outside the 12 line\(s\) held/)).toBeVisible()
    expect(screen.getByText(/The start of the held file is shown for orientation only/)).toBeVisible()
    expect(markedLineNumbers(container)).toEqual([])
    expect(shownLineNumbers(container)[0]).toBe(1)
  })

  it('moves the selection with the arrow keys and selects with Home and End', async () => {
    const analyze = vi.fn<AnalyzeFunction>(async () =>
      completedResult(makeReport(), [entry('src/app.ts', APP_TEXT)]),
    )
    const { container } = render(
      <WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>(async () => makePlan())} />,
    )
    selectFiles([new File([APP_TEXT], 'app.ts')])
    await screen.findByRole('heading', { name: 'Findings' })

    const list = screen.getByRole('list', { name: 'Findings, grouped by file' })
    rows(container)[0].focus()
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(rows(container)[1]).toHaveFocus()
    expect(rows(container)[1]).toHaveAttribute('aria-current', 'true')
    expect(screen.getByText('line 4, columns 10-40')).toBeVisible()

    fireEvent.keyDown(list, { key: 'End' })
    expect(rows(container)[2]).toHaveFocus()
    expect(screen.getByText('Source text not held')).toBeVisible()

    fireEvent.keyDown(list, { key: 'Home' })
    expect(rows(container)[0]).toHaveFocus()
    expect(rows(container)[0]).toHaveAttribute('aria-current', 'true')

    fireEvent.keyDown(list, { key: 'ArrowUp' })
    expect(rows(container)[0]).toHaveFocus()
  })

  it('filters by severity and file without hiding how many findings remain', async () => {
    const analyze = vi.fn<AnalyzeFunction>(async () =>
      completedResult(makeReport(), [entry('src/app.ts', APP_TEXT)]),
    )
    const { container } = render(
      <WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>(async () => makePlan())} />,
    )
    selectFiles([new File([APP_TEXT], 'app.ts')])
    await screen.findByRole('heading', { name: 'Findings' })

    const user = userEvent.setup()
    // The four severity toggles are the .ws-filter buttons, in the order the panel declares them.
    const severityButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.ws-severity-row .ws-filter'),
    )
    expect(severityButtons.length).toBe(4)
    expect(severityButtons[0].textContent).toBe('Critical1')
    const critical = severityButtons[0]
    expect(critical).toHaveAttribute('aria-pressed', 'false')
    await user.click(critical)
    expect(critical).toHaveAttribute('aria-pressed', 'true')
    expect(rows(container).length).toBe(1)
    expect(screen.getByText('Showing 1 of 3')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(rows(container).length).toBe(3)

    await user.selectOptions(screen.getByLabelText('File'), 'src/app.ts')
    expect(rows(container).length).toBe(2)
    expect(screen.getByText('Showing 2 of 3')).toBeVisible()

    await user.type(screen.getByLabelText('Search'), 'nothing matches')
    expect(rows(container).length).toBe(0)
    expect(
      screen.getByText('No finding matches these filters. 3 finding(s) are still in the report.'),
    ).toBeVisible()
  })

  it('reports a scan that produced nothing without implying the files were clean', async () => {
    const report = makeReport()
    report.findings = []
    report.summary = { findings: 0, bySeverity: { Low: 0, Medium: 0, High: 0, Critical: 0 }, byTier: { syntax: 0, pattern: 0, 'type-or-dataflow': 0 } }
    const analyze = vi.fn<AnalyzeFunction>(async () =>
      completedResult(report, [entry('src/app.ts', APP_TEXT)]),
    )
    render(<WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>()} />)
    selectFiles([new File([APP_TEXT], 'app.ts')])

    expect(await screen.findByText('The scan found nothing in 2 analysed file(s). 1 file(s) were skipped with a reason, so they were not checked.')).toBeVisible()
    expect(screen.getByText('Scan completed')).toBeVisible()
  })

  it('keeps a partial read visible as partial and says what was not reached', async () => {
    const report = makeReport()
    report.session.partial = {
      code: 'wall_clock_exceeded',
      message: 'BugPilot reached its reading limit.',
      analysedFiles: 1,
      plannedFiles: 3,
      unreachedFiles: 2,
      producedBytes: 300,
      plannedBytes: 900,
    }
    const analyze = vi.fn<AnalyzeFunction>(async () => ({
      status: 'partial',
      message: 'BugPilot reached its reading limit.',
      report,
      stats: STATS,
      sources: [entry('src/app.ts', APP_TEXT)],
    }))
    render(<WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>(async () => makePlan())} />)
    selectFiles([new File([APP_TEXT], 'app.ts')])

    expect(await screen.findByText('Scan incomplete — partial result kept')).toBeVisible()
    expect(screen.getByText('Partial read')).toBeVisible()
    expect(screen.getByText(/Read 1 of 3 planned file\(s\); 2 not reached/)).toBeVisible()
    expect(rows(document.body)).toHaveLength(3)
  })

  it('counts suppressed findings instead of letting them vanish', async () => {
    const report = makeReport()
    report.truncated = { stored: 3, suppressed: 41, perRule: { 'bugpilot/generic/todo-marker': 41 } }
    const analyze = vi.fn<AnalyzeFunction>(async () =>
      completedResult(report, [entry('src/app.ts', APP_TEXT)]),
    )
    render(<WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>(async () => makePlan())} />)
    selectFiles([new File([APP_TEXT], 'app.ts')])

    expect(await screen.findByText('Finding limit reached')).toBeVisible()
    expect(screen.getByText(/3 findings are stored and 41 were suppressed/)).toBeVisible()
  })

  it('shows a refusal with the reason the engine gave', async () => {
    const analyze = vi.fn<AnalyzeFunction>(async () => ({
      status: 'refused',
      message: 'The archive declares 40,000 files, above the 20,000 file cap.',
      report: null,
      stats: STATS,
    }))
    render(<WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>()} />)
    selectArchive('big.zip')

    const alert = await screen.findByRole('alert')
    // The refusal is stated in the status line and in the alert that carries the reason.
    expect(within(alert).getByText('Upload refused')).toBeVisible()
    expect(within(alert).getByText('The archive declares 40,000 files, above the 20,000 file cap.')).toBeVisible()
    expect(screen.getByText('No scan has produced a report yet.')).toBeVisible()
  })

  it('refuses a non-container in the archive picker and starts no scan', async () => {
    const analyze = vi.fn<AnalyzeFunction>()
    render(<WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>()} />)
    selectArchive('notes.txt')

    expect(await screen.findByRole('alert')).toBeVisible()
    expect(screen.getByText(/notes\.txt is not a supported archive/)).toBeVisible()
    expect(analyze).not.toHaveBeenCalled()
    expect(screen.getByText('No project loaded')).toBeVisible()
  })

  it('cancels a running scan and keeps the workspace for a retry', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const analyze = vi.fn<AnalyzeFunction>(async () => {
      await gate
      return completedResult(makeReport(), [])
    })
    render(<WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>()} />)
    selectFiles([new File([APP_TEXT], 'app.ts')])
    await waitFor(() => expect(analyze).toHaveBeenCalledTimes(1))

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Cancel scan' }))
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Scan cancelled')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Run scan' })).toBeEnabled()
    expect(screen.getByText('No scan has produced a report yet.')).toBeVisible()
    release()
    // The cancelled run's result is discarded: no report may arrive after the cancel.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rows(document.body)).toHaveLength(0)
    expect(within(alert).getByText('Scan cancelled')).toBeVisible()
  })

  it('reports a plan failure without pretending a correction exists', async () => {
    const analyze = vi.fn<AnalyzeFunction>(async () =>
      completedResult(makeReport(), [entry('src/app.ts', APP_TEXT)]),
    )
    const preparePlan = vi.fn<PreparePlan>(async () => {
      throw new Error('The corrections pass ran out of memory.')
    })
    render(<WorkspacePage analyze={analyze} preparePlan={preparePlan} />)
    selectFiles([new File([APP_TEXT], 'app.ts')])

    expect(await screen.findByText('The corrections plan failed')).toBeVisible()
    expect(screen.getByText('The corrections pass ran out of memory.')).toBeVisible()
    expect(screen.queryByRole('checkbox', { name: /Select this correction/ })).toBeNull()
    // The findings and the inspector are unaffected: only the proposals failed.
    expect(rows(document.body)).toHaveLength(3)
    expect(screen.getByText('line 1, columns 13-35')).toBeVisible()
  })

  it('clears the workspace and writes nothing to storage', async () => {
    const analyze = vi.fn<AnalyzeFunction>(async () =>
      completedResult(makeReport(), [entry('src/app.ts', APP_TEXT)]),
    )
    render(<WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>(async () => makePlan())} />)
    selectFiles([new File([APP_TEXT], 'app.ts')])
    await screen.findByRole('heading', { name: 'Findings' })

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Clear workspace' }))
    expect(screen.getByText('No project loaded')).toBeVisible()
    expect(screen.getByText('Ready — no scan run yet')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Run scan' })).toBeDisabled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('re-runs on request and replaces the previous result', async () => {
    let count = 0
    const analyze = vi.fn<AnalyzeFunction>(async () => {
      count += 1
      if (count === 1) {
        return { status: 'refused', message: 'Too big on the first pass.', report: null, stats: STATS }
      }
      return completedResult(makeReport(), [entry('src/app.ts', APP_TEXT)])
    })
    render(<WorkspacePage analyze={analyze} preparePlan={vi.fn<PreparePlan>(async () => makePlan())} />)
    selectFiles([new File([APP_TEXT], 'app.ts')])
    const firstAlert = await screen.findByRole('alert')
    expect(within(firstAlert).getByText('Upload refused')).toBeVisible()

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Run scan' }))
    await waitFor(() => expect(analyze).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('Scan completed')).toBeVisible()
    expect(screen.queryByText('Too big on the first pass.')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
