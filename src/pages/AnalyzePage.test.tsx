import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import indexHtml from '../../index.html?raw'
import type { AnalysisSessionResult, AnalyzeUploadOptions, UploadInput } from '../features/analyzer/analysis/session'
import type { ArchiveReadStats } from '../features/analyzer/archive/guard'
import type { DownloadReportFile } from '../features/analyzer/export/reportFiles'
import type { AnalyzerFinding, AnalyzerReport } from '../features/analyzer/types'
import { getAxeViolations } from '../test/axe'
import { AnalyzePage } from './AnalyzePage'

type AnalyzeFunction = (input: UploadInput, options: AnalyzeUploadOptions) => Promise<AnalysisSessionResult>

const STATS: ArchiveReadStats = {
  walkedRecords: 3,
  producedBytes: 64,
  entries: 2,
  skipped: 1,
  durationMs: 4,
  peakEntryBytes: 40,
}

// A shared CI runner can be preempted for seconds; a latency number there decides nothing. The structural
// assertions carry that verdict, so the clock is asserted only locally — the same split as the ReDoS gate in
// src/diagnostics/redos.test.ts and src/features/analyzer/suppression/manifest.test.ts.
const TIMING_ENFORCED = process.env.CI !== 'true'

function finding(overrides: Partial<AnalyzerFinding> & Pick<AnalyzerFinding, 'id' | 'severity' | 'message' | 'file'>): AnalyzerFinding {
  return {
    ruleId: 'bugpilot/generic/todo-marker',
    analyzer: 'bugpilot-rules',
    tier: 'pattern',
    confidence: { level: 'medium', reason: 'The marker is at the start of a line.' },
    range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 8 },
    evidence: [
      { source: 'code snippet', label: 'Line 1', quote: 'const todo = "later"', lineNumber: 1 },
    ],
    explanation: 'The rule found a marker the reader may have missed.',
    fix: {
      explanation: 'Resolve the marker and remove it.',
      whereItMayApply: 'The marked line.',
      exampleCode: '',
      riskClass: 'manual-only',
      riskReason: 'Only the owner knows whether the work is still planned.',
    },
    verificationSteps: ['Search the file for the remaining marker.'],
    limitations: ['The rule cannot tell whether the task is already done.'],
    fingerprint: '003474d920d4d3313c6b7835cab54255ffbef400d6dd16bb3230d59f48852c06',
    ...overrides,
  }
}

function makeReport(): AnalyzerReport {
  return {
    schemaVersion: 1,
    generatedAt: '2026-02-03T04:05:06.000Z',
    includeSnippets: true,
    session: {
      archiveBytes: 64,
      fileCount: 3,
      analysedCount: 2,
      skippedCount: 1,
      skipped: [{ file: 'assets/logo.png', reason: 'Binary file skipped.' }],
    },
    summary: {
      findings: 2,
      bySeverity: { Low: 1, Medium: 0, High: 0, Critical: 1 },
      byTier: { syntax: 0, pattern: 2, 'type-or-dataflow': 0 },
    },
    findings: [
      finding({
        id: 'f-11111111-1',
        severity: 'Critical',
        message: 'Possible AWS access key id.',
        file: 'src/app.ts',
        ruleId: 'bugpilot/secret/aws-access-key',
        confidence: { level: 'high', reason: 'The value has the fixed prefix AWS issues.' },
        range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 12 },
        evidence: [
          { source: 'code snippet', label: 'Line 1', quote: 'const key = "***"', lineNumber: 1 },
        ],
      }),
      finding({
        id: 'f-22222222-5',
        severity: 'Low',
        message: 'Plain HTTP URL to a non-local host.',
        file: 'src/app.ts',
        ruleId: 'bugpilot/generic/insecure-http-url',
        range: { startLine: 5, startColumn: 1, endLine: 5, endColumn: 20 },
        evidence: [
          {
            source: 'code snippet',
            label: 'Line 5',
            quote: 'fetch("http://example.test/api")',
            lineNumber: 5,
          },
        ],
      }),
    ],
    coverage: [
      {
        file: 'src/app.ts',
        status: 'analysed',
        language: 'typescript',
        languageSource: 'extension',
        languageLabel: 'TypeScript',
        encoding: 'utf-8',
        bytes: 40,
        findings: 2,
        tiers: [
          { tier: 'syntax', available: true, ran: true, reason: 'Syntax diagnostics ran.' },
          { tier: 'pattern', available: true, ran: true, reason: 'BugPilot pattern rules.' },
        ],
        skipReason: null,
        notes: [],
      },
      {
        file: 'scripts/tool.py',
        status: 'analysed',
        language: 'python',
        languageSource: 'extension',
        languageLabel: 'Python',
        encoding: 'utf-8',
        bytes: 24,
        findings: 0,
        tiers: [
          { tier: 'syntax', available: false, ran: false, reason: 'No Python syntax engine is bundled.' },
          { tier: 'pattern', available: true, ran: true, reason: 'BugPilot pattern rules.' },
        ],
        skipReason: null,
        notes: [],
      },
      {
        file: 'assets/logo.png',
        status: 'skipped',
        language: 'unknown',
        languageSource: 'name-only',
        languageLabel: 'Unrecognised file type',
        encoding: null,
        bytes: 0,
        findings: 0,
        tiers: [
          { tier: 'syntax', available: false, ran: false, reason: 'Skipped.' },
          { tier: 'pattern', available: false, ran: false, reason: 'Skipped.' },
        ],
        skipReason: 'Binary file skipped.',
        notes: [],
      },
    ],
    limitations: ['This is a static analysis.'],
  }
}

