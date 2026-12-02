import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { ArchiveEntry } from '../archive/guard'
import type { AnalyzerFinding, AnalyzerReport } from '../types'
import { AnalyzeResults } from './AnalyzeResults'
import { getAxeViolations } from '../../../test/axe'

/**
 * #80-L9. Clearing wipes the analysis, the uploads, the paste and the options, so the button must
 * confirm first. PLAN-01's premise that the clear also wipes the ignore store is false — L4-3 keeps
 * ignores deliberately, so the dialog states what survives instead of claiming a wipe that never
 * happens.
 */

const FP_A = 'a'.repeat(64)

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

function finding(): AnalyzerFinding {
  return {
    analyzer: 'bugpilot-rules',
    tier: 'pattern',
    confidence: { level: 'high', reason: 'A test fixture.' },
    id: 'f-clear-1',
    file: 'src/app.ts',
    ruleId: 'bugpilot/generic/empty-catch',
    severity: 'Medium',
    message: 'Empty catch block swallows the error.',
    fingerprint: FP_A,
    range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 8 },
    evidence: [],
    explanation: 'Fixture explanation.',
    fix: null,
    verificationSteps: [],
    limitations: [],
  }
}

function coverage(file: string, findings: number): AnalyzerReport['coverage'][number] {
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

function report(): AnalyzerReport {
  const findings = [finding()]
  const bySeverity = { Low: 0, Medium: 1, High: 0, Critical: 0 } as AnalyzerReport['summary']['bySeverity']
  const byTier: AnalyzerReport['summary']['byTier'] = {
    syntax: 0,
    pattern: 1,
    'type-or-dataflow': 0,
  }
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-01T10:00:00.000Z',
    includeSnippets: false,
    session: {
      archiveBytes: 200,
      fileCount: 1,
      analysedCount: 1,
      skippedCount: 0,
      skipped: [],
    },
    summary: { findings: findings.length, bySeverity, byTier },
    findings,
    coverage: [coverage('src/app.ts', 1)],
    limitations: [],
  }
}

const NO_PLAN = () => Promise.resolve({ available: [], unavailable: new Map(), dropped: [] })

function renderResults(onClear = vi.fn()) {
  const view = render(
    <AnalyzeResults
      report={report()}
      headingRef={{ current: null }}
      downloadReportFile={vi.fn()}
      onClear={onClear}
      sources={[source('src/app.ts', 'try {}\ncatch (error) {}\n')]}
      prepareFixPlan={NO_PLAN}
    />,
  )
  return { view, onClear }
}

async function openDialog(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: 'Clear results' }))
  const dialog = screen.getByRole('dialog', { name: 'Clear these results?' })
  return within(dialog).getByRole('button', { name: 'Clear results' })
}

describe('clear-results confirmation', () => {
  it('opens a confirmation dialog and clears nothing while it is open', async () => {
    const user = userEvent.setup()
    const { onClear } = renderResults()

    await user.click(screen.getByRole('button', { name: 'Clear results' }))

    const dialog = screen.getByRole('dialog', { name: 'Clear these results?' })
    expect(
      within(dialog).getByRole('button', { name: 'Clear results' }),
    ).toBeInTheDocument()
    expect(onClear).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Results for 1 file' })).toBeInTheDocument()
  })

  it('cancel preserves all state', async () => {
    const user = userEvent.setup()
    const { onClear } = renderResults()

    await user.click(screen.getByRole('button', { name: 'Clear results' }))
    await user.click(
      within(screen.getByRole('dialog', { name: 'Clear these results?' })).getByRole('button', {
        name: 'Cancel',
      }),
    )

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onClear).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Results for 1 file' })).toBeInTheDocument()
  })

  it('clears only after confirming in the dialog', async () => {
    const user = userEvent.setup()
    const { onClear } = renderResults()

    await user.click(await openDialog(user))

    expect(onClear).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Escape closes the dialog and keeps the results', async () => {
    const user = userEvent.setup()
    const { onClear } = renderResults()

    await user.click(screen.getByRole('button', { name: 'Clear results' }))
    expect(screen.getByRole('dialog', { name: 'Clear these results?' })).toBeInTheDocument()

    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onClear).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Results for 1 file' })).toBeInTheDocument()
  })

  it('states exactly what is cleared and what survives', async () => {
    const user = userEvent.setup()
    renderResults()

    await user.click(screen.getByRole('button', { name: 'Clear results' }))

    const dialog = screen.getByRole('dialog', { name: 'Clear these results?' })
    expect(dialog.textContent).toContain('uploaded files')
    expect(dialog.textContent).toContain('pasted code')
    expect(dialog.textContent).toContain('cannot be undone')
    // The ignore store is not wiped by a clear — the dialog must not claim it is.
    expect(dialog.textContent).toContain('Ignored findings and their reasons are kept.')
  })

  it('stays axe-clean with the dialog open and lands focus on Cancel', async () => {
    const user = userEvent.setup()
    const { view } = renderResults()

    await user.click(screen.getByRole('button', { name: 'Clear results' }))

    const dialog = screen.getByRole('dialog', { name: 'Clear these results?' })
    expect(await getAxeViolations(view.container)).toEqual([])
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
  })
})
