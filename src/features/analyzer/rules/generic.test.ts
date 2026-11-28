import { describe, expect, it } from 'vitest'
import { detectLanguage } from '../archive/classify'
import { buildLineStarts } from './context'
import { ruleById, rulesForLanguage } from './registry'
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

describe('generic rule: merge-conflict markers', () => {
  const id = 'bugpilot/generic/merge-conflict-markers'

  it('reports one finding for a complete conflict block', () => {
    const text = [
      'const a = 1',
      '<<<<<<< HEAD',
      'const b = 2',
      '=======',
      'const b = 3',
      '>>>>>>> feature',
      'const c = 4',
    ].join('\n')
    const [hit] = hits(id, 'src/app.js', text)

    expect(hit.message).toMatch(/conflict/i)
    expect(hit.severity ?? 'High').toBe('High')
    expect(hit.range.startLine).toBe(2)
    expect(hit.range.endLine).toBe(6)
    expect(hit.evidence).toHaveLength(2)
  })

  it('reports an opening marker even when the closing marker is missing', () => {
    const [hit] = hits(id, 'README.md', 'Intro\n<<<<<<< HEAD\nleft side only\n')
    expect(hit.range.startLine).toBe(2)
    expect(hit.explanation).toMatch(/closing marker/i)
  })

  it('does not fire on a Markdown underline made of equals signs', () => {
    expect(hits(id, 'README.md', 'A heading\n=======\n\nText.\n')).toHaveLength(0)
  })

  it('does not fire on prose that mentions the markers inline', () => {
    expect(hits(id, 'README.md', 'Git writes <<<<<<< and >>>>>>> around conflicted lines.\n')).toHaveLength(0)
  })
})

describe('generic rule: TODO marker', () => {
  const id = 'bugpilot/generic/todo-marker'

  it('finds TODO, FIXME and HACK markers with low severity', () => {
    const found = hits(id, 'src/app.js', '// TODO: handle empty input\n// FIXME: race\n// HACK: remove later\n')
    expect(found.map((hit) => hit.message)).toEqual([
      'TODO marker in this file.',
      'FIXME marker in this file.',
      'HACK marker in this file.',
    ])
    expect(found.every((hit) => (hit.severity ?? 'Low') === 'Low')).toBe(true)
  })

  it('does not fire on lowercase prose or a longer identifier', () => {
    expect(hits(id, 'README.md', 'This todo list is informal and has no fixme notes.\n')).toHaveLength(0)
    expect(hits(id, 'src/app.js', 'const TODOLIST_SIZE = 10\n')).toHaveLength(0)
  })

  it('reports once per line when a marker repeats', () => {
    expect(hits(id, 'src/app.js', '// TODO TODO revisit this\n')).toHaveLength(1)
  })
})

describe('generic rule: mixed indentation', () => {
  const id = 'bugpilot/generic/mixed-indentation'

  it('reports the first line that uses the other style', () => {
    const text = ['function a() {', '\treturn 1', '}', 'function b() {', '  return 2', '}'].join('\n')
    const [hit] = hits(id, 'src/app.js', text)

    expect(hit.message).toMatch(/tabs and spaces/)
    expect(hit.range.startLine).toBe(5)
    expect(hit.confidence.level).toBe('low')
  })

  it('does not fire when the file uses one style throughout', () => {
    expect(hits(id, 'src/spaces.js', 'function a() {\n  return 1\n}\n')).toHaveLength(0)
    expect(hits(id, 'src/tabs.js', 'function a() {\n\treturn 1\n}\n')).toHaveLength(0)
  })

  it('does not fire on a prose paragraph about tabs and spaces', () => {
    expect(hits(id, 'README.md', 'Tabs and spaces should not be mixed inside one file.\n')).toHaveLength(0)
  })
})

