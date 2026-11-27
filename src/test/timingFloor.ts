/**
 * Machine-relative timing floors for the two ratio gates: the ignore-manifest matcher's growth case
 * (`features/analyzer/suppression/manifest.test.ts`) and the diagnostics ReDoS ladder
 * (`diagnostics/redos.test.ts`).
 *
 * An absolute floor — the former `1 ms` — is a guess about the machine. CI #78 measured a valid
 * 0.513 ms arm with a ratio of 2.12 and the gate refused it for being "too fast to time", while the
 * same constant means nothing on a coarse clock.
 *
 * Model: the gates time code with `performance.now()`. On a clock whose readings advance on a grid
 * of spacing R (with dither), a measured interval carries a worst-case error of one step: R.
 * Admitting a floor `c` only when `c >= 10 R` therefore bounds the measurement error at 10%, and a
 * true linear 2x reading is inflated at most to `2 * (1.1 / 0.9) ≈ 2.44`, under the 3x ceiling both
 * gates enforce.
 *
 * Two quantities are measured, once per process:
 *
 *  - resolution R: an empirical estimate — the 75th percentile of the read-to-read increments
 *    observed over a 10 ms sweep. It is a quantile of the steps this process actually saw, not a
 *    proof about every possible clock distribution; a minority of smaller increments cannot drag it
 *    below the dominant step of the measured sweep, but a clock that changes character afterwards is
 *    caught by the arm guard below, which refuses samples the resolution can no longer resolve. A
 *    sweep too short to have a 75th percentile fails calibration.
 *  - stability: for each candidate floor the two identical arms are sampled in strict alternation —
 *    short, long, short, long — so both minima are drawn from the same stretch of clock behaviour.
 *    Sampling one arm to completion before starting the other would let drift between the two blocks
 *    pose as an arm difference. Each arm must collect five resolved samples, the same min-of-five
 *    estimator the gates use; a sample is resolved only if its spin spanned at least 10 clock
 *    advances, so identical arms that both read a single coarse increment cannot attest stability.
 *    An arm that cannot resolve five samples within its spin budget voids the ladder, and a
 *    candidate with a voided ladder is refused rather than accepted on agreement alone.
 *
 * The floor is the smallest candidate clearing both legs. Calibration failure is loud, never a
 * silent skip: a frozen clock, a stalled spin, a sweep too short to have a 75th percentile, a clock
 * too coarse for every candidate, or no stable candidate throws, which fails the gate that imported
 * this module.
 */
export interface TimingFloorReport {
  /** The eligibility floor the gates compare an arm against, in milliseconds. */
  readonly floorMs: number
  /**
   * Empirical clock resolution: the 75th percentile of read-to-read increments observed in the
   * calibration sweep. Every admitted floor is at least `QUANTUM_FACTOR` times this.
   */
  readonly quantumMs: number
  /** The reference duration at which identical interleaved arms were stable. */
  readonly stableCandidateMs: number
  /** Worst identical-arm wander observed at `stableCandidateMs`, as a fraction of the arm's cost. */
  readonly wander: number
}

/** The clock the gates time with; injectable so tests can calibrate synthetic clocks. */
export type Clock = () => number

const SWEEP_MS = 10
/** The error model needs a per-arm error of at most one tenth: 2 * (1.1 / 0.9) = 2.44 < 3. */
const QUANTUM_FACTOR = 10
/** The same one-tenth allowance applied to the measured wander of the identical-arm estimator. */
const STABILITY_ALLOWANCE = 0.1
const CANDIDATE_MS = [0.05, 0.1, 0.25, 0.5] as const
const LARGEST_CANDIDATE_MS = CANDIDATE_MS[CANDIDATE_MS.length - 1]
const LADDERS = 7
/** The gates take the min of five interleaved attempts per arm; calibration must use the same estimator. */
const SAMPLES_PER_ARM = 5
/** Bounds the spins each arm may spend resolving its samples; an aliasing clock exhausts it on every candidate. */
const SAMPLES_ATTEMPT_CAP = 20
/** Too few increments in the sweep for a 75th percentile to mean anything. */
const MIN_SWEEP_STEPS = 32
/** A spin that cannot end in this many iterations means the clock stalled; measuring on it is meaningless. */
const SPIN_ITERATION_CAP = 50_000_000
/** The sweep ends by the deadline, so this cap only fires on a clock that stopped advancing — a hang turned into a throw. */
const SWEEP_ITERATION_CAP = 1_000_000

