import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Shared, test-side geometry for the mascot mark guards. Extracted so the closed-shell guard
 * (`Mascot.mark.test.ts`) and the animated-state guard (`Mascot.animated.test.ts`) measure the
 * same shapes with the same ray cast and the same constants, and a redraw can only ever drift
 * one copy. Nothing here is imported by application code.
 */

export type Point = readonly [number, number]

/** Well past the 200-segment floor the guard needs: the elytron edge is the thing every leg is measured against. */
export const CUBIC_SEGMENTS = 240
export const ELLIPSE_SEGMENTS = 720
export const LEG_SAMPLES = 201

/** The three surviving pairs measure 53.7-57.2% visible, so this floor sits more than 5 points under the worst. */
export const VISIBLE_FLOOR = 0.45

/** A buried leg has to measure essentially nothing visible, or the instrument stopped measuring something. */
export const BURIED_CEILING = 0.05

/** Half a unit off the mirror axis is a redraw, not a rounding error. */
export const MIRROR_TOLERANCE = 0.1

export const mascotSource = readFileSync(resolve(process.cwd(), 'src/components/Mascot.tsx'), 'utf8')

export function numbersIn(fragment: string): number[] {
  return (fragment.match(/-?[\d.]+/g) ?? []).map(Number)
}

export function legEndpoints(d: string): readonly [number, number, number, number] {
  const nums = numbersIn(d)
  if (!d.startsWith('M') || nums.length !== 4) {
    throw new Error(
      `leg "${d}" is not one straight M x y L x y segment (${nums.length} numbers) — nothing here measures a curved leg`,
    )
  }
  return [nums[0], nums[1], nums[2], nums[3]]
}

export function cubicPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ]
}

/**
 * The elytra are two cubics closed with a `Z`, and the close is added back here: measured as an open shell, every leg
 * point reads as outside and the guard reports six healthy legs while the render shows four.
 */
export function flatten(d: string, label: string): Point[] {
  const points: Point[] = []
  let cursor: Point = [0, 0]
  for (const command of d.match(/[MLCZ][^MLCZ]*/g) ?? []) {
    const kind = command[0]
    if (kind === 'Z') continue
    const args = numbersIn(command.slice(1))
    if (kind === 'C') {
      if (args.length !== 6) throw new Error(`${label}: a cubic needs 6 numbers, got ${args.length} in "${d}"`)
      const next: Point = [args[4], args[5]]
      for (let step = 1; step <= CUBIC_SEGMENTS; step += 1) {
        points.push(cubicPoint(cursor, [args[0], args[1]], [args[2], args[3]], next, step / CUBIC_SEGMENTS))
      }
      cursor = next
    } else {
      if (args.length !== 2) throw new Error(`${label}: ${kind} needs 2 numbers, got ${args.length} in "${d}"`)
      cursor = [args[0], args[1]]
      points.push(cursor)
    }
  }
  if (points.length < 3) {
    throw new Error(`${label}: flattened to ${points.length} points — not a closed shape to cast a ray against`)
  }
  if (d.trim().endsWith('Z')) {
    const first = points[0]
    const last = points[points.length - 1]
    if (first[0] !== last[0] || first[1] !== last[1]) points.push(first)
  }
  return points
}

export function ellipse(cx: number, cy: number, rx: number, ry: number): Point[] {
  const points: Point[] = []
  for (let step = 0; step < ELLIPSE_SEGMENTS; step += 1) {
    const angle = (step / ELLIPSE_SEGMENTS) * Math.PI * 2
    points.push([cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)])
  }
  return points
}

/** Even-odd ray cast to the right, which is the fill rule the renderer itself uses for these paths. */
export function isCoveredBy(shape: readonly Point[], x: number, y: number): boolean {
  let flipped = false
  for (let i = 0; i < shape.length; i += 1) {
    const a = shape[i]
    const b = shape[(i + 1) % shape.length]
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) flipped = !flipped
  }
  return flipped
}

export function requireAnchor(re: RegExp, label: string): RegExpMatchArray {
  const found = mascotSource.match(re)
  if (!found) throw new Error(`Mascot.tsx no longer carries ${label}, so this guard has nothing to measure`)
  return found
}

export function mirrorAxis(): number {
  const box = mascotSource.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/)
  if (!box) throw new Error('Mascot.tsx lost its `viewBox="0 0 w h"` — the mirror axis cannot be derived')
  return Number(box[1]) / 2
}

export const LEGS: readonly string[] = [...mascotSource.matchAll(/<path className="mascot-leg" d="([^"]+)"\s*\/>/g)].map(
  (hit) => String(hit[1]),
)

const PRONOTUM = requireAnchor(
  /mascot-pronotum"\s+cx="([\d.]+)"\s+cy="([\d.]+)"\s+rx="([\d.]+)"\s+ry="([\d.]+)"/,
  'the pronotum ellipse',
)

