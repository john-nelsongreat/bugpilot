import { describe, expect, it } from 'vitest'
import type { ArchiveEntry } from '../archive/bounds'
import type { FixPlan } from '../fixes/plan'
import type { FixCandidate } from '../fixes/types'
import type { AnalyzerFinding, FileCoverage, FileRange } from '../types'
import type { Severity } from '../../bugs/types'
import {
  buildInspectorView,
  compareFindings,
  coverageCounts,
  DEFAULT_FILTERS,
  describeColumns,
  filterFindings,
  fileListOptions,
  filtersActive,
  firstEvidenceQuote,
  formatBytes,
  formatPercent,
  groupFindingsByFile,
  indexSources,
  isReliableRange,
  lineLabel,
  progressCaption,
  progressRatio,
  projectLabel,
  proposalStateFor,
  severityCounts,
  severityRank,
  STATUS_LABELS,
  windowCoversRange,
} from './model'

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
  severity: Severity,
  file: string,
  range: FileRange,
  overrides: Partial<AnalyzerFinding> = {},
): AnalyzerFinding {
  return {
    id,
    fingerprint: `fp-${id}`,
    ruleId: 'bugpilot/generic/todo-marker',
    analyzer: 'bugpilot-rules',
    tier: 'pattern',
    severity,
    confidence: { level: 'medium', reason: 'The marker starts a line.' },
    file,
    range,
    evidence: [{ source: 'code snippet', label: 'Line 1', quote: 'const todo = 1', lineNumber: 1 }],
    message: `message ${id}`,
    explanation: 'explained',
    fix: null,
    verificationSteps: [],
    limitations: [],
    ...overrides,
  }
}

function coverage(file: string, status: FileCoverage['status'], skipReason: string | null = null): FileCoverage {
  return {
    file,
    status,
    language: 'typescript',
    languageSource: 'extension',
    languageLabel: status === 'analysed' ? 'TypeScript' : 'Unrecognised file type',
    encoding: 'utf-8',
    bytes: 12,
    findings: 0,
    tiers: [],
    skipReason,
    notes: [],
  }
}

function candidate(findingId: string, overrides: Partial<FixCandidate> = {}): FixCandidate {
  return {
    findingId,
    ruleId: 'bugpilot/generic/todo-marker',
    file: 'src/app.ts',
    targetStartLine: 1,
    targetEndLine: 1,
    edits: [{ file: 'src/app.ts', startOffset: 0, endOffset: 4, newText: 'done' }],
    description: 'Replace the marker.',
    riskClass: 'safe',
    behaviourChange: false,
    warnings: [],
    maskedSpans: [],
    ...overrides,
  }
}

function plan(overrides: Partial<FixPlan> = {}): FixPlan {
  return { available: [], unavailable: new Map(), dropped: [], ...overrides }
}

/** 40 lines so a clamped window has something to hide on both sides. */
const SOURCE = Array.from({ length: 40 }, (_, index) => `line ${index + 1} content`).join('\n')

describe('progress reporting', () => {
  it('refuses to invent a share when no total was reported', () => {
    expect(progressRatio(null)).toBeNull()
    expect(progressRatio({ phase: 'reading', filesDone: 4, filesTotal: 0, findings: 1, detail: '' })).toBeNull()
  })

  it('reports only the reported counters, clamped to the total', () => {
    const ratio = progressRatio({
      phase: 'rules',
      filesDone: 3,
      filesTotal: 4,
      findings: 7,
      detail: 'Pattern rules: 3 of 4 file(s) checked.',
    })
    expect(ratio).toBe(0.75)
    expect(formatPercent(ratio ?? 0)).toBe('75%')
    expect(
      progressRatio({ phase: 'reading', filesDone: 9, filesTotal: 4, findings: 0, detail: '' }),
    ).toBe(1)
  })

  it('keeps the analyzer detail instead of paraphrasing a percentage into it', () => {
    expect(
      progressCaption({ phase: 'typescript', filesDone: 1, filesTotal: 2, findings: 0, detail: 'Syntax: 1 of 2' }),
    ).toBe('Checking TypeScript syntax — Syntax: 1 of 2')
    expect(
      progressCaption({ phase: 'typescript', filesDone: 1, filesTotal: 2, findings: 0, detail: '   ' }),
    ).toBe('Checking TypeScript syntax — 1 of 2 file(s) read')
    expect(progressCaption({ phase: 'engines', filesDone: 0, filesTotal: 0, findings: 0, detail: '' })).toBe(
      'Running deep analysis engines',
    )
    expect(progressCaption(null)).toBe('Waiting for the analyzer to report')
  })

  it('names every session status the engine can return', () => {
    expect(STATUS_LABELS.partial).toBe('Scan incomplete — partial result kept')
    expect(Object.keys(STATUS_LABELS).sort()).toEqual(
      ['cancelled', 'completed', 'error', 'partial', 'refused'],
    )
  })
})

