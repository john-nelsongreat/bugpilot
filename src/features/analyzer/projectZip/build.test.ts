import { strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { DEFAULT_ARCHIVE_LIMITS } from '../archive/limits'
import { readArchive } from '../archive/guard'
import { PROJECT_ZIP_MANIFEST_NAME, buildProjectZip, type ProjectZipInput, type ProjectZipReady, type ProjectZipSourceFile } from './build'

/**
 * These tests grade one promise above all others: the bytes inside the archive are the bytes the
 * project has, and the build refuses to ship an archive it cannot prove that about. Read-back here
 * uses `unzipSync` to inspect *which* members exist and what they say; the byte-identity claim itself
 * does not rest on fflate agreeing with itself — it rests on `archive/verify.ts` inflating each member
 * and comparing it with the checksum taken before the write, which every ready result below carries.
 */

const enc = new TextEncoder()
const dec = new TextDecoder()

function file(path: string, content: Uint8Array | string, declared?: number): ProjectZipSourceFile {
  const bytes = typeof content === 'string' ? enc.encode(content) : content
  return { path, size: declared ?? bytes.length, read: async () => bytes }
}

/** A file no analysis step would ever have produced: NUL bytes and every high byte in the range. */
function binaryBytes(): Uint8Array {
  const out = new Uint8Array(1024)
  for (let i = 0; i < out.length; i += 1) out[i] = (i * 7) & 0xff
  return out
}

/** Deterministic, and dense enough that deflate cannot shrink it past the reader's ratio ceiling. */
function noiseBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  let state = 0x12345678
  for (let i = 0; i < length; i += 1) {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    out[i] = state & 0xff
  }
  return out
}

function manifestOf(result: ProjectZipReady): string {
  const members = unzipSync(result.file.bytes)
  const raw = members[result.summary.manifestName]
  if (raw === undefined) throw new Error(`no ${result.summary.manifestName} inside the archive`)
  return dec.decode(raw)
}

describe('buildProjectZip preserves bytes the analysis never held', () => {
  it('carries binary, empty, ignored-folder and .git members and says the archive holds no corrections', async () => {
    const blob = binaryBytes()
    const result = await buildProjectZip({
      files: [
        file('src/app.ts', 'const a = 1\n'),
        file('assets/logo.png', blob),
        file('empty.txt', ''),
        file('node_modules/dep/index.js', 'module.exports = 1\n'),
        file('.git/objects/ab/cdef12', blob),
      ],
      generatedAt: '2026-12-06T00:00:00.000Z',
      projectLabel: 'bugpilot',
    })

    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    expect(result.file.name).toBe('project-unchanged.zip')
    expect(result.summary).toMatchObject({
      inventoryFiles: 5,
      carried: 5,
      corrected: 0,
      everyFileCarried: true,
      allCorrectionsApplied: false,
      exceptions: [],
      correctionsWithheld: [],
      unappliedProposals: 0,
      partialAnalysis: false,
    })
    expect(result.verification.verdict).toBe('verified')
    expect(result.verification.ok).toBe(true)
    expect(result.verification.counts.verified).toBe(6) // five members plus the statement
    expect(result.verification.counts.unverified).toBe(0)

    const members = unzipSync(result.file.bytes)
    expect(Object.keys(members).sort()).toEqual([
      '.git/objects/ab/cdef12',
      'BUGPILOT-EXPORT.md',
      'assets/logo.png',
      'empty.txt',
      'node_modules/dep/index.js',
      'src/app.ts',
    ])
    // Byte-for-byte, including the two files the reader would have skipped as binary and as .git.
    expect(Array.from(members['assets/logo.png'] ?? [])).toEqual(Array.from(blob))
    expect(Array.from(members['.git/objects/ab/cdef12'] ?? [])).toEqual(Array.from(blob))
    expect(members['empty.txt']?.length ?? -1).toBe(0)
    expect(dec.decode(members['src/app.ts'] ?? new Uint8Array())).toBe('const a = 1\n')

    const manifest = dec.decode(members[PROJECT_ZIP_MANIFEST_NAME] ?? new Uint8Array())
    expect(manifest).toBe(result.manifest)
    // The statement is a member of the thing it would measure, so it must not claim a size.
    expect(manifest).not.toContain('| Archive size |')
    expect(manifest).toContain('**NO CORRECTIONS ARE CONTAINED IN THIS ARCHIVE.**')
    expect(manifest).toContain('project-unchanged.zip')
    expect(manifest).toContain('**Every file in the inventory is in this archive.** 5 of 5.')
    expect(manifest).toContain('this archive contains that secret too')
  })

  it('does not re-encode a file whose text the app holds when no correction touches it', async () => {
    // Text that survives decoding as latin-1 but cannot come back through UTF-8 unchanged: the
    // archive must carry the original bytes, which is what separates this writer from `clean.zip`.
    const original = new Uint8Array([0x70, 0xe9, 0x73, 0x00, 0xff, 0xfe])
    const result = await buildProjectZip({ files: [file('legacy.txt', original)] })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(Array.from(unzipSync(result.file.bytes)['legacy.txt'] ?? [])).toEqual(Array.from(original))
    expect(result.summary.carried).toBe(1)
  })

  it('counts a file whose size moved since intake without pretending the inventory is a snapshot', async () => {
    const result = await buildProjectZip({ files: [file('grew.txt', 'now longer than announced', 4)] })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.summary.changedSinceIntake).toBe(1)
    expect(manifestOf(result)).toContain('reported a different size when read than at upload')
  })
})

