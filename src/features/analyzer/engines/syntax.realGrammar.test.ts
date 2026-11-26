// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Language, Parser } from 'web-tree-sitter'
import { beforeAll, describe, expect, it } from 'vitest'
import type { SourceLanguage } from '../archive/classify'
import { NOT_CHECKED_BY_LANGUAGE } from '../languages'
import { makeRuleFile } from '../rules/context'
import type { GrammarId } from './assets'
import type { EngineHit } from './protocol'
import { collectErrorRegions, scanSyntax, UNTRUSTED_SYNTAX_GRAMMARS, type SyntaxNode } from './syntax'

/**
 * Part 2 proved against the real grammars rather than against a hand-written tree: a clean
 * file in every shipped language must produce no syntax finding, and a broken one must produce
 * a finding that names a place. The grammars that cannot see a mistake are recorded here as
 * the limit they are, so the coverage table can say so honestly.
 */

const NODE_MODULES = resolve(process.cwd(), 'node_modules')
const CORE_WASM = resolve(NODE_MODULES, 'web-tree-sitter/web-tree-sitter.wasm')

interface Sample {
  grammar: GrammarId
  name: string
  language: SourceLanguage
  valid: string
  broken: string
}

const SAMPLES: readonly Sample[] = [
  { grammar: 'python', name: 's.py', language: 'python', valid: 'x = 1\nprint(x)\n', broken: 'def f(:\n    pass\n' },
  {
    grammar: 'java',
    name: 'S.java',
    language: 'java',
    valid: 'class S {\n    void m() {\n        int x = 1;\n    }\n}\n',
    broken: 'class S {\n    void m( {\n    }\n}\n',
  },
  {
    grammar: 'c',
    name: 's.c',
    language: 'c',
    valid: 'int main(void) {\n    return 0;\n}\n',
    broken: 'int main(void) {\n    return 0;\n',
  },
  {
    grammar: 'cpp',
    name: 's.cpp',
    language: 'cpp',
    valid: 'int main() {\n    return 0;\n}\n',
    broken: 'int main() {\n    return 0;\n',
  },
  {
    grammar: 'c_sharp',
    name: 'S.cs',
    language: 'csharp',
    valid: 'class S {\n    void M() {\n        int x = 1;\n    }\n}\n',
    broken: 'class S {\n    void M( {\n    }\n}\n',
  },
  {
    grammar: 'go',
    name: 's.go',
    language: 'go',
    valid: 'package main\n\nfunc main() {\n}\n',
    broken: 'package main\n\nfunc main( {\n}\n',
  },
  { grammar: 'rust', name: 's.rs', language: 'rust', valid: 'fn main() {\n}\n', broken: 'fn main( {\n}\n' },
  {
    grammar: 'php',
    name: 's.php',
    language: 'php',
    valid: '<?php\nfunction f() {\n    return 1;\n}\n',
    broken: '<?php\nfunction f( {\n    return 1;\n}\n',
  },
  { grammar: 'ruby', name: 's.rb', language: 'ruby', valid: 'def m\n  1\nend\n', broken: 'def m(\n  1\nend\n' },
  {
    grammar: 'bash',
    name: 's.sh',
    language: 'shell',
    valid: '#!/bin/sh\necho hi\n',
    broken: 'if [ -f x ]; then\n  echo hi\n',
  },
  {
    grammar: 'html',
    name: 's.html',
    language: 'html',
    valid: '<!doctype html>\n<html><body><p>hi</p></body></html>\n',
    broken: '<!doctype html>\n<html><body><p>hi</p>\n',
  },
  { grammar: 'css', name: 's.css', language: 'css', valid: 'a {\n    color: red;\n}\n', broken: 'a {\n    color: ;\n' },
  {
    grammar: 'sql',
    name: 's.sql',
    language: 'sql',
    valid: 'SELECT id FROM t WHERE id = 1;\n',
    broken: 'SELECT FROM WHERE;\n',
  },
  { grammar: 'yaml', name: 's.yml', language: 'yaml', valid: 'name: demo\nversion: 1\n', broken: 'name: demo\n  bad: [1,\n' },
  { grammar: 'kotlin', name: 'S.kt', language: 'kotlin', valid: 'fun main() {\n}\n', broken: 'fun main( {\n}\n' },
  { grammar: 'swift', name: 's.swift', language: 'swift', valid: 'func f() {\n}\n', broken: 'func f( {\n}\n' },
  {
    grammar: 'lua',
    name: 's.lua',
    language: 'lua',
    valid: 'local x = 1\nprint(x)\n',
    broken: 'local function a(t)\n  return t\nend\nlocal function b(text)\n  return string.lower(text\nend\n',
  },
  {
    grammar: 'r',
    name: 's.R',
    language: 'r',
    valid: 'x <- 1\nprint(x)\n',
    broken: 'normalise <- function(text) {\n  return(trimws(text))\n}\nreport <- function(text) {\n  return(tolower(text\n}\n',
  },
  {
    grammar: 'terraform',
    name: 's.tf',
    language: 'terraform',
    valid: 'variable "name" {\n  type = string\n}\n',
    broken: 'variable "name" {\n  type = string\n}\nlocals {\n  a = lower("x")\n}\nlocals {\n  b = lower("x"\n}\n',
  },
]

/**
 * The grammars that reported the mistake in the broken sample above. `html` and `sql` accepted
 * it (HTML permits an unclosed `p`, and the SQL grammar is loose), `css` lost the file
 * entirely and `yaml` is not trusted with a verdict at all — all four are separate tests.
 */
const SEES_SYNTAX_ERRORS: readonly GrammarId[] = [
  'python',
  'java',
  'c',
  'cpp',
  'c_sharp',
  'go',
  'rust',
  'php',
  'ruby',
  'bash',
  'kotlin',
  'swift',
  'lua',
  'r',
  'terraform',
]