describe('formatBytes', () => {
  it('prints the unit the magnitude needs', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(1024)).toBe('1 KiB')
    expect(formatBytes(1024 * 1024 * 2)).toBe('2.0 MiB')
    expect(formatBytes(1024 * 1024 * 240)).toBe('240 MiB')
    expect(formatBytes(1024 * 1024 * 1024 * 2)).toBe('2.0 GiB')
  })

  it('says unknown instead of printing a nonsense size', () => {
    expect(formatBytes(-1)).toBe('unknown size')
    expect(formatBytes(Number.NaN)).toBe('unknown size')
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('unknown size')
  })
})

describe('grouping and filtering findings', () => {
  const critical = finding('f-1', 'Critical', 'src/z.ts', { startLine: 9, endLine: 9 })
  const low = finding('f-2', 'Low', 'src/z.ts', { startLine: 2, endLine: 2 })
  const other = finding('f-3', 'High', 'src/a.ts', { startLine: 1, endLine: 3 })
  const all = [low, critical, other]

  it('puts the worst file first and orders the findings inside it', () => {
    const groups = groupFindingsByFile(all)
    expect(groups.map((group) => group.file)).toEqual(['src/z.ts', 'src/a.ts'])
    expect(groups[0].findings.map((item) => item.id)).toEqual(['f-1', 'f-2'])
    expect(groups[1].findings.map((item) => item.id)).toEqual(['f-3'])
  })

  it('breaks a severity tie on the line, then the id', () => {
    const same = [
      finding('b', 'High', 'src/a.ts', { startLine: 5, endLine: 5 }),
      finding('a', 'High', 'src/a.ts', { startLine: 5, endLine: 5 }),
      finding('c', 'High', 'src/a.ts', { startLine: 1, endLine: 1 }),
    ]
    expect(groupFindingsByFile(same)[0].findings.map((item) => item.id)).toEqual(['c', 'a', 'b'])
  })

  it('leaves the input order untouched, so clearing a filter restores everything', () => {
    const before = all.map((item) => item.id)
    groupFindingsByFile(all)
    filterFindings(all, { ...DEFAULT_FILTERS, severity: 'Low' })
    expect(all.map((item) => item.id)).toEqual(before)
  })

  it('filters by severity, file and free text without hiding an unfiltered finding', () => {
    expect(filterFindings(all, DEFAULT_FILTERS).map((item) => item.id)).toEqual(['f-1', 'f-3', 'f-2'])
    expect(filterFindings(all, { ...DEFAULT_FILTERS, severity: 'Low' }).map((item) => item.id)).toEqual(['f-2'])
    expect(filterFindings(all, { ...DEFAULT_FILTERS, file: 'src/a.ts' }).map((item) => item.id)).toEqual(['f-3'])
    expect(filterFindings(all, { ...DEFAULT_FILTERS, query: ' todo-marker ' }).map((item) => item.id)).toEqual([
      'f-1',
      'f-3',
      'f-2',
    ])
    expect(filterFindings(all, { ...DEFAULT_FILTERS, query: 'nothing matches' })).toEqual([])
  })

  it('counts an active filter from any of the three controls', () => {
    expect(filtersActive(DEFAULT_FILTERS)).toBe(false)
    expect(filtersActive({ ...DEFAULT_FILTERS, query: '   ' })).toBe(false)
    expect(filtersActive({ ...DEFAULT_FILTERS, query: 'x' })).toBe(true)
    expect(filtersActive({ ...DEFAULT_FILTERS, severity: 'Low' })).toBe(true)
    expect(filtersActive({ ...DEFAULT_FILTERS, file: 'src/a.ts' })).toBe(true)
  })

  it('lists files with their finding counts, alphabetically', () => {
    expect(fileListOptions(all)).toEqual([
      { file: 'src/a.ts', count: 1 },
      { file: 'src/z.ts', count: 2 },
    ])
  })

  it('counts every severity, including the empty ones', () => {
    expect(severityCounts(all)).toEqual({ Critical: 1, High: 1, Medium: 0, Low: 1 })
    expect(severityCounts([])).toEqual({ Critical: 0, High: 0, Medium: 0, Low: 0 })
  })

  it('sorts an unlisted severity last instead of hiding it at the top', () => {
    expect(severityRank('Critical')).toBe(0)
    expect(severityRank('Low')).toBe(3)
    expect(severityRank('Not-a-severity' as Severity)).toBe(4)
    const odd = [finding('a', 'Low', 'src/a.ts', { startLine: 1, endLine: 1 }), finding('b', 'Not-a-severity' as Severity, 'src/a.ts', { startLine: 1, endLine: 1 })]
    expect(odd.sort(compareFindings).map((item) => item.id)).toEqual(['a', 'b'])
  })
})

