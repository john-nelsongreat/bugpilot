/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const appCss = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')

function fillTokens(rule: string): string[] {
  const block = appCss.match(new RegExp(`^\\.${rule}\\s*\\{([^}]*)\\}`, 'm'))
  if (!block) throw new Error(`Missing .${rule} rule in App.css`)
  return [...block[1].matchAll(/fill:\s*var\((--[\w-]+)\)/g)].map(
    (match) => match[1],
  )
}

type Tokens = Record<string, string>

function readTokens(selector: string): Tokens {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const block = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  if (!block) throw new Error(`Missing ${selector} block in index.css`)

  const tokens: Tokens = {}
  for (const match of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens[match[1]] = match[2].trim()
  }
  return tokens
}

function channel(value: number): number {
  const srgb = value / 255
  return srgb <= 0.03928
    ? srgb / 12.92
    : Math.pow((srgb + 0.055) / 1.055, 2.4)
}

function luminance(hex: string): number {
  const digits = hex.replace('#', '')
  const full =
    digits.length === 3
      ? digits
          .split('')
          .map((digit) => digit + digit)
          .join('')
      : digits
  if (!/^[0-9a-f]{6}$/i.test(full)) {
    throw new Error(`Expected a hex colour, received "${hex}"`)
  }
  const [r, g, b] = [0, 2, 4].map((offset) =>
    channel(parseInt(full.slice(offset, offset + 2), 16)),
  )
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(foreground: string, background: string): number {
  const a = luminance(foreground)
  const b = luminance(background)
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return (lighter + 0.05) / (darker + 0.05)
}

type Pair = {
  label: string
  foreground: string
  background: string
  minimum: number
}

const textPairs: Pair[] = [
  { label: 'body text on page', foreground: '--ink', background: '--bg', minimum: 4.5 },
  { label: 'body text on surface', foreground: '--ink', background: '--surface', minimum: 4.5 },
  { label: 'body text on raised surface', foreground: '--ink', background: '--surface-raised', minimum: 4.5 },
  { label: 'secondary text on page', foreground: '--ink-soft', background: '--bg', minimum: 4.5 },
  { label: 'secondary text on surface', foreground: '--ink-soft', background: '--surface', minimum: 4.5 },
  { label: 'secondary text on raised surface', foreground: '--ink-soft', background: '--surface-raised', minimum: 4.5 },
  { label: 'muted text on page', foreground: '--ink-muted', background: '--bg', minimum: 4.5 },
  { label: 'muted text on surface', foreground: '--ink-muted', background: '--surface', minimum: 4.5 },
  { label: 'muted text on raised surface', foreground: '--ink-muted', background: '--surface-raised', minimum: 4.5 },
  { label: 'muted text on sunken surface', foreground: '--ink-muted', background: '--surface-sunken', minimum: 4.5 },
  { label: 'accent text on page', foreground: '--accent-text', background: '--bg', minimum: 4.5 },
  { label: 'accent text on surface', foreground: '--accent-text', background: '--surface', minimum: 4.5 },
  { label: 'accent text on sunken surface', foreground: '--accent-text', background: '--surface-sunken', minimum: 4.5 },
  { label: 'accent text on accent soft', foreground: '--accent-text', background: '--accent-soft', minimum: 4.5 },
  { label: 'primary button label', foreground: '--accent-ink', background: '--accent', minimum: 4.5 },
  { label: 'primary button hover label', foreground: '--accent-ink', background: '--accent-hover', minimum: 4.5 },
  { label: 'danger text on page', foreground: '--danger', background: '--bg', minimum: 4.5 },
  { label: 'danger text on surface', foreground: '--danger', background: '--surface', minimum: 4.5 },
  { label: 'danger text on raised surface', foreground: '--danger', background: '--surface-raised', minimum: 4.5 },
  { label: 'danger text on danger soft', foreground: '--danger', background: '--danger-soft', minimum: 4.5 },
  { label: 'danger button label', foreground: '--danger-ink', background: '--danger-fill', minimum: 4.5 },
  { label: 'danger button hover label', foreground: '--danger-ink', background: '--danger-fill-hover', minimum: 4.5 },
  { label: 'panel text', foreground: '--panel-ink', background: '--panel', minimum: 4.5 },
  { label: 'panel muted text', foreground: '--panel-muted', background: '--panel', minimum: 4.5 },
  { label: 'code text', foreground: '--code-ink', background: '--code-bg', minimum: 4.5 },
  { label: 'disabled text', foreground: '--disabled-ink', background: '--disabled-bg', minimum: 4.5 },
  { label: 'low severity badge', foreground: '--tone-low', background: '--surface-sunken', minimum: 4.5 },
  { label: 'medium severity badge', foreground: '--tone-medium', background: '--surface-sunken', minimum: 4.5 },
  { label: 'high severity badge', foreground: '--tone-high', background: '--surface-sunken', minimum: 4.5 },
  { label: 'critical severity badge', foreground: '--tone-critical', background: '--surface-sunken', minimum: 4.5 },
  { label: 'open status badge', foreground: '--tone-open', background: '--surface-sunken', minimum: 4.5 },
  { label: 'in progress status badge', foreground: '--tone-progress', background: '--surface-sunken', minimum: 4.5 },
  { label: 'resolved status badge', foreground: '--tone-resolved', background: '--surface-sunken', minimum: 4.5 },
  { label: 'closed status badge', foreground: '--tone-closed', background: '--surface-sunken', minimum: 4.5 },
]

const uiPairs: Pair[] = [
  { label: 'strong border on surface', foreground: '--line-strong', background: '--surface', minimum: 3 },
  { label: 'strong border on raised surface', foreground: '--line-strong', background: '--surface-raised', minimum: 3 },
  { label: 'accent line on sunken surface', foreground: '--accent-line', background: '--surface-sunken', minimum: 3 },
  { label: 'focus ring on page', foreground: '--focus', background: '--bg', minimum: 3 },
  { label: 'focus ring on surface', foreground: '--focus', background: '--surface', minimum: 3 },
  { label: 'focus ring on raised surface', foreground: '--focus', background: '--surface-raised', minimum: 3 },
]

const requiredTokens = [
  '--amber',
  '--gold',
  '--slate',
  '--bg',
  '--surface',
  '--surface-raised',
  '--surface-sunken',
  '--ink',
  '--ink-soft',
  '--ink-muted',
  '--line-strong',
  '--accent',
  '--accent-hover',
  '--accent-soft',
  '--accent-ink',
  '--accent-text',
  '--accent-line',
  '--focus',
  '--danger',
  '--danger-fill',
  '--danger-fill-hover',
  '--danger-ink',
  '--danger-soft',
  '--panel',
  '--panel-ink',
  '--panel-muted',
  '--code-bg',
  '--code-ink',
  '--disabled-bg',
  '--disabled-ink',
  '--tone-low',
  '--tone-medium',
  '--tone-high',
  '--tone-critical',
  '--tone-open',
  '--tone-progress',
  '--tone-resolved',
  '--tone-closed',
]

const themes = [
  {
    name: 'light',
    selector: ':root',
    expected: {
      '--amber': '#FFBF00',
      '--gold': '#F4D700',
      '--slate': '#425262',
      '--bg': '#FFF8E0',
      '--surface': '#FFF6CB',
      '--accent': '#FFBF00',
    },
  },
  {
    name: 'dark',
    selector: ":root[data-theme='dark']",
    expected: {
      '--amber': '#FFBF00',
      '--gold': '#F4D700',
      '--slate': '#425262',
      '--bg': '#262626',
      '--surface': '#1F1F1F',
      '--accent': '#FFBF00',
    },
  },
]

describe.each(themes)('$name theme tokens', ({ selector, expected }) => {
  const tokens = readTokens(selector)

  it('defines the amber identity and page tokens', () => {
    for (const [name, value] of Object.entries(expected)) {
      expect(tokens[name]?.toUpperCase(), `${name} token`).toBe(value)
    }
  })

  it('defines every token used by the contrast checks', () => {
    const missing = requiredTokens.filter((name) => !tokens[name])
    expect(missing, 'missing tokens').toEqual([])
  })

  it('meets WCAG AA for text and badge colours', () => {
    const failures = textPairs.flatMap(({ label, foreground, background, minimum }) => {
      const fg = tokens[foreground]
      const bg = tokens[background]
      if (!fg || !bg) {
        return [`${label}: missing ${!fg ? foreground : background}`]
      }
      const ratio = contrast(fg, bg)
      return ratio >= minimum
        ? []
        : [`${label}: ${ratio.toFixed(2)}:1 (needs ${minimum}:1)`]
    })
    expect(failures, failures.join('\n')).toEqual([])
  })

  it('meets WCAG AA for borders and focus rings', () => {
    const failures = uiPairs.flatMap(({ label, foreground, background, minimum }) => {
      const fg = tokens[foreground]
      const bg = tokens[background]
      if (!fg || !bg) {
        return [`${label}: missing ${!fg ? foreground : background}`]
      }
      const ratio = contrast(fg, bg)
      return ratio >= minimum
        ? []
        : [`${label}: ${ratio.toFixed(2)}:1 (needs ${minimum}:1)`]
    })
    expect(failures, failures.join('\n')).toEqual([])
  })

  it('keeps the mascot face fill readable against the page', () => {
    const page = tokens['--bg']
    if (!page) throw new Error('missing --bg token')
    const failures: string[] = []
    for (const rule of ['mascot-head', 'mascot-pronotum']) {
      for (const tokenName of fillTokens(rule)) {
        const value = tokens[tokenName]
        if (!value) {
          failures.push(`${rule}: unknown token ${tokenName}`)
          continue
        }
        const ratio = contrast(value, page)
        if (ratio < 3) {
          failures.push(
            `${selector} ${rule}: ${tokenName} on --bg is ${ratio.toFixed(2)}:1 (needs 3:1)`,
          )
        }
      }
    }
    expect(failures, failures.join('\n')).toEqual([])
  })
})

function transitionProps(className: string): string[] {
  const block = appCss.match(new RegExp(`^\\.${className}\\s*\\{([^}]*)\\}`, 'm'))
  if (!block) throw new Error(`Missing .${className} rule in App.css`)
  const decl = block[1].match(/transition:\s*([^;]*);/)
  if (!decl) return []
  return decl[1]
    .split(',')
    .map((part) => part.trim().split(/\s+/)[0])
    .filter((prop) => prop.length > 0 && prop !== 'none' && prop !== 'all')
}

function expand(hex: string): [number, number, number] {
  const digits = hex.replace('#', '')
  const full =
    digits.length === 3
      ? digits
          .split('')
          .map((digit) => digit + digit)
          .join('')
      : digits
  if (!/^[0-9a-f]{6}$/i.test(full)) {
    throw new Error(`Expected a hex colour, received "${hex}"`)
  }
  return [0, 2, 4].map((offset) => parseInt(full.slice(offset, offset + 2), 16)) as [
    number,
    number,
    number,
  ]
}

// Browsers interpolate a transition in the sRGB channel space of the two
// declarations, which is what the painted-frame probe recorded mid-flip.
function blend(from: string, to: string, t: number): string {
  const a = expand(from)
  const b = expand(to)
  return (
    '#' +
    a
      .map((start, i) =>
        Math.round(start + (b[i] - start) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}

const TEXT_FLOOR = 4.5
const STEPS = 40

function worstAlong(
  fromFg: string,
  toFg: string,
  fromBg: string,
  toBg: string,
  animated: string[],
): number {
  let worst = Infinity
  for (let i = 0; i <= STEPS; i += 1) {
    const t = i / STEPS
    const fg = animated.includes('color') ? blend(fromFg, toFg, t) : toFg
    const bg = animated.includes('background-color')
      ? blend(fromBg, toBg, t)
      : toBg
    const ratio = contrast(fg, bg)
    if (ratio < worst) worst = ratio
  }
  return worst
}

describe('nav-link text along its declared transition', () => {
  const light = readTokens(':root')
  const dark = readTokens(":root[data-theme='dark']")
  const animated = transitionProps('nav-link')

  it('grades a real transition path, not a rest state', () => {
    expect(transitionProps('sidebar'), '.sidebar must not animate its backdrop').toEqual([])
    expect(animated.length, 'nav-link transition declarations').toBeGreaterThan(0)
  })

  it(`stays at or above ${TEXT_FLOOR}:1 while the theme flips`, () => {
    const paths = [
      {
        label: 'light -> dark',
        fromFg: light['--ink-soft'],
        toFg: dark['--ink-soft'],
        bg: dark['--surface'],
      },
      {
        label: 'dark -> light',
        fromFg: dark['--ink-soft'],
        toFg: light['--ink-soft'],
        bg: light['--surface'],
      },
    ]
    const failures = paths.map(({ label, fromFg, toFg, bg }) => {
      const worst = worstAlong(fromFg, toFg, bg, bg, animated)
      return worst >= TEXT_FLOOR
        ? null
        : `${label}: ${worst.toFixed(2)}:1 mid-transition (needs ${TEXT_FLOOR}:1)`
    })
    expect(failures.filter(Boolean), failures.filter(Boolean).join('\n')).toEqual([])
  })

  it(`stays at or above ${TEXT_FLOOR}:1 while a hover animates`, () => {
    const failures = [light, dark].flatMap((tokens, i) => {
      const worst = worstAlong(
        tokens['--ink-soft'],
        tokens['--ink'],
        tokens['--surface-raised'],
        tokens['--surface-sunken'],
        animated,
      )
      return worst >= TEXT_FLOOR
        ? []
        : [`${i === 0 ? 'light' : 'dark'} hover: ${worst.toFixed(2)}:1 (needs ${TEXT_FLOOR}:1)`]
    })
    expect(failures, failures.join('\n')).toEqual([])
  })
})