const languages = new Map<GrammarId, Language>()

function scan(sample: Sample, code: string) {
  const language = languages.get(sample.grammar)
  if (!language) throw new Error(`Grammar ${sample.grammar} was not loaded.`)
  const parser = new Parser()
  parser.setLanguage(language)
  const tree = parser.parse(code)
  if (!tree) throw new Error(`The ${sample.grammar} parser returned no tree.`)
  try {
    return scanSyntax({
      file: makeRuleFile({
        name: sample.name,
        text: code,
        language: sample.language,
        languageSource: 'extension',
        encoding: 'utf-8',
      }),
      root: tree.rootNode as unknown as SyntaxNode,
      grammar: sample.grammar,
    })
  } finally {
    tree.delete()
    parser.delete()
  }
}

/**
 * Raw error regions for the byte-fraction proof below: the widths are read straight off the
 * tree, so the test demonstrates the structural fact the README claims rather than restating it.
 */
function errorRegionsOf(sample: Sample, code: string) {
  const language = languages.get(sample.grammar)
  if (!language) throw new Error(`Grammar ${sample.grammar} was not loaded.`)
  const parser = new Parser()
  parser.setLanguage(language)
  const tree = parser.parse(code)
  if (!tree) throw new Error(`The ${sample.grammar} parser returned no tree.`)
  try {
    return collectErrorRegions(tree.rootNode as unknown as SyntaxNode).map((region) => ({
      missing: region.missing,
      type: region.node.type,
      width: region.node.endIndex - region.node.startIndex,
      text: region.node.text,
    }))
  } finally {
    tree.delete()
    parser.delete()
  }
}