describe('coverage counts', () => {
  it('separates analysed from skipped and keeps the reported reasons', () => {
    const counts = coverageCounts([
      coverage('src/a.ts', 'analysed'),
      coverage('assets/x.png', 'skipped', 'Binary file skipped.'),
      coverage('assets/y.png', 'skipped', 'Binary file skipped.'),
      coverage('big.bin', 'skipped', 'Over the per-file byte cap.'),
    ])
    expect(counts.analysed).toBe(1)
    expect(counts.skipped).toBe(3)
    expect(counts.reasons).toEqual([
      { reason: 'Binary file skipped.', count: 2 },
      { reason: 'Over the per-file byte cap.', count: 1 },
    ])
  })

  it('does not invent a reason for an analysed file', () => {
    expect(coverageCounts([coverage('src/a.ts', 'analysed')]).reasons).toEqual([])
  })

  it('says no reason was reported rather than dropping a skipped file', () => {
    const counts = coverageCounts([coverage('x.bin', 'skipped', null)])
    expect(counts.skipped).toBe(1)
    expect(counts.reasons).toEqual([{ reason: 'No reason reported', count: 1 }])
  })
})

describe('inspector view', () => {
  it('is idle with no selection and says so when no text is held', () => {
    expect(buildInspectorView({ finding: null, sources: null, coverage: [] })).toEqual({ kind: 'idle' })
    const picked = finding('f-1', 'High', 'src/app.ts', { startLine: 2, endLine: 2 })
    expect(
      buildInspectorView({ finding: picked, sources: indexSources([]), coverage: [] }),
    ).toEqual({ kind: 'no-source', file: 'src/app.ts' })
    expect(buildInspectorView({ finding: picked, sources: null, coverage: [] })).toEqual({
      kind: 'no-source',
      file: 'src/app.ts',
    })
  })

  it('paints the real text and marks exactly the reported range', () => {
    const view = buildInspectorView({
      finding: finding('f-1', 'High', 'src/app.ts', { startLine: 20, startColumn: 3, endLine: 22, endColumn: 9 }),
      sources: indexSources([entry('src/app.ts', SOURCE)]),
      coverage: [coverage('src/app.ts', 'analysed')],
    })
    if (view.kind !== 'anchored') throw new Error(`expected an anchored view, got ${view.kind}`)
    expect(view.languageLabel).toBe('TypeScript')
    expect(view.columns).toBe('columns 3-9')
    expect(view.range).toEqual({ startLine: 20, startColumn: 3, endLine: 22, endColumn: 9 })
    expect(view.window.totalLines).toBe(40)
    expect(view.window.firstLine).toBe(12)
    expect(view.window.hiddenBefore).toBe(11)
    expect(view.window.hiddenAfter).toBe(10)
    expect(view.window.lines.filter((line) => line.marked).map((line) => line.number)).toEqual([20, 21, 22])
    expect(view.window.lines.find((line) => line.number === 20)?.text).toBe('line 20 content')
    expect(windowCoversRange(view.window, view.range)).toBe(true)
  })

  it('clamps the window to a single line and keeps context on both sides', () => {
    const view = buildInspectorView({
      finding: finding('f-1', 'High', 'src/app.ts', { startLine: 20, endLine: 20 }),
      sources: indexSources([entry('src/app.ts', SOURCE)]),
      coverage: [],
      contextLines: 2,
    })
    if (view.kind !== 'anchored') throw new Error('expected an anchored view')
    expect(view.window.lines.map((line) => line.number)).toEqual([18, 19, 20, 21, 22])
    expect(view.columns).toBeNull()
  })

  it('trims context rather than the reported lines when the range is huge', () => {
    const view = buildInspectorView({
      finding: finding('f-1', 'High', 'src/app.ts', { startLine: 2, endLine: 38 }),
      sources: indexSources([entry('src/app.ts', SOURCE)]),
      coverage: [],
      maxLines: 6,
    })
    if (view.kind !== 'anchored') throw new Error('expected an anchored view')
    expect(view.window.lines.map((line) => line.number)).toEqual([1, 2, 3, 4, 5, 6])
    expect(view.window.lines.filter((line) => line.marked).map((line) => line.number)).toEqual([2, 3, 4, 5, 6])
    expect(windowCoversRange(view.window, view.range)).toBe(false)
  })

  it('says there is no reliable location instead of pointing at a guessed line', () => {
    const view = buildInspectorView({
      finding: finding('f-1', 'High', 'src/app.ts', { startLine: 90, endLine: 95 }),
      sources: indexSources([entry('src/app.ts', SOURCE)]),
      coverage: [],
    })
    if (view.kind !== 'unanchored') throw new Error(`expected an unanchored view, got ${view.kind}`)
    expect(view.window.lines.every((line) => !line.marked)).toBe(true)
    expect(view.window.firstLine).toBe(1)
    expect(view.note).toContain('outside the 40 line(s) held')
  })

  it('does not count a trailing newline as a line of code', () => {
    const view = buildInspectorView({
      finding: finding('f-1', 'High', 'src/app.ts', { startLine: 2, endLine: 2 }),
      sources: indexSources([entry('src/app.ts', 'a\nb\n')]),
      coverage: [],
    })
    if (view.kind !== 'anchored') throw new Error('expected an anchored view')
    expect(view.window.totalLines).toBe(2)
    expect(view.window.lines.map((line) => line.text)).toEqual(['a', 'b'])
  })

  it('treats a zero or reversed range as no location', () => {
    expect(isReliableRange({ startLine: 0, endLine: 3 }, 10)).toBe(false)
    expect(isReliableRange({ startLine: 4, endLine: 3 }, 10)).toBe(false)
    expect(isReliableRange({ startLine: 1.5, endLine: 2 }, 10)).toBe(false)
    expect(isReliableRange(null, 10)).toBe(false)
    expect(isReliableRange({ startLine: 10, endLine: 10 }, 10)).toBe(true)
    expect(isReliableRange({ startLine: 11, endLine: 11 }, 10)).toBe(false)
  })

  it('describes columns only as far as the analyzer reported them', () => {
    expect(describeColumns({ startLine: 1, endLine: 1 })).toBeNull()
    expect(describeColumns({ startLine: 1, endLine: 1, startColumn: 4 })).toBe('column 4')
    expect(describeColumns({ startLine: 1, endLine: 1, startColumn: 4, endColumn: 4 })).toBe('column 4')
    expect(describeColumns({ startLine: 1, endLine: 1, startColumn: 4, endColumn: 8 })).toBe('columns 4-8')
    expect(describeColumns({ startLine: 1, endLine: 1, startColumn: 4, endColumn: 2 })).toBe('column 4')
    expect(describeColumns({ startLine: 1, endLine: 1, startColumn: 0 })).toBeNull()
  })

  it('labels a range in singular or plural lines', () => {
    expect(lineLabel({ startLine: 5, endLine: 5 })).toBe('line 5')
    expect(lineLabel({ startLine: 5, endLine: 7 })).toBe('lines 5-7')
  })

  it('reports the window edges it hid', () => {
    const window = {
      lines: [1, 2, 3].map((number) => ({ number, text: '', marked: false })),
      firstLine: 2,
      totalLines: 10,
      hiddenBefore: 1,
      hiddenAfter: 7,
    }
    expect(windowCoversRange(window, { startLine: 2, endLine: 4 })).toBe(true)
    expect(windowCoversRange(window, { startLine: 4, endLine: 9 })).toBe(false)
    expect(windowCoversRange(window, { startLine: 1, endLine: 2 })).toBe(false)
    // A range past the end of the file is clamped to the text that exists.
    expect(windowCoversRange(window, { startLine: 2, endLine: 99 })).toBe(false)
  })

  it('quotes the matched text only when the analyzer quoted one', () => {
    expect(firstEvidenceQuote(finding('f-1', 'Low', 'src/a.ts', { startLine: 1, endLine: 1 }))).toBe(
      'const todo = 1',
    )
    expect(
      firstEvidenceQuote(
        finding('f-1', 'Low', 'src/a.ts', { startLine: 1, endLine: 1 }, { evidence: [{ source: 'code snippet', label: 'x', quote: '   ' }] }),
      ),
    ).toBeNull()
    expect(firstEvidenceQuote(finding('f-1', 'Low', 'src/a.ts', { startLine: 1, endLine: 1 }, { evidence: [] }))).toBeNull()
  })
})

