// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { timingFloorMs, timingFloorReport } from '../test/timingFloor'

/**
 * One pattern in `src/diagnostics/engine.ts` was measured quadratic: `[^\s()]+` before a required `\.` re-walks a
 * long run of non-space characters from every start position, so a pasted log froze the tab for ~15 s at 60 KB and
 * ~3.5 s at the engine's own 20,000-character input ceiling. It is now bounded to `{1,300}`, which costs nothing:
 * a match may start later inside the run, so paths far longer than 300 characters still match, and `LANGUAGE_SIGNALS`
 * patterns are read at exactly one site — `engine.ts:978`, `signal.pattern.test(text)` — a boolean whose captured
 * text is never surfaced.
 *
 * The risk is not that one pattern, it is the next one. So this gate does not name the offender: it lifts every
 * regex literal out of the diagnostics domain, times each against adversarial input, and separately pins the
 * behaviour the fix must not lose. A pattern that goes quadratic here is refused by its own growth — one shape
 * measured at `L` and again at `2L`, interleaved so a starved stretch lands on both arms — rather than by a
 * wall-clock budget, which measures machine state as easily as it measures a pattern. The absolute timings are still
 * printed beside the verdict, and the timing runs in node because jsdom would put the measurement inside the thing
 * it is measuring.
 *
 * The domain is the four files whose patterns only ever see text that already passed the `MAX_ERROR_TEXT_LENGTH`
 * refusal, and whose rule tables match one trimmed line of it: `engine.ts` plus `rules/neutral.ts`,
 * `rules/javascript.ts` and `rules/python.ts` (AN-23: a python-tagged rule runs against every paste because the
 * language table is a tag filter, and the same `object of type .+` shape measured r 3.77 / 3.89 per doubling at the
 * `diagnose()` boundary, `an23-g1-pre-fix.log`). The analyzer domain is deliberately NOT-COVERED — `src/features/analyzer/rules/secrets.ts`
 * (15 literals) and `src/features/analyzer/engines/astQueries.ts` (40 `pattern:` values that are strings compiled at
 * their own call site, of which this lift sees 2) take input bounded by archive byte limits rather than by the
 * error-text ceiling, so these log-shaped payloads would measure shapes the shipped code can never receive. Covering
 * them means payloads measured from the analyzer's own input path, not longer versions of these.
 *
 * AMENDED 2026-11-27 (F-24-1): the analyzer domain is now covered — structurally. Two analyzer rules were measured
 * quadratic on the analyzer's own input path (AN-24: `secrets.ts` JWT_TOKEN 2 805.7 ms and `generic.ts`
 * GO_EMPTY_ERROR_CHECK 3 594.6 ms at 48,000 chars, against a 1 500 ms per-file budget that is only checked between
 * rules), so both files are registered in `SHAPE_TARGETS` below and judged by the same shape rule, never by a payload.
 * Timing coverage for the analyzer path still requires payloads measured from that path and is NOT provided here;
 * what is provided is that an unbounded re-walk in either registered file turns this gate red.
 * F-241-2 then tightened GO_EMPTY_ERROR_CHECK's two `{0,2048}` windows to `{0,96}` and its `\s{1,64}` separator to `\s{1,8}`:
 * the ceiling cost is linear in file length with a per-character cost set by the window and multiplied by the separator's
 * backtracking, and 96/8 were the widest measured bounds whose adversarial ceiling arms stay inside the 1,500 ms analysis
 * budget at 2,097,152 B. The S2 pins below hold both values so a re-widened bound reds this file.
 */

/** The one file whose bounded pattern the two javascript stack-frame pins are about. */
const ENGINE_SOURCE_PATH = 'src/diagnostics/engine.ts'

/**
 * The domain this gate times, in the order it is reported. `literals` is the per-file count the lift measured on the
 * tree this gate was written against, so the floor is the measurement itself rather than a fraction of it: a literal
 * appearing or disappearing turns the gate red instead of eating into slack, and a legitimate refactor has to change
 * the number in the commit that changes it. A different key gives different totals — `grep -c "pattern: /"` reports
 * 19 / 23 / 11 for the same files, because the lift also picks up patterns that are not in `pattern:` position.
 */
const GATE_TARGETS: ReadonlyArray<{ readonly path: string; readonly literals: number }> = [
  { path: ENGINE_SOURCE_PATH, literals: 40 },
  { path: 'src/diagnostics/rules/neutral.ts', literals: 24 },
  { path: 'src/diagnostics/rules/javascript.ts', literals: 83 },
  { path: 'src/diagnostics/rules/python.ts', literals: 36 },
]

/**
 * The analyzer domain, registered STRUCTURALLY only (2026-11-27, F-24-1 — see the amendment above). These files are
 * read by the shipped `REGEX_LITERAL` lift exactly like `GATE_TARGETS`, and counted for the same reason: a literal
 * appearing or disappearing changes the total and reds the gate. They are never fed a payload and never timed.
 *
 * OWNER GATE G5 (2026-12-01): the population below is DERIVED from the directory, but the counts stay pinned by hand.
 * The old list named two files because those two were the ones measured quadratic (AN-24), which left the list itself
 * unguarded: a third rules file could carry an unbounded run and never be read by this gate, because nothing checked
 * which files were missing. Deriving the *population* closes that. Deriving the *counts* too would retire the guard —
 * `lifted === lift()` can never fail — so every entry here is the number the lift printed when the pin was cut, and S1
 * reds on any change. Fill a new entry with the count the gate prints, never with a number typed by hand.
 *
 * Widening the judged set found one offender on the first run: `json.ts:36` held `/\s+at position \d+.*$/i`, an
 * unbounded digit run in front of an overlapping `.*$`, which the shipped `structuralFindings` predicate refuses. It
 * is now `\d{1,12}` — above any byte offset a parser can report, and `.` already matched digits, so the stripped span
 * is identical. That is the derivation doing its job, not a pre-existing failure being excused.
 */
const ANALYZER_RULE_DIR = 'src/features/analyzer/rules'

/** Every non-test module in the analyzer rules directory, in directory-sorted order. */
const ANALYZER_RULE_POPULATION: readonly string[] = readdirSync(resolve(process.cwd(), ANALYZER_RULE_DIR))
  .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
  .sort()
  .map((name) => `${ANALYZER_RULE_DIR}/${name}`)

const SHAPE_COUNT_PINS: Readonly<Record<string, number>> = {
  'src/features/analyzer/rules/context.ts': 21,
  'src/features/analyzer/rules/generic.ts': 19,
  // 0 is measured, not typed: both modules are hand-written character walks with no regex literal in them, so the
  // pin's job here is to red the moment a literal appears, not to describe a pattern that does not exist.
  'src/features/analyzer/rules/javascriptTs.ts': 0,
  'src/features/analyzer/rules/json.ts': 6,
  'src/features/analyzer/rules/notes.ts': 0,
  'src/features/analyzer/rules/pythonRules.ts': 0,
  'src/features/analyzer/rules/registry.ts': 0,
  'src/features/analyzer/rules/secrets.ts': 18,
  'src/features/analyzer/rules/sensitiveFiles.ts': 8,
  'src/features/analyzer/rules/sqlYaml.ts': 2,
  'src/features/analyzer/rules/trojanSource.ts': 6,
  'src/features/analyzer/rules/types.ts': 0,
}

const SHAPE_TARGETS: ReadonlyArray<{ readonly path: string; readonly literals: number | undefined }> =
  ANALYZER_RULE_POPULATION.map((path) => ({ path, literals: SHAPE_COUNT_PINS[path] }))

/**
 * The two ways the pinned table and the tree can disagree, as a pure function so the control arm in S0 can prove this
 * comparison is capable of going red without editing the repository.
 */
function populationDiff(
  derived: readonly string[],
  pinned: readonly string[],
): { readonly unregistered: string[]; readonly stale: string[] } {
  return {
    unregistered: derived.filter((path) => !pinned.includes(path)),
    stale: pinned.filter((path) => !derived.includes(path)),
  }
}

/** `engine.ts:16` sets this and `:307` refuses anything longer, so it is the real input ceiling. */
const MAX_ERROR_TEXT_LENGTH = 20_000

/**
 * Worst min-of-3 time any lifted pattern takes on an adversarial payload. Printed, never asserted: across the
 * observations this line stays comparable with, the same code has measured 117 ms and 504 ms, so a verdict keyed to
 * it decides on machine state. The growth ratio below is what decides.
 */
const BUDGET_MS = 500

/**
 * The matched pair the growth gate measures: `L` and `2L`, where `2L` is the shipped input ceiling. A longer arm
 * would time a payload the engine refuses to receive, so this is the only legal pair.
 */
const LENGTH_HALF = MAX_ERROR_TEXT_LENGTH / 2

/**
 * The clone control is quadratic by construction, so it separates from the cap even at a quarter of the offender's legal
 * pair. The full 20,000-character `2L` arm ran 131 s on a 2-vCPU box — past vitest's 60 s per-test ceiling, which is a
 * wall-clock CI verdict no `process.env` flag removes — so the control is timed at 2,500 / 5,000 characters, where it
 * still measured ratio ~4.0 (well over `RATIO_MAX`) and finishes in ~10 s. Shorter payload, same discrimination: the
 * §C remedy for a timed test inside a factor of two of the timeout.
 */