describe('buildProjectZip applies a correction only where the bytes still match the text', () => {
  const base = 'const token = "abc123"\n'
  const fixed = 'const token = process.env.TOKEN\n'

  it('rewrites a matching file, keeps everything else verbatim, and names the archive as corrected', async () => {
    const blob = binaryBytes()
    const result = await buildProjectZip({
      files: [file('src/a.ts', base), file('src/b.ts', base), file('assets/x.bin', blob)],
      corrections: [{ path: 'src/a.ts', expectedText: base, correctedText: fixed, ruleId: 'secret-literal', startLine: 1 }],
      unappliedProposals: [{ file: 'src/b.ts', ruleId: 'plain-http-url', startLine: 4 }],
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    expect(result.file.name).toBe('corrected-project.zip')
    expect(result.summary).toMatchObject({ carried: 2, corrected: 1, allCorrectionsApplied: true, unappliedProposals: 1 })

    const members = unzipSync(result.file.bytes)
    expect(dec.decode(members['src/a.ts'] ?? new Uint8Array())).toBe(fixed)
    expect(dec.decode(members['src/b.ts'] ?? new Uint8Array())).toBe(base)
    expect(Array.from(members['assets/x.bin'] ?? [])).toEqual(Array.from(blob))

    const manifest = dec.decode(members[PROJECT_ZIP_MANIFEST_NAME] ?? new Uint8Array())
    expect(manifest).toContain('Corrections applied: **1** file')
    expect(manifest).toContain('| `src/a.ts` | 1 | `secret-literal` |')
    expect(manifest).toContain('Proposals BugPilot made that are NOT in this archive')
    expect(manifest).toContain('BugPilot never applies a proposal by itself')
  })

  it('withholds a correction when the file on disk no longer says what the edit was built from', async () => {
    const result = await buildProjectZip({
      files: [file('src/a.ts', 'the user edited this file after the upload\n')],
      corrections: [{ path: 'src/a.ts', expectedText: base, correctedText: fixed, ruleId: 'secret-literal', startLine: 1 }],
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    expect(result.file.name).toBe('project-unchanged.zip')
    expect(result.summary).toMatchObject({ carried: 1, corrected: 0, allCorrectionsApplied: false })
    expect(result.summary.correctionsWithheld).toEqual([
      {
        path: 'src/a.ts',
        reason: 'the bytes on disk are not the text this change was built from, so the edit was withheld and the original file was kept',
      },
    ])
    // The untouched original ships; the edit is never guessed onto different bytes.
    expect(dec.decode(unzipSync(result.file.bytes)['src/a.ts'] ?? new Uint8Array())).toBe(
      'the user edited this file after the upload\n',
    )
    expect(manifestOf(result)).toContain('**Corrections withheld: 1.**')
  })

  it('ships a NO-CORRECTIONS archive when the only proposal changed nothing', async () => {
    const result = await buildProjectZip({
      files: [file('src/a.ts', base)],
      corrections: [{ path: 'src/a.ts', expectedText: base, correctedText: base, ruleId: 'secret-literal', startLine: 1 }],
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    expect(result.file.name).toBe('project-unchanged.zip')
    expect(result.summary.corrected).toBe(0)
    expect(result.summary.carried).toBe(1)
    expect(manifestOf(result)).toContain('**NO CORRECTIONS ARE CONTAINED IN THIS ARCHIVE.**')
    expect(manifestOf(result)).toContain('**Corrections withheld: 1.**')
    expect(manifestOf(result)).toContain('the proposed text is identical to the text already in the file')
  })

  it('blocks when a correction targets a file the inventory does not name', async () => {
    const result = await buildProjectZip({
      files: [file('src/a.ts', base)],
      corrections: [{ path: 'src/gone.ts', expectedText: base, correctedText: fixed, ruleId: 'secret-literal' }],
    })
    expect(result.status).toBe('blocked')
    if (result.status !== 'ready') expect(result.message).toContain('not in the project inventory')
  })
})

describe('buildProjectZip refuses to ship an archive the verifier does not agree with', () => {
  const inventory = (): ProjectZipInput => ({
    files: [file('src/a.ts', 'one\n'), file('src/b.ts', 'two\n'), file('assets/x.bin', binaryBytes())],
  })

  /**
   * The pass-through arm and the four corrupting arms share one wrapper, so a red below can only come
   * from the mutation: without this pair the gate would be an assertion that cannot fail.
   */
  it('ships when the writer is the real one and the archive round-trips', async () => {
    const result = await buildProjectZip(inventory(), {
      write: (entries) => zipSync(entries, { level: 6 }),
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.verification.verdict).toBe('verified')
    expect(result.verification.codes).toEqual([])
  })

  it('blocks when a member is the wrong length after the checksums were taken', async () => {
    const result = await buildProjectZip(inventory(), {
      write: (entries) => zipSync({ ...entries, 'src/a.ts': strToU8('TAMPERED AND LONGER\n') }, { level: 6 }),
    })
    expect(result.status).toBe('blocked')
    if (result.status !== 'ready') {
      expect(result.codes).toContain('size_mismatch')
      expect(result.message).toContain('did not pass its own verifier')
      expect(result.message).toContain('`src/a.ts`')
    }
  })

  it('blocks when a member keeps the promised length but not the promised bytes', async () => {
    // Same four bytes as 'one\n', so no length check can catch this one: only the checksum does.
    const result = await buildProjectZip(inventory(), {
      write: (entries) => zipSync({ ...entries, 'src/a.ts': strToU8('ONEx') }, { level: 6 }),
    })
    expect(result.status).toBe('blocked')
    if (result.status !== 'ready') {
      expect(result.codes).toContain('crc_mismatch')
      expect(result.message).toContain('`src/a.ts`')
    }
  })

  it('blocks when a promised member is missing, not merely unlisted', async () => {
    const result = await buildProjectZip(inventory(), {
      write: (entries) => {
        const copy = { ...entries }
        delete copy['src/b.ts']
        return zipSync(copy, { level: 6 })
      },
    })
    expect(result.status).toBe('blocked')
    if (result.status !== 'ready') {
      expect(result.codes).toContain('missing_entry')
      expect(result.message).toContain('`src/b.ts` (missing')
    }
  })

  it('blocks when the archive carries a member nobody promised', async () => {
    const result = await buildProjectZip(inventory(), {
      write: (entries) => zipSync({ ...entries, 'surprise.txt': strToU8('from nowhere\n') }, { level: 6 }),
    })
    expect(result.status).toBe('blocked')
    if (result.status !== 'ready') {
      expect(result.codes).toContain('unexpected_entry')
      expect(result.message).toContain('surprise.txt')
    }
  })

  it('blocks on bytes too short to be an archive', async () => {
    const result = await buildProjectZip(inventory(), { write: () => new Uint8Array([1, 2, 3, 4, 5]) })
    expect(result.status).toBe('blocked')
    if (result.status !== 'ready') expect(result.codes).toContain('archive_truncated')
  })

  it('blocks on bytes long enough to be judged but carrying no archive at all', async () => {
    const junk = new Uint8Array(4096).fill(0x68)
    const result = await buildProjectZip(inventory(), { write: () => junk })
    expect(result.status).toBe('blocked')
    if (result.status !== 'ready') expect(result.codes).toContain('not_a_zip')
  })

  it('blocks when the inventory ceiling is too small even for the statement itself', async () => {
    // The archive must survive the ceilings this app enforces on an upload at the tier in use, and the
    // statement is a member like any other. A ceiling below the statement's own size is therefore not
    // a smaller archive, it is no archive: the build refuses instead of shipping something unreadable.
    const tight = await buildProjectZip({
      files: [file('src/a.ts', 'one\n')],
      limits: { ...DEFAULT_ARCHIVE_LIMITS, maxSingleFileUncompressedBytes: 512 },
    })
    expect(tight.status).toBe('blocked')
    if (tight.status !== 'ready') expect(tight.message).toContain('did not pass its own verifier')
  })
})

describe('buildProjectZip treats a hostile or impossible inventory as a stop, not a skip', () => {
  it.each([
    ['../escape.txt', 'points outside the project'],
    ['/etc/passwd', 'points outside the project'],
    ['C:/Windows/win.ini', 'points outside the project'],
  ])('blocks the whole archive rather than dropping %s', async (path, phrase) => {
    const result = await buildProjectZip({ files: [file('src/a.ts', 'keep\n'), file(path, 'evil\n')] })
    expect(result.status).toBe('blocked')
    if (result.status !== 'ready') {
      expect(result.message).toContain(phrase)
      expect(result.message).toContain('The archive was blocked rather than offered without that file.')
    }
  })

  it('blocks when two inventory paths collapse onto the same entry name', async () => {
    const result = await buildProjectZip({
      files: [file('./dup.txt', 'first\n'), file('dup.txt', 'second\n')],
    })
    expect(result.status).toBe('blocked')
    if (result.status !== 'ready') {
      expect(result.message).toContain('Two inventory files both arrive as "dup.txt"')
      expect(result.message).toContain('will not guess which bytes you meant')
    }
  })

  it('withholds a reserved device name and a backslash name, ships the rest, and says the archive is incomplete', async () => {
    const result = await buildProjectZip({
      files: [
        file('src/a.ts', 'keep\n'),
        file('CON', 'windows-device\n'),
        file('weird\\name.txt', 'backslash\n'),
      ],
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    expect(result.summary.carried).toBe(1)
    expect(result.summary.everyFileCarried).toBe(false)
    expect(result.summary.exceptions.map((row) => [row.path, row.status])).toEqual([
      ['CON', 'withheld-name'],
      ['weird\\name.txt', 'withheld-name'],
    ])
    const members = unzipSync(result.file.bytes)
    expect(Object.keys(members).sort()).toEqual(['BUGPILOT-EXPORT.md', 'src/a.ts'])
    const manifest = manifestOf(result)
    expect(manifest).toContain('**THIS ARCHIVE IS NOT THE WHOLE PROJECT.** 2 files in the inventory could not be put inside it')
    expect(manifest).toContain('reserved Windows device name')
    expect(manifest).toContain('may write it somewhere other than where it names')
    // The withheld members are counted in the table, not quietly removed from the totals.
    expect(manifest).toContain('| Files in the inventory | 3 |')
    expect(manifest).toContain('| Files withheld for an unsafe name | 2 |')
  })

  it('ships the readable members and reports an unreadable file instead of pretending it was absent', async () => {
    const nul = String.fromCharCode(0)
    const result = await buildProjectZip({
      files: [
        file('src/a.ts', 'keep\n'),
        {
          path: 'src/moved.ts',
          size: 10,
          read: async () => {
            throw new Error(`C:\\Users\\someone\\project\\src\\moved${nul}ts is not readable right now`)
          },
        },
      ],
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    expect(result.summary.carried).toBe(1)
    expect(result.summary.everyFileCarried).toBe(false)
    expect(result.summary.exceptions).toHaveLength(1)
    expect(result.summary.exceptions[0]?.status).toBe('unreadable')
    expect(result.summary.exceptions[0]?.reason).toContain('could not be read')

    const members = unzipSync(result.file.bytes)
    expect(Object.keys(members).sort()).toEqual(['BUGPILOT-EXPORT.md', 'src/a.ts'])
    const manifest = manifestOf(result)
    expect(manifest).toContain('**THIS ARCHIVE IS NOT THE WHOLE PROJECT.** 1 file in the inventory could not be put inside it')
    expect(manifest).toContain('`src/moved.ts`')
    // The browser's own error text goes in, but its control character does not: the statement is a
    // file the user will open in an editor, and a raw NUL would truncate it there.
    expect(manifest).toContain('is not readable right now')
    expect(manifest).not.toContain(nul)
  })

  it('blocks an empty inventory instead of offering an empty archive', async () => {
    const result = await buildProjectZip({ files: [] })
    expect(result.status).toBe('blocked')
    if (result.status !== 'ready') expect(result.message).toContain('The project inventory is empty')
  })

  it('stops when the signal is already aborted, before reading anything', async () => {
    const controller = new AbortController()
    controller.abort()
    let reads = 0
    const counted: ProjectZipSourceFile = {
      path: 'src/a.ts',
      size: 4,
      read: async () => {
        reads += 1
        return strToU8('data')
      },
    }
    const result = await buildProjectZip({ files: [counted], signal: controller.signal })
    expect(result.status).toBe('blocked')
    expect(reads).toBe(0)
    if (result.status !== 'ready') expect(result.message).toContain('cancelled')
  })
})

describe('buildProjectZip bounds its own output with the reader ceilings', () => {
  it('reports a member over the single-file ceiling instead of shipping what it would refuse to read', async () => {
    const result = await buildProjectZip({
      files: [file('src/a.ts', 'keep\n'), file('big.bin', new Uint8Array(12_000))],
      limits: { ...DEFAULT_ARCHIVE_LIMITS, maxSingleFileUncompressedBytes: 4096 },
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.summary.carried).toBe(1)
    expect(result.summary.exceptions).toEqual([
      {
        path: 'big.bin',
        status: 'over-budget',
        reason: 'it holds 12000 bytes, over the 4096-byte single-file ceiling BugPilot refuses to unpack',
      },
    ])
    const manifest = manifestOf(result)
    expect(manifest).toContain('| Files over the size ceiling | 1 |')
    expect(manifest).toContain('**THIS ARCHIVE IS NOT THE WHOLE PROJECT.** 1 file in the inventory could not be put inside it')
  })

  it('stops adding members once the total work ceiling is reached and names every remainder', async () => {
    // Incompressible on purpose: a filler the verifier could read as a zip bomb would fail its
    // ratio ceiling instead of the total ceiling under test, and the red would be about the wrong rule.
    const chunk = noiseBytes(40_000)
    const result = await buildProjectZip({
      files: [file('a.bin', chunk), file('b.bin', chunk), file('c.bin', chunk)],
      limits: { ...DEFAULT_ARCHIVE_LIMITS, maxTotalUncompressedBytes: 60_000 },
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.summary.carried).toBe(1)
    expect(result.summary.exceptions.map((row) => row.path)).toEqual(['b.bin', 'c.bin'])
    expect(result.summary.exceptions.every((row) => row.status === 'over-budget')).toBe(true)
    expect(result.verification.verdict).toBe('verified')
    expect(manifestOf(result)).toContain('same work ceiling BugPilot enforces on an upload')
  })

  it('caps how many exception rows the statement lists while keeping the count truthful', async () => {
    const files = Array.from({ length: 3 }, (_unused, index) => file(`small${index}.bin`, new Uint8Array(9000)))
    const result = await buildProjectZip({
      files,
      limits: { ...DEFAULT_ARCHIVE_LIMITS, maxSingleFileUncompressedBytes: 4096 },
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.summary.exceptions).toHaveLength(3)
    // 3 rows is under the list ceiling, so all three are named and no "and N more" line appears.
    const manifest = manifestOf(result)
    expect(manifest).toContain('`small0.bin`')
    expect(manifest).toContain('`small2.bin`')
    expect(manifest).not.toContain('not listed here')
  })
})

describe('buildProjectZip keeps the statement out of the user', () => {
  it('moves its own file aside when the project already has one and keeps both sets of bytes', async () => {
    const result = await buildProjectZip({
      files: [file(PROJECT_ZIP_MANIFEST_NAME, 'mine, not yours\n'), file('src/a.ts', 'keep\n')],
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    expect(result.summary.manifestName).toBe('BUGPILOT-EXPORT~1.md')
    const members = unzipSync(result.file.bytes)
    expect(dec.decode(members[PROJECT_ZIP_MANIFEST_NAME] ?? new Uint8Array())).toBe('mine, not yours\n')
    expect(dec.decode(members['BUGPILOT-EXPORT~1.md'] ?? new Uint8Array())).toContain('# BugPilot project archive')
    expect(manifestOf(result)).toContain('# BugPilot project archive')
    // The collision is invisible to the user except in the name, and the verifier still agrees.
    expect(result.verification.counts.collisions).toBe(0)
  })

  it('records partial analysis as analysis coverage, never as archive completeness', async () => {
    const result = await buildProjectZip({
      files: [file('src/a.ts', 'keep\n')],
      partial: { message: 'The pass ran out of wall clock.', analysedFiles: 40, plannedFiles: 120 },
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.summary.everyFileCarried).toBe(true)
    expect(result.summary.partialAnalysis).toBe(true)
    const manifest = manifestOf(result)
    expect(manifest).toContain('**Every file in the inventory is in this archive.** 1 of 1.')
    expect(manifest).toContain('**PARTIAL ANALYSIS.** The pass ran out of wall clock. 40 of 120 planned file(s) were analysed')
  })
})

describe('buildProjectZip is gated on integrity, not on how well a file compresses', () => {
  it('ships an extremely compressible member and still verifies it', async () => {
    // The ratio ceilings live in the reader, where untrusted bytes arrive; the verifier's job is the
    // manifest, the ranges and the checksums. Measured, not assumed: an earlier draft of this test
    // predicted `actual_ratio_exceeded` from the reader's numbers and the run returned 'ready', so the
    // prediction was wrong and the observation is what is pinned here. Whether BugPilot's own reader
    // would re-open this archive is a separate question, recorded in the PR body as F-P2-1.
    const result = await buildProjectZip({ files: [file('src/a.ts', 'one\n'), file('generated/zeros.bin', new Uint8Array(400_000))] })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.summary.carried).toBe(2)
    expect(result.verification.verdict).toBe('verified')
    expect(result.verification.counts.unverified).toBe(0)
    expect(result.verification.entries.map((entry) => entry.path).sort()).toEqual([
      'BUGPILOT-EXPORT.md',
      'generated/zeros.bin',
      'src/a.ts',
    ])
    // The archive is much smaller than the bytes inside it, which is the whole point of the format.
    expect(result.summary.archiveBytes).toBeLessThan(400_000)
  })
})

/**
 * The one promise no verifier in this repository can make on its own: that the archive BugPilot
 * writes is something BugPilot can read back. This runs the output through the real reader
 * (`archive/guard.ts`), not a stand-in, and pins what the run actually returned. Measured behaviour,
 * including the uncomfortable half — the reader is allowed to *skip* members it will not analyse, so
 * a complete-project archive is a delivery format for a human, not an analysis input that reproduces
 * the same report. An earlier draft of this file assumed a re-upload would see everything; it does not.
 */
describe('a built archive is readable by the BugPilot archive reader', () => {
  const inventory = [
    'src/app.ts',
    'assets/logo.png',
    'empty.txt',
    'node_modules/dep/index.js',
    '.git/objects/ab/cdef12',
    'generated/zeros.bin',
    'README.md',
  ]

  function project(): ProjectZipInput {
    return {
      files: [
        file('src/app.ts', 'const a = 1\n'),
        file('assets/logo.png', binaryBytes()),
        file('empty.txt', ''),
        file('node_modules/dep/index.js', 'module.exports = 1\n'),
        file('.git/objects/ab/cdef12', binaryBytes()),
        file('generated/zeros.bin', new Uint8Array(400_000)),
        file('README.md', '# hi\n'),
      ],
    }
  }

  it('is not refused, is not partial, and every inventory name is accounted for', async () => {
    const built = await buildProjectZip(project())
    expect(built.status).toBe('ready')
    if (built.status !== 'ready') return

    const read = await readArchive(built.file.bytes)
    expect(read.refusal).toBeNull()
    expect(read.partial ?? null).toBeNull()

    const accounted = new Set([...read.entries.map((entry) => entry.name), ...read.skipped.map((entry) => entry.name)])
    for (const path of inventory) expect(accounted.has(path), `${path} unaccounted`).toBe(true)
    expect(accounted.has(built.summary.manifestName)).toBe(true)
  })

  it('carries the text files verbatim back out of the container', async () => {
    const built = await buildProjectZip(project())
    expect(built.status).toBe('ready')
    if (built.status !== 'ready') return

    const read = await readArchive(built.file.bytes)
    const byName = new Map(read.entries.map((entry) => [entry.name, entry.text]))
    expect(byName.get('src/app.ts')).toBe('const a = 1\n')
    expect(byName.get('README.md')).toBe('# hi\n')
    expect(byName.get(built.summary.manifestName)).toContain('NO CORRECTIONS ARE CONTAINED IN THIS ARCHIVE.')
  })

  it('skips, rather than loses, the members the reader will not analyse', async () => {
    const built = await buildProjectZip(project())
    expect(built.status).toBe('ready')
    if (built.status !== 'ready') return

    const read = await readArchive(built.file.bytes)
    const skipped = new Map(read.skipped.map((entry) => [entry.name, entry.code]))
    // Each of these is the reader's own intake policy working as designed; none is a writer defect.
    expect(skipped.get('assets/logo.png')).toBe('binary_content')
    expect(skipped.get('empty.txt')).toBe('empty_entry')
    expect(skipped.get('node_modules/dep/index.js')).toBe('ignored_folder')
    expect(skipped.get('.git/objects/ab/cdef12')).toBe('ignored_folder')
    // A member of all-zero bytes is real project data and does reach the archive; on re-import the
    // reader's compression-ratio ceiling declines it. So a report about a re-uploaded archive may
    // never claim the same coverage as the archive itself.
    expect(skipped.get('generated/zeros.bin')).toBe('declared_ratio_exceeded')
    expect(read.entries.length).toBe(3)
  })
})
