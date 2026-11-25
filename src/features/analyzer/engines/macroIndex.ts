import type { ArchiveEntry } from '../archive/guard'

/**
 * A preprocessor definition, read the way the preprocessor reads it: the directive starts the
 * line (after any indentation), any amount of space may sit between `#` and `define`, the name is
 * an identifier and its body is optional. A function-like macro (`#define ASSERT_TRUE(cond) …`)
 * names the same token a syntax error chokes on, so the `(` does not disqualify it.
 */
const DEFINE_NAME = /^\s*#\s*define\s+([A-Za-z_]\w*)/gm

/**
 * Every macro name `#define`d anywhere in the analysed file set.
 *
 * The set is built across the whole batch and not per file because that is the case it has to
 * catch: in the M-08 holdout, `unity.c` defines nothing while `unity_internals.h` defines what
 * `unity.c` chokes on, so a per-file index is blind to exactly the false positives this exists for.
 * Which languages the caveat is then *applied* to is decided in `syntax.ts`, beside the grammar
 * table that measures the blindness, so this module deliberately holds no language list of its own.
 */
export function collectMacroNames(entries: readonly ArchiveEntry[]): ReadonlySet<string> {
  const names = new Set<string>()
  for (const entry of entries) {
    for (const match of entry.text.matchAll(DEFINE_NAME)) names.add(match[1])
  }
  return names
}