const CLONE_LENGTH_HALF = 2_500
const CLONE_LENGTH_LONG = 5_000

/** Samples per arm, the min rather than the mean: a starved sample inflates the one arm it landed on and fakes growth. */
const RATIO_ATTEMPTS = 5

/**
 * Below this on the `L` arm a pattern is timed at clock noise rather than at signal, so its ratio is not enforced.
 * Machine-relative (`src/test/timingFloor.ts`, measured once in this process): the former absolute `1 ms` is what
 * CI #78's valid 0.513 ms arm tripped over even though its ratio was 2.12. The floor is the smallest reference
 * duration at which two identical interleaved arms agree within 10%, raised if needed by the clock's own resolution,
 * so a quiet machine may admit shorter arms while a coarse clock refuses them — and a failed calibration throws
 * rather than silently timing nothing.
 */
let calibration:
  | { readonly ms: number; readonly report: ReturnType<typeof timingFloorReport>; readonly text: string }
  | undefined

/**
 * Calibrated lazily and once. The calibration measures this machine's clock and throwing on a failed calibration is
 * correct where a ratio is going to be enforced on it — but under `CI=true` no ratio is enforced, so this must not run
 * at module load: a starved CI thread refusing to certify a clock it never reads would red the file for a measurement
 * it did not take. Every timed assertion below calls `calibrate()` itself; the deterministic ones never do.
 */
function calibrate(): { readonly ms: number; readonly report: ReturnType<typeof timingFloorReport>; readonly text: string } {
  if (calibration === undefined) {
    const ms = timingFloorMs()
    calibration = { ms, report: timingFloorReport(), text: `${ms.toFixed(3)} ms` }
  }
  return calibration
}

/**
 * The ratio arms are wall-clock measurements (min-of-N per arm, interleaved). On a shared CI runner a preempted sample
 * can take a ratio's verdict as easily as it can take a pattern's — measured, not hypothetical: ten loaded passes on a
 * 2-vCPU box put one shipped literal at ratio 3.35 against the 3.0 cap while every pass's median stayed at 1.99–2.00, which
 * is per-arm noise rather than a pattern that grew. So the ratio caps are enforced only where they are timed, the same
 * split `pythonScanCost.test.ts`, `scanCostBound.test.ts` and `suppression/manifest.test.ts` all make. Under `CI=true`
 * the shape gate below (Slice 21A) carries the verdict: it judges pattern form, never elapsed time, and goes red on an
 * unbounded clone deterministically.
 */
const TIMING_ENFORCED = process.env.CI !== 'true'

/**
 * Quadratic backtracking quadruples when the input doubles; a bounded window only doubles. 3 is the agreed boundary
 * between the two, and the unbounded clone below is what proves the boundary still discriminates.
 */
const RATIO_MAX = 3

interface LiftedLiteral {
  readonly token: string
  readonly source: string
  readonly flags: string
}

/** A lifted token that remembers which production file it came from, so a slow pattern is reported with its home. */
interface SourcedLiteral extends LiftedLiteral {
  readonly file: string
}

/**
 * A regex literal in value position: after an operator or delimiter, after a keyword that can take one, or at the
 * start of a line (array elements are written one per line here). The body allows escapes and character classes, and
 * excludes newlines, so `//` and `/** … *\/` cannot be read as patterns — a comment is the one thing that looks
 * exactly like a delimited literal and is not one.
 */
