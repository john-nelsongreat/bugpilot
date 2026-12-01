// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { detectLanguage } from '../archive/classify'
import type { ArchiveEntry } from '../archive/guard'
import type { AnalyzerRule, RuleFile, RuleHit } from '../rules/types'
import {
  DEFAULT_ANALYSIS_LIMITS,
  PER_FILE_BUDGET_CEILING_MS,
  REFERENCE_PROBE_MS,
  analyzeEntries,
  resolveAnalysisLimits,
  scalePerFileBudgetMs,
} from './engine'

/**
 * F-AN18S1-2 (product, MEDIUM): `analyzeFile` spent a wall-clock per-file budget to decide *which rules run*, so the
 * finding set was machine-speed dependent - identical bytes in, different findings out. The user-visible form is a
 * dropped secret finding on a loaded machine, silently. It surfaced as the `crlfParity` LF-arm red at `86be5ea`
 * (`bugpilot/secret/connection-string` and `bugpilot/secret/credential-assignment` lost rows on
 * `secret-structured.py`), where the whole test file cost 11,419 ms on this 2-logical-CPU box against 46 ms on CI,
 * and the LF arm is the cold one.
 *
 * The budget is kept - one pathological file must not hold the batch - but it becomes machine-relative: it scales
 * with what this machine costs to do a fixed amount of the same kind of work, so a stall buys more time instead of
 * fewer findings. The absolute ceiling is the backstop that keeps a scaled budget finite.
 *
 * The gate below is the product-level invariant, not a number: **the shipped corpus must yield the same findings
 * under the default budget as under a budget that can never bind.** If any rule is ever cut by the clock the two
 * arms differ. `perFileBudgetMs: 1` is the control arm that proves that comparison is capable of going red.
 */

const FIXTURE_DIR = resolve(process.cwd(), 'src/features/analyzer/rules/fixtures')
const BASE = DEFAULT_ANALYSIS_LIMITS.perFileBudgetMs

function corpus(): ArchiveEntry[] {
  return readdirSync(FIXTURE_DIR)
    .sort()
    .map((name) => {
      const text = readFileSync(resolve(FIXTURE_DIR, name), 'utf8').replace(/\r\n/g, '\n')
      const detection = detectLanguage(name, text)
      return {
        name,
        text,
        language: detection.language,
        languageSource: detection.source,
        encoding: 'utf-8' as const,
        bytes: new TextEncoder().encode(text).length,
      }
    })
}

interface Census {
  findings: number
  rulesRan: number
  stopped: string[]
}

function census(limitMs?: number): Census {
  const result = analyzeEntries(corpus(), limitMs === undefined ? {} : { limits: { perFileBudgetMs: limitMs } })
  expect(result.cancelled, 'the corpus batch must not be cancelled').toBe(false)
  return {
    findings: result.files.reduce((sum, file) => sum + file.findings.length, 0),
    rulesRan: result.files.reduce((sum, file) => sum + file.rulesRan.length, 0),
    stopped: result.files.filter((file) => file.stoppedEarly).map((file) => file.file),
  }
}

describe('the per-file budget scales with the machine instead of cutting findings', () => {
  it('keeps the authored budget when the probe costs what the budget was sized on', () => {
    expect(scalePerFileBudgetMs(1_500, 1_500, 1_500)).toBe(1_500)
    expect(scalePerFileBudgetMs(BASE, BASE, BASE)).toBe(BASE)
  })

  it('buys proportionally more time for a stalled machine', () => {
    expect(scalePerFileBudgetMs(1_500, 3_000, 1_500)).toBe(3_000)
    expect(scalePerFileBudgetMs(1_500, 11_419, 1_500)).toBe(12_000)
    // Rounding is upward: a fractional stall must never lose the allowance it already had.
    expect(scalePerFileBudgetMs(1_500, 1_501, 1_500)).toBe(3_000)
  })

  it('never falls below the authored budget, however fast the machine is', () => {
    expect(scalePerFileBudgetMs(1_500, 1, 1_500)).toBe(1_500)
    expect(scalePerFileBudgetMs(1_500, 0, 1_500)).toBe(1_500)
    expect(scalePerFileBudgetMs(1_500, Number.NaN, 1_500)).toBe(1_500)
  })

  it('is capped by the absolute ceiling so a scaled budget stays finite', () => {
    expect(scalePerFileBudgetMs(1_500, 10_000_000, 1_500)).toBe(PER_FILE_BUDGET_CEILING_MS)
    expect(PER_FILE_BUDGET_CEILING_MS).toBeGreaterThan(BASE)
    for (const probeMs of [1, 1_500, 1_501, 12_000, 10_000_000]) {
      const scaled = scalePerFileBudgetMs(1_500, probeMs, 1_500)
      expect(scaled).toBeGreaterThanOrEqual(1_500)
      expect(scaled).toBeLessThanOrEqual(PER_FILE_BUDGET_CEILING_MS)
    }
  })

  it('is monotonic in the probe cost', () => {
    let previous = 0
    for (const probeMs of [100, 1_500, 2_000, 5_000, 11_419, 40_000, 60_000, 1_000_000]) {
      const scaled = scalePerFileBudgetMs(1_500, probeMs, 1_500)
      expect(scaled, `probe ${probeMs} ms`).toBeGreaterThanOrEqual(previous)
      previous = scaled
    }
  })
})

