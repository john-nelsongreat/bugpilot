/// <reference types="node" />
// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { detectLanguage } from '../archive/classify'
import type { ArchiveEntry } from '../archive/guard'
import { analyzeEntries } from '../analysis/engine'
import { AST_RULES } from '../engines/astQueries'
import { NOTE_RULE_IDS } from './notes'
import { ANALYZER_RULES, TS_SYNTAX_RULE_ID, activeRules, retiredRules, ruleByIdFrom } from './registry'
import { SENSITIVE_RULE_IDS } from './sensitiveFiles'
import type { AnalyzerRule } from './types'
import {
  RETIRED_FIXTURE_FILE,
  RETIRED_FIXTURE_RULES,
  RETIRED_FIXTURE_TEXT,
  RETIRED_RULE_ID,
} from '../../../test/retiredRuleFixture'

/**
 * AN-14: annotation-in-fixture rule testing.
 *
 * Fixture files under `rules/fixtures/` are ordinary source files that carry, on the line a rule
 * is expected to report, a comment marker `ruleid: bugpilot/<rule>`, and on the lines it must stay
 * quiet about, `ok: bugpilot/<rule>`. This harness drives the real emit path (`analyzeEntries`, the
 * same call the analyzer worker makes) and asserts, per rule, that the set of lines the rule
 * reported equals the set of lines annotated for it — so a rule that misses its annotation fails,
 * and so does a rule that fires where it was told not to. The second half is the zero-false-positive
 * bar that later rule work is merged against.
 *
 * The corpus is derived from the shipped registry (`ANALYZER_RULES`), never from a list typed here:
 * adding a rule without a fixture turns this file red.
 *
 * AN-16: the must-fire population is the *active* rules. A rule carrying `retired` stays in the
 * identity list and in the annotations, but it cannot be required to fire — retirement says it must
 * never report, so demanding hits would make a healthy tree red. The retired arms below state that
 * trade-off explicitly instead of letting the loops absorb it, and the census pins both numbers.
 */

const FIXTURE_DIR = resolve(process.cwd(), 'src/features/analyzer/rules/fixtures')

/** A rule id as it may appear in a marker: lower-case path segments under `bugpilot/`. */
const RULE_ID = 'bugpilot/[a-z0-9][a-z0-9/-]*'
const MARKER_CLAUSE = new RegExp(`\\b(ruleid|ok): (${RULE_ID}(?:, *${RULE_ID})*)`, 'g')

/** Comment openers recognised before a marker may appear; the fixture language decides which are used. */
const COMMENT_OPENERS = ['//', '/*', '*/', '<!--', '--', '#', ';']

interface Marker {
  kind: 'ruleid' | 'ok'
  ruleId: string
  line: number
}

interface Fixture {
  name: string
  text: string
  markers: Marker[]
}

/** Index in `line` where a comment begins, or -1 when the line holds no comment. */
function commentStart(line: string): number {
  let earliest = /^\s*\*/.test(line) ? line.indexOf('*') : -1
  for (const opener of COMMENT_OPENERS) {
    const at = line.indexOf(opener)
    if (at !== -1) earliest = earliest === -1 ? at : Math.min(earliest, at)
  }
  return earliest
}

/** Every `ruleid:` / `ok:` marker in a fixture, with the 1-based line each one annotates. */
function parseAnnotations(text: string): Marker[] {
  const markers: Marker[] = []
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const start = commentStart(line)
    if (start === -1) continue
    for (const clause of line.slice(start).matchAll(MARKER_CLAUSE)) {
      const kind = clause[1] === 'ok' ? 'ok' : 'ruleid'
      for (const ruleId of (clause[2] ?? '').split(/,\s*/)) {
        if (ruleId.startsWith('bugpilot/')) markers.push({ kind, ruleId, line: index + 1 })
      }
    }
  }
  return markers
}

function uniqueSorted(lines: Iterable<number>): number[] {
  return [...new Set(lines)].sort((left, right) => left - right)
}

function asEntry(name: string, text: string): ArchiveEntry {
  const detection = detectLanguage(name, text)
  return {
    name,
    text,
    language: detection.language,
    languageSource: detection.source,
    encoding: 'utf-8',
    bytes: new TextEncoder().encode(text).length,
  }
}

