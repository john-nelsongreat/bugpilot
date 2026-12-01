import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { ArchiveEntry } from '../archive/guard'
import type { AnalyzerFinding, AnalyzerReport, FileCoverage } from '../types'
import { AnalyzeResults } from './AnalyzeResults'
import { IGNORES_STORAGE_KEY } from '../ignores/store'
import { getAxeViolations } from '../../../test/axe'

/**
 * L4-3. These tests exercise the roadmap §5.6 properties through the interface rather than through
 * `store.test.ts`, which already covers the store itself. Each `it` names the property it guards.
 */

const FP_A = 'a'.repeat(64)
const FP_B = 'b'.repeat(64)
const FP_C = 'c'.repeat(64)
const FP_D = 'e'.repeat(64)

function source(name: string, text: string): ArchiveEntry {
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
  overrides: Partial<AnalyzerFinding> &
    Pick<AnalyzerFinding, 'id' | 'file' | 'ruleId' | 'severity' | 'message' | 'fingerprint'>,
): AnalyzerFinding {
  return {
    analyzer: 'bugpilot-rules',
    tier: 'pattern',
    confidence: { level: 'high', reason: 'A test fixture.' },
    range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 8 },
    evidence: [],
    explanation: 'Fixture explanation.',
    fix: null,
    verificationSteps: [],
    limitations: [],
    ...overrides,
  }
}

function coverage(file: string, findings: number): FileCoverage {
  return {
    file,
    status: 'analysed',
    language: 'typescript',
    languageSource: 'extension',
    languageLabel: 'TypeScript',
    encoding: 'utf-8',
    bytes: 100,
    findings,
    tiers: [
      { tier: 'syntax', available: true, ran: true, reason: '' },
      { tier: 'pattern', available: true, ran: true, reason: '' },
      { tier: 'type-or-dataflow', available: true, ran: true, reason: '' },
    ],
    skipReason: null,
    notes: [],
  }
}

function report(findings: AnalyzerFinding[]): AnalyzerReport {
  const files = [...new Set(findings.map((entry) => entry.file))]
  const bySeverity = { Low: 0, Medium: 0, High: 0, Critical: 0 } as AnalyzerReport['summary']['bySeverity']
  const byTier: AnalyzerReport['summary']['byTier'] = {
    syntax: 0,
    pattern: 0,
    'type-or-dataflow': 0,
  }
  for (const entry of findings) {
    bySeverity[entry.severity] += 1
    byTier[entry.tier] += 1
  }
  return {
    schemaVersion: 1,
    generatedAt: '2026-11-03T10:00:00.000Z',
    includeSnippets: false,
    session: {
      archiveBytes: 200,
      fileCount: files.length,
      analysedCount: files.length,
      skippedCount: 0,
      skipped: [],
    },
    summary: { findings: findings.length, bySeverity, byTier },
    findings,
    coverage: files.map((file) =>
      coverage(file, findings.filter((entry) => entry.file === file).length),
    ),
    limitations: [],
  }
}

const EMPTY = finding({
  id: 'f-catch-1',
  file: 'src/app.ts',
  ruleId: 'bugpilot/generic/empty-catch',
  severity: 'Medium',
  message: 'Empty catch block swallows the error.',
  fingerprint: FP_A,
})
const OTHER = finding({
  id: 'f-conflict-2',
  file: 'src/app.ts',
  ruleId: 'bugpilot/generic/merge-conflict-markers',
  severity: 'High',
  message: 'Merge conflict markers left in the file.',
  fingerprint: FP_B,
})
// A finding whose file carries no coverage row, so the language has to fall back.
const ORPHAN = finding({
  id: 'f-zero-3',
  file: 'src/gone.ts',
  ruleId: 'bugpilot/generic/zero-width-character',
  severity: 'Medium',
  message: 'Zero-width character found in the file.',
  fingerprint: FP_C,
})
// Note-level rules render inside the collapsed Notes group, so this one proves the control reaches them.
const NOTE = finding({
  id: 'f-todo-4',
  file: 'src/app.ts',
  ruleId: 'bugpilot/generic/todo-marker',
  severity: 'Low',
  message: 'TODO marker left in the code.',
  fingerprint: FP_D,
})

const NO_PLAN = () => Promise.resolve({ available: [], unavailable: new Map(), dropped: [] })

