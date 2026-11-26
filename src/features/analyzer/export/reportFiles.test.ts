import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Severity } from '../../bugs/types'
import { fingerprintOf } from '../identity/fingerprint'
import type { IgnoreRecord } from '../ignores/store'
import type { AnalyzerFinding, AnalyzerReport } from '../types'
import {
  buildReportMarkdown,
  renderReportMarkdown,
  renderReportSarif,
  reportFileStem,
  reportForExport,
} from './reportFiles'

const REPORT: AnalyzerReport = {
  schemaVersion: 1,
  generatedAt: '2026-02-03T04:05:06.000Z',
  includeSnippets: true,
  session: {
    archiveBytes: 120,
    fileCount: 2,
    analysedCount: 1,
    skippedCount: 1,
    skipped: [{ file: 'logo.png', reason: 'Binary file skipped.' }],
  },
  summary: {
    findings: 1,
    bySeverity: { Low: 0, Medium: 0, High: 1, Critical: 0 },
    byTier: { syntax: 0, pattern: 1, 'type-or-dataflow': 0 },
  },
  findings: [
    {
      id: 'f-12345678-1',
      fingerprint: '003474d920d4d3313c6b7835cab54255ffbef400d6dd16bb3230d59f48852c06',
      ruleId: 'bugpilot/generic/merge-conflict-markers',
      analyzer: 'bugpilot-rules',
      tier: 'pattern',
      severity: 'High',
      confidence: { level: 'high', reason: 'The marker is at the start of a line.' },
      file: 'src/app.ts',
      range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 8 },
      evidence: [
        { source: 'code snippet', label: 'Line 1', quote: '<<<<<<< HEAD', lineNumber: 1 },
      ],
      message: 'Merge conflict marker left in the file.',
      explanation: 'The file still contains a conflict marker.',
      fix: {
        explanation: 'Resolve the conflict and remove the markers.',
        whereItMayApply: 'The marked block.',
        exampleCode: '',
        riskClass: 'manual-only',
        riskReason: 'Only the author knows which side is correct.',
      },
      verificationSteps: ['Search the file for the remaining markers.'],
      limitations: ['This rule cannot tell which side of the conflict is correct.'],
    },
  ],
  coverage: [
    {
      file: 'src/app.ts',
      status: 'analysed',
      language: 'typescript',
      languageSource: 'extension',
      languageLabel: 'TypeScript',
      encoding: 'utf-8',
      bytes: 20,
      findings: 1,
      tiers: [
        { tier: 'syntax', available: true, ran: false, reason: 'The syntax check timed out.' },
        { tier: 'pattern', available: true, ran: true, reason: 'BugPilot pattern rules.' },
      ],
      skipReason: null,
      notes: [],
    },
    {
      file: 'logo.png',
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

describe('report export', () => {
  it('keeps evidence and quotes when snippets are included', () => {
    const prepared = reportForExport(REPORT, true)

    expect(prepared.includeSnippets).toBe(true)
    expect(prepared.findings[0].evidence).toEqual(REPORT.findings[0].evidence)
    expect(prepared.limitations).toEqual(REPORT.limitations)
  })

  it('drops every evidence quote when snippets are excluded', () => {
    const prepared = reportForExport(REPORT, false)

    expect(prepared.includeSnippets).toBe(false)
    expect(prepared.findings[0].evidence).toEqual([])
    expect(prepared.limitations.join(' ')).toMatch(/Evidence quotes were excluded/)
    expect(REPORT.findings[0].evidence).toHaveLength(1)
  })

  it('renders findings, coverage and limitations without a quote when snippets are off', () => {
    const markdown = renderReportMarkdown(reportForExport(REPORT, false))

    expect(markdown).toContain('# BugPilot code analysis report')
    expect(markdown).toContain('#### High: Merge conflict marker left in the file.')
    expect(markdown).toContain('Code snippets in this export: no')
    expect(markdown).toContain('| src/app.ts | analysed | TypeScript | 1 |')
    expect(markdown).toContain('skipped: Binary file skipped.')
    expect(markdown).toContain('- This is a static analysis.')
    expect(markdown).toContain('Evidence quotes were excluded')
    expect(markdown).not.toContain('<<<<<<< HEAD')
  })

  it('includes the quote in the markdown when snippets are on', () => {
    const markdown = renderReportMarkdown(reportForExport(REPORT, true))

    expect(markdown).toContain('Line 1 (line 1):')
    expect(markdown).toContain('<<<<<<< HEAD')
    expect(markdown).toContain('Code snippets in this export: yes')
  })

  it('marks a partial report at the top and keeps the marker in the exported data', () => {
    const partial: AnalyzerReport = {
      ...REPORT,
      session: {
        ...REPORT.session,
        partial: {
          code: 'total_uncompressed_exceeded',
          message: 'BugPilot reached its 600 MiB unpacking budget.',
          analysedFiles: 1,
          plannedFiles: 2,
          unreachedFiles: 1,
          producedBytes: 20,
          plannedBytes: 40,
        },
      },
    }
    const markdown = renderReportMarkdown(reportForExport(partial, false))

    expect(markdown.indexOf('**PARTIAL REPORT.**')).toBeLessThan(markdown.indexOf('Generated:'))
    expect(markdown).toContain('1 of 2 planned file(s) were analysed; 1 file(s) were not reached.')
    expect(JSON.parse(JSON.stringify(reportForExport(partial, false))).session.partial.code).toBe(
      'total_uncompressed_exceeded',
    )
  })

  it('gives the downloaded pair a safe timestamped stem', () => {
    expect(reportFileStem('2026-02-03T04:05:06.000Z')).toBe(
      'bugpilot-analysis-2026-02-03T04-05-06-000Z',
    )
  })
})

describe('SARIF export', () => {
  const finding = (overrides: Partial<AnalyzerFinding>): AnalyzerFinding => ({
    ...REPORT.findings[0],
    ...overrides,
  })

  function sarifOf(report: AnalyzerReport) {
    return JSON.parse(renderReportSarif(report)) as {
      $schema: string
      version: string
      runs: {
        tool: { driver: { name: string; rules: { id: string; shortDescription: { text: string } }[] } }
        results: {
          ruleId: string
          ruleIndex: number
          level: string
          message: { text: string }
          locations: { physicalLocation: { artifactLocation: { uri: string }; region: Record<string, number> } }[]
        }[]
      }[]
    }
  }

  it('emits a 2.1.0 log with a schema reference and one BugPilot run', () => {
    const sarif = sarifOf(REPORT)

    expect(sarif.$schema).toBe('https://json.schemastore.org/sarif-2.1.0.json')
    expect(sarif.version).toBe('2.1.0')
    expect(sarif.runs).toHaveLength(1)
    expect(sarif.runs[0].tool.driver.name).toBe('BugPilot')
  })

  it('maps every severity through the fixed table without recomputing', () => {
    const severities: Severity[] = ['Critical', 'High', 'Medium', 'Low']
    const report: AnalyzerReport = {
      ...REPORT,
      findings: severities.map((severity) => finding({ severity })),
    }
    const [run] = sarifOf(report).runs

    expect(run.results.map((result) => result.level)).toEqual(['error', 'error', 'warning', 'note'])
  })

  it('emits one descriptor per distinct ruleId, sorted, with ruleIndex on every result', () => {
    const report: AnalyzerReport = {
      ...REPORT,
      findings: [
        finding({ ruleId: 'bugpilot/b/rule-two' }),
        finding({ ruleId: 'bugpilot/a/rule-one' }),
        finding({ ruleId: 'bugpilot/b/rule-two' }),
      ],
    }
    const [run] = sarifOf(report).runs

    expect(run.tool.driver.rules.map((rule) => rule.id)).toEqual([
      'bugpilot/a/rule-one',
      'bugpilot/b/rule-two',
    ])
    expect(run.results.map((result) => result.ruleIndex)).toEqual([1, 0, 1])
  })

  it('describes each rule by the ruleId already in the report model', () => {
    const [run] = sarifOf(REPORT).runs

    expect(run.tool.driver.rules).toEqual([
      {
        id: 'bugpilot/generic/merge-conflict-markers',
        shortDescription: { text: 'bugpilot/generic/merge-conflict-markers' },
      },
    ])
  })

  it('percent-encodes each path segment of the artifact uri', () => {
    const report: AnalyzerReport = {
      ...REPORT,
      findings: [finding({ file: 'my folder/app file.ts' })],
    }
    const [run] = sarifOf(report).runs

    expect(run.results[0].locations[0].physicalLocation.artifactLocation.uri).toBe(
      'my%20folder/app%20file.ts',
    )
  })

  it('emits a 1-based region and omits columns the finding does not have', () => {
    const report: AnalyzerReport = {
      ...REPORT,
      findings: [finding({ range: { startLine: 3, endLine: 4 } }), REPORT.findings[0]],
    }
    const [run] = sarifOf(report).runs

    expect(run.results[0].locations[0].physicalLocation.region).toEqual({ startLine: 3, endLine: 4 })
    expect(run.results[1].locations[0].physicalLocation.region).toEqual({
      startLine: 1,
      startColumn: 1,
      endLine: 1,
      endColumn: 8,
    })
  })

  it('keeps fixes, evidence and limitations out of the SARIF payload', () => {
    const sarifText = renderReportSarif(REPORT)
    const [run] = sarifOf(REPORT).runs

    expect(Object.keys(run.results[0])).toEqual(['ruleId', 'ruleIndex', 'level', 'message', 'locations'])
    expect(run.results[0].message.text).toBe('Merge conflict marker left in the file.')
    expect(sarifText).not.toContain('<<<<<<< HEAD')
    expect(sarifText).not.toContain('manual-only')
  })

  it('exports a report with no findings as a valid empty run', () => {
    const report: AnalyzerReport = { ...REPORT, findings: [] }
    const [run] = sarifOf(report).runs

    expect(run.tool.driver.rules).toEqual([])
    expect(run.results).toEqual([])
  })
})

// L4-2: an exported report must mark, never hide, an ignore. The three writers take an optional
// fingerprint -> IgnoreRecord map (the same identity the store records as its event id), and a report
// rendered without one has to come out byte-for-byte as it did before the map existed — which is what
// the recorded base digests below test.
const FP_SECOND = fingerprintOf({
  ruleId: 'bugpilot/generic/todo-comment',
  language: 'typescript',
  spanText: 'TODO: revisit after the split',
})
const FP_THIRD = fingerprintOf({
  ruleId: 'bugpilot/typescript/unreachable-code',
  language: 'typescript',
  spanText: 'return unreachable()',
})

const MIXED_REPORT: AnalyzerReport = {
  ...REPORT,
  findings: [
    REPORT.findings[0],
    {
      ...REPORT.findings[0],
      id: 'f-22222222-2',
      fingerprint: FP_SECOND,
      ruleId: 'bugpilot/generic/todo-comment',
      message: 'TODO comment left in the source.',
      file: 'src/other.ts',
    },
    {
      ...REPORT.findings[0],
      id: 'f-33333333-3',
      fingerprint: FP_THIRD,
      ruleId: 'bugpilot/typescript/unreachable-code',
      message: 'Code after the return is never run.',
      file: 'src/third.ts',
    },
  ],
}

const IGNORED_FIRST: IgnoreRecord = {
  ruleId: 'bugpilot/generic/merge-conflict-markers',
  language: 'typescript',
  projectId: null,
  reason: 'The marker is intentional in the vendored copy.',
  at: '2026-02-04T05:06:07.000Z',
}

const IGNORED_THIRD: IgnoreRecord = {
  ruleId: 'bugpilot/typescript/unreachable-code',
  language: 'typescript',
  projectId: null,
  reason: 'Tracked separately as BUG-41.',
  at: '2026-02-05T05:06:07.000Z',
}

const IGNORES = new Map<string, IgnoreRecord>([
  [REPORT.findings[0].fingerprint, IGNORED_FIRST],
  [FP_THIRD, IGNORED_THIRD],
])

function pin(text: string): { bytes: number; sha256: string } {
  return { bytes: Buffer.byteLength(text, 'utf8'), sha256: createHash('sha256').update(text, 'utf8').digest('hex') }
}

// Recorded by rendering THIS fixture against the base blob checked out into the worktree
// (7277548:src/features/analyzer/export/reportFiles.ts, bytes=10219 LF=288 CR=0
// sha16=859fcaa94338fb00), before the implementation was restored; see l4-base-digest.log.
// The same fixture rendered with no ignore map must stay these bytes before the change and after it.
const RECORDED_BASE: Record<'markdown' | 'json' | 'sarif', { bytes: number; sha256: string }> = {
  markdown: { bytes: 2784, sha256: '93e0428ddd8162413112bb33700196b3884f44608de5c4fd2172478af26b25a6' },
  json: { bytes: 5395, sha256: 'a17303ad77798df0419a5d1d5e8aef55b9f1e04f8339f50d83d6108e3389e330' },
  sarif: { bytes: 2729, sha256: 'e64a7848217bcfa313749f252ce29c4fab9de5094ba66ec908fd5684d561fb58' },
}

describe('ignored findings in the exports (L4-2)', () => {
  it('marks an ignored finding with ignored and an ignore block in the exported JSON', () => {
    const prepared = JSON.parse(JSON.stringify(reportForExport(MIXED_REPORT, false, IGNORES))) as {
      findings: ({ ignored?: boolean; ignore?: IgnoreRecord } & Record<string, unknown>)[]
    }

    expect(prepared.findings).toHaveLength(3)
    expect(prepared.findings[0].ignored).toBe(true)
    expect(prepared.findings[0].ignore).toEqual({
      reason: IGNORED_FIRST.reason,
      at: IGNORED_FIRST.at,
      ruleId: IGNORED_FIRST.ruleId,
    })
    expect(prepared.findings[2].ignored).toBe(true)
    expect(prepared.findings[2].ignore).toEqual({
      reason: IGNORED_THIRD.reason,
      at: IGNORED_THIRD.at,
      ruleId: IGNORED_THIRD.ruleId,
    })
    // Marking is an addition, not a re-shape: a live finding keeps no `ignored` key at all, so a
    // consumer cannot read an unmarked export as "everything was reviewed and kept".
    expect('ignored' in prepared.findings[1]).toBe(false)
    expect('ignore' in prepared.findings[1]).toBe(false)
    // Snippets off still empties evidence on a live finding, and only that: nothing is added.
    expect(prepared.findings[1]).toEqual({ ...MIXED_REPORT.findings[1], evidence: [] })
    const withSnippets = reportForExport(MIXED_REPORT, true, IGNORES)
    expect(withSnippets.findings[1]).toEqual(MIXED_REPORT.findings[1])
    // The key is content identity, not the per-run id: an id-keyed map marks nothing, the live
    // finding's own fingerprint is genuinely absent from IGNORES, and an unknown fingerprint cannot
    // fabricate a marking.
    const idKeyed = new Map<string, IgnoreRecord>([[MIXED_REPORT.findings[0].id, IGNORED_FIRST]])
    expect('ignored' in reportForExport(MIXED_REPORT, false, idKeyed).findings[0]).toBe(false)
    expect(MIXED_REPORT.findings[1].fingerprint).toBe(FP_SECOND)
    const unknownKeyed = new Map<string, IgnoreRecord>([[`${FP_SECOND}0`, IGNORED_FIRST]])
    expect('ignored' in reportForExport(MIXED_REPORT, false, unknownKeyed).findings[1]).toBe(false)
  })

  it('moves ignored findings to an Ignored findings section and drops nothing from the report', () => {
    const markdown = renderReportMarkdown(MIXED_REPORT, IGNORES)
    const live = markdown.slice(markdown.indexOf('## Findings'), markdown.indexOf('## Ignored findings'))
    const ignoredSection = markdown.slice(
      markdown.indexOf('## Ignored findings'),
      markdown.indexOf('## Coverage'),
    )

    expect(markdown).toContain('- Ignored: 2')
    expect(markdown.indexOf('## Findings')).toBeLessThan(markdown.indexOf('## Ignored findings'))
    expect(markdown.indexOf('## Ignored findings')).toBeLessThan(markdown.indexOf('## Coverage'))
    expect(live.split('\n#### ').length - 1).toBe(1)
    expect(live).toContain('TODO comment left in the source.')
    expect(ignoredSection.split('\n#### ').length - 1).toBe(2)
    expect(ignoredSection).toContain('Merge conflict marker left in the file.')
    expect(ignoredSection).toContain('Code after the return is never run.')
    expect(ignoredSection).toContain(IGNORED_FIRST.reason)
    expect(ignoredSection).toContain(IGNORED_THIRD.at)
    expect(markdown.split('\n#### ').length - 1).toBe(3)
  })

  it('keeps an ignored result in results and adds a suppression entry in SARIF', () => {
    const parsed = JSON.parse(renderReportSarif(MIXED_REPORT, IGNORES)) as {
      runs: {
        results: ({ suppressions?: { kind: string; status: string; justification: string }[] } & Record<
          string,
          unknown
        >)[]
      }[]
    }
    const results = parsed.runs[0].results

    expect(results).toHaveLength(3)
    expect(results.map((result) => result.ruleId)).toEqual([
      'bugpilot/generic/merge-conflict-markers',
      'bugpilot/generic/todo-comment',
      'bugpilot/typescript/unreachable-code',
    ])
    expect(results[0].suppressions).toEqual([
      {
        kind: 'external',
        status: 'accepted',
        justification: `${IGNORED_FIRST.reason} (ignored ${IGNORED_FIRST.at})`,
      },
    ])
    expect(results[2].suppressions).toEqual([
      {
        kind: 'external',
        status: 'accepted',
        justification: `${IGNORED_THIRD.reason} (ignored ${IGNORED_THIRD.at})`,
      },
    ])
    expect('suppressions' in results[1]).toBe(false)
  })

  it('renders a report with no ignored findings byte-identically to the recorded base digests', () => {
    const arms = [
      reportForExport(MIXED_REPORT, false),
      reportForExport(MIXED_REPORT, false, undefined),
      reportForExport(MIXED_REPORT, false, new Map<string, IgnoreRecord>()),
    ]
    const measured = {
      markdown: pin(renderReportMarkdown(arms[0])),
      json: pin(JSON.stringify(arms[1], null, 2)),
      sarif: pin(renderReportSarif(arms[2])),
    }

    // All three no-map arms must be identical to each other, not merely to a constant the change
    // re-measured: an optional argument may not change the bytes when it is absent.
    expect(renderReportMarkdown(arms[0])).toBe(renderReportMarkdown(arms[1]))
    expect(renderReportSarif(arms[0])).toBe(renderReportSarif(arms[2]))
    expect(measured).toEqual(RECORDED_BASE)
  })
})

// L4-2b: the wrapper seam. `downloadReportMarkdown` cannot run in a test (it needs Blob, URL and a DOM
// anchor), so `buildReportMarkdown` returns the { name, text } the download flow is handed and the tests
// drive that. Both arms below depend on `ignoreOf` reading the marker the prepared report already
// carries: the arm in l4b-arm-fallback.log deletes that fallback and both of these tests go red.
describe('the markdown download seam (L4-2b)', () => {
  const STEM = 'bugpilot-analysis-2026-02-03T04-05-06-000Z'

  it('builds the downloaded markdown with an Ignored findings section when the map is threaded', () => {
    const file = buildReportMarkdown(MIXED_REPORT, true, IGNORES)
    const { live, ignored } = sectionsOf(file.text)

    expect(file.name).toBe(`${STEM}.md`)
    expect(file.text).toContain('- Ignored: 2')
    expect(live).toContain('TODO comment left in the source.')
    expect(live).not.toContain('Merge conflict marker left in the file.')
    expect(live).not.toContain('Code after the return is never run.')
    expect(ignored).toContain('Merge conflict marker left in the file.')
    expect(ignored).toContain('Code after the return is never run.')
    expect(ignored).toContain(IGNORED_FIRST.reason)
    expect(file.text.split('\n#### ').length - 1).toBe(3)
  })

  it('keeps the Ignored findings section when the markdown is built from a prepared report with no map', () => {
    const prepared = reportForExport(MIXED_REPORT, true, IGNORES)
    const viaMarker = buildReportMarkdown(prepared, true)
    const { live, ignored } = sectionsOf(viaMarker.text)

    // The regression arm: this is the argument shape the wrapper actually uses after preparing.
    expect(viaMarker.name).toBe(`${STEM}.md`)
    expect(viaMarker.text).toContain('## Ignored findings')
    expect(viaMarker.text).toContain('- Ignored: 2')
    expect(ignored.split('\n#### ').length - 1).toBe(2)
    expect(live.split('\n#### ').length - 1).toBe(1)

    // Non-vacuity: without the map AND without the marker the heading must not appear, so the heading
    // above is produced by the marker and not by the fixture.
    expect(buildReportMarkdown(MIXED_REPORT, true).text).not.toContain('## Ignored findings')

    // The two ways of reaching the renderer agree byte for byte, so threading the map a second time
    // buys nothing and dropping it loses nothing.
    expect(viaMarker.text).toBe(buildReportMarkdown(MIXED_REPORT, true, IGNORES).text)
  })
})

// L4-2b: the keying waiver, as behaviour rather than prose. `fingerprintOf` hashes (ruleId, language,
// span text) with no file and no line, so one stored event covers every finding that shares the
// signature. This fixture places that signature in two different files and asserts both come back
// marked: a dismissal is a signature waiver, not a per-line dismissal.
describe('an ignore waives a signature, not a line (L4-2b)', () => {
  const FP_SHARED = fingerprintOf({
    ruleId: 'bugpilot/generic/todo-comment',
    language: 'typescript',
    spanText: 'TODO: same signature in two files',
  })
  const SHARED_IGNORE: IgnoreRecord = {
    ruleId: 'bugpilot/generic/todo-comment',
    language: 'typescript',
    projectId: null,
    reason: 'One waiver covers this signature wherever it appears.',
    at: '2026-02-06T00:00:00.000Z',
  }
  const COLLIDE_REPORT: AnalyzerReport = {
    ...REPORT,
    findings: [
      {
        ...REPORT.findings[0],
        id: 'f-44444444-4',
        fingerprint: FP_SHARED,
        ruleId: 'bugpilot/generic/todo-comment',
        message: 'TODO comment in the app entry.',
        file: 'src/app.ts',
      },
      {
        ...REPORT.findings[0],
        id: 'f-55555555-5',
        fingerprint: FP_SHARED,
        ruleId: 'bugpilot/generic/todo-comment',
        message: 'TODO comment in the worker entry.',
        file: 'src/worker.ts',
      },
      REPORT.findings[0],
    ],
  }

  it('waives the signature: one ignore marks both same-fingerprint findings in two different files', () => {
    const ignores = new Map<string, IgnoreRecord>([[FP_SHARED, SHARED_IGNORE]])
    const prepared = reportForExport(COLLIDE_REPORT, false, ignores)
    const markdown = buildReportMarkdown(COLLIDE_REPORT, false, ignores).text
    const { live, ignored } = sectionsOf(markdown)

    expect(prepared.findings[0].ignored).toBe(true)
    expect(prepared.findings[1].ignored).toBe(true)
    expect(prepared.findings[0].ignore).toEqual({
      reason: SHARED_IGNORE.reason,
      at: SHARED_IGNORE.at,
      ruleId: SHARED_IGNORE.ruleId,
    })
    expect(prepared.findings[1].ignore).toEqual(prepared.findings[0].ignore)
    expect(prepared.findings[0].ignore).toEqual(prepared.findings[1].ignore)
    expect(prepared.findings[0].fingerprint).toBe(prepared.findings[1].fingerprint)
    expect(prepared.findings[0].file).not.toBe(prepared.findings[1].file)
    expect('ignored' in prepared.findings[2]).toBe(false)
    expect(markdown).toContain('- Ignored: 2')
    expect(ignored).toContain('TODO comment in the app entry.')
    expect(ignored).toContain('TODO comment in the worker entry.')
    expect(ignored).toContain(SHARED_IGNORE.reason)
    expect(live).not.toContain('TODO comment in the app entry.')
    expect(live).not.toContain('TODO comment in the worker entry.')
    expect(ignored.split('\n#### ').length - 1).toBe(2)
    expect(live.split('\n#### ').length - 1).toBe(1)
  })
})

function sectionsOf(markdown: string): { live: string; ignored: string } {
  const at = markdown.indexOf('## Ignored findings')
  if (at < 0) return { live: markdown.slice(markdown.indexOf('## Findings'), markdown.indexOf('## Coverage')), ignored: '' }
  return {
    live: markdown.slice(markdown.indexOf('## Findings'), at),
    ignored: markdown.slice(at, markdown.indexOf('## Coverage')),
  }
}