describe('generic rule: long lines and large files', () => {
  it('reports a line over the character threshold', () => {
    const line = `const blob = "${'a'.repeat(1_001)}"`
    const [hit] = hits('bugpilot/generic/long-line', 'src/blob.js', line)

    expect(hit.message).toMatch(/longer than 1,000/)
    expect(hit.confidence.level).toBe('high')
  })

  it('does not report a line exactly at the threshold', () => {
    expect(hits('bugpilot/generic/long-line', 'src/blob.js', 'a'.repeat(1_000))).toHaveLength(0)
  })

  it('reports a file over the line count but not one at it', () => {
    const big = Array.from({ length: 4_001 }, () => 'const a = 1').join('\n')
    const limit = Array.from({ length: 4_000 }, () => 'const a = 1').join('\n')

    expect(hits('bugpilot/generic/large-file', 'src/big.js', big)).toHaveLength(1)
    expect(hits('bugpilot/generic/large-file', 'src/limit.js', limit)).toHaveLength(0)
  })

  it('does not fire on ordinary short files', () => {
    expect(hits('bugpilot/generic/long-line', 'README.md', 'A short sentence.\n')).toHaveLength(0)
    expect(hits('bugpilot/generic/large-file', 'src/small.js', 'const a = 1\n')).toHaveLength(0)
  })
})

describe('generic rule: empty error handler', () => {
  const id = 'bugpilot/generic/empty-catch'

  it.each([
    ['src/app.js', 'try { run() } catch (error) {}\n'],
    ['src/app.ts', 'try { run() } catch {}\n'],
    ['src/App.java', 'try { run(); } catch (Exception e) { }\n'],
    ['src/App.cs', 'try { Run(); } catch (Exception e) { }\n'],
    ['src/app.php', 'try { run(); } catch (Exception $e) { }\n'],
  ])('finds an empty catch block in %s', (path, text) => {
    const [hit] = hits(id, path, text)
    expect(hit.message).toMatch(/Empty catch block/)
    expect(hit.confidence.level).toBe('low')
  })

  it('finds an empty except body in Python', () => {
    const text = 'try:\n    run()\nexcept ValueError:\n    pass\n'
    const [hit] = hits(id, 'src/app.py', text)
    expect(hit.message).toMatch(/Empty except block/)
    expect(hit.range.startLine).toBe(3)
  })

  it('finds an inline pass and skips a handled except', () => {
    expect(hits(id, 'src/app.py', 'try:\n    run()\nexcept ValueError: pass\n')).toHaveLength(1)
    expect(hits(id, 'src/app.py', 'try:\n    run()\nexcept ValueError:\n    raise\n')).toHaveLength(0)
  })

  it('finds an empty rescue in Ruby but not one with a body', () => {
    expect(hits(id, 'src/app.rb', 'begin\n  work\nrescue\nend\n')).toHaveLength(1)
    expect(hits(id, 'src/app.rb', 'begin\n  work\nrescue\n  retry\nend\n')).toHaveLength(0)
  })

  it('finds an empty error check in Go', () => {
    expect(hits(id, 'src/main.go', 'if err != nil {\n}\n')).toHaveLength(1)
    expect(hits(id, 'src/main.go', 'if err != nil {\n\treturn err\n}\n')).toHaveLength(0)
  })

  it('bounds the Go empty-error window: 96 condition characters still fire, 97 deliberately do not', () => {
    // F-241-2. Each window runs from after `if\s{1,8}` to `\berr\b` (or from `err` to `!=`), so a
    // 95-character condition plus its separating space is exactly the measured 96-character bound.
    // This is the re-widening guard: widening the window makes the second arm fire, and narrowing
    // it makes the first stop — a comment cannot do that.
    const fires = `if ${'x'.repeat(95)} err != nil { }`
    const stops = `if ${'x'.repeat(96)} err != nil { }`
    expect(hits(id, 'src/main.go', `${fires}\n`)).toHaveLength(1)
    expect(hits(id, 'src/main.go', `${stops}\n`)).toHaveLength(0)
  })

  it('does not fire on a handled error, a commented body or prose', () => {
    expect(hits(id, 'src/app.js', 'try { run() } catch (error) { log(error) }\n')).toHaveLength(0)
    expect(hits(id, 'src/app.js', 'try { run() } catch (error) { /* ignored on purpose */ }\n')).toHaveLength(0)
    expect(hits(id, 'src/app.js', 'The catch block should never be empty.\n')).toHaveLength(0)
  })
})

