// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { timingFloorMs } from '../test/timingFloor'
import { diagnose } from './engine'
import { pythonRules } from './rules/python'

/**
 * AN-23 Slice 23A: the ReDoS gate lifted engine.ts, neutral.ts and javascript.ts, and the same unbounded shapes live
 * in rules/python.ts — `object of type .+ has no len`, now `python.ts#object-of-type-bounded`, and
 * `index .+ is out of bounds`, now `python.ts#index-out-of-bounds-bounded` — which the gate never read (a census of
 * its own `REGEX_LITERAL` found 36 literals in that file and three shipped floors
 * reproducing at 40 / 24 / 83). Python-tagged rules run against any paste: `LANGUAGE_RULES` is a language *tag*
 * filter and the python rules come first, and a rule receives whole lines with no per-line cap, so the cost is
 * reachable from a JavaScript paste. Attribution was measured, not assumed: on a 20,000-character repeated-trigger
 * line the python type-error rule spent 239.0 ms while javascript's spent 5.2 ms, with `detail.length` 19,989
 * (`an23-reach.log`).
 *
 * Measured at the public diagnose() boundary, not on a lifted token, because the claim under test is what the
 * product charges a paste. Growth is keyed on the ratio, never on milliseconds: an absolute figure is a statement
 * about the machine.
 *
 * Payload shape matters, and the single-prefix forms alone cannot show the class: `object of type ` + a long run
 * contains exactly one trigger occurrence, so the unbounded atom walks to the end once — linear by construction
 * (measured r ≈ 2.0). The quadratic shape is the one AN-21 measured (`an21-quadratic-growth.log`): the trigger
 * repeated, so every start offset walks to the end. Both families are timed and printed; the
 * `python.ts#missing-after-argument-list` and `python.ts#expected-colon-bounded` sites are structurally linear
 * (`\S+` cannot cross the space that ends its own trigger, and `\s+` before a required `':'` fails at the next
 * non-space) and are expected to stay under the boundary.
 *
 * The verdict is a site's curvature c = (t(20,000) / t(5,000)) / 4: cost that grows linearly with the input reads
 * c ≈ 1, and cost that squares reads c ≈ 4. The middle arm cancels out of that product, which is why it is the
 * statistic of record: these arms run in single-digit milliseconds, and a per-doubling ratio taken across the 5k arm
 * once read 3.60 on a linear scan when that one sample landed high while the neighbouring pair read 1.39
 * (`an23-g1-middle-arm-noise.log`). The per-doubling ratios are still printed with every row.
 *
 * The growth arm is local diagnostics; the deterministic pins below carry the CI verdict, the same split as
 * `scanCostBound.test.ts` (AN-22 amendment 2): `.github/workflows/ci.yml` runs `npm test` on a shared runner, where a
 * wall-clock ratio can take a verdict from preemption (mechanism roadmap row F-CI-TIME-ASSERT-1).
 */

const QUADRATIC_BOUNDARY = 3
const ATTEMPTS = 5
const GROWTH_ARM_ENFORCED = process.env.CI !== 'true'

/**
 * The subject of the self-census below: a `file.ts` followed by a colon and digits is a line number, and a line number
 * is worth nothing after an unrelated insert. Sites in this file are named `file.ts#needle` instead.
 */
const POSITIONAL_LABEL = /\.ts:\d+/g

/** `MAX_ERROR_TEXT_LENGTH` is 20,000 and the gate's ladder pairs 10,000 with it; 5,000 is the third rung. */
const LENGTHS = [5_000, 10_000, 20_000] as const

/** Machine-relative, the same calibration `redos.test.ts` and `scanCostBound.test.ts` use, measured once per process. */
const RATIO_FLOOR_MS = timingFloorMs()

interface SiteFamily {
  readonly site: string
  readonly family: string
  readonly ruleId: string
  readonly build: (length: number) => string
}

const repeatTo = (unit: string) => (length: number): string => {
  const text = unit.repeat(Math.ceil(length / unit.length)).slice(0, length)
  if (text.length !== length) throw new Error(`builder made ${text.length} chars, wanted ${length}`)
  return text
}

const prefixed = (prefix: string, fill: (count: number) => string) => (length: number): string => {
  const text = prefix + fill(length - prefix.length)
  if (text.length !== length) throw new Error(`builder made ${text.length} chars, wanted ${length}`)
  return text
}

const repeatedAfter = (prefix: string, unit: string) => prefixed(prefix, repeatTo(unit))

