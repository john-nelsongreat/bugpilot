/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BURIED_CEILING,
  ELYTRON_D,
  LEGS,
  SILHOUETTE,
  VISIBLE_FLOOR,
  fractionAlongSegment,
  legEndpoints,
  pathBounds,
  visibleFraction,
  visibleFractionAgainst,
  type Point,
} from './mascotGeometry'

/**
 * The mark guard (`Mascot.mark.test.ts`) measures the legs against the closed shell, which is the
 * pose the page is authored in. This guard measures them again in every shell state the CSS can
 * produce: the halves hinge open on a `transform-box: fill-box` origin, and a rotation about an
 * origin the browser derives from each half's own bounding box is not the same box the viewport
 * shows. So every transform here is parsed out of `src/App.css` at run time and applied about the
 * half's own fill-box, never a hand-typed constant and never the SVG viewport.
 */

const appCss = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')

function requireCss(re: RegExp, selector: string): string {
  const found = appCss.match(re)
  if (!found) throw new Error(`App.css no longer carries ${selector}, so this guard has nothing to measure`)
  return found[1]
}

// --- Parse the shipped geometry out of the stylesheet, naming each selector. ---

const HALF_BODY = requireCss(/\.mascot-half\s*\{([^}]*)\}/, 'the .mascot-half rule')
const HALF_IS_FILL_BOX = /transform-box:\s*fill-box/.test(HALF_BODY)