describe('generic rule: bare except guarded only by a comment', () => {
  const id = 'bugpilot/generic/python-bare-except'

  it('fires on a bare except whose whole body is a comment', () => {
    const text = ['def persist(raw):', '    try:', '        store(raw)', '    except:', '        # retries own this', '        # nothing to do'].join('\n')
    const [hit] = hits(id, 'src/app.py', text)
    expect(hit.message).toMatch(/Bare `except:`/)
    expect(hit.range.startLine).toBe(4)
    expect(hit.severity ?? 'Medium').toBe('Medium')
  })

  it('fires when the comment is written beside the bare except', () => {
    const text = 'try:\n    store(raw)\nexcept:  # deliberate\nexcept_note = None\n'
    expect(hits(id, 'src/app.py', text)).toHaveLength(0)
    const commented = 'try:\n    store(raw)\nexcept:  # deliberate\n    # the retry owns recovery\n'
    const [hit] = hits(id, 'src/app.py', commented)
    expect(hit.range.startLine).toBe(3)
  })

  it('leaves a typed handler alone even when its body is only a comment', () => {
    expect(hits(id, 'src/app.py', 'try:\n    store(raw)\nexcept ValueError:\n    # documented fix\n')).toHaveLength(0)
  })

  it('leaves a pass or ellipsis body to the empty-handler rule', () => {
    expect(hits(id, 'src/app.py', 'try:\n    store(raw)\nexcept:\n    pass\n')).toHaveLength(0)
    expect(hits(id, 'src/app.py', 'try:\n    store(raw)\nexcept: ...\n')).toHaveLength(0)
    // A comment before the statement is still a statement body, so this rule stays quiet; empty-catch
    // also stays quiet here because it reads the first body line, which is the comment.
    expect(hits(id, 'src/app.py', 'try:\n    store(raw)\nexcept:\n    # note\n    pass\n')).toHaveLength(0)
  })

  it('does not fire on a statement body, an empty body, or another language', () => {
    expect(hits(id, 'src/app.py', 'try:\n    store(raw)\nexcept:\n    retry(raw)\n')).toHaveLength(0)
    expect(hits(id, 'src/app.py', 'try:\n    store(raw)\nexcept:\n\nretry(raw)\n')).toHaveLength(0)
    expect(hits(id, 'src/app.js', 'try { run() } catch {}\n')).toHaveLength(0)
  })

  it('stops the comment scan at the first line that is not deeper-indented', () => {
    const text = 'try:\n    store(raw)\nexcept:\n    # deeper comment\nretry(raw)\n'
    expect(hits(id, 'src/app.py', text)).toHaveLength(1)
    const dedentedComment = 'try:\n    store(raw)\nexcept:\n# at handler indent, not the body\nretry(raw)\n'
    expect(hits(id, 'src/app.py', dedentedComment)).toHaveLength(0)
  })

  it('is selected for Python by the registry, so the pattern tier runs it without the deep pass', () => {
    expect(rulesForLanguage('python').map((rule) => rule.id)).toContain(id)
    expect(ruleById(id)?.tier).toBe('pattern')
  })
})

