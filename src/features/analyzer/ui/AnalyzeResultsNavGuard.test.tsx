import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { NavGuardProvider } from '../../../components/NavGuard'
import { useNavGuardBlocked } from '../../../components/useNavGuard'
import type { ArchiveEntry } from '../archive/guard'
import type { FixCandidate } from '../fixes/types'
import type { AnalyzerFinding, AnalyzerReport } from '../types'
import { AnalyzeResults } from './AnalyzeResults'

/**
 * #80-NAV. The review panel is the one analyze surface whose work is lost by navigating away: the
 * selected changes and their diffs are rebuilt in memory and nothing is saved. The arm is driven by
 * the panel's own visibility condition, so closing the review or emptying the selection must disarm
 * the guard, not only opening it.
 */

const FIXTURE_FILE = 'src/app.ts'
const FIXTURE_TEXT = 'try {}\ncatch (error) {}\n'
const EMPTY_CATCH_START = FIXTURE_TEXT.indexOf('{}', FIXTURE_TEXT.indexOf('catch'))
const NAV_FINDING_ID = 'f-nav-1'
const NAV_GUARD_MESSAGE = 'The unsaved diagnosis/repair work'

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
    id: NAV_FINDING_ID,
    file: FIXTURE_FILE,
    ruleId: 'bugpilot/generic/empty-catch',
    severity: 'Medium',
    message: 'Empty catch block swallows the error.',
    fingerprint: 'b'.repeat(64),
    range: {
      startLine: 2,
      startColumn: EMPTY_CATCH_START - FIXTURE_TEXT.indexOf('catch') + 1,
      endLine: 2,
      endColumn: EMPTY_CATCH_START - FIXTURE_TEXT.indexOf('catch') + 3,
    },
    evidence: [],
    explanation: 'Fixture explanation.',
    fix: null,
    verificationSteps: [],
    limitations: [],
  }
}

const CANDIDATE: FixCandidate = {
  findingId: NAV_FINDING_ID,
  file: FIXTURE_FILE,
  ruleId: 'bugpilot/generic/empty-catch',
  targetStartLine: 2,
  targetEndLine: 2,
  description: 'Log the swallowed error instead of ignoring it.',
  riskClass: 'safe',
  behaviourChange: false,
  warnings: [],
  maskedSpans: [],
  edits: [
    {
      file: FIXTURE_FILE,
      startOffset: EMPTY_CATCH_START,
      endOffset: EMPTY_CATCH_START + 2,
      newText: '{ console.error(error) }',
    },
  ],
}

function report(): AnalyzerReport {
  const findings = [finding()]
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-02T10:00:00.000Z',
    includeSnippets: false,
    session: {
      archiveBytes: 200,
      fileCount: 1,
      analysedCount: 1,
      skippedCount: 0,
      skipped: [],
    },
    summary: {
      findings: findings.length,
      bySeverity: { Low: 0, Medium: 1, High: 0, Critical: 0 },
      byTier: { syntax: 0, pattern: 1, 'type-or-dataflow': 0 },
    },
    findings,
    coverage: [
      {
        file: FIXTURE_FILE,
        status: 'analysed',
        language: 'typescript',
        languageSource: 'extension',
        languageLabel: 'TypeScript',
        encoding: 'utf-8',
        bytes: FIXTURE_TEXT.length,
        findings: 1,
        tiers: [
          { tier: 'syntax', available: true, ran: true, reason: '' },
          { tier: 'pattern', available: true, ran: true, reason: '' },
          { tier: 'type-or-dataflow', available: true, ran: true, reason: '' },
        ],
        skipReason: null,
        notes: [],
      },
    ],
    limitations: [],
  }
}

function BlockedProbe() {
  const blocked = useNavGuardBlocked()
  return <p data-testid="nav-guard-blocked">{blocked === null ? 'clear' : blocked}</p>
}

function renderResults() {
  return render(
    <MemoryRouter>
      <NavGuardProvider>
        <AnalyzeResults
          report={report()}
          headingRef={{ current: null }}
          downloadReportFile={vi.fn()}
          onClear={vi.fn()}
          sources={[source(FIXTURE_FILE, FIXTURE_TEXT)]}
          prepareFixPlan={() =>
            Promise.resolve({ available: [CANDIDATE], unavailable: new Map(), dropped: [] })
          }
        />
        <BlockedProbe />
      </NavGuardProvider>
    </MemoryRouter>,
  )
}

function probe(): HTMLElement {
  return screen.getByTestId('nav-guard-blocked')
}

describe('nav guard: analyze review panel', () => {
  it('stays disarmed while only the findings list is open', async () => {
    const user = userEvent.setup()
    await renderResults()

    const reviewButton = await screen.findByRole('button', { name: 'Review changes' })
    // The selection lands in a later flush than the button, so a settled interaction is needed
    // before the disarmed reading means anything.
    await user.hover(reviewButton)
    expect(reviewButton).toBeEnabled()
    expect(probe()).toHaveTextContent('clear')
  })

  it('arms while the review panel is open', async () => {
    const user = userEvent.setup()
    await renderResults()

    await user.click(await screen.findByRole('button', { name: 'Review changes' }))

    expect(await screen.findByRole('button', { name: 'Close review' })).toBeInTheDocument()
    expect(probe()).toHaveTextContent(NAV_GUARD_MESSAGE)
  })

  it('disarms when the review panel is closed', async () => {
    const user = userEvent.setup()
    await renderResults()

    await user.click(await screen.findByRole('button', { name: 'Review changes' }))
    await user.click(await screen.findByRole('button', { name: 'Close review' }))

    expect(await screen.findByRole('button', { name: 'Review changes' })).toBeEnabled()
    expect(probe()).toHaveTextContent('clear')
  })
})