function transformOrigin(selector: string): [number, number] {
  const body = requireCss(new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`), `the .${selector} rule`)
  const hit = body.match(/transform-origin:\s*([\d.]+)%\s+([\d.]+)%/)
  if (!hit) throw new Error(`.${selector} has no "transform-origin: <x>% <y>%"`)
  return [Number(hit[1]) / 100, Number(hit[2]) / 100]
}

const LEFT_ORIGIN_PCT = transformOrigin('mascot-half--left')
const RIGHT_ORIGIN_PCT = transformOrigin('mascot-half--right')

interface OpenTransform {
  angle: number
  tx: number
  ty: number
  selector: string
}

/**
 * `glance` opens the shell with the same rule as `takeoff`/`flying` (App.css groups the three),
 * and glance is the one pose a reduced-motion user ever sees, so its selector is the anchor.
 */
function openTransform(side: 'left' | 'right'): OpenTransform {
  const selector = `.mascot[data-mascot-state='glance'] .mascot-half--${side}`
  const body = requireCss(
    new RegExp(`\\.mascot\\[data-mascot-state='glance'\\]\\s+\\.mascot-half--${side}\\s*\\{([^}]*)\\}`),
    `the ${selector} open rule`,
  )
  const hit = body.match(/rotate\((-?[\d.]+)deg\)\s+translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/)
  if (!hit) throw new Error(`${selector} no longer carries "rotate(<a>deg) translate(<x>px, <y>px)"`)
  return { angle: Number(hit[1]), tx: Number(hit[2]), ty: Number(hit[3]), selector }
}

const OPEN_LEFT = openTransform('left')
const OPEN_RIGHT = openTransform('right')

const WING_BODY = requireCss(/\.mascot-hindwing\s*\{([^}]*)\}/, 'the .mascot-hindwing rule')
const WING_FILL_OPACITY = (() => {
  const hit = WING_BODY.match(/fill-opacity:\s*([\d.]+)/)
  if (!hit) throw new Error('.mascot-hindwing has no "fill-opacity: <n>"')
  return Number(hit[1])
})()

const FLAP_SCALE_Y = (() => {
  const body = requireCss(/@keyframes mascot-flap\s*\{[\s\S]*?50%\s*\{\s*transform:\s*scaleY\(([-\d.]+)\);/, '@keyframes mascot-flap scaleY')
  return Number(body)
})()

// --- A tiny affine toolkit. CSS `transform: f1 f2` composes as f1·f2 (rightmost applied first). ---

type Matrix = [number, number, number, number, number, number]

function rotate(deg: number): Matrix {
  const r = (deg * Math.PI) / 180
  const c = Math.cos(r)
  const s = Math.sin(r)
  return [c, s, -s, c, 0, 0]
}

function translate(x: number, y: number): Matrix {
  return [1, 0, 0, 1, x, y]
}

function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ]
}

function applyMatrix(p: Point, m: Matrix): Point {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]]
}

/** CSS transform about a transform-origin: p' = O + M·(p − O). */
function applyAboutOrigin(p: Point, m: Matrix, origin: Point): Point {
  const qx = p[0] - origin[0]
  const qy = p[1] - origin[1]
  return [origin[0] + m[0] * qx + m[2] * qy + m[4], origin[1] + m[1] * qx + m[3] * qy + m[5]]
}

/** The browser's fill-box origin: a percentage of the path's own tight bounding box, stroke excluded. */
function fillBoxOrigin(d: string, fraction: [number, number]): Point {
  const box = pathBounds(d)
  return [box.minX + fraction[0] * (box.maxX - box.minX), box.minY + fraction[1] * (box.maxY - box.minY)]
}

const LEFT_OPEN_MATRIX = multiply(rotate(OPEN_LEFT.angle), translate(OPEN_LEFT.tx, OPEN_LEFT.ty))
const RIGHT_OPEN_MATRIX = multiply(rotate(OPEN_RIGHT.angle), translate(OPEN_RIGHT.tx, OPEN_RIGHT.ty))
const LEFT_ORIGIN = fillBoxOrigin(ELYTRON_D.left, LEFT_ORIGIN_PCT)
const RIGHT_ORIGIN = fillBoxOrigin(ELYTRON_D.right, RIGHT_ORIGIN_PCT)

type Shape = readonly Point[]

function closedSilhouette(): Shape[] {
  return [SILHOUETTE[0], SILHOUETTE[1], SILHOUETTE[2]]
}

function openSilhouette(): Shape[] {
  return [
    SILHOUETTE[0].map((p) => applyAboutOrigin(p, LEFT_OPEN_MATRIX, LEFT_ORIGIN)),
    SILHOUETTE[1].map((p) => applyAboutOrigin(p, RIGHT_OPEN_MATRIX, RIGHT_ORIGIN)),
    SILHOUETTE[2],
  ]
}

/**
 * takeoff, flying and glance share the open half transform; idle, tapped and landing keep the
 * closed shell (landing transitions back to it, and its art animation is a whole-art move). The
 * hindwings never enter this set: they paint at partial alpha, which is decided in its own test.
 */
const OPEN_STATES = ['takeoff', 'flying', 'glance'] as const
const CLOSED_STATES = ['idle', 'tapped', 'landing'] as const

function silhouetteFor(state: string): Shape[] {
  return (OPEN_STATES as readonly string[]).includes(state) ? openSilhouette() : closedSilhouette()
}

function fractions(silhouette: Shape[]): Array<{ d: string; visible: number }> {
  return LEGS.map((d) => ({ d, visible: visibleFractionAgainst(d, silhouette) }))
}

function table(name: string, rows: Array<{ d: string; visible: number }>): string {
  return `[${name}] ` + rows.map((r, i) => `L${i + 1}=${(r.visible * 100).toFixed(2)}%`).join(' ')
}

describe('Mascot animated shell states', () => {
  it('parses the shipped transforms out of App.css and honours transform-box: fill-box', () => {
    expect(HALF_IS_FILL_BOX, '.mascot-half lost "transform-box: fill-box"').toBe(true)
    // Origins are percentages of each half's own box, per the two shipped rules.
    expect(LEFT_ORIGIN_PCT[0]).toBeCloseTo(1, 6)
    expect(RIGHT_ORIGIN_PCT[0]).toBeCloseTo(0, 6)
    expect(LEFT_ORIGIN_PCT[1]).toBeCloseTo(0.08, 6)
    expect(RIGHT_ORIGIN_PCT[1]).toBeCloseTo(0.08, 6)
    // The open angle/translation were found (non-finite would mean the rule changed shape).
    for (const t of [OPEN_LEFT, OPEN_RIGHT]) {
      expect(Number.isFinite(t.angle), `${t.selector} angle`).toBe(true)
      expect(Number.isFinite(t.tx), `${t.selector} tx`).toBe(true)
      expect(Number.isFinite(t.ty), `${t.selector} ty`).toBe(true)
    }
    // The flap the brief names is a wing scale, strictly between folded and full.
    expect(FLAP_SCALE_Y).toBeGreaterThan(0)
    expect(FLAP_SCALE_Y).toBeLessThan(1)
  })

  it('reproduces the closed shell the mark guard already pinned', () => {
    // Same shapes, same ray cast: the animated guard's "closed" must equal the shipped guard.
    for (const { d, visible } of fractions(closedSilhouette())) {
      expect(visible, `closed ${d}`).toBeCloseTo(visibleFraction(d), 12)
    }
  })

  it('actually applies the hinge: opening the shell moves several legs', () => {
    const closed = fractions(closedSilhouette())
    const open = fractions(openSilhouette())
    const moved = closed.filter((row, i) => Math.abs(row.visible - open[i].visible) > 0.1)
    expect(
      moved.length,
      `open and closed measured identically — the transform was not applied\n${table('closed', closed)}\n${table('open', open)}`,
    ).toBeGreaterThanOrEqual(2)
  })

  it('records where the shipped animated states fall under the 45% floor (#103-I)', () => {
    for (const state of CLOSED_STATES) {
      const rows = fractions(silhouetteFor(state))
      // eslint-disable-next-line no-console
      console.log(table(state, rows))
      const buried = rows.filter((r) => r.visible < VISIBLE_FLOOR)
      expect(buried, `${state} is a closed shell but buries ${buried.map((b) => b.d).join(', ')}`).toEqual([])
    }

    const shippedBelowFloor: string[][] = []
    for (const state of OPEN_STATES) {
      const rows = fractions(silhouetteFor(state))
      // eslint-disable-next-line no-console
      console.log(table(state, rows))
      shippedBelowFloor.push(rows.filter((r) => r.visible < VISIBLE_FLOOR).map((r) => r.d))
    }

    // The open pose is the same hinge in all three states, so it buries the same legs.
    for (const below of shippedBelowFloor) {
      expect(below, 'the open shell must bury the identical legs in takeoff/flying/glance').toEqual([
        'M48 101 L43 110',
        'M80 101 L85 110',
      ])
    }

    // This is the finding, not a pass: two rear legs are under the floor the mark guard enforces.
    const worst = Math.min(...fractions(openSilhouette()).map((r) => r.visible))
    expect(worst, 'the worst open-state leg').toBeLessThan(VISIBLE_FLOOR)
  })

  it('excludes the hindwings as occluders because their paint is translucent', () => {
    // The decision: a 0.38-alpha fill is not "not rendered", but it is not an opaque occluder
    // either — the legs read through it — so it stays out of the silhouette.
    const translucent = (alpha: number): boolean => alpha > 0 && alpha < 1
    expect(WING_FILL_OPACITY, `.mascot-hindwing fill-opacity ${WING_FILL_OPACITY}`).toBeGreaterThan(0)
    expect(WING_FILL_OPACITY, `.mascot-hindwing fill-opacity ${WING_FILL_OPACITY}`).toBeLessThan(1)
    expect(translucent(WING_FILL_OPACITY), 'shipped wing paint must be translucent').toBe(true)
    // Predicate control: it must reject an opaque fill, or "exclude because translucent" is empty.
    expect(translucent(1), 'the predicate would call opaque paint translucent').toBe(false)
    expect(translucent(0.38), 'the predicate rejects known-translucent paint').toBe(true)
  })

  it('proves a whole-art scale leaves every leg fraction invariant', () => {
    // The phase animations transform the whole art (legs and occluders together). A shared affine
    // maps every sample the same way, so the coverage fraction cannot change — provided both sides
    // really receive the same map. This is what lets the flight animation be ignored.
    const art: Matrix = multiply(translate(0, 2), [1.08, 0, 0, 0.9, 0, 0])
    const scaledSilhouette = closedSilhouette().map((shape) => shape.map((p) => applyMatrix(p, art)))
    for (const d of LEGS) {
      const [ax, ay, bx, by] = legEndpoints(d)
      const [sax, say] = applyMatrix([ax, ay], art)
      const [sbx, sby] = applyMatrix([bx, by], art)
      const scaled = fractionAlongSegment(sax, say, sbx, sby, scaledSilhouette)
      expect(scaled, `${d} under a whole-art scale`).toBeCloseTo(visibleFraction(d), 9)
    }
  })

  it('anti-vacuity: scaling only the occluders does move the fractions', () => {
    // The twin of the invariance proof: if the legs alone are held and the shell grows, coverage
    // must change — otherwise the sampler sees nothing and the invariance above is an artefact.
    const grow: Matrix = [1.2, 0, 0, 1.2, 0, 0]
    const grown = closedSilhouette().map((shape) => shape.map((p) => applyMatrix(p, grow)))
    const moved = LEGS.filter((d) => Math.abs(visibleFractionAgainst(d, grown) - visibleFraction(d)) > 0.02)
    expect(moved.length, 'growing the shell alone changed no leg — the sampler is not measuring').toBeGreaterThan(0)
  })

  it('anti-vacuity: an inverted hinge buries the front legs past the ceiling', () => {
    // Swap the shipped hinge signs: -44/+44 becomes +44/-44, so the halves swing the other way and
    // close over the front legs. If this does not bury them, the applyAbout/transform path is wrong.
    const wrongLeft = multiply(rotate(-OPEN_LEFT.angle), translate(OPEN_LEFT.tx, OPEN_LEFT.ty))
    const wrongRight = multiply(rotate(-OPEN_RIGHT.angle), translate(OPEN_RIGHT.tx, OPEN_RIGHT.ty))
    const inverted: Shape[] = [
      SILHOUETTE[0].map((p) => applyAboutOrigin(p, wrongLeft, LEFT_ORIGIN)),
      SILHOUETTE[1].map((p) => applyAboutOrigin(p, wrongRight, RIGHT_ORIGIN)),
      SILHOUETTE[2],
    ]
    const frontLegs = LEGS.filter((d) => legEndpoints(d)[1] < 70)
    expect(frontLegs.length, 'expected the two high-rooted front legs').toBe(2)
    const buried = Math.min(...frontLegs.map((d) => visibleFractionAgainst(d, inverted)))
    expect(buried, 'an inverted hinge must bury the front legs or the transform path is not measuring').toBeLessThanOrEqual(
      BURIED_CEILING,
    )
  })
})