describe('generic rule: http URL', () => {
  const id = 'bugpilot/generic/insecure-http-url'

  it('reports a non-local http URL with medium confidence', () => {
    const [hit] = hits(id, 'src/api.js', "fetch('http://api.acme-tools.dev/data')\n")

    expect(hit.message).toMatch(/http scheme/)
    expect(hit.confidence.level).toBe('medium')
    expect(hit.evidence[0].quote).toContain('acme-tools.dev')
  })

  it('does not fire on https, local hosts, documentation namespaces or prose', () => {
    expect(hits(id, 'src/api.js', "fetch('https://api.acme-tools.dev/data')\n")).toHaveLength(0)
    expect(hits(id, 'src/api.js', "fetch('http://localhost:3000/data')\n")).toHaveLength(0)
    expect(hits(id, 'src/api.js', "fetch('http://127.0.0.1:8080/data')\n")).toHaveLength(0)
    expect(hits(id, 'src/icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')).toHaveLength(0)
    expect(hits(id, 'README.md', 'Use HTTPS for all API traffic.\n')).toHaveLength(0)
  })

  it('caps the number of reported URLs', () => {
    const text = Array.from({ length: 12 }, (_, i) => `const u${i} = "http://api${i}.acme-tools.dev/x"`).join('\n')
    expect(hits(id, 'src/urls.js', text)).toHaveLength(10)
  })

  it('strips a sentence delimiter, an ellipsis and an interrobang before parsing the host', () => {
    // Captured from the pre-change rule at 21e3c88 and must not move: the strip happens before httpHostname() and
    // before the range end is computed, so a token ending in 1-3 class characters reports the URL without them.
    const cases: ReadonlyArray<{ name: string; text: string; start: number; end: number }> = [
      { name: 'ending .', text: "fetch('http://api.acme-tools.dev/data.')\n", start: 8, end: 38 },
      { name: 'ending ...', text: "fetch('http://api.acme-tools.dev/data...')\n", start: 8, end: 38 },
      { name: 'ending ?!', text: "fetch('http://api.acme-tools.dev/data?!')\n", start: 8, end: 38 },
      { name: 'ending ,', text: 'see http://api.acme-tools.dev/data, then more\n', start: 5, end: 35 },
      { name: 'no trailing punctuation', text: "fetch('http://api.acme-tools.dev/data')\n", start: 8, end: 38 },
    ]
    for (const testCase of cases) {
      const found = hits(id, 'src/app.js', testCase.text)
      expect(found, testCase.name).toHaveLength(1)
      expect(found[0].range.startLine, testCase.name).toBe(1)
      expect(found[0].range.startColumn, testCase.name).toBe(testCase.start)
      expect(found[0].range.endColumn, testCase.name).toBe(testCase.end)
      expect(found[0].evidence[0].quote, testCase.name).toBe('http://api.acme-tools.dev/data')
    }
  })

  it('keeps class characters past the 16-character bound (the disclosed change from the fix)', () => {
    // Pre-change the whole 30-dot tail was stripped (end column 30, quote without dots). The bound strips at most
    // 16, so the stripper keeps the excess 14 in `raw`: the hostname is unchanged because the dots sit in the path, and the
    // range end and quote are longer by exactly 14. This is the honest cost of the bound, pinned rather than hidden.
    const [hit] = hits(id, 'src/app.js', 'http://delta.acme-tools.dev/x' + '.'.repeat(30) + '\n')
    expect(hit.range.endColumn).toBe(44)
    expect(hit.evidence[0].quote).toBe('http://delta.acme-tools.dev/x' + '.'.repeat(14))
  })

  it('finishes a 2 MiB failing punctuation run (the analyzer input ceiling)', { timeout: 60_000 }, () => {
    // F-241-3: analyzer rules see up to maxSingleFileUncompressedBytes (2,097,152 B) per file, 104x the diagnostics
    // paste ceiling. The pre-change stripper was still running at 180 s on this exact shape when its child was
    // killed; completion inside this test's timeout is the bound. Observed on this box: ~30 ms for the whole rule.
    const ceiling = 2_097_152
    const text = 'http://' + '.'.repeat(ceiling - 8) + 'x'
    expect(text).toHaveLength(ceiling)
    const started = performance.now()
    const found = hits(id, 'src/app.js', text)
    const ms = performance.now() - started
    expect(found).toHaveLength(1)
    expect(found[0].range.endColumn).toBe(ceiling + 1)
    console.log(`generic rule: 2 MiB failing-run file scanned in ${ms.toFixed(1)} ms, ${found.length} hit`)
  })
})

describe('generic rule: mixed line endings', () => {
  const id = 'bugpilot/generic/mixed-line-endings'

  it('reports a file that mixes CRLF and bare LF endings, pointing at the first change', () => {
    const text = 'a = 1\r\nb = 2\nc = 3\r\n'
    const [hit] = hits(id, 'src/app.py', text)

    expect(hit.message).toMatch(/2 line\(s\) with CRLF and 1 line\(s\) with a bare LF/)
    expect(hit.range.startLine).toBe(2)
    expect(hit.severity ?? 'Low').toBe('Low')
  })

  it('reports the mirror mix with the counts swapped', () => {
    const text = 'a = 1\nb = 2\r\nc = 3\n'
    const [hit] = hits(id, 'src/app.py', text)

    expect(hit.message).toMatch(/1 line\(s\) with CRLF and 2 line\(s\) with a bare LF/)
    expect(hit.range.startLine).toBe(2)
  })

  it('does not fire on uniform CRLF, uniform LF or a single unterminated line', () => {
    expect(hits(id, 'src/app.py', 'a = 1\r\nb = 2\r\n')).toHaveLength(0)
    expect(hits(id, 'src/app.py', 'a = 1\nb = 2\n')).toHaveLength(0)
    expect(hits(id, 'src/app.py', 'a = 1')).toHaveLength(0)
  })

  it('does not fire on CR-only old-Mac endings', () => {
    expect(hits(id, 'src/app.py', 'a = 1\rb = 2\r')).toHaveLength(0)
  })

  it('does not fire when the file holds binary bytes', () => {
    expect(hits(id, 'src/app.py', 'a = 1\r\n\u0000b = 2\n')).toHaveLength(0)
  })
})
