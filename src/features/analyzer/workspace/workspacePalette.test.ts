/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The Version 2 workspace paints with classes the shipped contrast test has never seen, so this
 * file keeps that palette honest in the one way a static check can: every colour the workspace
 * declares must be a design token that both themes define. A literal here would silently drop out
 * of the light/dark contract, and a misspelt token would paint nothing at all.
 */

const appCss = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
const indexCss = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')

interface Rule {
  selector: string
  /** 0 for a top-level rule, greater than 0 inside an at-rule such as a media query. */
  depth: number
  body: string
}

/**
 * Brace-matching scan rather than a line anchor, because the workspace palette deliberately lives
 * inside `@media` blocks. An anchor such as `^\.ws-x\s*\{` cannot see an indented rule, which is how
 * the repo's own CSS guards once missed a breakpoint.
 */
function cssRules(source: string): Rule[] {
  const rules: Rule[] = []
  let buffer = ''
  const stack: string[] = []
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') {
      stack.push(buffer.trim())
      buffer = ''
      continue
    }
    if (char === '}') {
      const body = buffer
      buffer = ''
      const prelude = stack.pop() ?? ''
      if (!prelude.startsWith('@')) rules.push({ selector: prelude, depth: stack.length, body })
      continue
    }
    if (char === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2)
      index = end === -1 ? source.length : end + 1
      continue
    }
    if (char === ';' && stack.length === 0) {
      buffer = ''
      continue
    }
    buffer += char
  }
  return rules
}

function declarations(body: string): { property: string; value: string }[] {
  const found: { property: string; value: string }[] = []
  for (const part of body.split(';')) {
    const match = /^\s*([a-z-]+)\s*:\s*([\s\S]*)$/.exec(part)
    if (match) found.push({ property: match[1], value: match[2].trim() })
  }
  return found
}

const COLOUR_PROPERTIES = new Set([
  'color',
  'background',
  'background-color',
  'border',
  'border-color',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'outline',
  'outline-color',
  'box-shadow',
  'fill',
  'stroke',
  'text-decoration-color',
  'caret-color',
  'accent-color',
])

const LITERAL_COLOUR =
  /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\b(white|black|red|blue|green|gray|grey|yellow|orange|purple|pink)\b/i

function tokenNames(value: string): string[] {
  return [...value.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1])
}

/** The colour problems in one set of rules, reported as sentences so a failure reads as a list. */
function colourProblems(rules: readonly Rule[]): string[] {
  const problems: string[] = []
  for (const rule of rules) {
    for (const { property, value } of declarations(rule.body)) {
      if (!COLOUR_PROPERTIES.has(property)) continue
      if (LITERAL_COLOUR.test(value)) {
        problems.push(`${rule.selector} { ${property}: ${value} } uses a literal colour`)
        continue
      }
      // Strip every token reference and size; what is left must be a keyword, not a colour.
      const rest = value.replace(/var\(--[\w-]+(?:,[^)]*)?\)/g, '').trim()
      if (rest === '' || /^(none|transparent|currentcolor|inherit|initial|unset|revert|inset)$/i.test(rest)) {
        continue
      }
      const withoutUnits = rest.replace(/[-\d.]+(?:px|rem|em|%|vh|svh|vw|deg)?/g, '').trim()
      if (withoutUnits !== '' && !/^[a-z-]*$/i.test(withoutUnits)) {
        problems.push(`${rule.selector} { ${property}: ${value} } is not a token-based colour`)
      }
    }
  }
  return problems
}

function definedTokens(selector: string): Set<string> {
  const rule = cssRules(indexCss).find((candidate) => candidate.selector === selector)
  if (!rule) throw new Error(`Missing ${selector} block in index.css`)
  return new Set(declarations(rule.body).map((entry) => entry.property).filter((name) => name.startsWith('--')))
}

const workspaceRules = cssRules(appCss).filter((rule) => /\.ws-/.test(rule.selector))

describe('workspace palette', () => {
  it('sees the workspace rules, including the ones nested in a media query', () => {
    expect(workspaceRules.length).toBeGreaterThan(0)
    // The responsive half of the layout is inside @media; an anchored regex would read zero rules
    // and the rest of this file would grade nothing.
    expect(workspaceRules.filter((rule) => rule.depth > 0).length).toBeGreaterThan(0)
  })

  it('declares colours only through design tokens', () => {
    expect(colourProblems(workspaceRules), colourProblems(workspaceRules).join('\n')).toEqual([])
  })

  it('references only tokens that resolve in both themes', () => {
    const light = definedTokens(':root')
    const dark = definedTokens(":root[data-theme='dark']")
    const missing: string[] = []
    for (const rule of workspaceRules) {
      for (const { property, value } of declarations(rule.body)) {
        for (const token of tokenNames(value)) {
          // A token defined only in :root still resolves under the dark theme, which only overrides.
          if (!light.has(token)) {
            missing.push(`${rule.selector} { ${property} } -> ${token} is defined by neither theme`)
            continue
          }
          // A colour token that only the light theme defines would paint a light value on a dark
          // canvas, and no contrast check would ever look at it. Font and spacing tokens are
          // deliberately theme-neutral, so they are exempt from this half.
          if (COLOUR_PROPERTIES.has(property) && !dark.has(token)) {
            missing.push(`${rule.selector} { ${property} } -> ${token} is not defined by the dark theme`)
          }
        }
      }
    }
    expect(missing, missing.join('\n')).toEqual([])
  })

  it('flags a literal colour and a token that no theme defines', () => {
    // Positive controls: the two checks above must be able to fail, and they must fail on a rule
    // that is nested in a media query like the real responsive rules are.
    const planted = cssRules('.ws-probe { color: #123456; background: var(--no-such-token); }\n@media (max-width: 900px) { .ws-probe { border: 1px solid rgb(1 2 3); } }')
    expect(planted.length).toBe(2)
    expect(planted[1].depth).toBe(1)
    expect(colourProblems(planted)).toEqual([
      '.ws-probe { color: #123456 } uses a literal colour',
      '.ws-probe { border: 1px solid rgb(1 2 3) } uses a literal colour',
    ])
    const light = definedTokens(':root')
    expect(tokenNames('var(--no-such-token)').every((token) => !light.has(token))).toBe(true)
  })
})
