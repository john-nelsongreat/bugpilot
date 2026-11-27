// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { timingFloorMs } from '../test/timingFloor'
import { MAX_ERROR_TEXT_LENGTH, diagnose } from './engine'

/**
 * The user-facing freeze: `reproductionDetails` is the only scanned input with no engine-side length refusal, and
 * the language taggers walked it quadratically — 13,996.5 ms inside one `diagnose()` call for 40 KB of a dotted run
 * (single sample, `an22-e2e-40k.before.log`). Judged at the public boundary, not against a private helper, and by
 * growth rather than an absolute millisecond figure: an absolute assertion here would be a statement about the
 * machine, not about the scan.
 *
 * The budget sits on the field that has no bound, not on the concatenation: the error text reaches this scan already
 * windowed to MAX_ERROR_TEXT_LENGTH, so capping the concatenation left a full-window error text with zero characters
 * of details — the details contributed nothing exactly when a long paste made them most likely (AN-22 amendment).
 * Details are read as their head, up to MAX_ERROR_TEXT_LENGTH / 4.
 *
 * With that field budget both arms of the doubling hand the scan the same 5,000 details characters, so the expected
 * ratio is ≈1; a scan that read the pasted length would measure ≈4 per doubling. 2.5 is the boundary, the same way
 * `redos.test.ts` uses 3.
 *
 * The growth arm is local diagnostics; the gate is the deterministic budget pins below. `.github/workflows/ci.yml`
 * runs `npm test` on ubuntu-latest with no retry, so a wall-clock ratio there would take a CI verdict from runner
 * preemption — the mechanism roadmap row F-CI-TIME-ASSERT-1 exists to remove (AN-21 measured 3.60 on a pattern whose
 * true growth is ~2.0, and `src/test/timingFloor.ts` bounds clock resolution, not preemption). Under `CI=true` the
 * ladder still runs and prints, but its ratio is not asserted; the fast arm abstains below the calibrated floor
 * everywhere, because a ratio read off clock noise is not a measurement on any machine.
 */

const QUADRATIC_BOUNDARY = 2.5
const ATTEMPTS = 5
const GROWTH_ARM_ENFORCED = process.env.CI !== 'true'

/**
 * Mirrors the engine's details budget (MAX_ERROR_TEXT_LENGTH / 4), derived from the ceiling the same way so the pin
 * moves with it; duplicated like `redos.test.ts` duplicates MAX_ERROR_TEXT_LENGTH. A budget change that is not a
 * quarter of the ceiling has to change this pin in the same commit.
 */
const DETAILS_SCAN_BUDGET = MAX_ERROR_TEXT_LENGTH / 4

const GENERIC_TYPE_ERROR = 'TypeError: a value was not what the function expected'

/** The dotted identifier run AN-21 measured (min-of-5, r = t(2n)/t(n)); exact length, no newline. */
function buildDetails(length: number): string {
  const text = 'a.'.repeat(Math.ceil(length / 2)).slice(0, length)
  if (text.length !== length) throw new Error(`details builder made ${text.length} chars, wanted ${length}`)
  return text
}

/**
 * Both arms run interleaved inside one attempt loop, matching the ladder method `redos.test.ts` uses: a starved
 * stretch lands on both arms of the same pair instead of inflating whichever one happened to run inside it.
 */
function timeArms(small: string, large: string): {
  readonly ratio: number
  readonly smallMs: number
  readonly largeMs: number
  readonly report: string
} {
  let smallMs = Number.POSITIVE_INFINITY
  let largeMs = Number.POSITIVE_INFINITY
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const smallStarted = performance.now()
    diagnose({ language: 'auto', errorText: 'TypeError: x', reproductionDetails: small })
    const smallElapsed = performance.now() - smallStarted
    const largeStarted = performance.now()
    diagnose({ language: 'auto', errorText: 'TypeError: x', reproductionDetails: large })
    const largeElapsed = performance.now() - largeStarted
    if (smallElapsed < smallMs) smallMs = smallElapsed
    if (largeElapsed < largeMs) largeMs = largeElapsed
  }
  return {
    ratio: largeMs / smallMs,
    smallMs,
    largeMs,
    report: `t(${MAX_ERROR_TEXT_LENGTH} B details)=${smallMs.toFixed(1)} ms, t(${2 * MAX_ERROR_TEXT_LENGTH} B details)=${largeMs.toFixed(1)} ms`,
  }
}