describe('proposal state', () => {
  it('shows a verified candidate only when the plan carries one', () => {
    const kept = candidate('f-1')
    const state = proposalStateFor('f-1', plan({ available: [kept] }))
    expect(state.kind).toBe('verified')
    if (state.kind !== 'verified') throw new Error('unreachable')
    expect(state.candidate).toBe(kept)
  })

  it('carries the engine reason for a set-aside or unavailable finding', () => {
    const dropped = proposalStateFor(
      'f-2',
      plan({ dropped: [{ candidate: candidate('f-2'), reason: 'Overlaps f-1.' }] }),
    )
    expect(dropped).toEqual({ kind: 'dropped', reason: 'Overlaps f-1.' })
    const unavailable = proposalStateFor('f-3', plan({ unavailable: new Map([['f-3', 'The edit target moved.']]) }))
    expect(unavailable).toEqual({ kind: 'unavailable', reason: 'The edit target moved.' })
  })

  it('is pending before the plan exists and none when the plan has nothing for it', () => {
    expect(proposalStateFor('f-1', null)).toEqual({ kind: 'pending' })
    expect(proposalStateFor('f-1', plan())).toEqual({ kind: 'none' })
  })
})

describe('project label', () => {
  it('names an archive by its file without the container extension', () => {
    expect(projectLabel({ archiveName: 'my-project.zip', sourcePaths: [] })).toBe('my-project')
    expect(projectLabel({ archiveName: 'my-project.tar.gz', sourcePaths: [] })).toBe('my-project')
    expect(projectLabel({ archiveName: 'REPORT.TGZ', sourcePaths: [] })).toBe('REPORT')
  })

  it('names a loose selection by the folder the paths share', () => {
    expect(projectLabel({ archiveName: null, sourcePaths: ['src/a.ts', 'src/b.ts'] })).toBe('src')
    expect(projectLabel({ archiveName: null, sourcePaths: ['a.ts'] })).toBe('a.ts (1 file)')
    expect(projectLabel({ archiveName: null, sourcePaths: ['a.ts', 'b.ts'] })).toBe('a.ts (2 files)')
    expect(projectLabel({ archiveName: null, sourcePaths: [] })).toBe('No project loaded')
  })
})