let cached: TimingFloorReport | undefined

function measureResolutionMs(now: Clock): number {
  const first = now()
  const deadline = first + SWEEP_MS
  let previous = first
  const steps: number[] = []
  let iterations = 0
  while (previous < deadline) {
    const read = now()
    if (read > previous) {
      steps.push(read - previous)
      previous = read
    }
    iterations += 1
    if (iterations > SWEEP_ITERATION_CAP) {
      throw new Error(
        `timing calibration: the clock never reached ${SWEEP_MS} ms ahead of its own first read after ` +
          `${SWEEP_ITERATION_CAP} reads — the clock stopped advancing, so the gate cannot be timed here`,
      )
    }
  }
  if (steps.length < MIN_SWEEP_STEPS) {
    throw new Error(
      `timing calibration: the clock advanced only ${steps.length} time(s) in ${SWEEP_MS} ms after ` +
        `${iterations} read(s) — a sweep ` +
        `needs at least ${MIN_SWEEP_STEPS} increments to establish a dominant resolution, so this clock ` +
        'is frozen, stalled, or coarser than any floor these gates can measure',
    )
  }
  steps.sort((a, b) => a - b)
  const resolution = steps[Math.floor((steps.length - 1) * 0.75)]
  if (!Number.isFinite(resolution) || resolution <= 0) {
    throw new Error(
      `timing calibration: the 75th-percentile clock step measured ${resolution} ms — the effective ` +
        'resolution cannot be established, so the gate cannot be timed here',
    )
  }
  return resolution
}

interface ArmReading {
  readonly elapsedMs: number
  readonly increments: number
}

/** Busy-waits `targetMs` on the same clock the gates use; counts how many clock advances the arm spanned. */
function spinArm(now: Clock, targetMs: number): ArmReading {
  const started = now()
  let previous = started
  let increments = 0
  let drain = 0
  let iterations = 0
  for (;;) {
    const read = now()
    if (read > previous) {
      increments += 1
      previous = read
    }
    if (read - started >= targetMs) return { elapsedMs: read - started, increments }
    drain = (drain * 31 + 1) % 1_000_003
    iterations += 1
    if (iterations > SPIN_ITERATION_CAP) {
      throw new Error(
        `timing calibration: a ${targetMs} ms reference spin ran ${SPIN_ITERATION_CAP} iterations without the ` +
          'clock reaching it — the clock stalled, so no duration measured on it can be trusted',
      )
    }
  }
}

interface PairedReading {
  readonly shortMs: number | undefined
  readonly longMs: number | undefined
}

/**
 * Samples both arms in strict alternation — short, long, short, long — so the two minima are drawn
 * from the same stretch of clock behaviour; a block of short samples followed by a block of long
 * samples would let drift between the blocks pose as an arm difference. Each spin goes to the arm
 * whose turn it is; an arm stops consuming turns once it has `SAMPLES_PER_ARM` resolved samples. A
 * spin spanning fewer than `QUANTUM_FACTOR` advances is unresolved and does not count. If either arm
 * cannot resolve `SAMPLES_PER_ARM` samples within `SAMPLES_ATTEMPT_CAP` spins, both are withheld and
 * the ladder is voided — agreement on insufficient samples is never accepted.
 */