const PYTHON_SITES: readonly SiteFamily[] = [
  {
    site: 'python.ts#object-of-type-bounded',
    family: 'single prefix + run',
    ruleId: 'python.type-error',
    build: prefixed('TypeError: object of type ', (count) => 'x'.repeat(count)),
  },
  {
    site: 'python.ts#object-of-type-bounded',
    family: 'repeated trigger',
    ruleId: 'python.type-error',
    build: repeatedAfter('TypeError: ', 'object of type '),
  },
  {
    site: 'python.ts#index-out-of-bounds-bounded',
    family: 'single prefix + run',
    ruleId: 'python.index-error',
    build: prefixed('IndexError: index ', (count) => 'y'.repeat(count)),
  },
  {
    site: 'python.ts#index-out-of-bounds-bounded',
    family: 'repeated trigger',
    ruleId: 'python.index-error',
    build: repeatedAfter('IndexError: ', 'index '),
  },
  {
    site: 'python.ts#missing-after-argument-list',
    family: 'single prefix + run',
    ruleId: 'python.syntax-error',
    build: prefixed('SyntaxError: missing ', (count) => 'z'.repeat(count)),
  },
  {
    site: 'python.ts#missing-after-argument-list',
    family: 'repeated trigger',
    ruleId: 'python.syntax-error',
    build: repeatedAfter('SyntaxError: ', 'missing '),
  },
  {
    site: 'python.ts#expected-colon-bounded',
    family: 'single prefix + spaces',
    ruleId: 'python.syntax-error',
    build: prefixed('SyntaxError: expected', (count) => ' '.repeat(count)),
  },
  {
    site: 'python.ts#expected-colon-bounded',
    family: 'repeated trigger',
    ruleId: 'python.syntax-error',
    build: repeatedAfter('SyntaxError: ', 'expected '),
  },
]

interface LadderReading {
  readonly times: readonly number[]
  readonly ratios: readonly number[]
}

/** All three rungs alternate inside one attempt loop, so a starved stretch lands on every arm rather than one. */
function ladderFor(family: SiteFamily): LadderReading {
  const texts = LENGTHS.map((length) => family.build(length))
  const best = LENGTHS.map(() => Number.POSITIVE_INFINITY)
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    for (let index = 0; index < LENGTHS.length; index += 1) {
      const started = performance.now()
      diagnose({ language: 'auto', errorText: texts[index] })
      const elapsed = performance.now() - started
      if (elapsed < best[index]) best[index] = elapsed
    }
  }
  return {
    times: best,
    ratios: [best[1] / best[0], best[2] / best[1]],
  }
}

/** The captured detail, read off the shipped rule — the ladder asserts the full-line input actually reached it. */
function detailLengthOf(ruleId: string, text: string): number {
  const rule = pythonRules.find((candidate) => candidate.id === ruleId)
  if (rule === undefined) {
    throw new Error(`rules/python.ts no longer exports ${ruleId} — the ladder would time a site no rule reads`)
  }
  return rule.match(text)?.captures.detail?.length ?? -1
}

function ruleOrThrow(ruleId: string) {
  const rule = pythonRules.find((candidate) => candidate.id === ruleId)
  if (rule === undefined) throw new Error(`rules/python.ts no longer exports ${ruleId}`)
  return rule
}

