/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import App from '../App'

const appCss = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')

function renderHome() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <App />
    </MemoryRouter>,
  )
}

/**
 * Every `.hero*` rule block the stylesheet declares, keyed by selector. The
 * acceptance checks below read the shipped CSS rather than the component so a
 * later edit that reintroduces an animation or an unmeasured colour is caught
 * by the same gate as the original implementation.
 */
function heroRules(): Record<string, string> {
  const found: Record<string, string> = {}
  for (const match of appCss.matchAll(/^(\.hero[\w-]*)\s*\{([^}]*)\}/gm)) {
    found[match[1]] = match[2]
  }
  return found
}

// Colour pairs contrast.test.ts already proves meet WCAG AA in both themes. The
// hero is limited to them so its legibility is measured, not eyeballed.
const MEASURED_FOREGROUND = [
  '--ink',
  '--ink-soft',
  '--ink-muted',
  '--accent-text',
  '--danger',
  '--panel-ink',
  '--panel-muted',
  '--code-ink',
]
const MEASURED_BACKGROUND = [
  '--bg',
  '--surface',
  '--surface-raised',
  '--surface-sunken',
]

describe('dashboard hero band (#80-HOME)', () => {
  it('states the local-first positioning above the page title', () => {
    const { container } = renderHome()
    const hero = container.querySelector<HTMLElement>('.hero')
    const head = container.querySelector<HTMLElement>('.page-head')

    expect(hero, 'the hero band must sit inside the dashboard route').not.toBeNull()
    expect(head, 'the page head must stay rendered').not.toBeNull()
    expect(hero).toHaveTextContent(
      'Find, track and clear bugs without your code ever leaving this device.',
    )
    expect(hero).toHaveTextContent('Local-first triage')

    const band = hero as HTMLElement
    const pageHead = head as HTMLElement
    expect(
      band.compareDocumentPosition(pageHead) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the hero must precede the page head',
    ).toBeTruthy()
  })

  it('supports the claim with the engines that actually run in the tab', () => {
    const { container } = renderHome()
    const hero = container.querySelector<HTMLElement>('.hero')

    expect(hero).toHaveTextContent(
      'BugPilot runs the analyzer, Ruff and tree-sitter in your browser. No uploads. No accounts.',
    )
  })

  it('keeps the display line out of the heading tree so Overview stays the only h1', () => {
    const { container } = renderHome()
    const headings = screen.getAllByRole('heading', { level: 1 })

    expect(headings).toHaveLength(1)
    expect(headings[0]).toHaveTextContent('Overview')

    const hero = container.querySelector<HTMLElement>('.hero')
    expect(
      within(hero as HTMLElement).queryAllByRole('heading'),
      'the hero may not introduce a heading',
    ).toHaveLength(0)
    expect(
      container.querySelector<HTMLElement>('.hero-title')?.tagName,
    ).toBe('P')
  })

  it('routes the hero action to a page that already exists', () => {
    const { container } = renderHome()
    const hero = container.querySelector<HTMLElement>('.hero')
    expect(hero).not.toBeNull()

    const analyze = within(hero as HTMLElement).getByRole('link', {
      name: 'Analyze a project',
    })

    expect(analyze).toHaveAttribute('href', '/analyze')
  })

  it('does not repeat the actions the shell and page head already own', () => {
    const { container } = renderHome()
    const hero = container.querySelector<HTMLElement>('.hero')
    expect(hero).not.toBeNull()

    // #80-DESIGN section 0 forbids duplicating AppLayout's own actions, and the
    // page head directly below the hero already carries this label, so a third
    // copy in the hero would be noise. Section 2 lists it as a secondary CTA;
    // the two clauses conflict and section 0 wins here.
    expect(
      within(hero as HTMLElement).queryByRole('link', { name: 'Report a bug' }),
    ).toBeNull()
    expect(
      screen.getAllByRole('link', { name: 'Report a bug' }).length,
      'the label must stay exactly where it already was',
    ).toBe(2)
  })

  it('adds no landmark region beside the one the dashboard already owns', () => {
    renderHome()

    expect(screen.getAllByRole('region').map((el) => el.getAttribute('aria-label') ?? el.getAttribute('aria-labelledby'))).toEqual([
      'recent-reports-heading',
    ])
  })

  it('brings no image or network asset into the page', () => {
    const { container } = renderHome()
    const hero = container.querySelector<HTMLElement>('.hero')

    expect(
      (hero?.textContent ?? '').trim().length,
      'the sampled hero must not be empty',
    ).toBeGreaterThan(0)
    expect(
      hero?.querySelectorAll('img, picture, source, video, iframe, embed, object'),
    ).toHaveLength(0)
    const rules = heroRules()

    expect(Object.keys(rules).length, 'the asset check needs hero rules').toBeGreaterThan(0)
    for (const [selector, body] of Object.entries(rules)) {
      expect(body, `${selector} must not fetch a url()`).not.toMatch(/url\(/)
    }
  })

  it('declares no motion of its own', () => {
    const rules = heroRules()

    expect(Object.keys(rules).length, 'the hero needs styled rules').toBeGreaterThan(0)
    const animating = Object.entries(rules)
      .filter(([, body]) => /\banimation(-name)?\s*:/.test(body))
      .map(([selector]) => selector)

    expect(animating, 'hero rules must not animate').toEqual([])
    expect(appCss, 'no keyframes may target the hero').not.toMatch(
      /@keyframes[^{]*hero/i,
    )
  })

  it('pins the hero to content-driven height with no fixed vertical sizing', () => {
    const rules = heroRules()

    expect(Object.keys(rules).length, 'the shape check needs hero rules').toBeGreaterThan(0)
    // jsdom cannot measure layout, so the section 3 fold budget (~160px above
    // the stat strip) is only honest if the stylesheet never pins the band's
    // vertical size; a min-height here would silently reintroduce a tall hero.
    const offenders = Object.entries(rules)
      .filter(([, body]) =>
        /(^|[\s;])(min-height|max-height|height|aspect-ratio|padding(-top|-bottom)?)\s*:/.test(
          body,
        ),
      )
      .map(([selector]) => selector)

    expect(offenders, 'hero rules must not fix vertical size').toEqual([])
  })

  it('colours the hero only with pairs the contrast gate already measures', () => {
    const rules = heroRules()
    const offenders: string[] = []
    const sampled: string[] = []

    for (const [selector, body] of Object.entries(rules)) {
      for (const match of body.matchAll(
        /(background-color|background|color)\s*:\s*([^;]+);/g,
      )) {
        sampled.push(`${selector} ${match[1]}`)
        for (const token of match[2].matchAll(/var\((--[\w-]+)\)/g)) {
          const allowed =
            match[1] === 'color' ? MEASURED_FOREGROUND : MEASURED_BACKGROUND
          if (!allowed.includes(token[1])) {
            offenders.push(`${selector}: ${match[1]}: ${token[1]}`)
          }
        }
      }
    }

    // Without a sampled declaration the loop above proves nothing, so the two
    // text-bearing rules are required to state their own colour.
    for (const selector of ['.hero-title', '.hero-lede']) {
      expect(
        sampled.includes(`${selector} color`),
        `${selector} must declare a colour for the gate to measure`,
      ).toBe(true)
    }
    expect(offenders, offenders.join('\n')).toEqual([])
  })

  it('carries none of the reference product wording', () => {
    const { container } = renderHome()
    const text = container.textContent ?? ''

    for (const phrase of [
      'Collaborate with Intelligence',
      'Ship Faster',
      'Pixel Pal',
      'Intelligent Green',
    ]) {
      expect(text, `the page must not echo ${phrase}`).not.toContain(phrase)
    }
  })
})
