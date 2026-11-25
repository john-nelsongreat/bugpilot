import { describe, expect, it } from 'vitest'
import { detectLanguage } from '../archive/classify'
import type { ArchiveEntry } from '../archive/guard'
import { collectMacroNames } from './macroIndex'

function entry(name: string, text: string): ArchiveEntry {
  const detection = detectLanguage(name, text)
  return {
    name,
    text,
    language: detection.language,
    languageSource: detection.source,
    encoding: 'utf-8',
    bytes: text.length,
  }
}

describe('macro name index', () => {
  it('reaches a macro defined in another file of the same batch', () => {
    // The measured shape: `unity.c` defines nothing and `unity_internals.h` defines everything, so a
    // per-file index would report no macro at all for the file that actually chokes on one.
    const names = collectMacroNames([
      entry('src/unity_internals.h', '#define UNITY_WEAK_ATTRIBUTE __attribute__((weak))\n'),
      entry('src/unity.c', 'void UNITY_WEAK_ATTRIBUTE setUp(void) { }\n'),
    ])
    expect([...names]).toEqual(['UNITY_WEAK_ATTRIBUTE'])
  })

  it('accepts an indented directive, a spaced `#`, a body-less define and a function-like macro', () => {
    const names = collectMacroNames([
      entry(
        'u/unity_internals.h',
        [
          '#   define UNITY_PTR_ATTRIBUTE',
          '  #define CJSON_CDECL __attribute__((stdcall))',
          '#define ASSERT_TRUE(cond) test_assert_true((cond), __LINE__, __FILE__)',
          'typedef float UNITY_FLOAT;',
        ].join('\n'),
      ),
    ])
    expect([...names].sort()).toEqual(['ASSERT_TRUE', 'CJSON_CDECL', 'UNITY_PTR_ATTRIBUTE'])
  })

  it('ignores a directive that does not start the line and a name that is not an identifier', () => {
    const names = collectMacroNames([
      entry('x/misc.c', '// #define FAKE_ONE\nint x = 1; /* #define FAKE_TWO */\n#define 9BAD\n\n#define\n'),
    ])
    expect([...names]).toEqual([])
  })

  it('is empty for a file set with no preprocessor and for no files at all', () => {
    expect(collectMacroNames([entry('a/app.py', 'x = 1\n# a comment\n')])).toEqual(new Set<string>())
    expect(collectMacroNames([])).toEqual(new Set<string>())
  })

  it('indexes every analysed entry whatever language it was classified as', () => {
    // Scope decision, recorded in an10-evidence.md: the index is the whole file set, and the
    // grammar gate lives in `syntax.ts`, so no language table is duplicated here.
    const names = collectMacroNames([
      entry('a/Config.h', '#define SPAM 1\n#define spam 2\n'),
      entry('b/notes.txt', '#define EGGS\n'),
    ])
    expect([...names].sort()).toEqual(['EGGS', 'SPAM', 'spam'])
  })

  it('lists each name once even when several files define it', () => {
    const names = collectMacroNames([entry('a/x.h', '#define CJSON_CDECL\n'), entry('b/y.h', '#define CJSON_CDECL int\n')])
    expect(names.size).toBe(1)
  })
})
