import { describe, expect, it } from 'vitest'
import { detectLanguage } from '../archive/classify'
import { buildLineStarts } from './context'
import { ruleById } from './registry'
import type { RuleFile } from './types'

function makeFile(path: string, text: string): RuleFile {
  const detection = detectLanguage(path, text)
  return {
    file: path,
    language: detection.language,
    languageSource: detection.source,
    encoding: 'utf-8',
    text,
    lines: text.split('\n'),
    lineStarts: buildLineStarts(text),
  }
}

function hits(ruleId: string, path: string, text: string) {
  const rule = ruleById(ruleId)
  if (!rule) throw new Error(`missing rule ${ruleId}`)
  return rule.check(makeFile(path, text))
}

// The fixture corpus is linted, and a linter forbids the very call this rule hunts. These cases
// keep the unqualified `eval(` shapes pinned where a string literal is invisible to the linter.
describe('javascript/TypeScript rule: dynamic code execution', () => {
  const id = 'bugpilot/javascript/dynamic-code-execution'

  it('reports a bare eval of a runtime value', () => {
    const [hit] = hits(id, 'src/loader.js', 'function run(source) {\n  eval(source)\n}\n')
    expect(hit?.message).toMatch(/eval\(\) is called/)
    expect(hit?.range.startLine).toBe(2)
  })

  it('stays quiet on a bare eval of a static string literal', () => {
    expect(hits(id, 'src/loader.js', "function run() {\n  eval('1 + 1')\n}\n")).toHaveLength(0)
  })

  it('reports the same call reached through the window receiver', () => {
    const [hit] = hits(id, 'src/loader.ts', 'export function run(source: string): void {\n  window.eval(source)\n}\n')
    expect(hit?.range.startLine).toBe(2)
  })

  it('does not fire on the word eval inside a comment or a string literal', () => {
    expect(hits(id, 'src/loader.js', '// eval(source) is unsafe\nconst ok = 1\n')).toHaveLength(0)
    expect(hits(id, 'src/loader.js', "const label = 'eval(source)'\nexport default label\n")).toHaveLength(0)
  })
})