let cachedCorpus: Fixture[] | null = null

function corpus(): Fixture[] {
  if (cachedCorpus) return cachedCorpus
  cachedCorpus = readdirSync(FIXTURE_DIR)
    .sort()
    .map((name) => {
      const text = readFileSync(resolve(FIXTURE_DIR, name), 'utf8')
      return { name, text, markers: parseAnnotations(text) }
    })
  return cachedCorpus
}

/** `file -> sorted lines` for one direction of one rule, built only from what is present. */
function lineSet(pairs: readonly [string, number[]][]): [string, number[]][] {
  return pairs.filter(([, lines]) => lines.length > 0).sort(([left], [right]) => left.localeCompare(right))
}

function annotatedLines(fixtures: readonly Fixture[], kind: Marker['kind'], ruleId: string): [string, number[]][] {
  return lineSet(
    fixtures.map((fixture) => [
      fixture.name,
      uniqueSorted(fixture.markers.filter((m) => m.kind === kind && m.ruleId === ruleId).map((m) => m.line)),
    ]),
  )
}

function reportedLines(
  findings: readonly { file: string; ruleId: string; range: { startLine: number } }[],
  ruleId: string,
): [string, number[]][] {
  const byFile = new Map<string, number[]>()
  for (const finding of findings) {
    if (finding.ruleId !== ruleId) continue
    const list = byFile.get(finding.file) ?? []
    list.push(finding.range.startLine)
    byFile.set(finding.file, list)
  }
  return lineSet([...byFile].map(([file, lines]) => [file, uniqueSorted(lines)] as [string, number[]]))
}

function allFindings(): ReturnType<typeof analyzeEntries>['files'][number]['findings'] {
  const entries = corpus().map((fixture) => asEntry(fixture.name, fixture.text))
  const result = analyzeEntries(entries)
  expect(result.cancelled, 'the analysis batch must not be cancelled').toBe(false)
  return result.files.flatMap((file) => file.findings.map((finding) => ({ ...finding, file: file.file })))
}

const registryIds = ANALYZER_RULES.map((rule) => rule.id)
/** AN-16: what the harness may require to fire. Identity lookups keep using `registryIds`. */
const activeRegistryRules = activeRules(ANALYZER_RULES)
const activeRegistryIds = activeRegistryRules.map((rule) => rule.id)

function fixtureCorpus(): Fixture[] {
  return [
    {
      name: RETIRED_FIXTURE_FILE,
      text: RETIRED_FIXTURE_TEXT,
      markers: parseAnnotations(RETIRED_FIXTURE_TEXT),
    },
  ]
}

function findingsFor(
  entries: readonly ArchiveEntry[],
  rules: readonly AnalyzerRule[],
): { file: string; ruleId: string; range: { startLine: number } }[] {
  const result = analyzeEntries(entries, { rules })
  expect(result.cancelled, 'the fixture batch must not be cancelled').toBe(false)
  return result.files.flatMap((file) =>
    file.findings.map((finding) => ({ file: file.file, ruleId: finding.ruleId, range: finding.range })),
  )
}

