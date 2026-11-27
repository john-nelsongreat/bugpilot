// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { MAX_ERROR_TEXT_LENGTH, diagnose } from './engine'

/**
 * The user-facing freeze: `reproductionDetails` reaches `collectLanguageSignals` with no engine-side cap, and the
 * language taggers walked that unbounded text quadratically — 13,996.5 ms inside one `diagnose()` call for 40 KB of a
 * dotted run (single sample, `an22-e2e-40k.before.log`). This test is written at the public boundary, not against the
 * private helper, and it judges by growth rather than by an absolute millisecond figure: an absolute assertion here
 * would be a statement about the machine, not about the scan.
 *
 * After the fix both arms hand the same 20,000-character window to every tagger, so the expected ratio is ≈1. A
 * quadratic scan (no cap) measures ≈4 per doubling, and 2.5 is the boundary between a bounded scan and a quadratic
 * one — the same way `redos.test.ts` uses 3 as its boundary.
 */

const QUADRATIC_BOUNDARY = 2.5
const ATTEMPTS = 5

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
function timeArms(small: string, large: string): { readonly ratio: number; readonly report: string } {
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
    report: `t(${MAX_ERROR_TEXT_LENGTH} B details)=${smallMs.toFixed(1)} ms, t(${2 * MAX_ERROR_TEXT_LENGTH} B details)=${largeMs.toFixed(1)} ms`,
  }
}

describe('the language-signal scan is bounded by what it reads, not by what was pasted', () => {
  it('costs a bounded multiple at 40 KB of reproduction details versus 20 KB', () => {
    const small = buildDetails(MAX_ERROR_TEXT_LENGTH)
    const large = buildDetails(2 * MAX_ERROR_TEXT_LENGTH)
    const { ratio, report } = timeArms(small, large)
    console.log(`scan cost: ${report}, r=${ratio.toFixed(2)} (bounded ≈1, quadratic ≈4)`)
    expect(
      ratio,
      `doubling reproductionDetails from ${MAX_ERROR_TEXT_LENGTH} to ${2 * MAX_ERROR_TEXT_LENGTH} characters ` +
        `multiplied the diagnose() cost by ${ratio.toFixed(2)} (${report}) — the scan is still reading the unbounded ` +
        'tail instead of stopping at MAX_ERROR_TEXT_LENGTH',
    ).toBeLessThan(QUADRATIC_BOUNDARY)
  })

  it('still reads the language marker inside the first MAX_ERROR_TEXT_LENGTH characters of a long details block', () => {
    const details = `run with node app.js\n${buildDetails(2 * MAX_ERROR_TEXT_LENGTH)}`
    const result = diagnose({
      language: 'auto',
      errorText: 'TypeError: a value was not what the function expected',
      reproductionDetails: details,
    })
    expect(
      result.confidence.reason,
      'a details block longer than the cap lost the marker in its head — the cap must truncate the tail, not the head',
    ).toMatch(/JavaScript/i)
  })
})