function renderResults(
  findings: AnalyzerFinding[],
  downloadReportFile = vi.fn(),
  overrideReport?: AnalyzerReport,
) {
  const view = render(
    <AnalyzeResults
      report={overrideReport ?? report(findings)}
      headingRef={{ current: null }}
      downloadReportFile={downloadReportFile}
      onClear={vi.fn()}
      sources={[source('src/app.ts', 'try {}\ncatch (error) {}\n')]}
      prepareFixPlan={NO_PLAN}
    />,
  )
  return { view, downloadReportFile }
}

function card(message: string): HTMLElement {
  return screen.getByRole('article', { name: message })
}

function storedEvents(): Record<string, unknown>[] {
  return JSON.parse(localStorage.getItem(IGNORES_STORAGE_KEY) ?? '[]') as Record<string, unknown>[]
}

async function ignoreWithReason(user: ReturnType<typeof userEvent.setup>, target: HTMLElement, reason: string) {
  await user.click(within(target).getByRole('button', { name: 'Ignore this finding' }))
  await user.type(within(target).getByLabelText('Reason for ignoring'), reason)
  await user.click(within(target).getByRole('button', { name: 'Save ignore' }))
}

describe('per-finding ignore control', () => {
  it('marks the finding as ignored with its reason and keeps it visible', async () => {
    const user = userEvent.setup()
    renderResults([EMPTY])

    await ignoreWithReason(user, card('Empty catch block swallows the error.'), 'Third-party shim.')

    const target = card('Empty catch block swallows the error.')
    expect(within(target).getByText('Ignored')).toBeInTheDocument()
    expect(within(target).getByText('Third-party shim.')).toBeInTheDocument()
    // "Ignored findings remain accessible in the interface": the card is not filtered out.
    expect(
      within(target).getByText('Empty catch block swallows the error.'),
    ).toBeInTheDocument()
  })

  it('writes one append-only ignore event keyed by the fingerprint, not the id', async () => {
    const user = userEvent.setup()
    renderResults([EMPTY])

    await ignoreWithReason(user, card('Empty catch block swallows the error.'), 'Third-party shim.')

    const events = storedEvents()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      action: 'ignore',
      id: FP_A,
      ruleId: 'bugpilot/generic/empty-catch',
      language: 'typescript',
      projectId: null,
      reason: 'Third-party shim.',
    })
    expect(typeof events[0]?.at).toBe('string')
  })

  it('leaves a finding the user never ignored unmarked', async () => {
    const user = userEvent.setup()
    renderResults([EMPTY, OTHER])

    await ignoreWithReason(user, card('Empty catch block swallows the error.'), 'Only this one.')

    // positive control: the first card really did get marked
    expect(within(card('Empty catch block swallows the error.')).getByText('Ignored')).toBeInTheDocument()
    expect(within(card('Merge conflict markers left in the file.')).queryByText('Ignored')).toBeNull()
    expect(
      within(card('Merge conflict markers left in the file.')).getByRole('button', {
        name: 'Ignore this finding',
      }),
    ).toBeInTheDocument()
  })

  it('falls back to a stated language when the finding has no coverage row', async () => {
    const user = userEvent.setup()
    // ORPHAN's file is absent from coverage, which report() builds from the findings themselves, so
    // this fixture needs a report whose coverage list omits it.
    const base = report([ORPHAN])
    const withoutCoverage: AnalyzerReport = { ...base, coverage: [] }
    renderResults([ORPHAN], vi.fn(), withoutCoverage)

    await ignoreWithReason(user, card('Zero-width character found in the file.'), 'Generated file.')

    expect(storedEvents()[0]).toMatchObject({ id: FP_C, language: 'unknown' })
  })

  it('refuses an empty reason and writes nothing', async () => {
    const user = userEvent.setup()
    renderResults([EMPTY])
    const target = card('Empty catch block swallows the error.')

    await user.click(within(target).getByRole('button', { name: 'Ignore this finding' }))
    await user.click(within(target).getByRole('button', { name: 'Save ignore' }))

    expect(within(target).getByText('Give a reason so the export says why.')).toBeInTheDocument()
    expect(localStorage.getItem(IGNORES_STORAGE_KEY)).toBeNull()
    expect(within(target).queryByText('Ignored')).toBeNull()
  })

  it('writes nothing when the reason form is cancelled', async () => {
    const user = userEvent.setup()
    renderResults([EMPTY])
    const target = card('Empty catch block swallows the error.')

    await user.click(within(target).getByRole('button', { name: 'Ignore this finding' }))
    await user.type(within(target).getByLabelText('Reason for ignoring'), 'Never saved.')
    await user.click(within(target).getByRole('button', { name: 'Cancel' }))

    expect(within(card('Empty catch block swallows the error.')).queryByText('Ignored')).toBeNull()
    expect(localStorage.getItem(IGNORES_STORAGE_KEY)).toBeNull()
    expect(
      within(card('Empty catch block swallows the error.')).queryByLabelText('Reason for ignoring'),
    ).toBeNull()
  })

  it('offers the same control on a note-level finding', async () => {
    const user = userEvent.setup()
    renderResults([EMPTY, NOTE])

    await user.click(screen.getByText('Notes (1)'))
    await ignoreWithReason(user, card('TODO marker left in the code.'), 'Leave the marker.')

    expect(within(card('TODO marker left in the code.')).getByText('Ignored')).toBeInTheDocument()
    expect(storedEvents()[0]).toMatchObject({
      id: FP_D,
      ruleId: 'bugpilot/generic/todo-marker',
      language: 'typescript',
    })
  })
})