const REGEX_LITERAL =
  /(?:[=:,([{!&|;?+-]\s*|\b(?:return|typeof|case|in|of|new|await|yield|do|else)\b\s*|^[ \t]*)(\/(?!\/|\*)(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/[dgimsuvy]*)/gm

function liftRegexLiterals(source: string): LiftedLiteral[] {
  const found: LiftedLiteral[] = []
  for (const match of source.matchAll(REGEX_LITERAL)) {
    const token = String(match[1])
    // Flags cannot contain '/', so the last one is the closing delimiter.
    const closing = token.lastIndexOf('/')
    found.push({ token, source: token.slice(1, closing), flags: token.slice(closing + 1) })
  }
  return found
}

const LIFTS = GATE_TARGETS.map((target) => ({
  path: target.path,
  expected: target.literals,
  lifted: liftRegexLiterals(readFileSync(resolve(process.cwd(), target.path), 'utf8')).map(
    (literal): SourcedLiteral => ({ ...literal, file: target.path }),
  ),
}))

const LITERALS: readonly SourcedLiteral[] = LIFTS.flatMap((lift) => lift.lifted)

/** The analyzer files, lifted and counted the same way. Never timed, never given a payload. */
const SHAPE_LIFTS = SHAPE_TARGETS.map((target) => ({
  path: target.path,
  expected: target.literals,
  lifted: liftRegexLiterals(readFileSync(resolve(process.cwd(), target.path), 'utf8')).map(
    (literal): SourcedLiteral => ({ ...literal, file: target.path }),
  ),
}))

const SHAPE_LITERALS: readonly SourcedLiteral[] = SHAPE_LIFTS.flatMap((lift) => lift.lifted)

/**
 * Sought by path, not by index: reordering `GATE_TARGETS` must not be able to re-point the two stack-frame pins.
 */
const ENGINE_LITERALS = LIFTS.find((lift) => lift.path === ENGINE_SOURCE_PATH)?.lifted ?? []

/**
 * The two shape markers the javascript stack-frame pattern is keyed on, held as one list so the finder and the
 * domain-wide collision check cannot drift apart, and so neither of them is a line number.
 */
const JAVASCRIPT_FRAME_MARKERS: readonly string[] = ['js|mjs|cjs|jsx|ts|tsx', ':\\d+:\\d+']

function isJavaScriptFrameShaped(literal: LiftedLiteral): boolean {
  return JAVASCRIPT_FRAME_MARKERS.every((marker) => literal.source.includes(marker))
}

/**
 * The shapes that make an unbounded run expensive: a long run with no match available, a long path-shaped run with a
 * dot but no colon pair, a long digit/colon run, and a multi-dot identifier run — the shape a `[\w.-]+` tagger
 * re-walks from every start offset (`an21-evidence.md`), which this payload set did not contain, so the growth gate
 * was green over three measured quadratic literals. Written as the audit measured them; their lengths are 20,000
 * characters — `MAX_ERROR_TEXT_LENGTH`, the longest text any rule scan receives, so none of them probes a path the
 * shipped code can never reach. The dotted segment-length variant (`ab.ab.…`) was measured too and hits the same
 * class, but it is left out: two added shapes took this file from 26.6 s to 58.1 s, and the one shape below is what
 * the pre-fix control refuses.
 *
 * The fifth shape is AN-23's: `object of type index ` repeated. This set contained neither trigger, so a file added
 * to `GATE_TARGETS` could be timed against every shape here and never exercise its quadratic path — with this
 * shape the unbounded python atoms re-walk the line from every trigger offset (r 3.77 / 3.89 and 3.96 / 3.93 per
 * doubling at the `diagnose()` boundary, `an23-g1-pre-fix.log`), and the coverage proof is this shape going red on
 * them.
 */
const repeatedTriggerRun = (length: number): string => {
  const unit = 'object of type index '
  const text = unit.repeat(Math.ceil(length / unit.length)).slice(0, length)
  if (text.length !== length) throw new Error(`repeated-trigger run made ${text.length} chars, wanted ${length}`)
  return text
}

const PAYLOADS: ReadonlyArray<{ readonly name: string; readonly text: string }> = [
  { name: 'unbroken letter run', text: '"' + 'A'.repeat(19998) + ' ' },
  { name: 'path-shaped run with one dot', text: 'at ' + 'p'.repeat(19994) + '.js' },
  { name: 'digit and colon run', text: 'x:'.repeat(5000) + ' ' + '9'.repeat(9998) + ':' },
  { name: 'multi-dot identifier run', text: 'a.'.repeat(10000) },
  { name: 'repeated type-error and index triggers', text: repeatedTriggerRun(MAX_ERROR_TEXT_LENGTH) },
]

for (const payload of PAYLOADS) {
  if (payload.text.length > MAX_ERROR_TEXT_LENGTH) {
    throw new Error(`payload ${payload.name} is ${payload.text.length} chars — past MAX_ERROR_TEXT_LENGTH`)
  }
}

/**
 * The same shapes as builders that take a length, so the growth ladder can measure a shape at `L` and at `2L`
 * without a second copy of the construction. `PAYLOADS` above stays the `2L` instance the ms diagnostic reports on,
 * and the two are pinned equal in the test rather than assumed equal here: a builder that drifted from the shipped
 * payload would be timing a shape this gate has no history of.
 */
const SHAPES: ReadonlyArray<{ readonly name: string; readonly build: (length: number) => string }> = [
  { name: 'unbroken letter run', build: (length) => '"' + 'A'.repeat(length - 2) + ' ' },
  { name: 'path-shaped run with one dot', build: (length) => 'at ' + 'p'.repeat(length - 6) + '.js' },
  { name: 'digit and colon run', build: (length) => 'x:'.repeat(length / 4) + ' ' + '9'.repeat(length / 2 - 2) + ':' },
  { name: 'multi-dot identifier run', build: (length) => 'a.'.repeat(Math.floor(length / 2)) + (length % 2 === 1 ? 'a' : '') },
  { name: 'repeated type-error and index triggers', build: repeatedTriggerRun },
]

// The ceiling holds for everything the ladder builds at either arm, not only for the four hand-written payloads.
for (const shape of SHAPES) {
  for (const length of [LENGTH_HALF, MAX_ERROR_TEXT_LENGTH]) {
    const built = shape.build(length)
    if (built.length > MAX_ERROR_TEXT_LENGTH) {
      throw new Error(`ladder payload ${shape.name} at ${length} is ${built.length} chars — past MAX_ERROR_TEXT_LENGTH`)
    }
  }
}

/**
 * Same payloads, same best-of-3 per payload, same worst across payloads as the version that handed back a bare
 * number — no measurement moved. It now also names which payload was worst, because an offender has to be reported
 * with the input that triggered it and a second timing loop would be a fork of this one. Every call starts by clearing
 * `lastIndex`, because a pattern carrying `g` resumes `test` where its previous match ended: an arm timed from there
 * scanned the tail of somebody else's input, and its ms would be a function of what the last call matched.
 */
function worstPayloadRun(regexp: RegExp): { readonly ms: number; readonly payload: string } {
  let worst = 0
  let offender = 'none'
  for (const payload of PAYLOADS) {
    let best = Number.POSITIVE_INFINITY
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const started = performance.now()
      regexp.lastIndex = 0
      regexp.test(payload.text)
      const elapsed = performance.now() - started
      if (elapsed < best) best = elapsed
    }
    if (best > worst) {
      worst = best
      offender = payload.name
    }
  }
  return { ms: worst, payload: offender }
}

interface ShapeGrowth {
  readonly shape: string
  readonly shortMs: number
  readonly longMs: number
  readonly ratio: number
  /** False when the `L` arm sits under the calibrated timing floor — the ratio is then a clock artefact, not a measurement. */
  readonly eligible: boolean
}

/**
 * One interleaved ladder for one pattern: `L` and `2L` alternate inside the same attempt loop, so a scheduler hiccup
 * lands on both arms of the same shape and the ratio survives it. Timed arm-then-arm, a starved stretch inflates
 * whichever arm happened to run inside it, which is the failure mode this gate was rewritten to remove. The min of
 * each arm feeds the ratio, and the worst ratio across the shapes is what a pattern is judged on. `lastIndex` is
 * cleared in front of every timed call so both arms of a shape start at the same offset: with `g` on a pattern the
 * `2L` arm would otherwise run from wherever the `L` arm's match stopped, and the ratio would then be measuring a
 * difference in start position instead of a difference in length.
 */
function growthLadder(
  regexp: RegExp,
  floorMs: number,
  shortLength: number = LENGTH_HALF,
  longLength: number = MAX_ERROR_TEXT_LENGTH,
): ShapeGrowth[] {
  return SHAPES.map((shape) => {
    const shortText = shape.build(shortLength)
    const longText = shape.build(longLength)
    let shortMs = Number.POSITIVE_INFINITY
    let longMs = Number.POSITIVE_INFINITY
    for (let attempt = 0; attempt < RATIO_ATTEMPTS; attempt += 1) {
      const shortStarted = performance.now()
      regexp.lastIndex = 0
      regexp.test(shortText)
      const shortElapsed = performance.now() - shortStarted
      const longStarted = performance.now()
      regexp.lastIndex = 0
      regexp.test(longText)
      const longElapsed = performance.now() - longStarted
      if (shortElapsed < shortMs) shortMs = shortElapsed
      if (longElapsed < longMs) longMs = longElapsed
    }
    return {
      shape: shape.name,
      shortMs,
      longMs,
      ratio: longMs / shortMs,
      eligible: shortMs >= floorMs,
    }
  })
}

/** The steepest growth among the arms the clock can resolve, or nothing when no arm of this pattern clears the floor. */
function worstEligibleGrowth(ladder: ShapeGrowth[]): ShapeGrowth | undefined {
  return ladder
    .filter((growth) => growth.eligible)
    .sort((a, b) => b.ratio - a.ratio)[0]
}

/** The two lines of §1.1 that are written by hand, plus the three generated path lengths. */
function longPathFrame(pathChars: number): string {
  return `    at x (${'p'.repeat(pathChars)}.ts:12:3)`
}

const REAL_SHAPED_FRAMES: ReadonlyArray<{ readonly name: string; readonly text: string }> = [
  { name: 'frame with a dotted repo path', text: '  at foo (src/features/analyzer/engines/syntax.ts:131:7)' },
  { name: 'frame with a Windows path', text: '    at Object.<anonymous> (C:\\Users\\great\\app.js:1:1)' },
  { name: 'bare hashed bundle file', text: 'File index.d13fb498.js:3105:38' },
  { name: '260-character path', text: longPathFrame(260) },
  { name: '600-character path', text: longPathFrame(600) },
  { name: '3000-character path', text: longPathFrame(3000) },
]

/** The bounded offender, found by its shape rather than its line number, and lifted from the file like the rest. */
const JAVASCRIPT_FRAME = ENGINE_LITERALS.find(isJavaScriptFrameShaped)

/**
 * The same predicate run over the whole domain. One member is the healthy state; more than one means the shape no
 * longer identifies a single pattern, and the last test turns that into a gate instead of an assumption.
 */
const FRAME_SHAPED_IN_DOMAIN = LITERALS.filter(isJavaScriptFrameShaped)

function compiles(literal: LiftedLiteral): boolean {
  try {
    return Boolean(new RegExp(literal.source, literal.flags))
  } catch {
    return false
  }
}

function compile(literal: LiftedLiteral): RegExp {
  return new RegExp(literal.source, literal.flags)
}

describe('the diagnostics engine keeps its regexes inside a time budget', () => {
  it('lifts every regex literal in the diagnostics domain and compiles each one', () => {
    const drift = LIFTS.filter((lift) => lift.lifted.length !== lift.expected).map(
      (lift) => `${lift.path} lifted ${lift.lifted.length}, pinned ${lift.expected}`,
    )
    expect(
      drift,
      'a per-file lift count moved: either the extractor broke or a literal appeared or disappeared without this ' +
        'gate being updated in the same commit. The floor is the measurement, so there is no slack to absorb it.',
    ).toEqual([])
    const uncompilable = LITERALS.filter((literal) => !compiles(literal)).map(
      (literal) => `${literal.file} ${literal.token}`,
    )
    expect(uncompilable, 'a lifted token is not a real regex literal — the instrument is wrong').toEqual([])
  })

  it('times every lifted pattern against the adversarial payloads', () => {
    expect(PAYLOADS).toHaveLength(5)
    // Deterministic builder-drift pin, no timing: a ladder shape must rebuild the exact payload it was derived from, or
    // the growth verdict below would measure a text this file has no history of. Kept ahead of the CI return so this pin
    // still carries under `CI=true`.
    expect(
      SHAPES.map((shape, index) => shape.build(MAX_ERROR_TEXT_LENGTH) === PAYLOADS[index]?.text),
      'a ladder shape builder no longer rebuilds the payload it was derived from',
    ).toEqual(new Array(PAYLOADS.length).fill(true))

    // Everything after this line is a wall-clock measurement and decides nothing under CI (see TIMING_ENFORCED). This is
    // also the file's most expensive arm — ~32 s here, inside a factor of two of the 60 s per-test ceiling — so it runs
    // only where it asserts: §4's second remedy for a timed test that close to the timeout.
    if (!TIMING_ENFORCED) {
      console.log('redos growth gate: ratio not asserted under CI — the 21A structural gate carries the verdict')
      return
    }

    const floor = calibrate()
    const timings = LITERALS.map((literal) => {
      const run = worstPayloadRun(compile(literal))
      return { file: literal.file, token: literal.token, ms: run.ms, payload: run.payload }
    })
    const ranked = [...timings].sort((a, b) => b.ms - a.ms)
    const slowest = ranked[0] ?? { file: 'none', token: 'none', ms: 0, payload: 'none' }
    const census = LIFTS.map((lift) => `${lift.path} (${lift.lifted.length})`).join(', ')
    console.log(
      `redos gate: lifted ${timings.length} literals from ${census}, ` +
        `slowest ${slowest.file} ${slowest.token} at ${slowest.ms.toFixed(1)} ms (budget ${BUDGET_MS} ms)`,
    )
    const globalLiterals = LITERALS.filter((literal) => literal.flags.includes('g'))
    const flaggedTokens = globalLiterals.map((literal) => `${literal.file} ${literal.token}`).join(', ') || 'none'
    console.log(
      `redos gate: ${globalLiterals.length} of ${LITERALS.length} lifted literals carry the g flag, so those scans ` +
        `resume from lastIndex unless the helpers clear it — ${flaggedTokens}`,
    )
    console.log(
      `redos gate: five slowest — ${ranked
        .slice(0, 5)
        .map((timing) => `${timing.file} ${timing.token} ${timing.ms.toFixed(1)} ms on ${timing.payload}`)
        .join(' | ')}`,
    )
    const ladders = LITERALS.map((literal) => ({
      file: literal.file,
      token: literal.token,
      growth: growthLadder(compile(literal), floor.ms),
    }))
    const offenders: string[] = []
    let asserted = 0
    for (const entry of ladders) {
      const worst = worstEligibleGrowth(entry.growth)
      if (worst === undefined) continue
      asserted += 1
      if (worst.ratio <= RATIO_MAX) continue
      offenders.push(
        `${entry.file} ${entry.token} ratio ${worst.ratio.toFixed(2)} on ${worst.shape} ` +
          `(t(${LENGTH_HALF})=${worst.shortMs.toFixed(1)} ms, t(${MAX_ERROR_TEXT_LENGTH})=${worst.longMs.toFixed(1)} ms)`,
      )
    }
    console.log(
      `redos gate: calibrated timing floor ${floor.text} from clock resolution ${floor.report.quantumMs.toFixed(4)} ms ` +
        `and ${(floor.report.wander * 100).toFixed(1)}% identical-arm wander at ${floor.report.stableCandidateMs} ms`,
    )
    console.log(
      `redos gate: growth ladder ${RATIO_ATTEMPTS} interleaved attempts per arm at ${LENGTH_HALF} and ` +
        `${MAX_ERROR_TEXT_LENGTH} characters — ${asserted} of ${ladders.length} lifted patterns ratio-asserted, ` +
        `${ladders.length - asserted} under ${floor.text} on the L arm and so not timed at signal`,
    )
    const frame = ladders.find((entry) => entry.token === JAVASCRIPT_FRAME?.token)
    const frameLongestShortMs = Math.max(...(frame?.growth.map((growth) => growth.shortMs) ?? [0]))
    // Anti-vacuity: the count above only means something if the pattern this gate exists for is inside it. If that
    // literal fell below the floor the growth verdict would assert nothing and still read green, so it is a red.
    expect(
      worstEligibleGrowth(frame?.growth ?? []),
      `the stack-frame literal ${String(JAVASCRIPT_FRAME?.token)} is not in the ratio-asserted set — its largest L ` +
        `arm measured ${frameLongestShortMs.toFixed(2)} ms against the calibrated ${floor.text} floor, so ` +
        `the growth verdict would be deciding on nothing the gate was written for`,
    ).toBeDefined()
    expect(
      offenders,
      `${offenders.length} of ${asserted} ratio-asserted patterns grew more than ${RATIO_MAX}x when the input ` +
        `doubled from ${LENGTH_HALF} to ${MAX_ERROR_TEXT_LENGTH} characters`,
    ).toEqual([])
  })

  it('rejects an unbounded clone of the pattern it was written for', () => {
    const shippedSource = String(JAVASCRIPT_FRAME?.source)
    // Two guards before and after the replace, so the control cannot decay into a no-op if the shipped token ever
    // loses its bound: a replace that matched nothing would time a copy of the bounded pattern, and the assertion at
    // the bottom of this test would then be read as proof the gate discriminates when it proves nothing.
    expect(
      (shippedSource.match(/\{1,300\}/g) ?? []).length,
      'the clone is built by replacing the bound, so the shipped source has to carry exactly one {1,300} to replace',
    ).toBe(1)
    const cloneSource = shippedSource.replace('{1,300}', '+')
    expect(cloneSource, 'the replace left the shipped source untouched, so the clone is not a clone').not.toBe(shippedSource)
    expect(cloneSource).toContain('+')
    expect(cloneSource).not.toContain('{1,300}')

    // The ratio below is a wall-clock measurement, so like the offender cap it is enforced only where it is timed. Under
    // `CI=true` the 21A structural gate refuses this same unbounded shape deterministically, and that is what carries
    // discrimination there — a clone ratio asserted on a loaded runner is another wall-clock CI verdict.
    if (!TIMING_ENFORCED) {
      console.log('redos clone control: ratio not asserted under CI — the 21A gate refuses this shape deterministically')
      return
    }

    const floor = calibrate()
    const ladder = growthLadder(
      new RegExp(cloneSource, String(JAVASCRIPT_FRAME?.flags)),
      floor.ms,
      CLONE_LENGTH_HALF,
      CLONE_LENGTH_LONG,
    )
    console.log(
      `redos gate: unbounded clone ${cloneSource} — ${ladder
        .map(
          (growth) =>
            `${growth.shape}: t(${CLONE_LENGTH_HALF})=${growth.shortMs.toFixed(1)} ms t(${CLONE_LENGTH_LONG})=${growth.longMs.toFixed(1)} ms ratio=${growth.ratio.toFixed(2)}`,
        )
        .join(' | ')}`,
    )
    const steepest = worstEligibleGrowth(ladder)
    const longestShortMs = Math.max(...ladder.map((growth) => growth.shortMs))
    expect(
      steepest,
      `the unbounded clone never measured the calibrated ${floor.text} on an L arm (largest ` +
        `${longestShortMs.toFixed(2)} ms) — a control too fast to time is how a linear pattern hides inside a ` +
        'gate that believes it is quadratic',
    ).toBeDefined()
    const cloneRatio = String(steepest?.ratio)
    expect(
      steepest?.ratio,
      `the unbounded clone grew ${cloneRatio}x on doubled input, at or under the ${RATIO_MAX} the gate refuses — a ` +
        'control the gate accepts means the gate is no longer a redos detector',
    ).toBeGreaterThan(RATIO_MAX)
  })

  it('keeps the javascript stack-frame pattern matching every real shape it matched before', () => {
    expect(JAVASCRIPT_FRAME, `${ENGINE_SOURCE_PATH} no longer carries the javascript stack-frame pattern`).toBeDefined()
    const pattern = new RegExp(String(JAVASCRIPT_FRAME?.source), String(JAVASCRIPT_FRAME?.flags))
    // Insurance rather than a fix: this literal's flags carry no `g` today, so `test` cannot resume anywhere, and an
    // assertion about a state the tree cannot reach would be the vacuous-guard class. The reset costs nothing and is
    // the reason a `g` appearing on the shipped token could not silently make the second frame start inside the first.
    const missed = REAL_SHAPED_FRAMES.filter((frame) => !((pattern.lastIndex = 0), pattern.test(frame.text))).map((frame) => frame.name)
    expect(missed, 'the bounded pattern stopped matching these real frames').toEqual([])
    // Six, the number the brief pins: three written frames and the 260-, 600- and 3000-character paths.
    expect(REAL_SHAPED_FRAMES).toHaveLength(6)
  })

  it('bounds the offender it was written for, in the file as shipped', () => {
    expect(
      FRAME_SHAPED_IN_DOMAIN.length,
      `${FRAME_SHAPED_IN_DOMAIN.length} tokens across the domain carry the stack-frame shape — the finder is scoped ` +
        `to ${ENGINE_SOURCE_PATH} so it cannot re-point, and a second match has to be resolved, not ignored`,
    ).toBe(1)
    expect(
      FRAME_SHAPED_IN_DOMAIN[0]?.file,
      'the one frame-shaped token in the domain has to be the pattern the scoped finder resolved',
    ).toBe(ENGINE_SOURCE_PATH)
    expect(JAVASCRIPT_FRAME?.source, 'the javascript stack-frame pattern must carry a bounded run').toContain('{1,300}')
    expect(JAVASCRIPT_FRAME?.source).toMatch(/^\[\^\\s\(\)\]\{1,300\}/)
  })

  it('starts every scan the timing helpers run at index zero', () => {
    // Derived at run time, never typed: this row has a subject only while some lifted literal actually carries `g`, and
    // an empty set is made a red for the same reason the ratio row refuses to pass when its own pattern has left the
    // asserted set — a guard that cannot be reached is not a guard.
    const globalLiterals = LITERALS.filter((literal) => literal.flags.includes('g'))
    const carrier = globalLiterals[0]
    expect(
      carrier,
      'no lifted literal carries the g flag, so no scan can inherit a start position and the reset this row guards has ' +
        'become unobservable — the literal went away or the lifter broke',
    ).toBeDefined()

    // A probe built from the lifted literal itself, not from a typed pattern, recording the offset each scan starts
    // from. The push happens inside the override: what the previous scan left behind is not the offset the next one
    // actually used, and reading it from outside would report drift in the arm that has none.
    const instrument = () => {
      const regexp = compile(carrier)
      const starts: number[] = []
      const scan = RegExp.prototype.test
      regexp.test = (text: string) => {
        starts.push(regexp.lastIndex)
        return scan.call(regexp, text)
      }
      return { regexp, starts }
    }
    const drifted = (starts: readonly number[]) => starts.filter((start) => start !== 0)

    // Drift control first, because the two rows under it are only worth anything if this instrument can fire at all:
    // the same payloads through a loop that never resets have to show a non-zero start.
    const drift = instrument()
    for (const payload of PAYLOADS) drift.regexp.test(payload.text)
    expect(drift.starts, 'the naive loop never called the probe').toHaveLength(PAYLOADS.length)
    expect(
      drifted(drift.starts),
      `the no-reset loop recorded starts of ${drift.starts.join(', ')} — the instrument cannot see lastIndex residue, ` +
        'so the helpers below would pass on a blind recorder rather than on a reset that works',
    ).not.toHaveLength(0)

    const payloadRun = instrument()
    worstPayloadRun(payloadRun.regexp)
    expect(payloadRun.starts.length, 'worstPayloadRun scanned fewer times than it has payloads').toBeGreaterThanOrEqual(
      PAYLOADS.length,
    )
    expect(
      drifted(payloadRun.starts),
      `worstPayloadRun started ${drifted(payloadRun.starts).length} of ${payloadRun.starts.length} scans at ` +
        `${drifted(payloadRun.starts).join(', ')} instead of 0 — an arm timed from a previous match scanned the tail of ` +
        'another payload, so the ms it prints is not the cost of the payload it names',
    ).toEqual([])

    const ladderRun = instrument()
    // Floor 0: this row reads start offsets, never eligibility, so it must not calibrate a clock — that would make a
    // deterministic assertion fail on a failed calibration it never uses.
    growthLadder(ladderRun.regexp, 0)
    expect(ladderRun.starts.length, 'growthLadder does not time both arms of every shape once per attempt').toBe(
      SHAPES.length * RATIO_ATTEMPTS * 2,
    )
    expect(
      drifted(ladderRun.starts),
      `growthLadder started ${drifted(ladderRun.starts).length} of ${ladderRun.starts.length} arms at ` +
        `${drifted(ladderRun.starts).join(', ')} — the arms of a shape then differ in where they began, which is the ` +
        'one thing a growth ratio may not vary by, since the ratio is taken to be length alone',
    ).toEqual([])
  })
})

// ====================================================================================================================
// SLICE 21A — shape-only structural gate. Appended after the existing `describe(...)` closes at the end of the file.
// Judges pattern SHAPE, never elapsed time: deterministic, so it carries the CI verdict after 21B takes the wall clock
// out of the ratio arms. Lifts nothing new — it walks the same `LITERALS` the timing gate already lifted.
//
// The rule (two exemptions stated in code, not assumed):
//   an unbounded quantifier (`+`, `*`, `{n,}`) over a character class (bracket class, escape class like `\S`, or `.`)
//   whose character set can also match the first character of the required consuming element that follows it.
//   Exempt: (1) a `^`-anchored pattern has one start position, so per-start re-walking is linear;
//           (2) a run with no required consuming successor (end of pattern, `$`, `|`, a lookaround, an optional token)
//   has nothing to backtrack against.
// ====================================================================================================================

type CharSet = (ch: string) => boolean

interface StructuralFinding {
  readonly run: string
  readonly successor: string
}

const STRUCTURAL_ANY: CharSet = () => true
const STRUCTURAL_CLASSES: Readonly<Record<string, CharSet>> = {
  d: (c) => c >= '0' && c <= '9',
  D: (c) => !(c >= '0' && c <= '9'),
  w: (c) => /[A-Za-z0-9_]/.test(c),
  W: (c) => !/[A-Za-z0-9_]/.test(c),
  s: (c) => /[ \t\n\r\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/.test(c),
  S: (c) => !/[ \t\n\r\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/.test(c),
}
const STRUCTURAL_SINGLE_ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', f: '\f', v: '\v', 0: '\0' }
const STRUCTURAL_ALPHABET: readonly string[] = (() => {
  const chars: string[] = []
  for (let code = 0x20; code <= 0x7e; code += 1) chars.push(String.fromCharCode(code))
  return chars.concat(['\t', '\n', '\r', '\f', '\v', '\u2028', '\u2029', '\u00a0', '\u3000'])
})()

interface EscapeReading {
  readonly set: CharSet
  readonly end: number
  readonly isClass: boolean
}

function readStructuralEscape(source: string, i: number): EscapeReading {
  const n = source[i + 1]
  if (n === undefined) return { set: STRUCTURAL_ANY, end: i + 1, isClass: false }
  const cluster = STRUCTURAL_CLASSES[n]
  if (cluster !== undefined) return { set: cluster, end: i + 2, isClass: true }
  const single = STRUCTURAL_SINGLE_ESCAPES[n]
  if (single !== undefined) return { set: (c) => c === single, end: i + 2, isClass: false }
  if (n === 'x') {
    const hex = source.slice(i + 2, i + 4)
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      const ch = String.fromCharCode(parseInt(hex, 16))
      return { set: (c) => c === ch, end: i + 4, isClass: false }
    }
  }
  if (n === 'u') {
    const hex = source.slice(i + 2, i + 6)
    if (/^[0-9A-Fa-f]{4}$/.test(hex)) {
      const ch = String.fromCharCode(parseInt(hex, 16))
      return { set: (c) => c === ch, end: i + 6, isClass: false }
    }
  }
  // `\p{…}` / `\P{…}` need the Unicode property tables; treated as any-char (isClass so a following quantifier counts).
  if (n === 'p' || n === 'P') return { set: STRUCTURAL_ANY, end: i + 2, isClass: true }
  return { set: (c) => c === n, end: i + 2, isClass: false }
}

interface ClassReading {
  readonly set: CharSet
  readonly end: number
}

function parseStructuralClass(source: string, startAt: number): ClassReading {
  let i = startAt + 1
  let negate = false
  if (source[i] === '^') {
    negate = true
    i += 1
  }
  const parts: CharSet[] = []
  const readItem = (): { set: CharSet; end: number; literal: string | null } => {
    if (source[i] === '\\') {
      const esc = readStructuralEscape(source, i)
      return { set: esc.set, end: esc.end, literal: null }
    }
    const ch = source[i]
    return { set: (c) => c === ch, end: i + 1, literal: ch }
  }
  while (i < source.length && source[i] !== ']') {
    const item = readItem()
    i = item.end
    if (item.literal !== null && source[i] === '-' && source[i + 1] !== undefined && source[i + 1] !== ']') {
      i += 1
      const hi = readItem()
      i = hi.end
      if (item.literal && hi.literal) {
        const lo = item.literal
        const up = hi.literal
        parts.push((c) => c >= lo && c <= up)
        continue
      }
      parts.push(item.set)
      parts.push(hi.set)
      continue
    }
    parts.push(item.set)
  }
  const body = (c: string): boolean => parts.some((part) => part(c))
  return { set: negate ? (c) => !body(c) : body, end: i + 1 }
}

interface QuantifierReading {
  readonly unbounded: boolean
  readonly end: number
}

function readStructuralQuantifier(source: string, i: number): QuantifierReading | null {
  if (source[i] === '+' || source[i] === '*') {
    let end = i + 1
    if (source[end] === '?') end += 1
    return { unbounded: true, end }
  }
  if (source[i] === '{') {
    const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(i))
    if (m === null) return null
    const lazy = source[i + m[0].length] === '?' ? 1 : 0
    const unbounded = m[2] !== undefined && m[3] === ''
    return { unbounded, end: i + m[0].length + lazy }
  }
  return null
}

function skipStructuralGroupPrefix(source: string, i: number): readonly [number, boolean] {
  let j = i + 1
  if (source[j] === '?') {
    if (source[j + 1] === ':' || source[j + 1] === '=' || source[j + 1] === '!') return [j + 2, true]
    if (source[j + 1] === '<' && (source[j + 2] === '=' || source[j + 2] === '!')) return [j + 3, true]
    if (source[j + 1] === '<') {
      const close = source.indexOf('>', j + 2)
      return [close === -1 ? j + 2 : close + 1, true]
    }
    return [j + 1, true]
  }
  return [j, false]
}

const structuralDot = (flags: string): CharSet =>
  flags.includes('s') ? STRUCTURAL_ANY : (c) => c !== '\n' && c !== '\r' && c !== '\u2028' && c !== '\u2029'

function firstCharSetAfter(source: string, i: number, flags: string, depth = 0): CharSet | undefined {
  if (depth > 6) return undefined
  let j = i
  while (j < source.length && source[j] === ')') j += 1
  if (j >= source.length) return undefined
  const ch = source[j]
  if (ch === '^' || ch === '$' || ch === '|') return undefined
  let set: CharSet
  let end: number
  if (ch === '\\') {
    if (source[j + 1] === 'b' || source[j + 1] === 'B') return undefined // zero-width: not a consuming successor
    const esc = readStructuralEscape(source, j)
    set = esc.set
    end = esc.end
  } else if (ch === '[') {
    const cls = parseStructuralClass(source, j)
    set = cls.set
    end = cls.end
  } else if (ch === '.') {
    set = structuralDot(flags)
    end = j + 1
  } else if (ch === '(') {
    const [inner, lookaround] = skipStructuralGroupPrefix(source, j)
    if (lookaround) return undefined // lookarounds consume nothing
    const innerSet = firstCharSetAfter(source, inner, flags, depth + 1)
    if (innerSet === undefined) return undefined
    set = innerSet
    end = inner
  } else if (ch === ')') {
    return undefined
  } else {
    set = (c) => c === ch
    end = j + 1
  }
  if (source[end] === '?') return undefined // an optional successor is not required
  return set
}

function structuralIntersects(a: CharSet, b: CharSet): boolean {
  return STRUCTURAL_ALPHABET.some((c) => a(c) && b(c))
}

function isAnchorExempt(source: string): boolean {
  return /^\^/.test(source)
}

/** The rule with both exemptions. Shape only, never timed. Returns the overlap findings for one literal. */
function structuralFindings(source: string, flags: string): StructuralFinding[] {
  if (isAnchorExempt(source)) return []
  const findings: StructuralFinding[] = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\\') {
      const esc = readStructuralEscape(source, i)
      if (esc.isClass) {
        const q = readStructuralQuantifier(source, esc.end)
        if (q !== null && q.unbounded) {
          const succ = firstCharSetAfter(source, q.end, flags)
          if (succ !== undefined && structuralIntersects(esc.set, succ)) {
            findings.push({ run: source.slice(i, q.end), successor: source.slice(q.end, Math.min(q.end + 12, source.length)) })
          }
        }
      }
      i = esc.end
      continue
    }
    if (ch === '[') {
      const cls = parseStructuralClass(source, i)
      const q = readStructuralQuantifier(source, cls.end)
      if (q !== null && q.unbounded) {
        const succ = firstCharSetAfter(source, q.end, flags)
        if (succ !== undefined && structuralIntersects(cls.set, succ)) {
          findings.push({ run: source.slice(i, q.end), successor: source.slice(q.end, Math.min(q.end + 12, source.length)) })
        }
      }
      i = cls.end
      continue
    }
    if (ch === '.') {
      const q = readStructuralQuantifier(source, i + 1)
      if (q !== null && q.unbounded) {
        const succ = firstCharSetAfter(source, q.end, flags)
        if (succ !== undefined && structuralIntersects(structuralDot(flags), succ)) {
          findings.push({ run: source.slice(i, q.end), successor: source.slice(q.end, Math.min(q.end + 12, source.length)) })
        }
      }
      i += 1
      continue
    }
    i += 1
  }
  return findings
}

describe('the diagnostics ReDoS gate also judges pattern shape, never elapsed time', () => {
  it('A1 refuses the mutation: an unbounded clone of a shipped bounded literal is structurally refused', () => {
    const donors = LITERALS.filter(
      (literal) => literal.source.includes('object of type .{1,300} has no len') || literal.source.includes('index .{1,300} is out of bounds'),
    )
    expect(donors.length, 'no bounded {1,300} donor literal to mutate — the shipped bounded atoms moved').toBeGreaterThan(0)
    const notRefused = donors
      .map((donor) => ({ donor, clone: donor.source.replace('{1,300}', '+') }))
      .filter(({ donor, clone }) => clone === donor.source || structuralFindings(clone, donor.flags).length === 0)
      .map(({ donor }) => donor.token)
    expect(
      notRefused,
      'a mutation of a shipped bounded atom to an unbounded run was NOT refused — the clone is a genuine unbounded ' +
        'quantifier over a class that matches its successor, so the predicate is not looking',
    ).toEqual([])
  })

  it('A2 accepts the shipped tree: no lifted literal is structurally refused (both exemptions applied)', () => {
    const refused = LITERALS.map((literal) => ({ literal, findings: structuralFindings(literal.source, literal.flags) })).filter(
      (entry) => entry.findings.length > 0,
    )
    console.log(
      `structural gate: ${LITERALS.length} lifted literals, ${refused.length} structurally refused ` +
        `(an unbounded class overlapping its required successor; ^-anchored and no-required-successor runs exempt)`,
    )
    for (const { literal, findings } of refused) {
      for (const finding of findings) {
        console.log(`structural gate: REFUSED ${literal.file} ${literal.token} — run ${JSON.stringify(finding.run)} before ${JSON.stringify(finding.successor)}`)
      }
    }
    expect(
      refused.map((entry) => `${entry.literal.file} ${entry.literal.token}`),
      'a shipped literal carries an unbounded class that can also match the first character of what follows it — the ' +
        'per-start backtracking shape this gate exists to refuse; bound it to {1,N} or anchor it',
    ).toEqual([])
  })

  it('A3 anti-vacuity: a mutation whose successor the class cannot match is ACCEPTED (the check is not refusal-all)', () => {
    // `[^y]` excludes `y`, so `[^y]+y` cannot backtrack into its own successor — the shape is linear and must pass.
    const accepted = structuralFindings('[^y]+y', '')
    // The twin: `[^y]` DOES match `z`, so `[^y]+z` is a genuine overlap and must be refused — proof the arm can go red.
    const refusedTwin = structuralFindings('[^y]+z', '')
    console.log(
      `structural gate: anti-vacuity — [^y]+y findings=${accepted.length} (expect 0), [^y]+z findings=${refusedTwin.length} (expect >=1)`,
    )
    expect(accepted, '[^y]+y was refused — the class cannot match y, so this arm is refusing on shape noise, not overlap').toEqual([])
    expect(refusedTwin.length, '[^y]+z was accepted — the twin cannot go red, so A2 could be green for the wrong reason').toBeGreaterThan(0)
  })

  it('A4 the known-hard case: javascript.ts NPM_SCRIPT_LINE is bounded and structurally accepted (v1 §3 row 1)', () => {
    // v1 §3 row 1 was recorded BEFORE writing: the shipped `\S+@` is refused (an unbounded \S run before `@`, which \S
    // matches) and a bounded `\S{1,300}@` rewrite keeps every existing fixture green (build/dev still captured), so it
    // was bounded rather than exempted. This arm pins that decision against the tree.
    const npm = LITERALS.find((literal) => literal.source.includes('Failed at the'))
    expect(npm, 'javascript.ts no longer carries the "Failed at the" NPM script literal').toBeDefined()
    expect(
      npm?.source ?? '',
      'NPM_SCRIPT_LINE lost its bounded first \\S run — the version that shipped (\\S+@) is a per-start re-walk on a log ' +
        'line that repeats the trigger',
    ).toContain('\\S{1,300}@')
    expect(
      structuralFindings(npm?.source ?? '', npm?.flags ?? ''),
      'the shipped NPM_SCRIPT_LINE is still structurally refused — the A4 bound is not doing its job',
    ).toEqual([])
  })
})

/**
 * The generic shape rule cannot see the JWT re-walk: each `[A-Za-z0-9_-]{8,}` run is required to be followed by `\.`,
 * which that class cannot match, and the third run ends at a zero-width `\b` (so `firstCharSetAfter` returns
 * undefined). The shape is quadratic in practice all the same — a `-eyJ` at every word boundary re-walks the whole
 * remainder for a `.` that never arrives, measured at 2 805.7 ms on 48,000 chars in AN-24 — so this literal's guard is
 * its explicit bound rather than the predicate. "Bounded" = all three quantifiers carry an upper limit.
 */
function isBoundedJwtSource(source: string): boolean {
  const sealedRuns = source.match(/\[A-Za-z0-9_-\]\{\d+,\d+\}/g) ?? []
  const openRuns = source.match(/\[A-Za-z0-9_-\]\{\d+,\}/g) ?? []
  return openRuns.length === 0 && sealedRuns.length === 3
}

/** The exact pre-change sources (git object 8d1efc3), written down so these arms do not depend on history. */
const PRE_CHANGE_JWT_SOURCE = '\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\b'
const PRE_CHANGE_GO_SOURCE = '\\bif\\s+[^{\\n]*\\berr\\b[^{\\n]*!=\\s*nil\\s*\\{\\s*\\}'

const JWT_SHAPE_LITERAL = SHAPE_LITERALS.find((literal) => literal.source.includes('eyJ'))
const GO_SHAPE_LITERAL = SHAPE_LITERALS.find((literal) => literal.source.includes('[^{\\n]'))

describe('the analyzer domain is registered structurally — source-text shape, never timing', () => {
  it('S0 population: the pinned table covers exactly the modules in the analyzer rules directory', () => {
    const diff = populationDiff(ANALYZER_RULE_POPULATION, Object.keys(SHAPE_COUNT_PINS))
    expect(
      diff.unregistered,
      'an analyzer rules module carries no pin: this gate never reads it, so an unbounded run added there stays ' +
        'invisible. Add it with the literal count the S1 message prints (G5: the population is derived, the counts are not).',
    ).toEqual([])
    expect(
      diff.stale,
      'a pinned analyzer rules path is no longer in the directory: the gate is counting a file that does not exist.',
    ).toEqual([])
    expect(ANALYZER_RULE_POPULATION.length, 'positive control: the derived population must not be empty').toBeGreaterThan(0)
  })

  it('S0 control arm: the population comparison really does report both kinds of disagreement', () => {
    expect(
      populationDiff(['a.ts', 'b.ts'], ['a.ts']),
      'a module missing from the pins was not reported — the coverage check asserts nothing',
    ).toEqual({ unregistered: ['b.ts'], stale: [] })
    expect(
      populationDiff(['a.ts'], ['a.ts', 'gone.ts']),
      'a pin naming a file that is no longer in the directory was not reported',
    ).toEqual({ unregistered: [], stale: ['gone.ts'] })
  })

  it('S1 counts: the shipped lift reads the pinned literal total from each registered file', () => {
    const drift = SHAPE_LIFTS.filter(
      (lift) => lift.expected !== undefined && lift.lifted.length !== lift.expected,
    ).map((lift) => `${lift.path} lifted ${lift.lifted.length}, pinned ${lift.expected}`)
    expect(
      drift,
      'an analyzer per-file lift count moved: a literal appeared or disappeared without this gate being updated in the ' +
        'same commit — the pin is the measurement itself, so there is no slack to absorb it',
    ).toEqual([])
  })

  it('S2 accepts the shipped tree (post-change text in both files) and pins the exact bounds', () => {
    console.log(
      `analyzer shape gate: ${SHAPE_LITERALS.length} lifted literals; jwt bounded=${isBoundedJwtSource(JWT_SHAPE_LITERAL?.source ?? '')}; ` +
        `go findings=${structuralFindings(GO_SHAPE_LITERAL?.source ?? '', GO_SHAPE_LITERAL?.flags ?? '').length}`,
    )
    expect(JWT_SHAPE_LITERAL, 'secrets.ts no longer carries the `eyJ` JWT literal').toBeDefined()
    expect(GO_SHAPE_LITERAL, 'generic.ts no longer carries the `[^{\\n]` Go empty-error literal').toBeDefined()
    expect(
      isBoundedJwtSource(JWT_SHAPE_LITERAL?.source ?? ''),
      'the JWT segment bound is gone — every `-eyJ` start re-walks the rest of the file for a `.` that never comes',
    ).toBe(true)
    expect(JWT_SHAPE_LITERAL?.source ?? '', 'the shipped JWT segment bound moved').toContain('{8,8192}')
    expect(GO_SHAPE_LITERAL?.source ?? '', 'the shipped `\\s` separator bound moved').toContain('\\s{1,8}')
    const goWindows = [...(GO_SHAPE_LITERAL?.source ?? '').matchAll(/\{0,(\d+)\}/g)].map((match) => Number(match[1]))
    expect(
      goWindows,
      'the Go window bound moved — a re-widened window is a per-start re-walk of the rest of the file, so ' +
        're-justify the number instead of widening it silently (F-241-2 measured 96 at the 2 MiB ceiling)',
    ).toEqual([96, 96])
    const uncompilable = SHAPE_LITERALS.filter((literal) => !compiles(literal)).map((literal) => `${literal.file} ${literal.token}`)
    expect(uncompilable, 'a lifted analyzer token is not a real regex literal — the instrument is wrong').toEqual([])
    const refused = SHAPE_LITERALS.map((literal) => ({ literal, findings: structuralFindings(literal.source, literal.flags) })).filter(
      (entry) => entry.findings.length > 0,
    )
    expect(
      refused.map((entry) => `${entry.literal.file} ${entry.literal.token}`),
      'a registered analyzer literal carries an unbounded class overlapping its required successor — bound it to {1,N} ' +
        'or (where the predicate cannot see it, as with JWT_TOKEN) give it an explicit segment bound',
    ).toEqual([])
  })

  it('S3 refuses the pre-change text of both files (the same detectors S2 accepts must be able to go red)', () => {
    expect(
      isBoundedJwtSource(PRE_CHANGE_JWT_SOURCE),
      'the JWT bound detector accepts the unbounded pre-change text — the bound pin cannot discriminate',
    ).toBe(false)
    expect(
      structuralFindings(PRE_CHANGE_GO_SOURCE, 'g').length,
      'the shape rule accepts the pre-change Go literal — the shipped-accept arm could be green for the wrong reason',
    ).toBeGreaterThan(0)
  })

  it('S4 anti-vacuity: a different legal JWT bound is accepted, and the near-miss `\\s+` is refused', () => {
    // Not pinned to one number: any upper bound on the three runs is legitimate, so a 4096 rewrite must pass.
    expect(
      isBoundedJwtSource(PRE_CHANGE_JWT_SOURCE.replaceAll('{8,}', '{8,4096}')),
      'a legal alternative JWT bound was refused — the guard is pinned to 8192, not to "bounded"',
    ).toBe(true)
    // And the Go detector must go red on the one run a partial fix could leave unbounded.
    const nearMiss = (GO_SHAPE_LITERAL?.source ?? '').replace('\\s{1,8}', '\\s+')
    expect(nearMiss, 'the near-miss fixture did not change the shipped source').not.toBe(GO_SHAPE_LITERAL?.source ?? '')
    expect(
      structuralFindings(nearMiss, GO_SHAPE_LITERAL?.flags ?? '').length,
      'the one run left unbounded (`\\s+`) was accepted — the Go detector cannot go red on a near-miss',
    ).toBeGreaterThan(0)
  })
})

/**
 * F-241-1 — the trailing-punctuation stripper (`generic.ts:471`, `match[0].replace(/[.,;:!?]{1,16}$/, '')`).
 *
 * The structural predicate above cannot guard this literal: `[.,;:!?]+$` is a run with no required successor
 * (`firstCharSetAfter` returns nothing for `$`), so `structuralFindings` reads 0 findings for the unbounded
 * pre-change text exactly as it does for the shipped bound. The predicate is blind here by construction, so for
 * this literal only a source-text pin can go red on a regression — the situation `isBoundedJwtSource` exists for.
 *
 * The cost the bound removed was measured on the analyzer's own input path (implementation evidence
 * `f2411-evidence.md`): 470 -> 1,921 -> 7,590 ms over 12k -> 24k -> 48k characters (slope 2.03 / 1.98 per
 * doubling), and still running at 180 s on a 2,097,152-character failing run when the child was killed.
 */
function isBoundedTrailingPunctuationStripper(source: string): boolean {
  const sealed = source.match(/\[[.,;:!?]+\]\{\d+,\d+\}\$/g) ?? []
  const unbounded = source.match(/\[[.,;:!?]+\](?:\{\d+,\}|[*+])|\.(?:[*+])\$/g) ?? []
  return unbounded.length === 0 && sealed.length === 1
}

const PUNCT_STRIPPER = SHAPE_LITERALS.find(
  (literal) => literal.file === 'src/features/analyzer/rules/generic.ts' && literal.source.includes('[.,;:!?]'),
)

/**
 * F-241-3 — the analyzer domain's own long-input arm.
 *
 * `MAX_ERROR_TEXT_LENGTH` above is the diagnostics domain's ceiling: `engine.ts:16` sets it and refuses longer
 * pastes, so every payload above probes input a rule scan really receives. Analyzer rules are bounded by the
 * archive instead: `maxSingleFileUncompressedBytes` (`archive/limits.ts:50`) is 2,097,152 bytes and `makeRuleFile`
 * (`rules/context.ts:49-57`) copies `entry.text` with no per-line truncation — 104x the paste ceiling. Nothing
 * here reuses `PAYLOADS`, `SHAPES` or `MAX_ERROR_TEXT_LENGTH`: the guards and the four floors the arms above pin
 * must not move with this addition.
 */
const ANALYZER_INPUT_CEILING = 2_097_152
const ANALYZER_INPUT_MID = ANALYZER_INPUT_CEILING / 2

/**
 * Stated safety factor over the audited `< 50 ms` rows (`f241-exempt-full.log`), never a bare equality: the same
 * literals moved 2-4x between runs on the 2-vCPU box they were measured on, so an exact ceiling would be a
 * promise another machine can break.
 */
const ANALYZER_SAFETY_FACTOR = 6

/**
 * F-241-1's adversarial shape: a run of the stripped class ending on a NON-class character, so every start
 * position inside the run walks the rest of it and fails. The matching shape (`a!` + `.`x n) is linear by
 * construction and cannot test the bound — the audit measured it at 11 ms at the ceiling while this shape was
 * killed at 180 s on the pre-change literal.
 */
function failingPunctuationRun(length: number): string {
  return '.'.repeat(length - 1) + 'x'
}

/** As shipped at `generic.ts:471`; the value the deterministic pins below hold. */
const TRAILING_PUNCTUATION_BOUND = 16

/**
 * Min-of-N per arm, both arms interleaved inside the same attempt loop so a scheduler hiccup lands on both —
 * the same arrangement `growthLadder` uses, applied to the one pair this domain can afford to time.
 */
function interleavedReplaceGrowth(
  regexp: RegExp,
  shortText: string,
  longText: string,
  reps = 3,
): { readonly shortMs: number; readonly longMs: number } {
  let shortMs = Number.POSITIVE_INFINITY
  let longMs = Number.POSITIVE_INFINITY
  for (let attempt = 0; attempt < reps; attempt += 1) {
    regexp.lastIndex = 0
    let started = performance.now()
    shortText.replace(regexp, '')
    let elapsed = performance.now() - started
    if (elapsed < shortMs) shortMs = elapsed
    regexp.lastIndex = 0
    started = performance.now()
    longText.replace(regexp, '')
    elapsed = performance.now() - started
    if (elapsed < longMs) longMs = elapsed
  }
  return { shortMs, longMs }
}

function bestOf(run: () => void, reps = 3): number {
  let best = Number.POSITIVE_INFINITY
  for (let attempt = 0; attempt < reps; attempt += 1) {
    const started = performance.now()
    run()
    const elapsed = performance.now() - started
    if (elapsed < best) best = elapsed
  }
  return best
}

describe('the trailing-punctuation stripper is bounded — the structural predicate cannot see it', () => {
  const PRE_CHANGE_PUNCT_STRIPPER = '[.,;:!?]+$'

  it('P1 accepts the shipped tree and records why this pin exists', () => {
    expect(PUNCT_STRIPPER, 'generic.ts no longer carries the trailing-punctuation stripper literal').toBeDefined()
    expect(PUNCT_STRIPPER?.source ?? '', 'the shipped bound moved — re-justify it, do not widen it silently').toContain(
      `{1,${TRAILING_PUNCTUATION_BOUND}}`,
    )
    expect(
      isBoundedTrailingPunctuationStripper(PUNCT_STRIPPER?.source ?? ''),
      'the shipped stripper is not read as bounded — a per-start re-walk is back',
    ).toBe(true)
    // WHY this pin exists, recorded so nobody deletes it as "redundant with the structural gate": the predicate
    // reads 0 findings for the unbounded pre-change text as well, because neither run has a required successor.
    expect(structuralFindings(PUNCT_STRIPPER?.source ?? '', PUNCT_STRIPPER?.flags ?? '')).toEqual([])
    expect(structuralFindings(PRE_CHANGE_PUNCT_STRIPPER, '')).toEqual([])
  })

  it('P2 refuses the pre-change text', () => {
    expect(
      isBoundedTrailingPunctuationStripper(PRE_CHANGE_PUNCT_STRIPPER),
      'the pin accepts the unbounded pre-change text — it cannot discriminate',
    ).toBe(false)
  })

  it('P3 anti-vacuity: a different legal bound is accepted, and the near-miss is refused', () => {
    expect(
      isBoundedTrailingPunctuationStripper('[.,;:!?]{1,8}$'),
      'a legal alternative bound was refused — the pin is keyed to the shipped number instead of to boundedness',
    ).toBe(true)
    expect(
      isBoundedTrailingPunctuationStripper('[.,;:!?]{1,}$'),
      'the open-ended {1,} near-miss was accepted — the pin cannot go red on an unbounded tail',
    ).toBe(false)
  })

  it('P4 the registered counts did not move', () => {
    expect(
      SHAPE_LIFTS.map((lift) => `${lift.path} ${lift.lifted.length}`),
      'a registered analyzer lift count moved: a literal appeared or disappeared without this gate being updated',
    ).toEqual([
      'src/features/analyzer/rules/context.ts 21',
      'src/features/analyzer/rules/generic.ts 19',
      'src/features/analyzer/rules/javascriptTs.ts 0',
      'src/features/analyzer/rules/json.ts 6',
      'src/features/analyzer/rules/notes.ts 0',
      'src/features/analyzer/rules/pythonRules.ts 0',
      'src/features/analyzer/rules/registry.ts 0',
      'src/features/analyzer/rules/secrets.ts 18',
      'src/features/analyzer/rules/sensitiveFiles.ts 8',
      'src/features/analyzer/rules/sqlYaml.ts 2',
      'src/features/analyzer/rules/trojanSource.ts 6',
      'src/features/analyzer/rules/types.ts 0',
    ])
    expect(
      GATE_TARGETS.filter((target) => target.path.startsWith('src/features/analyzer/')).map((target) => target.path),
      'an analyzer file joined the timed domain — its payloads would time a path the analyzer rules never receive',
    ).toEqual([])
  })
})

describe('the analyzer domain at its real input ceiling (F-241-3)', () => {
  it(
    'the bounded stripper strips exactly the bound and finishes the 2 MiB failing run',
    { timeout: 120_000 },
    () => {
      expect(PUNCT_STRIPPER, 'generic.ts no longer carries the trailing-punctuation stripper').toBeDefined()
      const stripper = compile(PUNCT_STRIPPER!)
      const failing = failingPunctuationRun(ANALYZER_INPUT_CEILING)

      // Deterministic, so these carry under `CI=true`: a failing run has no match and comes back untouched, and a
      // matching 30-character tail loses exactly the bound — never more.
      expect(failing.replace(stripper, '')).toBe(failing)
      expect(('a' + '.'.repeat(30)).replace(stripper, '')).toBe('a' + '.'.repeat(30 - TRAILING_PUNCTUATION_BOUND))

      const midText = failingPunctuationRun(ANALYZER_INPUT_MID)
      const growth = interleavedReplaceGrowth(stripper, midText, failing)
      const floor = calibrate()
      console.log(
        `analyzer ceiling: stripper ${PUNCT_STRIPPER!.token} ${growth.shortMs.toFixed(2)} ms at ${ANALYZER_INPUT_MID} and ` +
          `${growth.longMs.toFixed(2)} ms at ${ANALYZER_INPUT_CEILING} chars (timing floor ${floor.text}; pre-change ` +
          'literal: >180000 ms, child killed at cap)',
      )
      if (!TIMING_ENFORCED) {
        console.log('analyzer ceiling: elapsed time not asserted under CI — the deterministic pins above carry the verdict')
        return
      }
      if (growth.shortMs < floor.ms) {
        // A bound of 16 makes each start's work constant, and an end-anchored bounded run is answered from the
        // trailing character inward, so the warm arm sits at clock resolution: there is no growth left to measure.
        // Reported, never asserted — the strip pin above and the rule-level 2 MiB pin carry the bound instead.
        console.log(
          `analyzer ceiling: ${growth.shortMs.toFixed(3)} ms is under the ${floor.text} timing floor — growth reported, not asserted`,
        )
        return
      }
      expect(
        growth.longMs / growth.shortMs,
        `the bounded stripper grew ${(growth.longMs / growth.shortMs).toFixed(2)}x across the doubling to the 2 MiB ` +
          'ceiling — a bound of 16 makes the failing run linear (each start reads at most 16 characters), so a ' +
          'ratio near quadratic means the bound is gone',
      ).toBeLessThanOrEqual(RATIO_MAX)
    },
  )

  it(
    'the four audited-safe analyzer literals stay under the stated factor at the ceiling',
    { timeout: 120_000 },
    () => {
      const arms: ReadonlyArray<{ readonly name: string; readonly file: string; readonly needle: string; readonly text: string }> = [
        { name: 'db-url', file: 'src/features/analyzer/rules/secrets.ts', needle: 'mongodb', text: 'mongodb://a'.repeat(Math.floor(ANALYZER_INPUT_CEILING / 11)) },
        { name: 'non-alnum separator', file: 'src/features/analyzer/rules/secrets.ts', needle: '[^A-Za-z0-9]+', text: '!'.repeat(ANALYZER_INPUT_CEILING) },
        { name: 'js-catch', file: 'src/features/analyzer/rules/generic.ts', needle: 'catch', text: 'catch(a'.repeat(Math.floor(ANALYZER_INPUT_CEILING / 7)) },
        { name: 'punct-end matching', file: 'src/features/analyzer/rules/generic.ts', needle: '[.,;:!?]', text: 'a!' + '.'.repeat(ANALYZER_INPUT_CEILING - 2) },
      ]
      const missing = arms.filter(
        (arm) => !SHAPE_LITERALS.some((literal) => literal.file === arm.file && literal.source.includes(arm.needle)),
      )
      expect(
        missing.map((arm) => `${arm.name} (${arm.file})`),
        'an audited-safe analyzer literal is no longer in the registered file — the baseline rows would time nothing',
      ).toEqual([])
      const rows = arms.map((arm) => {
        const literal = SHAPE_LITERALS.find(
          (candidate) => candidate.file === arm.file && candidate.source.includes(arm.needle),
        )!
        const regexp = compile(literal)
        // The stripper carries no `g` (a single trailing-run match is the whole job), so its arm is the production
        // `replace`; the other three carry `g` and are timed over a full `matchAll` scan.
        const global = regexp.flags.includes('g')
        const run = global
          ? () => {
              regexp.lastIndex = 0
              for (const match of arm.text.matchAll(regexp)) void match
            }
          : () => {
              regexp.lastIndex = 0
              arm.text.replace(regexp, '')
            }
        return { name: arm.name, token: literal.token, ms: bestOf(run) }
      })
      for (const row of rows) {
        console.log(`analyzer baseline: ${row.name} ${row.ms.toFixed(2)} ms on ${ANALYZER_INPUT_CEILING} chars (audited < 50 ms; stated factor ${ANALYZER_SAFETY_FACTOR})`)
      }
      if (!TIMING_ENFORCED) {
        console.log('analyzer baseline: elapsed time not asserted under CI — these rows are reported, not judged')
        return
      }
      const overBudget = rows.filter((row) => row.ms > 50 * ANALYZER_SAFETY_FACTOR).map((row) => `${row.name} ${row.ms.toFixed(1)} ms`)
      expect(
        overBudget,
        `an audited-safe analyzer literal took more than ${50 * ANALYZER_SAFETY_FACTOR} ms at the 2 MiB ceiling — ` +
          'the measured-safe set moved, so its exemptions need re-measuring before they are trusted again',
      ).toEqual([])
    },
  )
})
