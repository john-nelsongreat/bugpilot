/// <reference types="node" />
// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * G2 (owner-approved 2026-12-01): every analyzer fixture carries a `-text` pin in `.gitattributes`.
 *
 * The cause is a checkout divergence, not the committed bytes. All 27 fixtures are LF in the object
 * database (`git ls-files --eol` reports `i/lf` for every one), but on a machine with
 * `core.autocrlf=true` sixteen of them land in the worktree as CRLF while ten stay LF. The analyzer
 * therefore reads different input bytes on that machine than CI does on the same commit, and a rule
 * that keys on line terminators can disagree with CI without any test on either platform showing why.
 * `-text` stops Git converting the file, which makes the checked-out bytes equal the blob bytes on
 * every platform.
 *
 * The gate asserts coverage of the population rather than the bytes of the worktree, so it reads the
 * same on a Linux runner and on a Windows one. The sentinel list is what stops an empty directory
 * listing from satisfying it by accident.
 */

const FIXTURE_DIRS = ['src/features/analyzer/cli/fixtures', 'src/features/analyzer/rules/fixtures']
const SENTINELS = [
  'src/features/analyzer/rules/fixtures/mixed-line-endings.py',
  'src/features/analyzer/rules/fixtures/empty-catch.py',
  'src/features/analyzer/cli/fixtures/sample.py',
]
const ROOT = process.cwd()

function fixtureFiles(): string[] {
  return FIXTURE_DIRS.flatMap((dir) =>
    readdirSync(resolve(ROOT, dir)).map((name) => relative(ROOT, resolve(ROOT, dir, name)).split(sep).join('/')),
  ).sort()
}

/** First token of every non-comment `.gitattributes` rule that turns Git's text conversion off. */
function textPinnedPaths(): Set<string> {
  const lines = readFileSync(resolve(ROOT, '.gitattributes'), 'utf8').split(/\r?\n/)
  const pinned = new Set<string>()
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue
    const tokens = trimmed.split(/\s+/)
    if (tokens.some((token) => token === '-text' || token === 'text=false')) pinned.add(tokens[0])
  }
  return pinned
}

describe('G2 fixture line-ending pins', () => {
  const files = fixtureFiles()
  const pinned = textPinnedPaths()

  it('sees a non-empty fixture population, so coverage cannot pass by finding nothing', () => {
    expect(files.length, 'no fixture files were listed').toBeGreaterThan(0)
    for (const dir of FIXTURE_DIRS) {
      expect(files.filter((f) => f.startsWith(`${dir}/`)), `fixture dir ${dir} contributed nothing`).not.toEqual([])
    }
    for (const sentinel of SENTINELS) {
      expect(files, `sentinel fixture ${sentinel} is missing from the listing`).toContain(sentinel)
    }
  })

  it('pins every fixture file with a -text rule', () => {
    const unpinned = files.filter((f) => !pinned.has(f))
    expect(unpinned, `fixtures Git may rewrite on checkout: ${unpinned.join(' ')}`).toEqual([])
  })

  it('names only fixture files that exist, so a pin cannot outlive its file', () => {
    const orphans = [...pinned].filter((p) => p.startsWith('src/') && !files.includes(p))
    expect(orphans, `.gitattributes names files that are not in the fixture population: ${orphans.join(' ')}`).toEqual(
      [],
    )
  })
})
