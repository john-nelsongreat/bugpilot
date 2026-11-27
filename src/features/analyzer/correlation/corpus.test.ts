/// <reference types="node" />
// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeBug } from '../../../test/factories'
import { detectLanguage } from '../archive/classify'
import type { ArchiveEntry } from '../archive/guard'
import { analyzeEntries } from '../analysis/engine'
import { buildReport } from '../analysis/reportModel'
import { correlateFindings } from './view'

/**
 * AN-2 acceptance: the census runs over what the shipped analyzer actually emits — every finding
 * from `analyzeEntries` on the AN-14 annotation fixture corpus — not over a hand-picked pair.
 * `src/diagnostics/regression-corpus.json` is deliberately not used: its cases are diagnostics
 * inputs (`id/source/language/errorText`) that carry no fingerprint, so a correlation view over
 * them would describe data this feature never sees.
 */

const FIXTURE_DIR = resolve(process.cwd(), 'src/features/analyzer/rules/fixtures')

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

function loadFixtures(): ArchiveEntry[] {
  return readdirSync(FIXTURE_DIR)
    .sort()
    .map((name) => asEntry(name, readFileSync(resolve(FIXTURE_DIR, name), 'utf8')))
}

describe('zero-false-REGRESSED census over the AN-14 fixture corpus', () => {
  it('reads every real finding as NEW against an empty store, and none as REGRESSED against an Open report per finding', () => {
    const batch = analyzeEntries(loadFixtures())
    expect(batch.cancelled, 'the analysis batch must not be cancelled').toBe(false)
    const findings = batch.files.flatMap((file) => file.findings.map((finding) => ({ ...finding, file: file.file })))
    expect(findings.length).toBeGreaterThan(0)

    const empty = correlateFindings(findings, [])
    expect(empty.items).toHaveLength(findings.length)
    expect(empty.summary).toEqual({ new: findings.length, alreadyFiled: 0, regressed: 0 })
    expect(empty.items.every((item) => item.status === 'NEW')).toBe(true)

    const filed = findings.map((finding, index) =>
      makeBug({ id: `census-${index}`, status: 'Open', originFingerprints: [finding.fingerprint] }),
    )
    const filedView = correlateFindings(findings, filed)
    expect(filedView.items).toHaveLength(findings.length)
    expect(filedView.summary).toEqual({ new: 0, alreadyFiled: findings.length, regressed: 0 })
    expect(filedView.items.some((item) => item.status === 'REGRESSED')).toBe(false)
    expect(filedView.items.some((item) => item.status === 'NEW')).toBe(false)

    console.log(
      `AN2-CENSUS fixtures=${new Set(findings.map((finding) => finding.file)).size} findings=${findings.length} ` +
        `distinct_fingerprints=${new Set(findings.map((finding) => finding.fingerprint)).size} ` +
        `empty_store_new=${empty.summary.new} empty_store_regressed=${empty.summary.regressed} ` +
        `open_reports_already_filed=${filedView.summary.alreadyFiled} open_reports_new=${filedView.summary.new} ` +
        `open_reports_regressed=${filedView.summary.regressed}`,
    )
  })
})

describe('integration through the real analysis path', () => {
  it('carries the correlation onto the report for the mixed CRLF/LF fixture (AN-20)', () => {
    // `mixed-line-endings.py` is the corpus's genuine CRLF+LF mix: the rule reports the CRLF-
    // terminated line (line 2) and nothing else. If a finding were missed for EOL reasons, the
    // correlation would inherit that miss; the report is asserted to hold the finding first.
    const name = 'mixed-line-endings.py'
    const entry = asEntry(name, readFileSync(resolve(FIXTURE_DIR, name), 'utf8'))
    const result = analyzeEntries([entry])
    expect(result.cancelled).toBe(false)
    const eolFindings = result.files
      .flatMap((file) => file.findings)
      .filter((finding) => finding.ruleId === 'bugpilot/generic/mixed-line-endings')
    expect(eolFindings).toHaveLength(1)
    expect(eolFindings[0]?.range.startLine).toBe(2)
    const eolFinding = eolFindings[0]

    const bug = makeBug({
      id: 'eol-ticket',
      status: 'Open',
      originFingerprints: [eolFinding?.fingerprint ?? ''],
    })
    const input = {
      generatedAt: new Date('2026-11-27T10:00:00.000Z'),
      archiveBytes: entry.bytes,
      entries: [entry],
      skipped: [],
      analyses: result.files,
      coverage: [],
    }

    const report = buildReport({ ...input, bugs: [bug] })
    expect(report.correlation).toBeDefined()
    expect(report.findings.map((finding) => finding.id)).toContain(eolFinding?.id)
    expect(report.correlation?.items).toHaveLength(report.findings.length)
    const item = report.correlation?.items.find((candidate) => candidate.findingId === eolFinding?.id)
    expect(item?.status).toBe('ALREADY-FILED')
    expect(item?.bugId).toBe('eol-ticket')
    expect(report.correlation?.summary.regressed).toBe(0)

    const plain = buildReport(input)
    expect('correlation' in plain).toBe(false)
  })
})