describe('the shipped corpus keeps every finding regardless of runner speed', () => {
  it('reports the same findings and the same rule runs under the default budget as under one that cannot bind', () => {
    const unbounded = census(Number.MAX_SAFE_INTEGER)
    const defaulted = census()
    expect(defaulted.stopped, `the default budget cut rules on ${defaulted.stopped.join(', ')}`).toEqual(
      unbounded.stopped,
    )
    expect(defaulted.rulesRan, 'rule runs differ, so the clock decided which rules ran').toBe(unbounded.rulesRan)
    expect(defaulted.findings, 'the finding set depends on the speed of this machine').toBe(unbounded.findings)
    expect(unbounded.findings, 'positive control: the corpus must actually produce findings').toBeGreaterThan(0)
  })

  it('control arm: a budget that always binds really does drop findings (the comparison above is not vacuous)', () => {
    const starved = census(1)
    const complete = census(Number.MAX_SAFE_INTEGER)
    expect(starved.stopped.length, 'the starved arm must report truncation, or this control asserts nothing').toBeGreaterThan(0)
    expect(starved.findings).toBeLessThan(complete.findings)
  })
})

/**
 * The resolver's policy, and the composition `analyzeEntries -> resolveAnalysisLimits -> analyzeFile`, pinned
 * behaviourally: two simulated machines run the same bytes through the same rules and must not disagree.
 */
const BURN_MS = 1_600 // above the authored 1,500 ms budget, far below the 60,000 ms ceiling

function burn(ms: number): void {
  const until = Date.now() + ms
  while (Date.now() < until) {
    // Busy wait, deliberately: a sleep would not consume the wall clock the per-file budget is measured against.
  }
}

function markerHit(file: RuleFile): RuleHit[] {
  const index = file.lines.findIndex((line) => line.includes('FIND-ME'))
  if (index < 0) return []
  return [
    {
      range: { startLine: index + 1, startColumn: 1, endLine: index + 1, endColumn: file.lines[index].length + 1 },
      message: 'Fixture marker found.',
      explanation: 'Proves the rule behind the slow one was reached.',
      confidence: { level: 'high', reason: 'The marker is literal fixture text.' },
      evidence: [{ source: 'code snippet', label: `Line ${index + 1}`, quote: file.lines[index], lineNumber: index + 1 }],
    },
  ]
}

const SLOW_SCAN_RULE: AnalyzerRule = {
  id: 'bugpilot/fixture/slow-scan',
  title: 'Fixture: slow scan',
  tier: 'pattern',
  severity: 'Low',
  languages: ['javascript'],
  description: 'Burns a fixed wall clock so the next rule can only run if the per-file budget still has room.',
  check(): RuleHit[] {
    burn(BURN_MS)
    return []
  },
}

const MARKER_RULE: AnalyzerRule = {
  id: 'bugpilot/fixture/marker-after-slow',
  title: 'Fixture: marker after the slow rule',
  tier: 'pattern',
  severity: 'Critical',
  languages: ['javascript'],
  description: 'The finding that a binding per-file budget silently removes.',
  check(file: RuleFile): RuleHit[] {
    return markerHit(file)
  },
}

function stalledPair(probeMs: number): { findings: string[]; rulesRan: string[]; stoppedEarly: boolean; budget: number } {
  const entry = (() => {
    const text = 'const value = "FIND-ME"\n'
    const detection = detectLanguage('src/slow.js', text)
    return {
      name: 'src/slow.js',
      text,
      language: detection.language,
      languageSource: detection.source,
      encoding: 'utf-8' as const,
      bytes: new TextEncoder().encode(text).length,
    }
  })()
  const result = analyzeEntries([entry], { rules: [SLOW_SCAN_RULE, MARKER_RULE], probeMs })
  expect(result.cancelled, 'the stalled-pair batch must not be cancelled').toBe(false)
  const [file] = result.files
  return {
    findings: file.findings.map((finding) => finding.ruleId),
    rulesRan: file.rulesRan,
    stoppedEarly: file.stoppedEarly,
    budget: resolveAnalysisLimits(undefined, probeMs).perFileBudgetMs,
  }
}

describe('a stalled runner keeps the findings a quiet runner would have reported', () => {
  it('reproduces the defect: a reference-speed machine loses the finding behind the slow rule', () => {
    const reference = stalledPair(REFERENCE_PROBE_MS)
    expect(reference.budget, 'a machine at reference speed keeps the authored budget').toBe(BASE)
    expect(reference.stoppedEarly, 'the burn must hit the budget or this arm reproduces nothing').toBe(true)
    expect(reference.rulesRan).toEqual([SLOW_SCAN_RULE.id])
    expect(reference.findings, 'the marker finding was supposed to be cut by the clock').toEqual([])
  })

  it('shows the fix: a 248x stalled machine reports the same file completely', () => {
    const stalled = stalledPair(248 * REFERENCE_PROBE_MS)
    expect(stalled.budget).toBe(PER_FILE_BUDGET_CEILING_MS)
    expect(stalled.stoppedEarly).toBe(false)
    expect(stalled.findings).toEqual([MARKER_RULE.id])
  })

  it('never lets an explicit budget be overridden by the probe, so a deterministic seam stays exact', () => {
    expect(resolveAnalysisLimits({ perFileBudgetMs: 0 }, 248 * REFERENCE_PROBE_MS).perFileBudgetMs).toBe(0)
    expect(resolveAnalysisLimits({ perFileBudgetMs: 7 }, 0).perFileBudgetMs).toBe(7)
    expect(resolveAnalysisLimits({ maxFindingsPerFile: 3 }, 248 * REFERENCE_PROBE_MS).maxFindingsPerFile).toBe(3)
  })
})