function pairedArmMins(now: Clock, targetMs: number): PairedReading {
  let shortBest = Number.POSITIVE_INFINITY
  let longBest = Number.POSITIVE_INFINITY
  let shortResolved = 0
  let longResolved = 0
  let shortSpins = 0
  let longSpins = 0
  let shortTurn = true
  for (;;) {
    const shortDone = shortResolved >= SAMPLES_PER_ARM || shortSpins >= SAMPLES_ATTEMPT_CAP
    const longDone = longResolved >= SAMPLES_PER_ARM || longSpins >= SAMPLES_ATTEMPT_CAP
    if (shortDone && longDone) break
    const takeShort: boolean = shortDone ? false : longDone ? true : shortTurn
    const reading = spinArm(now, targetMs)
    if (takeShort) {
      shortSpins += 1
      if (reading.increments >= QUANTUM_FACTOR) {
        shortResolved += 1
        if (reading.elapsedMs < shortBest) shortBest = reading.elapsedMs
      }
    } else {
      longSpins += 1
      if (reading.increments >= QUANTUM_FACTOR) {
        longResolved += 1
        if (reading.elapsedMs < longBest) longBest = reading.elapsedMs
      }
    }
    shortTurn = !takeShort
  }
  const complete = shortResolved >= SAMPLES_PER_ARM && longResolved >= SAMPLES_PER_ARM
  return complete
    ? { shortMs: shortBest, longMs: longBest }
    : { shortMs: undefined, longMs: undefined }
}

interface WanderReading {
  readonly worst: number
  readonly unresolvedLadders: number
}

/** Worst paired-arm wander across interleaved ladders, and how many ladders could not resolve both arms. */
function armWander(now: Clock, targetMs: number): WanderReading {
  let worst = 0
  let unresolvedLadders = 0
  for (let ladder = 0; ladder < LADDERS; ladder += 1) {
    const { shortMs, longMs } = pairedArmMins(now, targetMs)
    if (shortMs === undefined || longMs === undefined) {
      unresolvedLadders += 1
      continue
    }
    const wander = Math.max(shortMs, longMs) / Math.min(shortMs, longMs) - 1
    if (wander > worst) worst = wander
  }
  return { worst, unresolvedLadders }
}

/**
 * Calibrates against `now` without touching the process cache — the seam the calibration tests use
 * to drive synthetic clocks. The gates themselves go through `timingFloorReport()`.
 */
export function calibrateTimingFloor(now: Clock = () => performance.now()): TimingFloorReport {
  const quantumMs = measureResolutionMs(now)
  const quantizationFloor = QUANTUM_FACTOR * quantumMs
  if (quantizationFloor > LARGEST_CANDIDATE_MS) {
    throw new Error(
      `timing calibration: this clock advances in steps of ${quantumMs.toFixed(4)} ms, so no arm under ` +
        `${LARGEST_CANDIDATE_MS} ms can be measured within ${100 / QUANTUM_FACTOR}% quantization error — ` +
        'the growth gates cannot be timed on this clock',
    )
  }
  const rejected: string[] = []
  for (const candidate of CANDIDATE_MS) {
    if (candidate < quantizationFloor) {
      rejected.push(`${candidate} ms → under ${QUANTUM_FACTOR} × ${quantumMs.toFixed(4)} ms resolution`)
      continue
    }
    const { worst, unresolvedLadders } = armWander(now, candidate)
    if (unresolvedLadders > 0) {
      rejected.push(
        `${candidate} ms → ${unresolvedLadders} of ${LADDERS} ladders could not resolve ` +
          `${SAMPLES_PER_ARM} samples per arm within ${SAMPLES_ATTEMPT_CAP} spins — an arm stayed ` +
          `aliased below ${QUANTUM_FACTOR} clock steps`,
      )
      continue
    }
    if (worst <= STABILITY_ALLOWANCE) {
      return { floorMs: candidate, quantumMs, stableCandidateMs: candidate, wander: worst }
    }
    rejected.push(`${candidate} ms → ${(worst * 100).toFixed(1)}% identical-arm wander`)
  }
  throw new Error(
    `timing calibration: no reference duration up to ${LARGEST_CANDIDATE_MS} ms both resolved ` +
      `${SAMPLES_PER_ARM} samples per arm and kept two identical interleaved arms within ` +
      `${(STABILITY_ALLOWANCE * 100).toFixed(0)}% (measured ${rejected.join('; ')}) — on this clock a ` +
      'doubled input’s ratio would be read out of noise, so the gate refuses to decide on it',
  )
}

/** The one calibration per process; every gate importing this module shares the same reading. */
export function timingFloorReport(): TimingFloorReport {
  if (cached === undefined) cached = calibrateTimingFloor()
  return cached
}

export function timingFloorMs(): number {
  return timingFloorReport().floorMs
}
