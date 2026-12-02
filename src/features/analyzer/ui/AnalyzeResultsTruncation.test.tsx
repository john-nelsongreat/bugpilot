import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ArchiveEntry } from '../archive/guard'
import type {
  AnalyzerFinding,
  AnalyzerFindingsTruncation,
  AnalyzerReport,
  FileCoverage,
} from '../types'
import { AnalyzeResults } from './AnalyzeResults'
import { getAxeViolations } from '../../../test/axe'

/**
 * AN-17. When the storage cap drops matched findings, the results panel must say so with the
 * report's own census — stored, suppressed and per-rule counts read straight from
 * `report.truncated`, never recomputed. Each `it` names the property it guards.
 */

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

function finding(overrides: Partial<AnalyzerFinding> & Pick<AnalyzerFinding, 'id' | 'file' | 'ruleId' | 'severity' | 'message' | 'fingerprint'>): AnalyzerFinding {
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

function report(
  findings: AnalyzerFinding[],
  truncation?: AnalyzerFindingsTruncation,
): AnalyzerReport {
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
    ...(truncation ? { truncated: truncation } : {}),
  }
}

const KEPT = finding({
  id: 'f-kept-1',
  file: 'src/app.ts',
  ruleId: 'bugpilot/generic/empty-catch',
  severity: 'Medium',
  message: 'Empty catch block swallows the error.',
  fingerprint: 'a'.repeat(64),
})

// The census the footer must repeat digit-for-digit. Deliberately unsorted so the
// display-order contract (highest count first) is exercised, not assumed.
const TRUNCATED: AnalyzerFindingsTruncation = {
  stored: 40,
  suppressed: 25,
  perRule: {
    'bugpilot/generic/empty-catch': 10,
    'bugpilot/generic/merge-conflict-markers': 15,
  },
}

const NO_PLAN = () => Promise.resolve({ available: [], unavailable: new Map(), dropped: [] })

function renderResults(reportValue: AnalyzerReport) {
  return render(
    <AnalyzeResults
      report={reportValue}
      headingRef={{ current: null }}
      downloadReportFile={vi.fn()}
      onClear={vi.fn()}
      sources={[source('src/app.ts', 'try {}\ncatch (error) {}\n')]}
      prepareFixPlan={NO_PLAN}
    />,
  )
}

describe('AN-17 truncation footer', () => {
  it('states the drop census digit-for-digit and names each dropped rule, highest count first', async () => {
    const { container } = renderResults(report([KEPT], TRUNCATED))

    expect(screen.getByText(/stores 40 findings and drops 25 to stay responsive/)).toBeVisible()

    const census = screen.getByRole('list', { name: 'Dropped findings by rule' })
    const rows = within(census).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('Merge-conflict markers')
    expect(rows[0]).toHaveTextContent('15 more findings')
    expect(rows[1]).toHaveTextContent('Empty error handler')
    expect(rows[1]).toHaveTextContent('10 more findings')

    expect(await getAxeViolations(container)).toEqual([])
  })

  it('renders no truncation footer when the report stores everything it matched', () => {
    renderResults(report([KEPT]))

    expect(screen.queryByText(/to stay responsive/)).toBeNull()
    expect(screen.queryByRole('list', { name: 'Dropped findings by rule' })).toBeNull()
  })
})
