/// <reference types="node" />
// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { detectLanguage } from '../archive/classify'
import type { ArchiveEntry } from '../archive/guard'
import { activeRules } from '../rules/registry'
import { DEFAULT_ANALYSIS_LIMITS, analyzeFile } from './engine'
import {
  RETIRED_FIXTURE_FILE,
  RETIRED_FIXTURE_RULES,
  RETIRED_FIXTURE_TEXT,
  RETIRED_RULE_ID,
} from '../../../test/retiredRuleFixture'

/**
 * AN-16: retirement has to move the *execution* sites, not only add an accessor. `engine.ts` runs
 * whatever list it is handed, so the exclusion lives at `analyzerWorker.ts:99` and at the
 * `analyzeEntries` default. With `shipped_retired=0` the two lists denote the same rules, so no
 * behavioural arm can distinguish them on the shipped registry; these source pins are the only
 * evidence that the wiring exists, and they go red the moment either call site reads the identity
 * list again. The behavioural half runs the same emit path with the fixture list.
 */

function fixtureEntry(): ArchiveEntry {
  const detection = detectLanguage(RETIRED_FIXTURE_FILE, RETIRED_FIXTURE_TEXT)
  return {
    name: RETIRED_FIXTURE_FILE,
    text: RETIRED_FIXTURE_TEXT,
    language: detection.language,
    languageSource: detection.source,
    encoding: 'utf-8',
    bytes: new TextEncoder().encode(RETIRED_FIXTURE_TEXT).length,
  }
}

function readSource(relative: string): string {
  return readFileSync(resolve(process.cwd(), relative), 'utf8')
}

describe('AN-16 execution sites select the active list', () => {
  const worker = readSource('src/features/analyzer/analysis/analyzerWorker.ts')
  const engine = readSource('src/features/analyzer/analysis/engine.ts')
  const registry = readSource('src/features/analyzer/rules/registry.ts')

  it('analyzerWorker hands the engine the active list', () => {
    expect(worker).toMatch(/rules: ACTIVE_ANALYZER_RULES\b/)
    expect(worker, 'the worker must not execute the identity list').not.toMatch(/rules: ANALYZER_RULES\b/)
  })

  it('analyzeEntries defaults to the active list', () => {
    expect(engine).toMatch(/options\.rules \?\? ACTIVE_ANALYZER_RULES\b/)
    expect(engine, 'the batch default must not execute the identity list').not.toMatch(
      /options\.rules \?\? ANALYZER_RULES\b/,
    )
  })

  it('derives the execution list from the identity list, never from a second hand-maintained list', () => {
    expect(registry).toMatch(/ACTIVE_ANALYZER_RULES: readonly AnalyzerRule\[\] = activeRules\(ANALYZER_RULES\)/)
  })

  it('keeps the identity lookups on the all list, so a stored finding still resolves', () => {
    expect(registry).toMatch(/rulesForLanguage[\s\S]*ANALYZER_RULES\.filter/)
    expect(registry).toMatch(/ruleByIdFrom\(ANALYZER_RULES, id\)/)
  })
})

describe('AN-16 execution path with a retired rule', () => {
  it('runs no retired rule, so its corpus produces zero findings', () => {
    const analysis = analyzeFile(fixtureEntry(), {
      rules: activeRules(RETIRED_FIXTURE_RULES),
      limits: DEFAULT_ANALYSIS_LIMITS,
    })
    expect(analysis).not.toBeNull()
    expect(analysis?.findings.filter((finding) => finding.ruleId === RETIRED_RULE_ID)).toEqual([])
    expect(analysis?.rulesRan).not.toContain(RETIRED_RULE_ID)
  })

  it('runs a retired rule handed to it directly, so the selection must stay at the call sites (control)', () => {
    const analysis = analyzeFile(fixtureEntry(), {
      rules: RETIRED_FIXTURE_RULES,
      limits: DEFAULT_ANALYSIS_LIMITS,
    })
    expect(analysis?.rulesRan).toContain(RETIRED_RULE_ID)
    expect(analysis?.findings.filter((finding) => finding.ruleId === RETIRED_RULE_ID)).toHaveLength(2)
  })
})
