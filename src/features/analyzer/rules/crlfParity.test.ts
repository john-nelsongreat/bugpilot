/// <reference types="node" />
// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { detectLanguage } from '../archive/classify'
import type { ArchiveEntry } from '../archive/guard'
import { analyzeEntries } from '../analysis/engine'
import type { AnalyzerFinding } from '../types'
import { ANALYZER_RULES } from './registry'

/**
 * AN-20: end-anchored rule matching is blind to CRLF input.
 *
 * `makeRuleFile` builds `lines` with `text.split('\n')`, which leaves the trailing `\r` of a CRLF
 * file on every line. In JavaScript `.` does not match `\r`, so a per-line pattern that ends in
 * `$` can never match, and a quote rendered from the raw line carries the terminator into the
 * report. The real emit path (`analyzeEntries`, the call the analyzer worker makes) therefore runs
 * the AN-14 fixture corpus twice here — once with every line terminator as `\n`, once with every
 * terminator as `\r\n` — and the two arms must agree: identical hit sets per rule id (file, line,
 * message) and evidence quotes with no `\r`.
 *
 * `bugpilot/generic/mixed-line-endings` is the deliberate exception: it classifies CRLF versus
 * bare LF by reading the trailing `\r` out of `lines`, so the corpus arms agree with it only
 * because a uniform corpus has nothing for it to report. Its real behaviour stays pinned by its
 * own unit tests, which feed it a genuine mix.
 */

const FIXTURE_DIR = resolve(process.cwd(), 'src/features/analyzer/rules/fixtures')
const BASELINE_PATH = resolve(process.cwd(), 'src/features/analyzer/rules/crlfParity.lf-baseline.json')

/** The arm a Linux checkout already produces: every line terminator is `\n`. */
function toLf(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

/** The same logical content with every line terminator as `\r\n`. */
function toCrLf(text: string): string {
  return toLf(text).replace(/\n/g, '\r\n')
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

const lfEntries = readdirSync(FIXTURE_DIR)
  .sort()
  .map((name) => asEntry(name, toLf(readFileSync(resolve(FIXTURE_DIR, name), 'utf8'))))
const crlfEntries = readdirSync(FIXTURE_DIR)
  .sort()
  .map((name) => asEntry(name, toCrLf(readFileSync(resolve(FIXTURE_DIR, name), 'utf8'))))

interface HitKey {
  file: string
  startLine: number
  message: string
}

function hitKey(finding: AnalyzerFinding, file: string): HitKey {
  return { file, startLine: finding.range.startLine, message: finding.message }
}

function runArm(entries: readonly ArchiveEntry[]): Map<string, HitKey[]> {
  const result = analyzeEntries(entries)
  expect(result.cancelled, 'the analysis batch must not be cancelled').toBe(false)
  const byRule = new Map<string, HitKey[]>()
  for (const file of result.files) {
    for (const finding of file.findings) {
      const list = byRule.get(finding.ruleId) ?? []
      list.push(hitKey(finding, file.file))
      byRule.set(finding.ruleId, list)
    }
  }
  return byRule
}

function hitSet(keys: readonly HitKey[]): string[] {
  return [...new Set(keys.map((key) => `${key.file}:${key.startLine}: ${key.message}`))].sort()
}

/** The fields whose LF output the change must not touch: hits, ranges, messages, evidence. */
interface SnapshotFinding {
  ruleId: string
  severity: string
  range: { startLine: number; startColumn?: number; endLine: number; endColumn?: number }
  message: string
  evidence: unknown[]
}

function lfSnapshot(): { file: string; findings: SnapshotFinding[] }[] {
  const result = analyzeEntries(lfEntries)
  expect(result.cancelled, 'the analysis batch must not be cancelled').toBe(false)
  return result.files.map((file) => ({
    file: file.file,
    findings: file.findings.map((finding) => ({
      ruleId: finding.ruleId,
      severity: finding.severity,
      range: finding.range,
      message: finding.message,
      evidence: finding.evidence,
    })),
  }))
}

let cachedArms: { lf: Map<string, HitKey[]>; crlf: Map<string, HitKey[]> } | null = null
function arms(): { lf: Map<string, HitKey[]>; crlf: Map<string, HitKey[]> } {
  if (!cachedArms) cachedArms = { lf: runArm(lfEntries), crlf: runArm(crlfEntries) }
  return cachedArms
}

describe('AN-20 CRLF parity over the shipped registry', () => {
  for (const rule of ANALYZER_RULES) {
    it(`${rule.id} reports the same hit set on LF and CRLF input`, () => {
      const { lf, crlf } = arms()
      expect(
        hitSet(crlf.get(rule.id) ?? []),
        `${rule.id}: the CRLF corpus reported a different hit set than the LF corpus`,
      ).toEqual(hitSet(lf.get(rule.id) ?? []))
    })
  }
})

describe('AN-20 the measured defect', () => {
  it('bugpilot/generic/empty-catch reports the inline pass at line 4 of the CRLF fixture', () => {
    const result = analyzeEntries(crlfEntries.filter((entry) => entry.name === 'empty-catch.py'))
    expect(result.cancelled, 'the analysis batch must not be cancelled').toBe(false)
    const lines = result.files
      .flatMap((file) => file.findings)
      .filter((finding) => finding.ruleId === 'bugpilot/generic/empty-catch')
      .map((finding) => finding.range.startLine)
    expect(lines).toEqual([4])
  })
})

describe('AN-20 evidence quotes', () => {
  it('keeps the carriage return out of every evidence quote on the CRLF corpus', () => {
    const result = analyzeEntries(crlfEntries)
    expect(result.cancelled, 'the analysis batch must not be cancelled').toBe(false)
    const offenders: string[] = []
    for (const file of result.files) {
      for (const finding of file.findings) {
        for (const evidence of finding.evidence) {
          if (evidence.quote.includes('\r')) {
            offenders.push(`${finding.ruleId} ${file.file}:${finding.range.startLine}`)
          }
        }
      }
    }
    expect(offenders, 'an evidence quote carried the trailing \r of a CRLF line into the report').toEqual([])
  })
})

describe('AN-20 LF control', () => {
  it('produces exactly the pre-change output on the LF corpus', () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as ReturnType<typeof lfSnapshot>
    expect(lfSnapshot()).toEqual(baseline)
  })
})