function completedAnalyze(report: AnalyzerReport, onOptions?: (options: AnalyzeUploadOptions) => void): AnalyzeFunction {
  return async (_input, options) => {
    onOptions?.(options)
    options.onProgress?.({
      phase: 'rules',
      filesDone: 1,
      filesTotal: 2,
      findings: 1,
      detail: 'Pattern rules: 1 of 2 file(s) checked.',
    })
    return { status: 'completed', message: null, report, stats: STATS }
  }
}

function selectFiles(files: File[]): void {
  const input = screen.getByLabelText('Choose files to analyse') as HTMLInputElement
  fireEvent.change(input, { target: { files } })
}

const shippedLang = /<html\b[^>]*\blang="([^"]*)"/i.exec(indexHtml)?.[1]

beforeAll(() => {
  if (shippedLang) document.documentElement.lang = shippedLang
})

afterAll(() => {
  document.documentElement.removeAttribute('lang')
})

describe('Analyze page', () => {
  it('shows the privacy note, upload limits, pickers and empty state before any upload', async () => {
    const analyze = vi.fn<AnalyzeFunction>()
    render(<AnalyzePage analyze={analyze} />)

    expect(screen.getByRole('heading', { name: 'Analyze code', level: 1 })).toBeVisible()
    expect(screen.getByText(/Local analysis only/)).toBeVisible()
    expect(screen.getByText(/Zip up to 2 GiB/)).toBeVisible()
    expect(screen.getByText(/analyses up to 20,000 files/)).toBeVisible()
    expect(
      screen.getByText(/unsafe paths, overlapping entries and duplicate names are refused/i),
    ).toBeVisible()
    expect(
      screen.getByText(/encrypted entries, nested archives and symbolic links are skipped/i),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Choose files' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Choose a folder' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'No files checked yet' })).toBeVisible()
    expect(screen.getByLabelText('Choose a folder to analyse')).toHaveAttribute('webkitdirectory')
    expect(analyze).not.toHaveBeenCalled()
  })

  it('reads loose files, shows progress, and renders findings with coverage and honesty notes', async () => {
    const analyze = vi.fn<AnalyzeFunction>(completedAnalyze(makeReport()))
    const { container } = render(
      <AnalyzePage
        analyze={analyze}
        readFile={async () => new Uint8Array([1])}
        downloadReportFile={vi.fn()}
      />,
    )

    selectFiles([new File(['const x = 1\n'], 'app.ts', { type: 'text/plain' })])

    const resultsHeading = await screen.findByRole('heading', { name: 'Results for 2 files' })
    await waitFor(() => expect(resultsHeading).toHaveFocus())

    const [input, options] = analyze.mock.calls[0]
    expect(input.kind).toBe('files')
    if (input.kind !== 'files') throw new Error('expected loose files')
    expect(input.sources.map((source) => source.path)).toEqual(['app.ts'])
    expect(options.archiveBytes).toBeGreaterThan(0)

    expect(screen.getByText('Possible AWS access key id.')).toBeVisible()
    expect(screen.queryByText('Plain HTTP URL to a non-local host.')).not.toBeVisible()
    const user = userEvent.setup()
    await user.click(screen.getByText('Notes (1)'))
    expect(screen.getByText('Plain HTTP URL to a non-local host.')).toBeVisible()
    expect(screen.getByText('No findings does not mean no bugs')).toBeVisible()
    expect(screen.getAllByText(/TypeScript/).length).toBeGreaterThan(0)
    expect(screen.getByText(/No Python syntax engine is bundled/)).toBeVisible()
    expect(screen.getByText(/Binary file skipped/)).toBeVisible()

    await user.selectOptions(screen.getByLabelText('Severity'), 'Low')

    expect(screen.queryByText('Possible AWS access key id.')).not.toBeInTheDocument()
    expect(screen.getByText('Plain HTTP URL to a non-local host.')).toBeVisible()
    expect(screen.getByRole('status', { name: 'Filtered finding count' })).toHaveTextContent(
      'Showing 0 of 1 finding.',
    )

    await user.click(screen.getByRole('button', { name: 'Reset filters' }))
    expect(screen.getByText('Possible AWS access key id.')).toBeVisible()

    expect(await getAxeViolations(container)).toEqual([])
  })

  it('renders a partial report as partial and names the files that were not reached', async () => {
    const report = makeReport()
    report.session.partial = {
      code: 'wall_clock_exceeded',
      message: 'BugPilot reached its 300 second reading limit.',
      analysedFiles: 2,
      plannedFiles: 3,
      unreachedFiles: 1,
      producedBytes: 64,
      plannedBytes: 80,
    }
    const analyze = vi.fn<AnalyzeFunction>(async () => ({
      status: 'partial',
      message: 'BugPilot reached its 300 second reading limit.',
      report,
      stats: STATS,
      partial: {
        code: 'wall_clock_exceeded',
        message: 'BugPilot reached its 300 second reading limit.',
        analysedFiles: 2,
        plannedFiles: 3,
        unreachedFiles: 1,
        producedBytes: 64,
        plannedBytes: 80,
      },
    }))
    const { container } = render(
      <AnalyzePage analyze={analyze} readFile={async () => new Uint8Array([1])} />,
    )

    selectFiles([new File(['const x = 1\n'], 'app.ts', { type: 'text/plain' })])

    expect(
      await screen.findByRole('heading', { name: 'Partial results for 2 files' }),
    ).toBeVisible()
    expect(screen.getByText('Partial report — this is not the whole upload')).toBeVisible()
    expect(screen.getByText(/2 of 3 planned files analysed; 1 file not reached/)).toBeVisible()
    expect(screen.getByText(/The exported report and clean export carry the same partial marker/)).toBeVisible()
    // A partial run never offers the deep-engine gate, which would imply a complete first pass.
    expect(screen.queryByRole('heading', { name: /deep/i })).not.toBeInTheDocument()

    expect(await getAxeViolations(container)).toEqual([])
  })

  it('downloads reports without snippets by default and includes them after opting in', async () => {
    const user = userEvent.setup()
    const download = vi.fn<DownloadReportFile>()
    render(
      <AnalyzePage
        analyze={completedAnalyze(makeReport())}
        readFile={async () => new Uint8Array([1])}
        downloadReportFile={download}
      />,
    )

    selectFiles([new File(['const x = 1\n'], 'app.ts', { type: 'text/plain' })])
    await screen.findByRole('heading', { name: 'Results for 2 files' })

    const snippetBox = screen.getByRole('checkbox', {
      name: /Include code snippets/,
    })
    expect(snippetBox).not.toBeChecked()

    await user.click(screen.getByRole('button', { name: 'Download report.md' }))
    expect(download).toHaveBeenLastCalledWith('markdown', expect.any(Object), false, expect.any(Map))
    expect(screen.getByRole('status', { name: 'Export status' })).toHaveTextContent(
      'report.md downloaded. Evidence quotes were left out.',
    )

    await user.click(snippetBox)
    await user.click(screen.getByRole('button', { name: 'Download report.json' }))
    expect(download).toHaveBeenLastCalledWith('json', expect.any(Object), true, expect.any(Map))
    expect(screen.getByRole('status', { name: 'Export status' })).toHaveTextContent(
      'report.json downloaded. Evidence quotes are included.',
    )

    await user.click(screen.getByRole('button', { name: 'Download report.sarif' }))
    expect(download).toHaveBeenLastCalledWith('sarif', expect.any(Object), true, expect.any(Map))
    expect(screen.getByRole('status', { name: 'Export status' })).toHaveTextContent(
      'report.sarif downloaded.',
    )
  })

  it('clears the report and returns focus to the upload heading', async () => {
    const user = userEvent.setup()
    render(
      <AnalyzePage
        analyze={completedAnalyze(makeReport())}
        readFile={async () => new Uint8Array([1])}
        downloadReportFile={vi.fn()}
      />,
    )

    selectFiles([new File(['const x = 1\n'], 'app.ts', { type: 'text/plain' })])
    await screen.findByRole('heading', { name: 'Results for 2 files' })

    await user.click(screen.getByRole('button', { name: 'Clear results' }))
    await user.click(
      within(screen.getByRole('dialog', { name: 'Clear these results?' })).getByRole('button', {
        name: 'Clear results',
      }),
    )

    expect(screen.queryByRole('heading', { name: 'Results for 2 files' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'No files checked yet' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Upload code to check' })).toHaveFocus()
  })

  it('treats a single zip as an archive and passes its bytes to the session', async () => {
    const analyze = vi.fn<AnalyzeFunction>(completedAnalyze(makeReport()))
    const readFile = vi.fn(async () => new Uint8Array([80, 75, 3, 4]))
    render(
      <AnalyzePage analyze={analyze} readFile={readFile} downloadReportFile={vi.fn()} />,
    )

    selectFiles([new File(['zip bytes'], 'bundle.zip', { type: 'application/zip' })])
    await screen.findByRole('heading', { name: 'Results for 2 files' })

    expect(readFile).toHaveBeenCalledTimes(1)
    const [input, options] = analyze.mock.calls[0]
    expect(input.kind).toBe('archive')
    expect(options.archiveBytes).toBe(4)
  })

  it('shows a refusal without producing results', async () => {
    const analyze: AnalyzeFunction = async () => ({
      status: 'refused',
      message: 'This archive holds more than 2,000 entries. BugPilot stops reading at that count.',
      report: null,
      stats: STATS,
    })
    render(<AnalyzePage analyze={analyze} readFile={async () => new Uint8Array([1])} />)

    selectFiles([new File(['zip bytes'], 'bundle.zip', { type: 'application/zip' })])

    expect(await screen.findByRole('alert')).toHaveTextContent('Upload refused')
    expect(screen.getByRole('alert')).toHaveTextContent('2,000 entries')
    expect(screen.queryByRole('heading', { name: /Results for/ })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Upload code to check' })).toBeVisible()
  })

  it('reports a read failure as an analysis failure', async () => {
    const analyze: AnalyzeFunction = async () => {
      throw new Error('The uploaded file could not be read.')
    }
    render(<AnalyzePage analyze={analyze} readFile={async () => new Uint8Array([1])} />)

    selectFiles([new File(['x'], 'notes.txt', { type: 'text/plain' })])

    expect(await screen.findByRole('alert')).toHaveTextContent('Analysis failed')
    expect(screen.getByRole('alert')).toHaveTextContent('The uploaded file could not be read.')
  })

  it('shows a rough time remaining once the run has been going for a second', async () => {
    let finish: (result: AnalysisSessionResult) => void = () => {}
    const analyze: AnalyzeFunction = (_input, options) => {
      options.onProgress?.({
        phase: 'rules',
        filesDone: 1,
        filesTotal: 4,
        findings: 0,
        detail: 'Pattern rules: 1 of 4 file(s) checked.',
      })
      return new Promise<AnalysisSessionResult>((resolve) => {
        finish = resolve
      })
    }

    render(<AnalyzePage analyze={analyze} readFile={async () => new Uint8Array([1])} />)
    selectFiles([new File(['const x = 1\n'], 'app.ts', { type: 'text/plain' })])

    expect(await screen.findByText('Pattern rules: 1 of 4 file(s) checked.')).toBeVisible()
    expect(screen.getByRole('progressbar', { name: '1 of 4 files' })).toBeVisible()
    // No estimate before the elapsed timer has ticked: a finished read must never claim a time.
    expect(screen.queryByText(/left$/)).not.toBeInTheDocument()
    expect(await screen.findByText(/about \d+ s left/)).toBeVisible()

    finish({ status: 'cancelled', message: null, report: null, stats: null })
    expect(await screen.findByText('Analysis cancelled')).toBeVisible()
  })

  it('cancels a run in progress and keeps nothing', async () => {
    const user = userEvent.setup()
    const analyze: AnalyzeFunction = (_input, options) =>
      new Promise<AnalysisSessionResult>((resolve) => {
        options.onProgress?.({
          phase: 'rules',
          filesDone: 0,
          filesTotal: 2,
          findings: 0,
          detail: 'Pattern rules: 0 of 2 file(s) checked.',
        })
        options.signal?.addEventListener(
          'abort',
          () => resolve({ status: 'cancelled', message: null, report: null, stats: null }),
          { once: true },
        )
      })

    render(<AnalyzePage analyze={analyze} readFile={async () => new Uint8Array([1])} />)
    selectFiles([new File(['const x = 1\n'], 'app.ts', { type: 'text/plain' })])

    expect(await screen.findByText('Running BugPilot rules')).toBeVisible()
    const cancelStarted = Date.now()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(await screen.findByText('Analysis cancelled')).toBeVisible()
    // The fake analyze above resolves only inside options.signal's abort listener, so the assertion above already
    // proves the page aborted the controller; the two below prove nothing stale was kept.
    if (TIMING_ENFORCED) {
      expect(Date.now() - cancelStarted).toBeLessThan(2_000)
    } else {
      console.log('analyze page: cancel latency not asserted under CI — the abort path below carries the verdict')
    }
    expect(screen.queryByRole('heading', { name: /Results for/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
  })

  it('passes an axe audit before and after a run', async () => {
    const { container, unmount } = render(
      <AnalyzePage
        analyze={completedAnalyze(makeReport())}
        readFile={async () => new Uint8Array([1])}
        downloadReportFile={vi.fn()}
      />,
    )

    expect(await getAxeViolations(container)).toEqual([])

    selectFiles([new File(['const x = 1\n'], 'app.ts', { type: 'text/plain' })])
    await screen.findByRole('heading', { name: 'Results for 2 files' })
    await waitFor(async () => {
      expect(await getAxeViolations(container)).toEqual([])
    })

    unmount()
  })

  it("offers Continue analysis after a partial archive pass and resumes with the earlier passes' names", async () => {
    const user = userEvent.setup()
    const partial = makeReport()
    const partialStop = {
      code: 'wall_clock_exceeded' as const,
      message: 'BugPilot reached its 300 second reading limit.',
      analysedFiles: 2,
      plannedFiles: 3,
      unreachedFiles: 1,
      producedBytes: 64,
      plannedBytes: 80,
    }
    partial.session.partial = partialStop
    const analyze = vi.fn<AnalyzeFunction>()
      .mockImplementationOnce(async () => ({
        status: 'partial',
        message: partialStop.message,
        report: partial,
        stats: STATS,
        partial: partialStop,
      }))
      .mockImplementationOnce(async (_input, options) => {
        // The continuation must skip the names the first pass already settled: both analysed
        // coverage rows. Nothing here was left "not reached", so the set is exactly those two.
        const resumed = options.resumeProcessedNames ?? new Set<string>()
        expect(resumed.has('src/app.ts')).toBe(true)
        expect(resumed.has('scripts/tool.py')).toBe(true)
        expect(resumed.size).toBe(2)
        return { status: 'completed', message: null, report: makeReport(), stats: STATS, partial: null }
      })
    const { container } = render(
      <AnalyzePage analyze={analyze} downloadReportFile={vi.fn()} />,
    )

    selectFiles([new File(['zip bytes'], 'bundle.zip', { type: 'application/zip' })])
    expect(await screen.findByRole('heading', { name: 'Partial results for 2 files' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Continue analysis' })).toBeVisible()
    expect(await getAxeViolations(container)).toEqual([])

    await user.click(screen.getByRole('button', { name: 'Continue analysis' }))

    expect(await screen.findByRole('heading', { name: 'Results for 2 files' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Continue analysis' })).not.toBeInTheDocument()
    expect(screen.queryByText('Partial report — this is not the whole upload')).not.toBeInTheDocument()
    expect(analyze).toHaveBeenCalledTimes(2)
  })

  it('does not offer continuation when the partial pass was cancelled', async () => {
    const partialStop = {
      code: 'cancelled' as const,
      message: 'You cancelled the analysis.',
      analysedFiles: 2,
      plannedFiles: 3,
      unreachedFiles: 1,
      producedBytes: 64,
      plannedBytes: 80,
    }
    const report = makeReport()
    report.session.partial = partialStop
    const analyze = vi.fn<AnalyzeFunction>(
      async () =>
        ({
          status: 'partial',
          message: partialStop.message,
          report,
          stats: STATS,
          partial: partialStop,
        }) as AnalysisSessionResult,
    )
    render(<AnalyzePage analyze={analyze} />)

    selectFiles([new File(['zip bytes'], 'bundle.zip', { type: 'application/zip' })])
    expect(await screen.findByRole('heading', { name: 'Partial results for 2 files' })).toBeVisible()

    expect(screen.queryByRole('button', { name: 'Continue analysis' })).not.toBeInTheDocument()
    expect(analyze).toHaveBeenCalledTimes(1)
  })
})
