import type { SourceLanguage } from '../archive/classify'
import { genericRules } from './generic'
import { jsTsRules } from './javascriptTs'
import { jsonSyntaxRule } from './json'
import { pythonRules } from './pythonRules'
import { secretRules } from './secrets'
import { sqlRules, yamlRules } from './sqlYaml'
import { trojanSourceRules } from './trojanSource'
import type { AnalyzerRule } from './types'

/**
 * One list, two accessors. `ANALYZER_RULES` is the identity list: every rule that ever shipped
 * stays here so a stored finding can still name its rule. The execution path reads
 * `ACTIVE_ANALYZER_RULES`, a pure partition of the same list, so retiring a rule stops it running
 * without erasing its identity (AN-16).
 */
export const ANALYZER_RULES: readonly AnalyzerRule[] = [
  ...genericRules,
  ...jsTsRules,
  ...pythonRules,
  ...secretRules,
  jsonSyntaxRule,
  ...sqlRules,
  ...yamlRules,
  ...trojanSourceRules,
]

/** Synthesized by the TypeScript worker; kept here so the report and the UI share one id. */
export const TS_SYNTAX_RULE_ID = 'bugpilot/typescript/syntax'

export function activeRules(rules: readonly AnalyzerRule[]): AnalyzerRule[] {
  return rules.filter((rule) => rule.retired === undefined)
}

export function retiredRules(rules: readonly AnalyzerRule[]): AnalyzerRule[] {
  return rules.filter((rule) => rule.retired !== undefined)
}

/** What the analyzers execute. Derived from the identity list, never maintained by hand. */
export const ACTIVE_ANALYZER_RULES: readonly AnalyzerRule[] = activeRules(ANALYZER_RULES)

/**
 * Identity lookup over any list. Keeping this on the all list is what lets a finding stored before
 * its rule was retired still resolve the rule, reason and date.
 */
export function ruleByIdFrom(rules: readonly AnalyzerRule[], id: string): AnalyzerRule | undefined {
  return rules.find((rule) => rule.id === id)
}

export function rulesForLanguage(language: SourceLanguage): AnalyzerRule[] {
  return ANALYZER_RULES.filter((rule) => rule.languages.includes(language))
}

export function ruleById(id: string): AnalyzerRule | undefined {
  return ruleByIdFrom(ANALYZER_RULES, id)
}
