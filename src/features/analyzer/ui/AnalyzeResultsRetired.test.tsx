import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ArchiveEntry } from '../archive/guard'
import type { FixCandidate } from '../fixes/types'
import type { AnalyzerFinding, AnalyzerReport, FileCoverage } from '../types'
import type { AnalyzerRule } from '../rules/types'
import { RETIRED_FIXTURE_FILE, RETIRED_FIXTURE_RULES, RETIRED_RULE_ID } from '../../../test/retiredRuleFixture'
import { AnalyzeResults } from './AnalyzeResults'
import { FixReview } from './FixReview'

/**
 * AN-16: a finding stored while a rule still existed must render after that rule is retired — with
 * its id, its evidence quote, no crash, and no offered change the retired rule can no longer
 * justify. `ruleLookup` lets the render path resolve the fixture rule (no shipped rule is retired);
 * the default lookup is also exercised, because an id the registry has never heard of must render
 * too — that is the case an older version's stored report produces.
 */

const RETIRED_TEXT = `value = 1  # RETIRE-ME\nvalue2 = 2\n`
const RETIRED_QUOTE = 'value = 1  # RETIRE-ME'
/**
 * The rendered code block normalises runs of whitespace, and a string matcher is compared against
 * that normalised text without being normalised itself, so the quote is matched as a regex.
 */
const RETIRED_QUOTE_TEXT = /value = 1 +# RETIRE-ME/

function source(name: string, text: string): ArchiveEntry {
  return {
    name,
    text,
    language: 'python',
    languageSource: 'extension',
    encoding: 'utf-8',
    bytes: text.length,
  }
}

const RETIRED_FINDING: AnalyzerFinding = {
  id: 'f-retired-1',
  fingerprint: '003474d920d4d3313c6b7835cab54255ffbef400d6dd16bb3230d59f48852c06',
  ruleId: RETIRED_RULE_ID,
  analyzer: 'bugpilot-rules',
  tier: 'pattern',
  severity: 'Low',
  confidence: { level: 'high', reason: 'The marker is literal fixture text.' },
  file: RETIRED_FIXTURE_FILE,
  range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 21 },
  evidence: [{ source: 'code snippet', label: 'Line 1', quote: RETIRED_QUOTE, lineNumber: 1 }],
  message: 'Fixture retirement marker found.',
  explanation: 'Fixture finding stored before the rule was retired.',
  fix: null,
  verificationSteps: [],
  limitations: [],
}

/** A stale candidate still in the plan, which the render path must suppress for a retired rule. */
const STALE_CANDIDATE: FixCandidate = {
  findingId: RETIRED_FINDING.id,
  file: RETIRED_FIXTURE_FILE,
  ruleId: RETIRED_RULE_ID,
  targetStartLine: 1,
  targetEndLine: 1,
  description: 'Remove the fixture marker.',
  riskClass: 'safe',
  behaviourChange: false,
  warnings: [],
  maskedSpans: [],
  edits: [{ file: RETIRED_FIXTURE_FILE, startOffset: 0, endOffset: RETIRED_QUOTE.length, newText: 'value = 1' }],
}

function coverage(file: string): FileCoverage {
  return {
    file,
    status: 'analysed',
    language: 'python',
    languageSource: 'extension',
    languageLabel: 'Python',
    encoding: 'utf-8',
    bytes: RETIRED_TEXT.length,
    findings: 1,
    tiers: [
      { tier: 'syntax', available: true, ran: true, reason: '' },
      { tier: 'pattern', available: true, ran: true, reason: '' },
      { tier: 'type-or-dataflow', available: false, ran: false, reason: 'No engine for python.' },
    ],
    skipReason: null,
    notes: [],
  }
}

function report(): AnalyzerReport {
  return {
    schemaVersion: 1,
    generatedAt: '2026-11-27T10:00:00.000Z',
    includeSnippets: false,
    session: { archiveBytes: 200, fileCount: 1, analysedCount: 1, skippedCount: 0, skipped: [] },
    summary: { findings: 1, bySeverity: { Low: 1, Medium: 0, High: 0, Critical: 0 }, byTier: { syntax: 0, pattern: 1, 'type-or-dataflow': 0 } },
    findings: [RETIRED_FINDING],
    coverage: [coverage(RETIRED_FIXTURE_FILE)],
    limitations: [],
  }
}

function renderResults(ruleLookup?: (id: string) => AnalyzerRule | undefined) {
  return render(
    <AnalyzeResults
      report={report()}
      headingRef={{ current: null }}
      downloadReportFile={vi.fn()}
      onClear={vi.fn()}
      sources={[source(RETIRED_FIXTURE_FILE, RETIRED_TEXT)]}
      prepareFixPlan={() =>
        Promise.resolve({ available: [STALE_CANDIDATE], unavailable: new Map(), dropped: [] })
      }
      ruleLookup={ruleLookup}
    />,
  )
}

describe('AN-16 old finding render', () => {
  it('renders a retired rule\'s stored finding with its id and evidence, and offers no change', async () => {
    renderResults((id) => RETIRED_FIXTURE_RULES.find((rule) => rule.id === id))

    expect(await screen.findByText(RETIRED_RULE_ID)).toBeInTheDocument()
    expect(screen.getByText(RETIRED_QUOTE_TEXT)).toBeInTheDocument()
    expect(screen.getByText(/was retired on 2026-11-27/)).toBeInTheDocument()
    expect(screen.getByText(/Fixture rule retired to exercise the AN-16 partition/)).toBeInTheDocument()
    expect(screen.getByText('No finding in this upload has a verified automatic change. The report export above still works.')).toBeInTheDocument()
    expect(screen.queryByText(/Proposed change/)).toBeNull()
    expect(screen.queryByRole('checkbox', { name: /Include this change/ })).toBeNull()
  })

  it('renders a stored finding whose rule id the registry no longer resolves at all', async () => {
    const view = renderResults()

    expect(await screen.findByText(RETIRED_RULE_ID)).toBeInTheDocument()
    expect(screen.getByText(RETIRED_QUOTE_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(/was retired on/)).toBeNull()
    expect(view.container.querySelector('.analyze-finding')).not.toBeNull()
  })

  it('keeps the cause row for a retired rule in the diff review, by its stored id', async () => {
    render(
      <FixReview
        report={report()}
        sources={[source(RETIRED_FIXTURE_FILE, RETIRED_TEXT)]}
        candidates={[STALE_CANDIDATE]}
        onClose={vi.fn()}
        buildDiffs={(inputs) =>
          Promise.resolve(inputs.map((input) => ({ file: input.file, unified: null, split: null, error: null })))
        }
      />,
    )

    expect(await screen.findByText(RETIRED_RULE_ID)).toBeInTheDocument()
    expect(screen.getByText('Fixture retirement marker found.')).toBeInTheDocument()
  })
})