describe('the python rules charge no site a quadratic multiple for a doubled line', () => {
  it('stays under the growth boundary on every site and payload family (local diagnostic; the pins below carry CI)', () => {
    const rows = PYTHON_SITES.map((family) => {
      const reading = ladderFor(family)
      return { family, reading, detailLength: detailLengthOf(family.ruleId, family.build(LENGTHS[2])) }
    })
    console.log('python scan cost: diagnose() boundary, min-of-5 at 5,000 / 10,000 / 20,000 characters')
    for (const { family, reading, detailLength } of rows) {
      const [t5, t10, t20] = reading.times
      const [r10, r20] = reading.ratios
      console.log(
        `python scan cost: ${family.site} ${family.family} — t(5k)=${t5.toFixed(1)} ms, t(10k)=${t10.toFixed(1)} ms, ` +
          `t(20k)=${t20.toFixed(1)} ms, r(10k/5k)=${r10.toFixed(2)}, r(20k/10k)=${r20.toFixed(2)}, ` +
          `detail.length=${detailLength}`,
      )
    }
    const shortDetails = rows.filter((row) => row.detailLength < 19_000).map(
      (row) => `${row.family.site} ${row.family.family} captured ${row.detailLength}`,
    )
    expect(
      shortDetails,
      'a detail shorter than 19,000 chars on a 20,000-char line means the engine windowed or split the input ' +
        'before the rules saw it — the ladder would then be timing a payload no rule receives',
    ).toEqual([])

    if (!GROWTH_ARM_ENFORCED) {
      console.log('python scan cost: growth not asserted under CI — the deterministic pins below carry the verdict there')
      return
    }

    const offenders: string[] = []
    let asserted = 0
    for (const { family, reading, detailLength } of rows) {
      const [t5, t10, t20] = reading.times
      if (t5 < RATIO_FLOOR_MS) continue
      asserted += 1
      const curvature = t20 / t5 / 4
      if (curvature <= QUADRATIC_BOUNDARY) continue
      offenders.push(
        `${family.site} ${family.family} curvature ${curvature.toFixed(2)} ` +
          `(t(5k)=${t5.toFixed(1)} ms, t(10k)=${t10.toFixed(1)} ms, t(20k)=${t20.toFixed(1)} ms, ` +
          `r(10k/5k)=${reading.ratios[0].toFixed(2)}, r(20k/10k)=${reading.ratios[1].toFixed(2)}, ` +
          `detail.length=${detailLength})`,
      )
    }
    console.log(
      `python scan cost: ${asserted} of ${rows.length} sites ratio-asserted against the ${RATIO_FLOOR_MS.toFixed(3)} ms ` +
        `floor, curvature boundary ${QUADRATIC_BOUNDARY}x (linear ≈1, quadratic ≈4)`,
    )
    expect(
      offenders,
      `${offenders.length} of ${asserted} sites grew faster than linear over 5,000 → 20,000 characters — a ` +
        'curvature (t(20k)/t(5k))/4 past the boundary means an unbounded `.+` walked to the end from every start ' +
        'offset again',
    ).toEqual([])
  })

  it('still classifies the real messages, including middles at the bound and a long path outside it', () => {
    const typeRule = ruleOrThrow('python.type-error')
    const indexRule = ruleOrThrow('python.index-error')
    const repeatedRun = 'object of type '.repeat(600)
    const longPath = 'a.'.repeat(200) + 'mod.py'
    expect(longPath.length).toBeGreaterThan(300)
    // Exactly at the bound, and one character past it: the atom is 1..300, so 300 must match and 301 must not.
    const cases: ReadonlyArray<{ readonly name: string; readonly rule: typeof typeRule; readonly text: string; readonly expected: string }> = [
      { name: 'plain type error', rule: typeRule, text: 'TypeError: object of type int has no len()', expected: 'specific' },
      {
        name: 'type trigger at the end of a 9,000-char repeated run',
        rule: typeRule,
        text: `TypeError: ${repeatedRun}int has no len()`,
        expected: 'specific',
      },
      {
        name: 'type name exactly 300 characters',
        rule: typeRule,
        text: `TypeError: object of type ${'m'.repeat(300)} has no len()`,
        expected: 'specific',
      },
      {
        name: 'type trigger intact beside a 406-character dotted path',
        rule: typeRule,
        text: `TypeError: object of type int has no len() while handling ${longPath}`,
        expected: 'specific',
      },
      {
        name: 'plain index error',
        rule: indexRule,
        text: 'IndexError: index 5 is out of bounds for axis 0 with size 3',
        expected: 'specific',
      },
      {
        name: 'index middle exactly 300 characters',
        rule: indexRule,
        text: `IndexError: index ${'k'.repeat(300)} is out of bounds`,
        expected: 'specific',
      },
      {
        name: 'index trigger beside a 406-character dotted path',
        rule: indexRule,
        text: `IndexError: ${longPath} raised during parse: index 5 is out of bounds for axis 0 with size 3`,
        expected: 'specific',
      },
    ]
    const missed = cases
      .filter((entry) => entry.rule.match(entry.text)?.specificity !== entry.expected)
      .map((entry) => entry.name)
    expect(
      missed,
      'the bounded atoms stopped classifying a message at or under the 300-character bound, or a real trigger ' +
        'sharing a line with a long path — the bound is meant to cap per-start work, not narrow recognition this far',
    ).toEqual([])
  })

  it('holds the chosen cost boundary on the bounded atoms: past 300 characters the atom does not span', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/diagnostics/rules/python.ts'), 'utf8')
    expect(source, 'python.ts#object-of-type-bounded must carry the bounded form of the type-error atom').toContain(
      'object of type .{1,300} has no len',
    )
    expect(source, 'python.ts#index-out-of-bounds-bounded must carry the bounded form of the index atom').toContain(
      'index .{1,300} is out of bounds',
    )
    // The boundary is observable at the product level too: a 400-character type name is past the shipped bound and
    // reads generic. This is the cost boundary the slice chooses, not a regression to be discovered later — it is the
    // same 300 that caps the quoted path in the FILE_NOT_FOUND and PERMISSION_ERROR atoms, whose shape is
    // `([^'"]{1,300})` in both, and whose javascript twin is `javascript.ts#object-of-type-bounded-twin`.
    const pastBound = ruleOrThrow('python.type-error').match(`TypeError: object of type ${'m'.repeat(400)} has no len()`)
    expect(pastBound?.specificity, 'a 400-character middle unexpectedly spanned the {1,300} atom').toBe('generic')
    expect(pastBound?.signature).toBe('TypeError: <unclassified type problem>')
  })

  it('names every site by atom, never by line number, in its own source', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/diagnostics/pythonScanCost.test.ts'), 'utf8')
    expect(
      source.match(POSITIONAL_LABEL) ?? [],
      'a site in this file is labelled by its line number in the rules file, and that number moves whenever anything ' +
        'unrelated is inserted above it — the census is the reason every site here carries a `#needle` locator instead',
    ).toEqual([])
  })
})