describe('ignore persistence across a remount', () => {
  it('reads an existing ignore back from storage on the next mount', async () => {
    const user = userEvent.setup()
    const first = renderResults([EMPTY])
    await ignoreWithReason(user, card('Empty catch block swallows the error.'), 'Persisted reason.')
    expect(within(card('Empty catch block swallows the error.')).getByText('Ignored')).toBeInTheDocument()

    // A remount is the reload proxy: the component holds no state that survives unmounting.
    first.view.unmount()
    renderResults([EMPTY])

    expect(
      within(card('Empty catch block swallows the error.')).getByText('Ignored'),
    ).toBeInTheDocument()
    expect(
      within(card('Empty catch block swallows the error.')).getByText('Persisted reason.'),
    ).toBeInTheDocument()
  })

  it('appends an un-ignore event and restores the card instead of deleting history', async () => {
    const user = userEvent.setup()
    renderResults([EMPTY])
    await ignoreWithReason(user, card('Empty catch block swallows the error.'), 'Wrong at the time.')

    await user.click(
      within(card('Empty catch block swallows the error.')).getByRole('button', {
        name: 'Un-ignore this finding',
      }),
    )

    expect(within(card('Empty catch block swallows the error.')).queryByText('Ignored')).toBeNull()
    expect(
      within(card('Empty catch block swallows the error.')).getByRole('button', {
        name: 'Ignore this finding',
      }),
    ).toBeInTheDocument()
    // "Underlying diagnostic evidence is not silently removed or erased" — the log keeps both events.
    const events = storedEvents()
    expect(events).toHaveLength(2)
    expect(events.map((event) => event.action)).toEqual(['ignore', 'unignore'])
  })
})

describe('ignored findings view', () => {
  it('lists the ignored finding with its reason and lifts it from there', async () => {
    const user = userEvent.setup()
    renderResults([EMPTY, OTHER])
    await ignoreWithReason(user, card('Empty catch block swallows the error.'), 'Listed here.')

    const section = screen.getByRole('region', { name: 'Ignored findings' })
    expect(within(section).getByText('bugpilot/generic/empty-catch')).toBeInTheDocument()
    expect(within(section).getByText('Listed here.')).toBeInTheDocument()

    await user.click(within(section).getByRole('button', { name: 'Un-ignore' }))

    expect(within(section).getByText('No findings are ignored.')).toBeInTheDocument()
    expect(within(card('Empty catch block swallows the error.')).queryByText('Ignored')).toBeNull()
  })

  it('refuses to lift an ignore when the write is refused and keeps it listed', async () => {
    const user = userEvent.setup()
    renderResults([EMPTY])
    await ignoreWithReason(user, card('Empty catch block swallows the error.'), 'Listed anyway.')

    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const section = screen.getByRole('region', { name: 'Ignored findings' })
    await user.click(within(section).getByRole('button', { name: 'Un-ignore' }))
    setItem.mockRestore()

    expect(
      within(section).getByText(
        'The ignore could not be saved. Browser storage may be full or blocked.',
      ),
    ).toBeInTheDocument()
    expect(storedEvents()).toHaveLength(1)
    expect(within(section).getByText('Listed anyway.')).toBeInTheDocument()
  })

  it('names an ignore whose finding is not in this report', async () => {
    localStorage.setItem(
      IGNORES_STORAGE_KEY,
      JSON.stringify([
        {
          action: 'ignore',
          id: 'd'.repeat(64),
          ruleId: 'bugpilot/generic/python-bare-except',
          language: 'javascript',
          projectId: null,
          reason: 'Ignored from an earlier upload.',
          at: '2026-11-01T09:00:00.000Z',
        },
      ]),
    )
    renderResults([EMPTY])

    const section = screen.getByRole('region', { name: 'Ignored findings' })
    expect(within(section).getByText('bugpilot/generic/python-bare-except')).toBeInTheDocument()
    expect(within(section).getByText('Ignored from an earlier upload.')).toBeInTheDocument()
    expect(
      within(section).getByRole('button', { name: 'Un-ignore' }),
    ).toBeInTheDocument()
  })
})