describe('AN-14 annotation grammar', () => {
  it('recognises a marker after each pinned comment prefix and rejects every near miss', () => {
    const cases: readonly [string, readonly string[]][] = [
      ['x = 1  # ruleid: bugpilot/generic/todo-marker', ['ruleid bugpilot/generic/todo-marker']],
      ['x = 1; // ruleid: bugpilot/generic/todo-marker', ['ruleid bugpilot/generic/todo-marker']],
      ['/* ruleid: bugpilot/generic/todo-marker */', ['ruleid bugpilot/generic/todo-marker']],
      [' * ruleid: bugpilot/generic/todo-marker', ['ruleid bugpilot/generic/todo-marker']],
      ['# ok: bugpilot/generic/todo-marker', ['ok bugpilot/generic/todo-marker']],
      ['int x;  // ok: bugpilot/generic/todo-marker', ['ok bugpilot/generic/todo-marker']],
      ['<p>text</p>  <!-- ruleid: bugpilot/generic/todo-marker -->', ['ruleid bugpilot/generic/todo-marker']],
      ['# TODO split later  ruleid: bugpilot/generic/todo-marker', ['ruleid bugpilot/generic/todo-marker']],
      [
        '# ruleid: bugpilot/secret/aws-access-key, bugpilot/secret/credential-assignment',
        ['ruleid bugpilot/secret/aws-access-key', 'ruleid bugpilot/secret/credential-assignment'],
      ],
      ['x = "ruleid: bugpilot/generic/todo-marker"', []],
      ['# ruleid:bugpilot/generic/todo-marker', []],
      ['# RULEID: bugpilot/generic/todo-marker', []],
      ['# notruleid: bugpilot/generic/todo-marker', []],
      ['# ruleid: other/tool/rule', []],
      ['# ruleid: Bugpilot/generic/todo-marker', []],
      ['x = 1  ruleid: bugpilot/generic/todo-marker', []],
    ]
    for (const [line, expected] of cases) {
      const got = parseAnnotations(`${line}\n`).map((marker) => `${marker.kind} ${marker.ruleId}@${marker.line}`)
      expect(got, line).toEqual(expected.map((text) => `${text}@1`))
    }
  })

  it('annotates the line the marker sits on, never the next one', () => {
    const markers = parseAnnotations('a = 1  # ruleid: bugpilot/generic/todo-marker\nb = 2\n')
    expect(markers).toHaveLength(1)
    expect(markers[0]).toMatchObject({ kind: 'ruleid', line: 1 })
  })
})