/** The raw path data of the two elytron halves, so a caller can derive each half's own fill-box. */
export const ELYTRON_D = {
  left: requireAnchor(/mascot-half--left"\s+d="([^"]+)"/, 'the left elytron outline')[1],
  right: requireAnchor(/mascot-half--right"\s+d="([^"]+)"/, 'the right elytron outline')[1],
} as const

/** The three shapes painted over the legs, at their authored coordinates, in the order the file paints them. */
export const SILHOUETTE: readonly (readonly Point[])[] = [
  flatten(ELYTRON_D.left, 'left elytron'),
  flatten(ELYTRON_D.right, 'right elytron'),
  ellipse(Number(PRONOTUM[1]), Number(PRONOTUM[2]), Number(PRONOTUM[3]), Number(PRONOTUM[4])),
]

/** Fraction of a straight centreline from (ax,ay) to (bx,by) that survives a union of shapes. */
export function fractionAlongSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  silhouette: readonly (readonly Point[])[],
  samples = LEG_SAMPLES,
): number {
  let hidden = 0
  for (let sample = 0; sample < samples; sample += 1) {
    const t = samples === 1 ? 0 : sample / (samples - 1)
    const x = ax + (bx - ax) * t
    const y = ay + (by - ay) * t
    if (silhouette.some((shape) => isCoveredBy(shape, x, y))) hidden += 1
  }
  return (samples - hidden) / samples
}

/** Fraction of the leg's own centreline that survives a given union of shapes. */
export function visibleFractionAgainst(
  d: string,
  silhouette: readonly (readonly Point[])[],
  samples = LEG_SAMPLES,
): number {
  const [ax, ay, bx, by] = legEndpoints(d)
  return fractionAlongSegment(ax, ay, bx, by, silhouette, samples)
}

/** Fraction of the leg's own centreline that survives the closed-shell silhouette. */
export function visibleFraction(d: string): number {
  return visibleFractionAgainst(d, SILHOUETTE)
}

/**
 * Paired by root height rather than by file order, so reordering the six `<path>` elements cannot silently re-point a
 * comparison at the wrong twin.
 */
export function mirroredPairs(): Array<{ readonly left: string; readonly right: string }> {
  const axis = mirrorAxis()
  const byRootY = (a: string, b: string) => legEndpoints(a)[1] - legEndpoints(b)[1]
  const lefts = LEGS.filter((d) => legEndpoints(d)[0] < axis).sort(byRootY)
  const rights = LEGS.filter((d) => legEndpoints(d)[0] > axis).sort(byRootY)
  if (lefts.length !== 3 || rights.length !== 3) {
    throw new Error(`legs split ${lefts.length} left / ${rights.length} right about x=${axis} — pairing needs three of each`)
  }
  return lefts.map((left, index) => ({ left, right: rights[index] }))
}

export interface Bounds {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

function cubicAt1d(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3
}

/** Interior extrema of one cubic axis, i.e. roots of the derivative strictly inside (0, 1). */
function cubicExtremaT(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3
  const b = 2 * (p0 - 2 * p1 + p2)
  const c = -p0 + p1
  const roots: number[] = []
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) roots.push(-c / b)
  } else {
    const disc = b * b - 4 * a * c
    if (disc >= 0) {
      const root = Math.sqrt(disc)
      roots.push((-b + root) / (2 * a), (-b - root) / (2 * a))
    }
  }
  return roots.filter((t) => t > 0 && t < 1)
}

/**
 * Exact tight bounding box of a path's filled geometry, from its control points. This is the box a browser uses for
 * `transform-box: fill-box` — the object (fill) bounding box, stroke excluded. Curves are bounded by solving their
 * first-derivative roots, not by sampling, so a curve that bulges past its endpoints is measured at the bulge.
 */
export function pathBounds(d: string): Bounds {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const see = (x: number, y: number) => {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  let cursor: [number, number] = [0, 0]
  for (const command of d.match(/[MLCZ][^MLCZ]*/g) ?? []) {
    const kind = command[0]
    if (kind === 'Z') continue
    const args = numbersIn(command.slice(1))
    if (kind === 'C') {
      if (args.length !== 6) throw new Error(`pathBounds: a cubic needs 6 numbers, got ${args.length} in "${d}"`)
      const p0x = cursor[0]
      const p0y = cursor[1]
      const p1x = args[0]
      const p1y = args[1]
      const p2x = args[2]
      const p2y = args[3]
      const p3x = args[4]
      const p3y = args[5]
      see(p3x, p3y)
      const ts = [...cubicExtremaT(p0x, p1x, p2x, p3x), ...cubicExtremaT(p0y, p1y, p2y, p3y)]
      for (const t of ts) see(cubicAt1d(p0x, p1x, p2x, p3x, t), cubicAt1d(p0y, p1y, p2y, p3y, t))
      cursor = [p3x, p3y]
    } else {
      if (args.length !== 2) throw new Error(`pathBounds: ${kind} needs 2 numbers, got ${args.length} in "${d}"`)
      cursor = [args[0], args[1]]
      see(cursor[0], cursor[1])
    }
  }
  return { minX, minY, maxX, maxY }
}