describe('syntax findings against the shipped grammars', () => {
  beforeAll(async () => {
    await Parser.init({ locateFile: () => CORE_WASM })
    for (const sample of SAMPLES) {
      const path = resolve(NODE_MODULES, `tree-sitter-wasm/out/${sample.grammar}/tree-sitter-${sample.grammar}.wasm`)
      languages.set(sample.grammar, await Language.load(new Uint8Array(readFileSync(path))))
    }
  }, 240_000)

  it('ships every grammar the sample table needs', () => {
    expect(languages.size).toBe(SAMPLES.length)
    expect(SEES_SYNTAX_ERRORS.length).toBe(15)
  })

  it('finds no syntax error in a clean file of any shipped language', () => {
    for (const sample of SAMPLES) {
      const result = scan(sample, sample.valid)
      expect(result.hits, `${sample.grammar} clean file\n${sample.valid}`).toEqual([])
      expect(result.errorRegions, sample.grammar).toBe(0)
      expect(result.understood, sample.grammar).toBe(true)
    }
  })

  it('reports the broken file once, at a real position, for the grammars that see it', () => {
    for (const sample of SAMPLES.filter((one) => SEES_SYNTAX_ERRORS.includes(one.grammar))) {
      const result = scan(sample, sample.broken)
      const [hit] = result.hits
      expect(hit, `${sample.grammar} missed\n${sample.broken}\nregions=${result.errorRegions}`).toBeDefined()
      expect(result.hits).toHaveLength(1)
      expect(hit.ruleId).toMatch(/^tree-sitter\/(syntax-error|missing-node)$/)
      expect(hit.engine).toBe('tree-sitter')
      expect(hit.tier).toBe('syntax')
      expect(hit.severity).toBe('High')
      expect(hit.range.startLine).toBeGreaterThanOrEqual(1)
      expect(hit.range.startLine).toBeLessThanOrEqual(sample.broken.split('\n').length)
      expect(hit.evidence[0].lineNumber).toBe(hit.range.startLine)
      expect(hit.fix?.riskClass).toBe('manual-only')
      // The tree shows a place, never a cause.
      expect(hit.message).toMatch(/^(Syntax error near|Missing) .* at line \d+(, column \d+)?\.$/)
      expect(hit.message.toLowerCase()).not.toMatch(/because you|you forgot|probably/)
    }
  })

  it('says which token the grammar expected without inventing a cause', () => {
    const python = SAMPLES.find((sample) => sample.grammar === 'python')
    if (!python) throw new Error('python sample missing')
    const [hit] = scan(python, python.broken).hits
    expect(hit.ruleId).toBe('tree-sitter/missing-node')
    expect(hit.confidence.level).toBe('high')
    expect(hit.message).toBe('Missing ")" at line 1, column 7.')
  })

  it('names the opened-at line when a ruby call swallows the following defs', () => {
    // The cascade shape from the campaign: `text.downcase(` never closes, the parser
    // consumes the next `end`, and the reported error lands on a later `def`.
    const code = [
      'def normalise_region(text)',
      '  text.downcase(',
      'end',
      '',
      'def resolve_region(supplied)',
      '  candidate = supplied',
      'end',
      '',
      'def evaluate_region(expression)',
      '  expression.strip',
      'end',
      '',
    ].join('\n')
    const sample: Sample = { grammar: 'ruby', name: 'cascade.rb', language: 'ruby', valid: code, broken: code }
    const result = scan(sample, code)
    expect(result.hits).toHaveLength(1)
    const [hit] = result.hits
    expect(hit.ruleId).toBe('tree-sitter/syntax-error')
    expect(hit.message).toBe(
      'Syntax error near "def" at line 9. The block that could not be closed opened at line 2.',
    )
    expect(hit.evidence).toHaveLength(2)
    expect(hit.evidence[0].lineNumber).toBe(9)
    expect(hit.evidence[1].lineNumber).toBe(2)
    expect(hit.evidence[1].quote).toContain('text.downcase(')
    expect(hit.fix?.explanation).toBe(
      'Add the missing closing delimiter before line 9; the block opened at line 2.',
    )
    expect(hit.limitations.join(' ')).toContain('own delimiter scan')
  })

  it('keeps the finding when the file really is invalid, like C-style try in swift', () => {
    // The campaign generator wrote `try {` / `} catch {`, which is not Swift. That is a
    // true error in the file, not a grammar limitation, so the finding stays at full
    // strength; the generic cascade hint still names the block that was open when the
    // parser hit `catch`.
    const code = [
      'func parseRows(_ text: String) throws -> String {',
      '    try {',
      '        return text.trimmingCharacters(in: .whitespaces)',
      '    } catch {',
      '        return ""',
      '    }',
      '}',
      '',
    ].join('\n')
    const sample: Sample = { grammar: 'swift', name: 'LedgerTotals.swift', language: 'swift', valid: code, broken: code }
    const result = scan(sample, code)
    expect(result.hits).toHaveLength(1)
    const [hit] = result.hits
    expect(hit.ruleId).toBe('tree-sitter/syntax-error')
    expect(hit.message).toBe(
      'Syntax error near "catch" at line 4. The block that could not be closed opened at line 1.',
    )
    expect(hit.confidence.level).toBe('medium')
    expect(hit.evidence[1].lineNumber).toBe(1)
    expect(hit.evidence[1].quote).toContain('func parseRows')
  })

  it('does not invent a finding for a grammar that accepted the mistake', () => {
    // Honest limits: HTML allows an unclosed <p>, and the SQL grammar accepts this text.
    for (const grammar of ['html', 'sql'] as GrammarId[]) {
      const sample = SAMPLES.find((one) => one.grammar === grammar)
      if (!sample) throw new Error(`${grammar} sample missing`)
      const result = scan(sample, sample.broken)
      expect(result.hits, grammar).toEqual([])
    }
  })

  it('blames the grammar when a file collapses into one giant error region', () => {
    const css = SAMPLES.find((sample) => sample.grammar === 'css')
    if (!css) throw new Error('css sample missing')
    const result = scan(css, css.broken)
    expect(result.hits).toEqual([])
    expect(result.understood).toBe(false)
    expect(result.notes.join(' ')).toContain('That is usually the grammar, not the code')
  })

  it('records an untrusted grammar as missing coverage, never as a bug', () => {
    expect(UNTRUSTED_SYNTAX_GRAMMARS.has('yaml')).toBe(true)
    const yaml = SAMPLES.find((sample) => sample.grammar === 'yaml')
    if (!yaml) throw new Error('yaml sample missing')
    const result = scan(yaml, yaml.broken)
    expect(result.hits).toEqual([])
    expect(result.understood).toBe(false)
    expect(result.errorRegions).toBeGreaterThan(0)
    expect(result.notes.join(' ')).toContain('recorded as missing coverage instead of as a bug')
  })

  /**
   * #118, measured against the shipped grammar: the NOT_CHECKED_BY_LANGUAGE justification
   * ("in the spike it reported errors in valid files") is still true of the shipped grammar
   * today — every valid PL/pgSQL shape below reports constructs it cannot match, so the
   * untrusted valve is what keeps them from being called bugs. The counts and start lines are
   * pinned to the shipped @derekstride/tree-sitter-sql wasm, so a grammar upgrade that finally
   * parses PL/pgSQL reddens here and forces the prose to be reworded.
   */
  describe('SQL dialect rejection', () => {
    const sqlSample = (): Sample => {
      const sample = SAMPLES.find((one) => one.grammar === 'sql')
      if (!sample) throw new Error('sql sample missing')
      return sample
    }

    const PLPGSQL_VALID: readonly [string, string][] = [
      [
        'function with FOR..LOOP',
        [
          'CREATE FUNCTION top_users(limit_count integer)',
          'RETURNS TABLE (user_id integer, score numeric) AS $fn$',
          'DECLARE',
          '    row_record RECORD;',
          'BEGIN',
          "    RAISE NOTICE 'scanning % rows', limit_count;",
          '    FOR row_record IN',
          '        SELECT id, score FROM users ORDER BY score DESC LIMIT limit_count',
          '    LOOP',
          '        user_id := row_record.id;',
          '        score := row_record.score;',
          '        RETURN NEXT;',
          '    END LOOP;',
          '    IF NOT FOUND THEN',
          "        RAISE EXCEPTION 'no rows';",
          '    END IF;',
          'EXCEPTION',
          '    WHEN others THEN',
          "        RAISE WARNING 'failed: %', SQLERRM;",
          'END;',
          '$fn$ LANGUAGE plpgsql;',
        ].join('\n'),
      ],
      [
        'DO block with WHILE',
        [
          'DO $do$',
          'DECLARE',
          '    counter integer := 0;',
          'BEGIN',
          '    WHILE counter < 10 LOOP',
          '        counter := counter + 1;',
          '        PERFORM pg_sleep(0.01);',
          '    END LOOP;',
          "    INSERT INTO audit_log (note) VALUES ($note$it's done $do$ nested$note$);",
          'END;',
          '$do$;',
        ].join('\n'),
      ],
      [
        'trigger function',
        [
          'CREATE FUNCTION touch_updated_at()',
          'RETURNS trigger AS $trig$',
          'BEGIN',
          '    NEW.updated_at := now();',
          '    GET DIAGNOSTICS row_count = ROW_COUNT;',
          "    IF TG_OP = 'DELETE' THEN",
          '        RETURN OLD;',
          '    END IF;',
          "    EXECUTE format('UPDATE %I SET touched = true', TG_TABLE_NAME);",
          '    RETURN COALESCE(NEW, NULLIF(NEW, OLD));',
          'END;',
          '$trig$ LANGUAGE plpgsql;',
          '',
          'CREATE TRIGGER touch_users',
          'BEFORE UPDATE ON users',
          'FOR EACH ROW EXECUTE FUNCTION touch_updated_at();',
        ].join('\n'),
      ],
    ]

    const CONTROL = [
      'SELECT id, name FROM users WHERE id = 1;',
      "INSERT INTO users (id, name) VALUES (2, 'n');",
      "UPDATE users SET name = 'm' WHERE id = 2;",
      'DELETE FROM users WHERE id = 3;',
      'CREATE TABLE t (',
      '  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),',
      '  created_at timestamptz NOT NULL DEFAULT now()',
      ');',
    ].join('\n')

    it('still parses plain SQL so the rejections below are dialect-specific', () => {
      const result = scan(sqlSample(), CONTROL)
      expect(result.hits).toEqual([])
      expect(result.understood).toBe(true)
      expect(result.errorRegions).toBe(0)
    })

    /**
     * Regions and first-error lines measured against the shipped wasm with the headless CLI
     * (`npm run analyze --silent -- <files> --json`) over both CRLF and LF copies of the same
     * fixtures — identical counts both ways, so EOL plays no part. The CLI fixtures carry two
     * leading comment lines the in-test snippets drop, so each CLI start line shifts up by 2
     * (fixture RAISE NOTICE line 8 = snippet line 6, same construct). Pinned exactly: a grammar
     * upgrade that starts parsing PL/pgSQL turns these to `parsed` and reddens the prose gate.
     */
    const EXPECTED: Record<string, string> = {
      'function with FOR..LOOP':
        'The sql grammar reported 3 construct(s) it could not match, starting at line 6. BugPilot knows this grammar rejects valid files of this language, so that is recorded as missing coverage instead of as a bug.',
      'DO block with WHILE':
        'The sql grammar reported 4 construct(s) it could not match, starting at line 1. BugPilot knows this grammar rejects valid files of this language, so that is recorded as missing coverage instead of as a bug.',
      'trigger function':
        'The sql grammar reported 2 construct(s) it could not match, starting at line 4. BugPilot knows this grammar rejects valid files of this language, so that is recorded as missing coverage instead of as a bug.',
    }

    it('reports each valid PL/pgSQL shape as constructs the grammar cannot match', () => {
      for (const [name, code] of PLPGSQL_VALID) {
        const result = scan(sqlSample(), code)
        expect(result.hits, name).toEqual([])
        expect(result.understood, name).toBe(false)
        expect(result.notes, name).toEqual([EXPECTED[name]])
      }
    })

    it('pins the justification prose the rejections above back', () => {
      expect(UNTRUSTED_SYNTAX_GRAMMARS.has('sql')).toBe(true)
      expect(NOT_CHECKED_BY_LANGUAGE.sql[0]).toContain('not trusted for syntax claims')
      expect(NOT_CHECKED_BY_LANGUAGE.sql[0]).toContain('reported errors in valid files')
      expect(NOT_CHECKED_BY_LANGUAGE.sql[0]).toContain('missing coverage instead of as a bug')
      expect(NOT_CHECKED_BY_LANGUAGE.yaml[0]).toContain('not trusted for syntax claims')
      expect(NOT_CHECKED_BY_LANGUAGE.yaml[0]).toContain('reported errors in valid files')
    })
  })

  /**
   * Part 3 (withdrawn): an earlier threshold idea scored a file by the share of its bytes inside
   * ERROR/MISSING nodes. That metric is blind to a `MISSING` node by construction — the grammar
   * inserts one where a token should be but consumes no source, so its span is empty. This test
   * pins the structural fact from the real tree so the README's macro-C row is reproducible
   * without the probe that measured it.
   */
  it('proves the byte-fraction metric cannot see a zero-width MISSING node', () => {
    const c = SAMPLES.find((sample) => sample.grammar === 'c')
    if (!c) throw new Error('c sample missing')
    // `int main(void) {` with no closing brace: the grammar's only complaint is a MISSING `}`.
    const regions = errorRegionsOf(c, c.broken)
    expect(regions.length).toBeGreaterThan(0)
    expect(regions.every((region) => region.missing)).toBe(true)
    for (const region of regions) {
      // A MISSING node occupies no bytes: identical indices, empty text.
      expect(region.width).toBe(0)
      expect(region.text).toBe('')
    }
    // So its error-byte fraction is 0.0 — indistinguishable from a clean file at any threshold.
    const covered = regions.reduce((sum, region) => sum + region.width, 0)
    expect(covered / c.broken.length).toBe(0)

    // Contrast: a genuine ERROR node does occupy bytes, so the metric only ever sees the
    // grammar's confusion, never the zero-width majority that dominates macro-heavy C.
    const css = SAMPLES.find((sample) => sample.grammar === 'css')
    if (!css) throw new Error('css sample missing')
    const errorRegions = errorRegionsOf(css, '.a{{ color: red; }\n')
    expect(errorRegions.some((region) => !region.missing && region.width > 0)).toBe(true)
  })

  /**
   * LOOP2-L3, measured against the shipped grammars rather than a hand-written tree: a C
   * `MISSING` finding must survive (the seeded corpus defects are reached through this same path,
   * so deleting it would delete real bugs with the noise) while its level drops, and the python
   * `MISSING` finding must stay `high` because nothing was ever measured about python.
   */
  it('keeps the real-grammar C MISSING finding but stops calling it high-confidence', () => {
    const c = SAMPLES.find((sample) => sample.grammar === 'c')
    if (!c) throw new Error('c sample missing')
    const result = scan(c, c.broken)
    const missing = result.hits.filter((hit) => hit.ruleId === 'tree-sitter/missing-node')
    expect(missing.length).toBeGreaterThan(0)
    for (const hit of missing) {
      expect(hit.severity).toBe('High')
      expect(hit.confidence.level).toBe('medium')
      expect(hit.confidence.reason).toContain('macro constructs are a known cause')
    }

    const python = SAMPLES.find((sample) => sample.grammar === 'python')
    if (!python) throw new Error('python sample missing')
    const [pythonHit] = scan(python, python.broken).hits
    expect(pythonHit.ruleId).toBe('tree-sitter/missing-node')
    expect(pythonHit.confidence.level).toBe('high')
  })

  /**
   * Part 4: modern CSS ships at-rules the bundled grammar has never heard of. The tolerance is
   * defined by what the standards track does NOT list, not by a table of framework names, so it
   * cannot rot — and every shape below was read off the real parse tree, including the region
   * counts, which prove the grammar really did fail rather than the file really being clean.
   */
  describe('CSS dialect tolerance', () => {
    const cssSample = (): Sample => {
      const sample = SAMPLES.find((one) => one.grammar === 'css')
      if (!sample) throw new Error('css sample missing')
      return sample
    }

    const DIALECT_SHAPES: readonly [string, string][] = [
      ['@source glob', '@source "../src/**/*.{html,js}";\n.a { color: red; }\n'],
      ['@source inline', '@source inline("{,sm:,md:,lg:}text-white");\n'],
      ['@variant', '@variant hover:focus-within { .a { color: red; } }\n'],
      ['@custom-variant', '@custom-variant dark (&:where(.dark, .dark *));\n'],
      ['an at-rule nobody has heard of', '@foo bar baz;\n.a { color: red; }\n'],
      ['indented dialect line', '  @custom-variant dark (&:where(.dark));\n'],
      ['dialect after a real rule', '.a { color: red; }\n@source "../b/**/*.ts";\n'],
      ['two dialect lines in a row', '@source "a";\n@utility b { .x { top: 0; } }\n'],
    ]

    it('tolerates each unknown at-rule shape the grammar cannot see', () => {
      for (const [name, code] of DIALECT_SHAPES) {
        const result = scan(cssSample(), code)
        expect(result.hits, name).toEqual([])
        // The grammar did fail; the tolerance is what kept it from being called a bug.
        expect(result.errorRegions, name).toBeGreaterThan(0)
        expect(result.understood, name).toBe(true)
        const note = result.notes.join(' ')
        expect(note, name).toContain('Treated as a CSS dialect, not a syntax error')
        expect(note, name).toContain('@')
      }
    })

    it('names every dialect at-rule it set aside and says a strict parser still rejects it', () => {
      const result = scan(cssSample(), DIALECT_SHAPES[7][1])
      const note = result.notes.join(' ')
      expect(note).toContain('@source, @utility are not defined by the CSS standards track')
      expect(note).toContain('A missing closer, a broken selector or a truncated block in this file is still')
      expect(note).toContain('BugPilot tolerates every unknown at-rule for the same reason, not only')
      expect(note).toContain('A standards-only CSS parser still rejects these lines')
    })

    it('still reports unbalanced braces, broken selectors and truncated files', () => {
      const cases: [string, string, number][] = [
        ['missing closing brace', '.a { color: red;\n', 1],
        ['broken selector', '.a{{ color: red; }\n', 1],
        ['truncated file', '.a { color: red; }\n.b { padd', 2],
      ]
      for (const [name, code, line] of cases) {
        const result = scan(cssSample(), code)
        expect(result.hits, name).toHaveLength(1)
        expect(result.hits[0]?.range.startLine, name).toBe(line)
        expect(result.understood, name).toBe(true)
        expect(result.notes.join(' '), name).not.toContain('Treated as a CSS dialect')
      }
    })

    it('reports a real mistake that sits on the line after a dialect line', () => {
      const result = scan(cssSample(), '@source "../src/*.html";\n.a{{ color: red; }\n')
      expect(result.hits).toHaveLength(1)
      const [hit] = result.hits
      expect(hit?.ruleId).toBe('tree-sitter/syntax-error')
      expect(hit?.range.startLine).toBe(2)
      // Both halves are true here, so both halves are said.
      expect(result.notes.join(' ')).toContain('Treated as a CSS dialect')
    })

    it('reports a missing closer on a dialect line, which the tolerance does not excuse', () => {
      // `@theme {` with no closing brace is a real defect, and brace counting is something
      // the grammar can see regardless of whether it knows the at-rule. This is not a promise that a
      // missing closer is always reported: the collapse two tests below is the shape where it is not.
      const result = scan(cssSample(), '@theme {\n  --color-a: red;\n')
      expect(result.hits).toHaveLength(1)
      expect(result.hits[0]?.ruleId).toBe('tree-sitter/missing-node')
      expect(result.notes.join(' ')).not.toContain('Treated as a CSS dialect')
    })

    it('enforces the at-rules the standard does define, so the tolerance is not a name whitelist', () => {
      for (const code of ['@media (min-width: ) { .a { top: 0; } }\n', '@keyframes spin { 0% { top: 0; } 100% top: 1; }\n']) {
        const result = scan(cssSample(), code)
        expect(result.hits, code).toHaveLength(1)
        expect(result.notes.join(' '), code).not.toContain('Treated as a CSS dialect')
      }
    })

    it('records the limit it cannot clear: a dialect line fused to a later unclosed block', () => {
      // The grammar wraps `@source "x";` and the unfinished `.a {` in one ERROR node, so the
      // tolerance declines (the region reaches a non-dialect line) and the pre-existing
      // whole-file collapse says the grammar gave up. No finding is claimed — this is the
      // false negative the README has to state.
      const result = scan(cssSample(), '@source "x";\n.a { color: red;\n')
      expect(result.hits).toEqual([])
      expect(result.understood).toBe(false)
      expect(result.notes.join(' ')).not.toContain('Treated as a CSS dialect')
      expect(result.notes.join(' ')).toContain('That is usually the grammar, not the code')
    })

    it('tolerates a valid dialect file whose url() carries //, and does not call it a grammar failure', () => {
      // Regression for the CSS lexer bug: plain CSS has no `//` line comment, yet `//` appears
      // inside `url(http://…)` and `url(//cdn…)`. When BugPilot's own delimiter scan treated it
      // as a comment (C_STYLE did), the `url(` opened paren and the braces after it vanished
      // from the balance probe that decides whether a crossing at-rule region is a harmless
      // grammar leak, so this well-formed sheet was mislabelled as "the grammar gave up". The
      // only difference between the two rows is `//`; the protocol-relative control shows what
      // correct behaviour looks like.
      const tail =
        '\n.body { color: red; padding: 0; margin: 0; line-height: 1.5; }\n' +
        '.footer { display: flex; gap: 1rem; align-items: center; }\n' +
        '.header { position: sticky; top: 0; z-index: 10; }\n'
      const control = '@source "x";\n@theme {\n  --a: url(/cdn/a.png);\n  --b: 1;\n}\n' + tail
      const absolute = '@source "x";\n@theme {\n  --a: url(http://cdn/a.png);\n  --b: 1;\n}\n' + tail
      const relative = '@source "x";\n@theme {\n  --a: url(//cdn/a.png);\n  --b: 1;\n}\n' + tail
      for (const code of [control, absolute, relative]) {
        const result = scan(cssSample(), code)
        expect(result.hits, code).toEqual([])
        expect(result.understood, code).toBe(true)
        expect(result.errorRegions, code).toBeGreaterThan(0)
        expect(result.notes.join(' '), code).toContain('Treated as a CSS dialect')
        expect(result.notes.join(' '), code).not.toContain('stopped understanding')
      }
    })

    it('still reports a real missing brace in a file whose url() carries //', () => {
      // The other side of the same mechanism: a brace that genuinely does not close must survive
      // the corrected scan, whether or not a `url(…//…)` sits on the line.
      const cases: [string, string][] = [
        ['protocol-relative', '.a { background: url(//cdn/a.png);\n'],
        ['absolute', '.a { background: url(http://cdn/a.png);\n'],
        ['inside an unknown at-rule block', '@theme {\n  --a: url(http://cdn/a.png);\n'],
      ]
      for (const [name, code] of cases) {
        const result = scan(cssSample(), code)
        expect(result.hits, name).toHaveLength(1)
        expect(result.hits[0]?.ruleId, name).toMatch(/^tree-sitter\/(missing-node|syntax-error)$/)
      }
    })

    it('still reports a NESTED missing brace whose outer url() carries // (the unsafe direction)', () => {
      // babc194 promoted the whole-file balance probe from a wording hint into the thing that
      // decides whether a finding exists. While CSS inherited C_STYLE's `//` line comment, any
      // `url(http://…)` / `url(//…)` hid the rest of its line — here the inner `.body {` opener and
      // its brace — so the scan believed the file balanced, the ERROR region that leaked onto
      // ordinary CSS was tolerated, and a genuinely unclosed block was suppressed. With the
      // CSS-correct lexer (no `//`) the scan sees both openers against one closer: unbalanced, so
      // the leaked region is NOT tolerated and the missing brace is reported at its real line.
      const nested: [string, string][] = [
        ['absolute url', '.card { background: url(http://cdn/a.png) no-repeat; .body { color: red\n}\n'],
        ['protocol-relative url', '.card { background: url(//cdn/a.png) no-repeat; .body { color: red\n}\n'],
      ]
      for (const [name, code] of nested) {
        const result = scan(cssSample(), code)
        expect(result.hits, name).toHaveLength(1)
        expect(result.hits[0]?.ruleId, name).toMatch(/^tree-sitter\/(missing-node|syntax-error)$/)
        // Tolerance was declined — the finding is real, not quietly set aside as dialect.
        expect(result.notes.join(' '), name).not.toContain('Treated as a CSS dialect')
        expect(result.understood, name).toBe(true)
      }
      // The well-formed counterpart, where every block closes, must stay finding-free.
      const clean: [string, string][] = [
        ['absolute url', '.card { background: url(http://cdn/a.png) no-repeat; }\n.body { color: red; }\n'],
        ['protocol-relative url', '.card { background: url(//cdn/a.png) no-repeat; }\n.body { color: red; }\n'],
      ]
      for (const [name, code] of clean) {
        const result = scan(cssSample(), code)
        expect(result.hits, name).toEqual([])
        expect(result.understood, name).toBe(true)
      }
    })

    it('never lets a brace inside a string or comment fake the balance that gates tolerance', () => {
      // The balance probe is load-bearing: a dialect ERROR region that spills onto ordinary CSS is
      // set aside only when the file has no unfinished delimiter anywhere. If that scan counted a
      // `}` inside a string or comment as a real closer, a quoted brace would fake a closed block
      // and the genuine unclosed `.a {` that follows a `@source` line would be silently tolerated.
      // A leading valid rule keeps the error region off row 0, so it is the tolerance — not the
      // whole-file collapse — that decides, and the decoy changes nothing.
      const cases: [string, string, string][] = [
        [
          'a brace inside a string',
          '.header { color: blue; }\n@source "x";\n.a { content: "}";\n',
          '.header { color: blue; }\n@source "x";\n.a { color: red;\n',
        ],
        [
          'a brace inside a comment',
          '.header { color: blue; }\n@source "x";\n.a { /* } */ color: red;\n',
          '.header { color: blue; }\n@source "x";\n.a { color: red;\n',
        ],
      ]
      const css = cssSample()
      for (const [name, withDecoy, control] of cases) {
        const hidden = scan(css, withDecoy)
        const plain = scan(css, control)
        // The grammar kept up (a real, local finding) and the unclosed `.a {` reports despite the decoy.
        expect(hidden.understood, name).toBe(true)
        expect(hidden.hits, name).toHaveLength(1)
        expect(hidden.hits[0]?.ruleId, name).toMatch(/^tree-sitter\/(missing-node|syntax-error)$/)
        // Tolerance was declined: had the scan believed the quoted `}` closed `.a {`, this note would
        // appear and the finding would vanish.
        expect(hidden.notes.join(' '), name).not.toContain('Treated as a CSS dialect')
        // Same verdict with or without the quoted/braced character — the scan is string- and comment-aware.
        expect(hidden.hits[0]?.ruleId, name).toBe(plain.hits[0]?.ruleId)
        expect(hidden.hits[0]?.range.startLine, name).toBe(plain.hits[0]?.range.startLine)
      }
    })
  })

  /**
   * AN-11 — the arm M-08R §6 R2 said did not exist: "a fixture proving a real omitted `;` after a
   * plain function call still reports". It runs against the shipped C wasm and the shipped rule, and
   * it also carries the two post-filters AN-12 *would* add, defined here and nowhere else, so the
   * cost of that tolerance is measured before anyone proposes it. Nothing in product code changes;
   * every number below was read off the parse tree (`an11-probe2.log`, `an11-probe3.log`).
   */
  describe('a real omitted ";" after a plain C call still reports', () => {
    const cSample = (): Sample => {
      const sample = SAMPLES.find((one) => one.grammar === 'c')
      if (!sample) throw new Error('c sample missing')
      return sample
    }

    /**
     * Two blocks, one per callee shape: a snake_case call and an ALLCAPS call, each the last
     * statement of its function with its `;` removed. The arrangement is measured, not stylistic:
     * inside a single block the second call absorbs the first (`a(cfg) B(cfg);` parses as a K&R
     * declaration, see the swallowed arm below), so the brief's one-function shape yields one ERROR
     * region or none, never two `MISSING ";"` nodes. Here the grammar recovers at each `}` and
     * inserts exactly one missing `;` per call, on the call's own line.
     */
    const BROKEN = [
      'void open_link(int cfg) {',
      '    connect_database(cfg)',
      '}',
      '',
      'void build_table(int cfg) {',
      '    INITIALIZE_TABLE(cfg)',
      '}',
      '',
    ].join('\n')

    /** The same file with both semicolons present — the non-vacuity twin of `BROKEN`. */
    const VALID = [
      'void open_link(int cfg) {',
      '    connect_database(cfg);',
      '}',
      '',
      'void build_table(int cfg) {',
      '    INITIALIZE_TABLE(cfg);',
      '}',
      '',
    ].join('\n')

    /**
     * The tolerance AN-12 would add (NOT granted), from M-08R §6 R2 / filter C5: set aside a
     * `MISSING ";"` whose reported line is a statement-position call that does not end in `;`.
     * Kept as a pure post-filter over `scanSyntax` output so the arm is testable without touching
     * the rule; a future AN-12 dispatch must reconcile against what these two functions remove.
     */
    const isStatementCallWithoutSemicolon = (source: string): boolean => {
      const statement = source.trim()
      return statement.endsWith(')') && /^[A-Za-z_]\w*\(\s*\w*\s*\)$/.test(statement)
    }
    const R2_BROAD = (hit: EngineHit, lines: readonly string[]): boolean =>
      hit.ruleId === 'tree-sitter/missing-node' &&
      hit.message.startsWith('Missing ";"') &&
      isStatementCallWithoutSemicolon(lines[hit.range.startLine - 1] ?? '')

    /** The narrowed C5: same shape test, but only when the callee is shaped like a macro name. */
    const MACRO_NAME_SHAPE = /^[A-Z][A-Z0-9_]{2,}$/
    const R2_NARROW = (hit: EngineHit, lines: readonly string[]): boolean => {
      if (!R2_BROAD(hit, lines)) return false
      const callee = /^([A-Za-z_]\w*)\(/.exec((lines[hit.range.startLine - 1] ?? '').trim())?.[1]
      return callee !== undefined && MACRO_NAME_SHAPE.test(callee)
    }

    it('reports a MISSING ";" at both call lines, with the token the grammar wanted', () => {
      const result = scan(cSample(), BROKEN)
      const missing = result.hits.filter((hit) => hit.ruleId === 'tree-sitter/missing-node')
      expect(missing.map((hit) => hit.range.startLine)).toEqual([2, 6])
      expect(missing).toHaveLength(2)
      expect(result.errorRegions).toBe(2)

      // The tree says it plainly: two missing nodes, each the `;` token, each zero-width.
      const regions = errorRegionsOf(cSample(), BROKEN)
      expect(regions.map((region) => `${region.missing}:${region.type}`)).toEqual(['true:;', 'true:;'])

      // Exact sentences, so a reworded message reddens here rather than in a README.
      expect(missing.map((hit) => hit.message)).toEqual([
        'Missing ";" at line 2, column 26. The block that is missing its closer opened at line 1.',
        'Missing ";" at line 6, column 26. The block that is missing its closer opened at line 5.',
      ])
      expect(missing.map((hit) => hit.evidence[0]?.quote)).toEqual([
        '    connect_database(cfg)',
        '    INITIALIZE_TABLE(cfg)',
      ])
      for (const hit of missing) {
        expect(hit.engine).toBe('tree-sitter')
        expect(hit.tier).toBe('syntax')
        expect(hit.severity).toBe('High')
        expect(hit.fix?.riskClass).toBe('manual-only')
      }
    })

    /**
     * BRIEF DEVIATION, measured and published rather than tuned away (brief §3 A1 expects confidence
     * `high` from the `region.missing && !manyErrors` branch). That branch is unreachable for the C
     * grammar on shipped code: `syntax.ts:541` routes every C `MISSING` node through
     * `unreliableMissing`, which fixes the level at `medium` and attaches the macro-blind reason. The
     * gate's substance — a real omitted `;` after a plain call is still reported, at the right line,
     * naming the right token, at High severity — is asserted above. The level is pinned to what the
     * shipped rule produces, so an AN-12 (or any later) change to it reddens here.
     */
    it('carries the shipped C missing-node confidence, not the `high` the brief assumed', () => {
      const hits = scan(cSample(), BROKEN).hits
      expect(hits).toHaveLength(2)
      for (const hit of hits) {
        expect(hit.confidence.level).toBe('medium')
        expect(hit.confidence.reason).toBe(
          'The c grammar expected this token given how far it could parse the file, and macro constructs are a known cause of that expectation in this language, so it is not evidence that the token is missing.',
        )
        // AN-10's surface is not reached here: these regions are `missing`, which its guard excludes,
        // the fixture defines no macro, and no index is passed. Both halves stay pinned.
        expect(hit.confidence.reason).not.toContain('is a macro defined in the analysed file set')
      }
    })

    it('reports nothing on the same file with its semicolons present', () => {
      // Without this arm the test above cannot distinguish "the rule reports a real defect" from
      // "this grammar always says Missing `;` in a function body".
      const result = scan(cSample(), VALID)
      expect(result.hits).toEqual([])
      expect(result.errorRegions).toBe(0)
      expect(result.understood).toBe(true)
    })

    it('removes BOTH genuine findings under the broad C5 tolerance', () => {
      // The proof R2 is unsafe as worded: the arm the brief called the only missing one.
      const lines = BROKEN.split('\n')
      const hits = scan(cSample(), BROKEN).hits
      expect(hits.filter((hit) => !R2_BROAD(hit, lines))).toEqual([])
    })

    it('removes only the ALLCAPS call under the narrowed C5, which is the recorded reason R2 stays ungranted', () => {
      const lines = BROKEN.split('\n')
      const hits = scan(cSample(), BROKEN).hits
      const kept = hits.filter((hit) => !R2_NARROW(hit, lines))
      expect(kept.map((hit) => hit.range.startLine)).toEqual([2])
      expect(kept[0]?.evidence[0]?.quote).toBe('    connect_database(cfg)')
      // An ALLCAPS function and a macro call are the same characters to this rule, so the narrow
      // form still deletes a real defect — it just leaves the plain one behind.
      expect(hits[1]?.evidence[0]?.quote).toBe('    INITIALIZE_TABLE(cfg)')
    })

    it('discriminates on the line shape, so neither filter is vacuous in either direction', () => {
      const brokenLines = BROKEN.split('\n')
      // The predicate selects exactly the two lines the grammar reported, and nothing else in the file.
      expect(
        brokenLines.flatMap((line, index) => (isStatementCallWithoutSemicolon(line) ? [index + 1] : [])),
      ).toEqual([2, 6])
      // And the valid twin has no such line, so the broad filter cannot be firing on the fixture text.
      expect(VALID.split('\n').filter(isStatementCallWithoutSemicolon)).toEqual([])
      expect(isStatementCallWithoutSemicolon('    connect_database(cfg)')).toBe(true)
      expect(isStatementCallWithoutSemicolon('    connect_database(cfg);')).toBe(false)
      expect(isStatementCallWithoutSemicolon('void open_link(int cfg) {')).toBe(false)
      expect(isStatementCallWithoutSemicolon('    return total;')).toBe(false)
      expect(MACRO_NAME_SHAPE.test('INITIALIZE_TABLE')).toBe(true)
      expect(MACRO_NAME_SHAPE.test('connect_database')).toBe(false)
      expect(MACRO_NAME_SHAPE.test('main')).toBe(false)
    })

    /**
     * The limit this item found while choosing the fixture, pinned so it cannot be forgotten: when a
     * missing `;` sits *between* two statements, tree-sitter-c reads the pair as one K&R-style
     * declaration — `macro_type_specifier name: connect_database type: (type_identifier)` followed by
     * a `function_declarator` — so the tree is clean, `understood` stays true, and the file goes dark.
     * The finding is not weakened here, it never exists. That is a shipped-code false negative and is
     * reported to the auditor as such; nothing in this item changes product behaviour.
     */
    it('records the shape the grammar swallows entirely: a missing ";" between two statements', () => {
      const swallowed = [
        'void run_setup(int cfg) {',
        '    connect_database(cfg)',
        '    INITIALIZE_TABLE(cfg);',
        '}',
        '',
      ].join('\n')
      const result = scan(cSample(), swallowed)
      expect(result.hits).toEqual([])
      expect(result.errorRegions).toBe(0)
      expect(result.understood).toBe(true)
      // Same file with the semicolon restored: verdict-identical, which is the whole problem.
      const fixed = swallowed.replace('connect_database(cfg)', 'connect_database(cfg);')
      expect(scan(cSample(), fixed).hits).toEqual([])
      expect(isStatementCallWithoutSemicolon(swallowed.split('\n')[1] ?? '')).toBe(true)
    })

    it('keeps the finding when the missing ";" follows a declaration, not a call', () => {
      // A third real shape, measured: `int total = 0` with no `;` also reports, so the arm does not
      // depend on the call form. Pinned because C5's wording keys on "call", which would drop it.
      const result = scan(cSample(), 'int run_setup(int cfg) {\n    int total = 0\n    return total;\n}\n')
      expect(result.hits).toHaveLength(1)
      expect(result.hits[0]?.ruleId).toBe('tree-sitter/missing-node')
      expect(result.hits[0]?.range.startLine).toBe(2)
      expect(result.hits[0]?.message).toContain('Missing ";" at line 2, column 18.')
    })
  })
})