describe('AN-14 rule census', () =>
  it('annotates every rule the shipped registry runs, with a positive and a negative fixture', () => {
    const fixtures = corpus()
    // The unit of coverage is an annotation, not a file: one fixture may carry several rules, and a
    // line may legitimately belong to two of them. What must hold is full registry coverage.
    for (const ruleId of activeRegistryIds) {
      expect(
        fixtures.some((fixture) => fixture.markers.some((m) => m.kind === 'ruleid' && m.ruleId === ruleId)),
        `${ruleId} has no ruleid: annotation`,
      ).toBe(true)
      expect(
        fixtures.some((fixture) => fixture.markers.some((m) => m.kind === 'ok' && m.ruleId === ruleId)),
        `${ruleId} has no ok: annotation, so its false-positive bar is untested`,
      ).toBe(true)
    }
    expect(fixtures.filter((fixture) => fixture.markers.length === 0).map((fixture) => fixture.name)).toEqual([])
    // Wider than the pinned grammar on purpose: a line that reads like a marker but parses to none
    // would shrink coverage silently, so the corpus is audited against the grammar, not trusted.
    const markerLike = new Set<string>()
    for (const fixture of fixtures) {
      fixture.text.split('\n').forEach((line, index) => {
        if (/\b(?:ruleid|ok):\s*bugpilot\//.test(line)) markerLike.add(`${fixture.name}:${index + 1}`)
      })
    }
    const parsed = new Set(fixtures.flatMap((f) => f.markers.map((m) => `${f.name}:${m.line}`)))
    expect(
      [...markerLike].filter((key) => !parsed.has(key)).sort(),
      'a marker-looking line produced no annotation, so the grammar dropped it',
    ).toEqual([])
  }))

describe('AN-14 annotation-in-fixture harness', () => {
  it('annotates only rules the registry actually runs', () => {
    const annotated = new Set(corpus().flatMap((fixture) => fixture.markers.map((marker) => marker.ruleId)))
    expect([...annotated].filter((id) => !registryIds.includes(id)).sort()).toEqual([])
  })

  it('keeps rules from the other pipelines out of this corpus', () => {
    const outOfScope = [
      ...AST_RULES.map((rule) => rule.id),
      ...SENSITIVE_RULE_IDS,
      TS_SYNTAX_RULE_ID,
    ]
    expect(outOfScope.filter((id) => registryIds.includes(id)).sort(), 'a scope split must not overlap').toEqual([])
    const annotated = new Set(corpus().flatMap((fixture) => fixture.markers.map((marker) => marker.ruleId)))
    expect(outOfScope.filter((id) => annotated.has(id)).sort(), 'out-of-scope rule ids must not be annotated here').toEqual([])
  })

  it('keeps the housekeeping rules in scope, because their findings still come from this path', () => {
    expect(NOTE_RULE_IDS.length).toBeGreaterThan(0)
    expect(NOTE_RULE_IDS.filter((id) => !registryIds.includes(id)).sort()).toEqual([])
  })

  it('reports at least one finding, so the harness is not reading an empty emit path', () => {
    expect(allFindings().length).toBeGreaterThan(0)
  })

  for (const rule of activeRegistryRules) {
    it(`${rule.id} fires on its annotated lines and nowhere else`, () => {
      const reported = new Map(reportedLines(allFindings(), rule.id))
      const violations: string[] = []
      for (const [file, lines] of lineSet(
        corpus().map((fixture) => [
          fixture.name,
          uniqueSorted(fixture.markers.filter((m) => m.kind === 'ok' && m.ruleId === rule.id).map((m) => m.line)),
        ]),
      )) {
        const hits = new Set(reported.get(file) ?? [])
        for (const line of lines) if (hits.has(line)) violations.push(`${file}:${line}`)
      }
      expect(violations, `${rule.id} fired on an ok:-annotated line`).toEqual([])

      expect(
        [...reported].sort(([a], [b]) => a.localeCompare(b)),
        `${rule.id}: reported lines differ from the annotated lines`,
      ).toEqual(annotatedLines(corpus(), 'ruleid', rule.id))
    })
  }
})

describe('AN-16 retirement partition', () => {
  const entries = [asEntry(RETIRED_FIXTURE_FILE, RETIRED_FIXTURE_TEXT)]

  it('census: no shipped rule is retired, and the fixture population carries one', () => {
    const shipped = retiredRules(ANALYZER_RULES).map((rule) => rule.id)
    expect(shipped, 'a shipped rule carries retired; that is an owner decision, not a fixture').toEqual([])
    expect(retiredRules(RETIRED_FIXTURE_RULES).map((rule) => rule.id)).toEqual([RETIRED_RULE_ID])
    expect(activeRules(RETIRED_FIXTURE_RULES).map((rule) => rule.id)).not.toContain(RETIRED_RULE_ID)
    console.log(
      `[AN-16] shipped_retired=${shipped.length}` +
        ` fixture_retired=${retiredRules(RETIRED_FIXTURE_RULES).length}` +
        ` active_rules=${activeRules(ANALYZER_RULES).length}`,
    )
  })

  it('resolves a retired id for an identity lookup, with its reason and date', () => {
    const resolved = ruleByIdFrom(RETIRED_FIXTURE_RULES, RETIRED_RULE_ID)
    expect(resolved?.retired?.reason.length).toBeGreaterThan(0)
    expect(resolved?.retired?.at).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(ruleByIdFrom(RETIRED_FIXTURE_RULES, 'bugpilot/fixture/absent')).toBeUndefined()
  })

  it('produces zero findings for the retired rule through the execution path', () => {
    const fired = findingsFor(entries, activeRules(RETIRED_FIXTURE_RULES)).filter(
      (finding) => finding.ruleId === RETIRED_RULE_ID,
    )
    expect(fired).toEqual([])
  })

  it('fires when left in the execution list, so the active selection is what stops it (control)', () => {
    const fired = findingsFor(entries, RETIRED_FIXTURE_RULES).filter(
      (finding) => finding.ruleId === RETIRED_RULE_ID,
    )
    expect(fired.map((finding) => finding.range.startLine)).toEqual([1, 3])
  })

  it('keeps the retired rule annotated, so the harness states retirement rather than forgetting it', () => {
    const annotated = annotatedLines(fixtureCorpus(), 'ruleid', RETIRED_RULE_ID)
    expect(annotated, 'the retired fixture lost its annotations, so the harness would be blind by silence').toEqual([
      [RETIRED_FIXTURE_FILE, [1, 3]],
    ])
    const reported = lineSet(reportedLines(findingsFor(entries, activeRules(RETIRED_FIXTURE_RULES)), RETIRED_RULE_ID))
    expect(reported, 'the retired rule reported through the execution path').toEqual([])
  })
})
