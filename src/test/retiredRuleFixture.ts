// AN-16 test support: a rule and a corpus that exist only to prove retirement.
//
// The brief forbids retiring a shipped rule (`shipped_retired=0` is an asserted arm), so the
// retirement mechanism can only be exercised against a list that is not `ANALYZER_RULES`. This
// module is not a test file, so vitest does not collect it and the suite denominators do not move;
// no production import refers to it, so it never enters the app bundle.
import type { AnalyzerRule, RuleFile, RuleHit } from '../features/analyzer/rules/types'

export const RETIRED_RULE_ID = 'bugpilot/fixture/retired-demo'

export const RETIRED_FIXTURE_FILE = 'src/retirement-demo.py'

/**
 * Two lines carry a hit token and a `ruleid:` annotation for the same rule; the middle line is
 * `ok:`-annotated and must stay quiet. If the unpartitioned AN-14 harness ran this corpus, the
 * retired rule's exactness case would demand hits on those two lines.
 */
export const RETIRED_FIXTURE_TEXT = [
  'value = 1  # RETIRE-ME  ruleid: bugpilot/fixture/retired-demo',
  'value2 = 2  # ok: bugpilot/fixture/retired-demo',
  'value3 = 3  # RETIRE-ME  ruleid: bugpilot/fixture/retired-demo',
  '',
].join('\n')

const retirableDemoRule: AnalyzerRule = {
  id: RETIRED_RULE_ID,
  title: 'Fixture: retirable demo rule',
  tier: 'pattern',
  severity: 'Low',
  languages: ['python'],
  description:
    'Matches RETIRE-ME markers. It exists only to prove that retirement stops execution without deleting the rule.',
  retired: {
    reason: 'Fixture rule retired to exercise the AN-16 partition; no real detection changes.',
    at: '2026-11-27',
  },
  check(file: RuleFile): RuleHit[] {
    const hits: RuleHit[] = []
    file.lines.forEach((line, index) => {
      if (!line.includes('RETIRE-ME')) return
      hits.push({
        range: { startLine: index + 1, startColumn: 1, endLine: index + 1, endColumn: line.length + 1 },
        message: 'Fixture retirement marker found.',
        explanation: 'Fixture finding used to prove retirement stops execution.',
        confidence: { level: 'high', reason: 'The marker is literal fixture text.' },
        evidence: [
          { source: 'code snippet', label: `Line ${index + 1}`, quote: line, lineNumber: index + 1 },
        ],
      })
    })
    return hits
  },
}

/** The test-only rule set the retired arms run over: one rule, and it is retired. */
export const RETIRED_FIXTURE_RULES: readonly AnalyzerRule[] = [retirableDemoRule]