describe('the language-signal scan is bounded by what it reads, not by what was pasted', () => {
  it('costs a bounded multiple at 40 KB of reproduction details versus 20 KB (local diagnostic; the budget pins are the gate)', () => {
    const small = buildDetails(MAX_ERROR_TEXT_LENGTH)
    const large = buildDetails(2 * MAX_ERROR_TEXT_LENGTH)
    const { ratio, smallMs, largeMs, report } = timeArms(small, large)
    const floorMs = timingFloorMs()
    console.log(
      `scan cost: ${report}, r=${ratio.toFixed(2)} (bounded ≈1, quadratic ≈4; growth arm ` +
        `${GROWTH_ARM_ENFORCED ? 'enforced locally' : 'diagnostic only under CI'}, calibrated floor ${floorMs.toFixed(3)} ms)`,
    )
    const fastest =
      smallMs <= largeMs
        ? { length: MAX_ERROR_TEXT_LENGTH, ms: smallMs }
        : { length: 2 * MAX_ERROR_TEXT_LENGTH, ms: largeMs }
    if (fastest.ms < floorMs) {
      console.log(`ABSTAINED (below timing floor) t(${fastest.length} B details)=${fastest.ms.toFixed(1)} ms`)
      return
    }
    if (!GROWTH_ARM_ENFORCED) {
      console.log('scan cost: growth not asserted under CI — the deterministic budget pins carry the verdict there')
      return
    }
    expect(
      ratio,
      `doubling reproductionDetails from ${MAX_ERROR_TEXT_LENGTH} to ${2 * MAX_ERROR_TEXT_LENGTH} characters ` +
        `multiplied the diagnose() cost by ${ratio.toFixed(2)} (${report}) — with the field budget both arms hand ` +
        `the scan the same ${DETAILS_SCAN_BUDGET} details characters, so a bounded scan measures ≈1 here; a scan ` +
        'that reads the pasted length measures ≈4',
    ).toBeLessThan(QUADRATIC_BOUNDARY)
  })

  it('reads the language marker inside the first characters of a long details block', () => {
    const details = `run with node app.js\n${buildDetails(2 * MAX_ERROR_TEXT_LENGTH)}`
    const result = diagnose({
      language: 'auto',
      errorText: GENERIC_TYPE_ERROR,
      reproductionDetails: details,
    })
    expect(
      result.confidence.reason,
      'a details block longer than the budget lost the marker in its head — the cap must truncate the tail, not the head',
    ).toMatch(/JavaScript/i)
  })

  it('still reads the details head when the error text fills its own window (regression pin)', () => {
    const headline = 'TypeError: a value was not what the function expected\n'
    const filler = 'log line\n'.repeat(Math.ceil((MAX_ERROR_TEXT_LENGTH - headline.length) / 9))
    const errorText = (headline + filler).slice(0, MAX_ERROR_TEXT_LENGTH)
    expect(errorText).toHaveLength(MAX_ERROR_TEXT_LENGTH)
    const details = 'The failing run was\npython3 ./scripts/train.py --fast\n'
    const result = diagnose({ language: 'auto', errorText, reproductionDetails: details })
    expect(
      result.category,
      'a full-window error text left no room for the details, so the Python marker in their head never reached the ' +
        'scan — the budget must bound the details, not the concatenation',
    ).toBe('type-mismatch')
    expect(result.confidence.reason).toMatch(/Python/i)
  })

  it('does not read a marker past the details budget — the bound is chosen, not accidental', () => {
    const marker = 'python3 ./scripts/train.py --fast'
    const insideBudget = diagnose({
      language: 'auto',
      errorText: GENERIC_TYPE_ERROR,
      reproductionDetails: `${marker}\n`,
    })
    expect(
      insideBudget.confidence.reason,
      'positive control: the same marker at the head of the details must still tag Python',
    ).toMatch(/Python/i)

    // Cost boundary by design: MAX_DETAILS_SCAN_LENGTH (= MAX_ERROR_TEXT_LENGTH / 4) characters of details are
    // scanned, and a marker past that head is not read. If this starts passing with the marker read, the budget
    // widened; if the positive control above goes red, the head is no longer read at all.
    const pastBudget = diagnose({
      language: 'auto',
      errorText: GENERIC_TYPE_ERROR,
      reproductionDetails: `${'a'.repeat(DETAILS_SCAN_BUDGET)}\n${marker}\n`,
    })
    expect(
      pastBudget.category,
      'a marker placed past the details budget was read — the scan grew beyond its chosen cost boundary',
    ).toBe('unrecognized')
  })
})