describe('exports carry the ignores', () => {
  it('hands the live ignore map to the download callback keyed by fingerprint', async () => {
    const user = userEvent.setup()
    const { downloadReportFile } = renderResults([EMPTY])
    await ignoreWithReason(user, card('Empty catch block swallows the error.'), 'Exported as ignored.')

    await user.click(screen.getByRole('button', { name: 'Download report.md' }))

    expect(downloadReportFile).toHaveBeenCalledTimes(1)
    const [, , , ignores] = downloadReportFile.mock.calls[0] as [
      string,
      AnalyzerReport,
      boolean,
      ReadonlyMap<string, unknown> | undefined,
    ]
    expect(ignores).toBeInstanceOf(Map)
    expect(ignores?.get(FP_A)).toMatchObject({ reason: 'Exported as ignored.' })
    expect(ignores?.has(FP_B)).toBe(false)
  })

  it('hands the same live ignore map to the SARIF download callback', async () => {
    const user = userEvent.setup()
    const { downloadReportFile } = renderResults([EMPTY])
    await ignoreWithReason(user, card('Empty catch block swallows the error.'), 'Exported as ignored.')

    await user.click(screen.getByRole('button', { name: 'Download report.sarif' }))

    expect(downloadReportFile).toHaveBeenCalledTimes(1)
    const [format, , , ignores] = downloadReportFile.mock.calls[0] as [
      string,
      AnalyzerReport,
      boolean,
      ReadonlyMap<string, unknown> | undefined,
    ]
    expect(format).toBe('sarif')
    expect(ignores).toBeInstanceOf(Map)
    expect(ignores?.get(FP_A)).toMatchObject({ reason: 'Exported as ignored.' })
    expect(ignores?.has(FP_B)).toBe(false)
  })
})

describe('honest failure', () => {
  it('reports the store failure and leaves the card unmarked when the write is refused', async () => {
    const user = userEvent.setup()
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    renderResults([EMPTY])

    await user.click(within(card('Empty catch block swallows the error.')).getByRole('button', { name: 'Ignore this finding' }))
    await user.type(within(card('Empty catch block swallows the error.')).getByLabelText('Reason for ignoring'), 'Cannot save.')
    await user.click(within(card('Empty catch block swallows the error.')).getByRole('button', { name: 'Save ignore' }))

    await waitFor(() =>
      expect(
        screen.getByText('The ignore could not be saved. Browser storage may be full or blocked.'),
      ).toBeInTheDocument(),
    )
    expect(within(card('Empty catch block swallows the error.')).queryByText('Ignored')).toBeNull()
    expect(localStorage.getItem(IGNORES_STORAGE_KEY)).toBeNull()
    setItem.mockRestore()
  })
})

describe('accessibility', () => {
  it('stays axe-clean while the reason field is open and while a finding is ignored', async () => {
    const user = userEvent.setup()
    const { view } = renderResults([EMPTY, OTHER])
    expect(await getAxeViolations(view.container)).toEqual([])

    await user.click(within(card('Empty catch block swallows the error.')).getByRole('button', { name: 'Ignore this finding' }))
    expect(await getAxeViolations(view.container)).toEqual([])

    await user.type(within(card('Empty catch block swallows the error.')).getByLabelText('Reason for ignoring'), 'Checked by hand.')
    await user.click(within(card('Empty catch block swallows the error.')).getByRole('button', { name: 'Save ignore' }))

    await waitFor(async () => {
      expect(await getAxeViolations(view.container)).toEqual([])
    })
    expect(within(card('Empty catch block swallows the error.')).getByText('Ignored')).toBeInTheDocument()
  })
})
