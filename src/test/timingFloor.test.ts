import { describe, expect, it } from 'vitest'
import { calibrateTimingFloor, timingFloorMs, timingFloorReport, type Clock } from './timingFloor'

/**
 * A clock whose readings advance by `step(virtualMs)` on every read. Virtual time only moves when the
 * calibration reads it, so every scenario below is deterministic on any machine.
 */
function steppedClock(step: (virtualMs: number) => number): Clock {
  let virtualMs = 0
  return () => {
    virtualMs += step(virtualMs)
    return virtualMs
  }
}

/** A clock whose step is keyed to its own read index, so drift can begin at a chosen point in the run. */
function readKeyedClock(step: (readIndex: number) => number): Clock {
  let readIndex = 0
  let virtualMs = 0
  return () => {
    virtualMs += step(readIndex)
    readIndex += 1
    return virtualMs
  }
}

/**
 * One busy-wait in the shape the calibration uses, for the block-sampling counterfactual below: it
 * waits until the clock has advanced `targetMs` from the first read. This replica is only used to
 * show what a sequential sample arrangement would have measured; the graded assertions are on the
 * real calibration.
 */
function spinOnce(now: Clock, targetMs: number): number {
  const started = now()
  let previous = started
  for (;;) {
    const read = now()
    if (read > previous) previous = read
    if (read - started >= targetMs) return read - started
  }
}

/** The wander a sequential arrangement would report: five samples of one arm, then five of the other. */
function blockWander(clock: Clock, targetMs: number): number {
  const minOfFive = () => {
    let best = Number.POSITIVE_INFINITY
    for (let sample = 0; sample < 5; sample += 1) {
      const elapsed = spinOnce(clock, targetMs)
      if (elapsed < best) best = elapsed
    }
    return best
  }
  const shortMs = minOfFive()
  const longMs = minOfFive()
  return Math.max(shortMs, longMs) / Math.min(shortMs, longMs) - 1
}

/** Advances a clock `reads` times without spinning, so a replica starts where the calibration's sweep ends. */
function afterReads(clock: Clock, reads: number): Clock {
  for (let read = 0; read < reads; read += 1) clock()
  return clock
}

