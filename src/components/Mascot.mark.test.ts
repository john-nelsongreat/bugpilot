import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BURIED_CEILING,
  LEGS,
  MIRROR_TOLERANCE,
  SILHOUETTE,
  VISIBLE_FLOOR,
  legEndpoints,
  mirrorAxis,
  mirroredPairs,
  visibleFraction,
} from './mascotGeometry'

const favicon = readFileSync(resolve(process.cwd(), 'public/favicon.svg'), 'utf8')
const mascot = readFileSync(resolve(process.cwd(), 'src/components/Mascot.tsx'), 'utf8')

// The head geometry the logomark is allowed to carry, copied verbatim out of the
// .mascot-headgroup subtree. A redraw of the favicon that changes any of these strings is the
// drift these tests exist to catch.
const HEAD_GEOMETRY = [
  'M56 26 C52 22 50 19 48 16',
  'M72 26 C76 22 78 19 80 16',
  'cx="48" cy="16" r="3.2"',
  'cx="80" cy="16" r="3.2"',
  'cx="64" cy="34" rx="13.5" ry="10"',
  'cx="59.4" cy="35.6" r="2.9"',
  'cx="68.6" cy="35.6" r="2.9"',
]

const CROP_SCALE = 0.72
const PLATE_UNITS = 32
const EYE_SPACING = 9.2

function eyeRadius(source: string): number {
  const match = source.match(/cy="35\.6" r="([\d.]+)"/)
  if (!match) throw new Error('no knocked-out eye circle found in the favicon')
  return Number(match[1])
}

function numbers(source: string, className: string): Array<{ cx: number; cy: number; r: number }> {
  const re = new RegExp(`mascot-${className}" cx="([\\d.]+)" cy="([\\d.]+)" r="([\\d.]+)"`, 'g')
  const found: Array<{ cx: number; cy: number; r: number }> = []
  for (const hit of source.matchAll(re)) {
    found.push({ cx: Number(hit[1]), cy: Number(hit[2]), r: Number(hit[3]) })
  }
  return found
}

describe('the favicon carries the mascot head verbatim', () => {
  it.each(HEAD_GEOMETRY)('head geometry %s appears in both marks', (fragment) => {
    expect(mascot).toContain(fragment)
    expect(favicon).toContain(fragment)
  })

  it('is a one-colour mark with negative space, not a shaded illustration', () => {
    expect(favicon).not.toMatch(/linearGradient|radialGradient|<filter|opacity="/)
  })
})

describe('the mark survives favicon size', () => {
  it('keeps at least one device pixel of gap between the two knocked-out eyes at 16 px', () => {
    const pxPerUnit = CROP_SCALE * (16 / PLATE_UNITS)
    const gapPx = (EYE_SPACING - 2 * eyeRadius(favicon)) * pxPerUnit
    expect(gapPx).toBeGreaterThanOrEqual(1)
  })

  it('draws the antennae at or above one device pixel at 16 px', () => {
    const stroke = Number(favicon.match(/stroke-width="([\d.]+)"/)?.[1])
    expect(stroke * CROP_SCALE * (16 / PLATE_UNITS)).toBeGreaterThanOrEqual(1)
  })
})

describe('the mascot catchlights are real highlights', () => {
  const pupils = numbers(mascot, 'pupil')
  const glints = numbers(mascot, 'glint')

  it('has exactly one pupil and one glint per eye', () => {
    expect(pupils).toHaveLength(2)
    expect(glints).toHaveLength(2)
  })

  it.each([
    ['left', 0],
    ['right', 1],
  ])('puts the %s catchlight fully inside its pupil', (_side, index) => {
    const pupil = pupils[index]
    const glint = glints[index]
    const distance = Math.hypot(glint.cx - pupil.cx, glint.cy - pupil.cy)
    expect(distance + glint.r).toBeLessThanOrEqual(pupil.r)
  })

  it.each([
    ['left', 0],
    ['right', 1],
  ])('lights the %s catchlight from upper-left, the same side on both eyes', (_side, index) => {
    expect(glints[index].cx).toBeLessThan(pupils[index].cx)
    expect(glints[index].cy).toBeLessThan(pupils[index].cy)
  })
})

// Painter's order in `Mascot.tsx` is `.mascot-legs` first and `.mascot-body` second; the body carries the two filled
// elytron halves plus the pronotum. A leg point inside the union of those three shapes is not in the render at all,
// whatever its `d` string says. The shared closed-shell geometry (flattener, isCoveredBy, leg scrape, silhouette and
// the floor constants) lives in ./mascotGeometry so the animated-state guard can reuse it rather than fork it.
describe('every leg stays visible through the body painted over it', () => {
  it('measures six legs against three closed filled shapes', () => {
    expect(LEGS).toHaveLength(6)
    expect(SILHOUETTE).toHaveLength(3)
    const counts = SILHOUETTE.map((shape) => shape.length)
    expect(
      counts.filter((count) => count < 200),
      `a filled shape flattened to under 200 vertices makes the ray cast guess at the edge: ${counts.join('/')}`,
    ).toEqual([])
  })

  it('keeps at least 45% of every leg visible', () => {
    const report = LEGS.map((d) => ({ d, visible: visibleFraction(d) }))
    for (const leg of report) {
      console.log(`leg occlusion: ${leg.d.padEnd(16)} visible=${(leg.visible * 100).toFixed(1)}%`)
    }
    const offenders = report
      .filter((leg) => leg.visible < VISIBLE_FLOOR)
      .map((leg) => `${leg.d} is only ${(leg.visible * 100).toFixed(1)}% visible`)
    expect(
      offenders,
      '.mascot-legs is painted before the filled elytra and pronotum, so a leg under that union is not in the render',
    ).toEqual([])
  })

  it('keeps each left leg mirrored about the art axis by its right twin', () => {
    const axis = mirrorAxis()
    const drift = mirroredPairs().flatMap(({ left, right }) => {
      const l = legEndpoints(left)
      const r = legEndpoints(right)
      return [
        { what: `${left}/${right} root x`, error: Math.abs(l[0] + r[0] - 2 * axis) },
        { what: `${left}/${right} tip x`, error: Math.abs(l[2] + r[2] - 2 * axis) },
        { what: `${left}/${right} root y`, error: Math.abs(l[1] - r[1]) },
        { what: `${left}/${right} tip y`, error: Math.abs(l[3] - r[3]) },
      ]
        .filter((check) => check.error > MIRROR_TOLERANCE)
        .map((check) => `${check.what} off by ${check.error.toFixed(2)}`)
    })
    expect(drift, `the logomark is mirrored about x=${axis}; a leg redraw has to keep both sides`).toEqual([])
  })

  it('goes red on the buried front leg it was written for', () => {
    const beforeTheFix = 'M40 78 L31 74'
    const visible = visibleFraction(beforeTheFix)
    console.log(
      `leg occlusion fixture: ${beforeTheFix} visible=${(visible * 100).toFixed(1)}% (ceiling ${BURIED_CEILING * 100}%)`,
    )
    expect(
      visible,
      `the pre-change front leg ${beforeTheFix} measured ${(visible * 100).toFixed(1)}% visible — at or above ` +
        `${BURIED_CEILING * 100}% this guard can no longer detect occlusion, so a re-buried leg would ship`,
    ).toBeLessThan(BURIED_CEILING)
  })
})