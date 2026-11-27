import { describe, expect, it } from 'vitest'
import { diagnose } from './engine'
import { javascriptTypeErrorRule } from './rules/javascript'

/**
 * Behaviour pins for AN-22 §5. The three shipped literals that measured quadratic were bounded to a `{1,300}`
 * window, the same shape `engine.ts:196` already carries. A bounded window keeps matching long paths because a
 * match may start later inside the run — so these tests pin that every realistic input the patterns exist to catch
 * still matches, at a length far past the bound, and that the python TypeError suppression still fires.
 *
 * The long runs travel in `errorText`, which is scanned whole up to MAX_ERROR_TEXT_LENGTH. `reproductionDetails` is
 * budgeted at MAX_ERROR_TEXT_LENGTH / 4 by the scan-cost pin (scanCostBound.test.ts), so a 12,000-character run in
 * that field would test the budget, not the tagger.
 */

const GENERIC_TYPE_ERROR = 'TypeError: a value was not what the function expected'

describe('the bounded language taggers keep every realistic input', () => {
  it('tags Python for a .py filename in prose', () => {
    const result = diagnose({
      language: 'auto',
      errorText: GENERIC_TYPE_ERROR,
      reproductionDetails: 'Ran the trainer\npython3 ./scripts/train.py --fast',
    })
    expect(result.confidence.reason).toMatch(/Python/i)
  })

  it('tags Python when a dotted identifier run far longer than the bound ends in .py', () => {
    const command = `python3 ${'a.'.repeat(6000)}b.py`
    expect(command.length).toBeGreaterThan(12_000)
    const result = diagnose({
      language: 'auto',
      errorText: `${GENERIC_TYPE_ERROR}\n${command}`,
    })
    expect(result.confidence.reason).toMatch(/Python/i)
  })

  it('tags JavaScript when a dotted identifier run far longer than the bound ends in .ts', () => {
    const command = `node ${'a.'.repeat(6000)}b.ts`
    expect(command.length).toBeGreaterThan(12_000)
    const result = diagnose({
      language: 'auto',
      errorText: `${GENERIC_TYPE_ERROR}\n${command}`,
    })
    expect(result.confidence.reason).toMatch(/JavaScript/i)
  })

  it('still suppresses a Python TypeError before the JavaScript rule claims it', () => {
    expect(javascriptTypeErrorRule.match('TypeError: object of type int has no len()')).toBeNull()
  })

  it('still suppresses a Python TypeError whose type name is long but inside the bound', () => {
    const line = `TypeError: object of type ${'X'.repeat(200)} has no len()`
    expect(javascriptTypeErrorRule.match(line)).toBeNull()
  })
})