describe('timing floor calibration', () => {
  it('does not let occasional dithered micro-steps lower the resolution floor', () => {
    // Dominant 0.01 ms step with every 500th read advancing only 0.002 ms. A min-of-increments
    // estimator would read 0.002 as the quantum and admit 0.05 ms with a 25%-error claim; the
    // dominant step only supports 0.1 ms.
    let reads = 0
    const clock = steppedClock(() => ((reads += 1) % 500 === 0 ? 0.002 : 0.01))
    const report = calibrateTimingFloor(clock)
    expect(
      report.quantumMs,
      'the resolution must be the dominant 0.01 ms step, not the dithered 0.002 ms minority',
    ).toBeCloseTo(0.01, 6)
    expect(
      report.floorMs,
      'a floor below 10 × 0.01 ms would claim a measurement error the dominant step cannot support',
    ).toBe(0.1)
    expect(report.quantumMs, 'every admitted floor must be at least ten clock steps').toBeLessThanOrEqual(
      report.floorMs / 10,
    )
  })

  it('refuses a clock whose identical arms alias to one coarse increment', () => {
    // Fine 0.005 ms steps through the 10 ms sweep, then 0.4 ms steps: the sweep justifies a 0.05 ms
    // candidate, but every spin then returns exactly 0.4 ms from a single clock advance. Two such
    // identical arms agree perfectly, which is agreement without resolution.
    const clock = steppedClock((virtualMs) => (virtualMs < 10.5 ? 0.005 : 0.4))
    expect(() => calibrateTimingFloor(clock)).toThrow(/aliased below 10 clock steps/)
  })

  it('keeps a high-resolution clock on the measured floor and admits the CI #78 0.513 ms arm', () => {
    let reads = 0
    const clock = steppedClock(() => ((reads += 1) % 500 === 0 ? 0.002 : 0.0004))
    const report = calibrateTimingFloor(clock)
    expect(report.quantumMs).toBeCloseTo(0.0004, 6)
    expect(report.floorMs).toBe(0.05)
    expect(report.quantumMs, 'every admitted floor must be at least ten clock steps').toBeLessThanOrEqual(
      report.floorMs / 10,
    )
    // The 10% per-arm allowance at this floor inflates a true linear 2x reading to at most 2.44x.
    const quantumShare = report.quantumMs / report.floorMs
    expect(2 * (1 + quantumShare) / (1 - quantumShare)).toBeLessThan(3)
    expect(
      0.513,
      'CI #78 measured 0.513 ms on a clock this fine, so the calibrated floor has to admit it',
    ).toBeGreaterThanOrEqual(report.floorMs)
  })

  it('refuses a clock too coarse for any candidate floor', () => {
    const clock = steppedClock(() => 0.4)
    expect(() => calibrateTimingFloor(clock)).toThrow(/coarser|at least 32 increments/)
  })

  it('fails explicitly on a frozen clock instead of skipping the gate', () => {
    expect(() => calibrateTimingFloor(() => 0)).toThrow(/never reached/)
  })

  it('reports both the advance count and the read count when the sweep has too few steps', () => {
    // F-241-4: this clock advances twice across the five sweep reads (the first read is the
    // reference, not a sweep read), so it is stalled rather than merely coarse, and the refusal
    // has to carry the read count that produced the two advances — that is the diagnosis the
    // message exists for.
    const values = [0, 0, 0, 5, 5, 10.5]
    let index = 0
    const clock: Clock = () => values[Math.min(index++, values.length - 1)] ?? 10.5
    expect(() => calibrateTimingFloor(clock)).toThrow(/advanced only 2 time\(s\) in 10 ms after 5 read\(s\)/)
  })

  it('keeps a normally advancing clock certifiable through the same resolution site (control)', () => {
    const report = calibrateTimingFloor(steppedClock(() => 0.01))
    expect(report.floorMs).toBe(0.1)
  })

  it('requires five resolved samples per arm, matching the gate estimator', () => {
    // The 10 ms sweep runs on 0.002 ms steps, then eight full spins resolve before the clock turns
    // coarse: four resolved samples per arm. A three-sample rule would have accepted this clock on
    // four paired samples; the gate's own min-of-five estimator must not be approved on less.
    const clock = readKeyedClock((index) => (index < 5212 ? 0.002 : 0.4))
    expect(() => calibrateTimingFloor(clock)).toThrow(/aliased below 10 clock steps/)
  })

  it('refuses a drifting clock once its steps outgrow the resolved window', () => {
    // Step size grows 1% per read after the sweep: the first few spins still span ten clock
    // advances, then no spin does. A clock whose resolution is collapsing cannot certify a floor.
    const clock = readKeyedClock((index) => (index < 5001 ? 0.002 : 0.002 * 1.01 ** (index - 5001)))
    expect(() => calibrateTimingFloor(clock)).toThrow(/aliased below 10 clock steps/)
  })

  it('judges drift on paired samples, not across separated epochs', () => {
    // A clock whose step changes once, mid-run: 0.002 ms through the sweep and the first five spins,
    // then 0.00552 ms. Both steps stay inside the resolved window, so nothing here is aliasing — the
    // two arms are the same spin to the clock; only the epoch differs. Sequential short-block-then-
    // long-block samples every long arm after the change and reads the epoch gap as arm wander —
    // 10.4%, past the allowance, so it would refuse a clock that is perfectly measurable. Strict
    // alternation draws both minima from the fine epoch and certifies it with zero wander.
    const changedStep = (index: number) => (index < 5131 ? 0.002 : 0.00552)
    const report = calibrateTimingFloor(readKeyedClock(changedStep))
    expect(report.floorMs).toBe(0.05)
    expect(report.quantumMs).toBeCloseTo(0.002, 6)
    expect(report.wander, 'paired samples share the epoch, so the identical arms agree').toBe(0)
    const block = blockWander(afterReads(readKeyedClock(changedStep), 5001), 0.05)
    expect(
      block,
      'block sampling reads the epoch gap as identical-arm wander and would refuse this clock',
    ).toBeCloseTo(0.104, 6)
    expect(block).toBeGreaterThan(0.1)
  })

  it('shares one calibration per process between every gate', () => {
    const first = timingFloorReport()
    expect(timingFloorReport()).toBe(first)
    expect(timingFloorMs()).toBe(first.floorMs)
    expect([0.05, 0.1, 0.25, 0.5]).toContain(first.floorMs)
    expect(first.quantumMs, 'every admitted floor must be at least ten clock steps').toBeLessThanOrEqual(
      first.floorMs / 10,
    )
  })
})
