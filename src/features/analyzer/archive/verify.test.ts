import { describe, expect, it } from 'vitest'
import { unzipSync } from 'fflate'
import { buildZip, plantedLocalEntry, type ZipEntrySpec } from '../../../test/zipFixtures'
import { DEFAULT_ARCHIVE_LIMITS } from './limits'
import {
  ZIP_VERIFY_ONLY_CODES,
  reservedDeviceStem,
  verifyZipArchive,
  type ZipExpectedEntry,
  type ZipVerificationReport,
} from './verify'

/**
 * The independent verifier: it locates the end records, walks the central directory, opens each
 * local header itself, expands the payload with nothing but a byte expander, and compares what it
 * computed against what the caller already believes the archive holds. Two rules shape every case.
 *
 * The first is that the ZIP library is not an oracle. `fflate.unzipSync` is the quickest way to see
 * what an archive contains, and it grades a forged checksum, a hidden extra member, a duplicate name
 * and a traversal path as ordinary files. Each of those is measured here beside the verifier's own
 * answer, so a library update that becomes quietly tolerant cannot also make this suite vacuous.
 *
 * The second is that a refusal must name its defect and a stop must look like a stop. Three verdicts
 * stay distinct: `refused` means a defect was found, `incomplete` means the pass could not finish,
 * `verified` means every expected entry was proved and nothing else arrived. The verdict, the codes,
 * the per-entry rows and the counts are all pinned, because a caller deciding whether an archive it
 * wrote can still be trusted needs to tell those three situations apart.
 */

const enc = new TextEncoder()

/**
 * A slow bitwise checksum, deliberately unrelated to the table-driven one in `./crc32` and to the
 * fixture writer's copy. Three implementations agreeing is evidence; two calls into one function
 * are not.
 */
function crc32Of(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i]
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

const HELLO = enc.encode('hello world\n')
const BEE = enc.encode('bee\n')
const X_BODY = enc.encode('x\n')

function expected(path: string, body: Uint8Array, extra: Partial<ZipExpectedEntry> = {}): ZipExpectedEntry {
  return { path, crc32: crc32Of(body), uncompressedSize: body.length, ...extra }
}

/** Expectations that match the specs byte for byte: the honest baseline a real writer would hand over. */
function manifestOf(specs: ZipEntrySpec[]): ZipExpectedEntry[] {
  return specs.map((spec) => {
    const body = typeof spec.content === 'string' ? enc.encode(spec.content) : (spec.content ?? new Uint8Array(0))
    return expected(spec.name, body, spec.directory ? { directory: true } : {})
  })
}

const summary = (report: ZipVerificationReport) => ({
  verdict: report.verdict,
  ok: report.ok,
  codes: report.codes,
})

const rows = (report: ZipVerificationReport) =>
  report.entries.map((entry) => [entry.path, entry.verdict, entry.codes, entry.centralDirectoryIndex])

const rowFor = (report: ZipVerificationReport, path: string) => {
  const found = report.entries.find((entry) => entry.path === path)
  if (!found) throw new Error(`no row for ${JSON.stringify(path)} in ${JSON.stringify(rows(report))}`)
  return found
}

/** Limits are a whole object at the call site, so a test overrides one knob and keeps the shipped rest. */
function limitsWith(overrides: Partial<typeof DEFAULT_ARCHIVE_LIMITS>) {
  return { ...DEFAULT_ARCHIVE_LIMITS, ...overrides }
}

/** Locates a central-directory record by index so a test can forge a field the builder never varies. */
function patchCentralRecord(bytes: Uint8Array, recordIndex: number, at: number, value: number): Uint8Array {
  const out = Uint8Array.from(bytes)
  const view = new DataView(out.buffer)
  const cdOffset = view.getUint32(out.length - 22 + 16, true)
  let pos = cdOffset
  for (let i = 0; i < recordIndex; i += 1) {
    const head = new DataView(out.buffer, pos)
    pos += 46 + head.getUint16(28, true) + head.getUint16(30, true) + head.getUint16(32, true)
  }
  view.setUint16(pos + at, value, true)
  return out
}

const TWO_SPECS: ZipEntrySpec[] = [
  { name: 'a.txt', content: HELLO },
  { name: 'b.txt', content: BEE },
]
const TWO_MANIFEST = () => manifestOf(TWO_SPECS)
const FIVE_SPECS: ZipEntrySpec[] = Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.txt`, content: `body ${i}\n` }))
const FIVE_MANIFEST = () =>
  Array.from({ length: 5 }, (_, i) => expected(`f${i}.txt`, enc.encode(`body ${i}\n`)))

describe('an honest archive verifies, and the report shows how it knows', () => {
  it('verifies stored entries and reports the counts that make the verdict mean something', () => {
    const bytes = buildZip(TWO_SPECS)
    const report = verifyZipArchive(bytes, TWO_MANIFEST())

    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
    expect(report.counts).toEqual({
      manifest: 2,
      centralDirectory: 2,
      verified: 2,
      refused: 0,
      missing: 0,
      unexpected: 0,
      unverified: 0,
      crcMismatch: 0,
      sizeMismatch: 0,
      collisions: 0,
    })
    expect(report.limitsHit).toEqual([])
    expect(report.archive).toEqual({
      bytes: bytes.length,
      endOfCentralDirectoryAt: bytes.length - 22,
      centralDirectoryOffset: 86,
      centralDirectorySize: 102,
      declaredEntryCount: 2,
      zip64: false,
      truncated: false,
      stubPrefix: 0,
    })
    expect(report.message).toBe('All 2 expected entries verified independently.')
    expect(rows(report)).toEqual([
      ['a.txt', 'verified', [], 0],
      ['b.txt', 'verified', [], 1],
    ])
  })

  it('records the checksum, the lengths, the method and the index position for each entry', () => {
    const report = verifyZipArchive(buildZip(TWO_SPECS), TWO_MANIFEST())
    const first = rowFor(report, 'a.txt')

    expect(first.expectedCrc32).toBe(crc32Of(HELLO))
    expect(first.observedCrc32).toBe(crc32Of(HELLO))
    expect(first.expectedUncompressedSize).toBe(HELLO.length)
    expect(first.observedUncompressedSize).toBe(HELLO.length)
    expect(first.observedCompressedSize).toBe(HELLO.length)
    expect(first.method).toBe(0)
    expect(first.message).toBe('a.txt verified at 12 bytes.')
  })

  it('verifies a deflated body by expanding it itself', () => {
    const body = enc.encode('repeat '.repeat(4000))
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: body, method: 8 }]), [expected('a.txt', body)])

    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
    expect(rowFor(report, 'a.txt').method).toBe(8)
    expect(rowFor(report, 'a.txt').observedUncompressedSize).toBe(body.length)
  })

  it('verifies zip64 archives in both sparse and dense extra-field shapes', () => {
    const spec: ZipEntrySpec = { name: 'a.txt', content: HELLO, zip64: 'uncompressed' }
    const sparse = verifyZipArchive(buildZip([spec], { zip64: true }), [expected('a.txt', HELLO)])
    const dense = verifyZipArchive(
      buildZip([spec], { zip64: true, zip64ExtraShape: 'dense' }),
      [expected('a.txt', HELLO)],
    )

    expect(sparse.verdict).toBe('verified')
    expect(sparse.archive.zip64).toBe(true)
    expect(dense.verdict).toBe('verified')
    expect(dense.archive.zip64).toBe(true)
  })

  it('verifies an archive whose ordinary end record is honest beside a zip64 one', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO }], { zip64: true, zip64EocdHonest: true }), [
      expected('a.txt', HELLO),
    ])

    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
  })

  it('verifies an archive behind a self-extracting stub, in either offset convention', () => {
    const stub = enc.encode('MZ\x90\x00' + 'stub padding bytes\n'.repeat(10))
    const relative = verifyZipArchive(buildZip(TWO_SPECS, { prepend: stub, zipRelativeOffsets: true }), TWO_MANIFEST())
    const absolute = verifyZipArchive(buildZip(TWO_SPECS, { prepend: stub }), TWO_MANIFEST())

    expect(relative.verdict).toBe('verified')
    expect(relative.archive.stubPrefix).toBe(stub.length)
    expect(relative.archive.centralDirectoryOffset).toBe(86 + stub.length)
    // A writer whose offsets already count the stub needs no prefix, and inferring one would be wrong.
    expect(absolute.verdict).toBe('verified')
    expect(absolute.archive.stubPrefix).toBe(0)
  })

  it('verifies a stubbed zip64 archive, where the prefix has to survive two offset tables', () => {
    const stub = enc.encode('MZ\x90\x00' + 'stub padding bytes\n'.repeat(10))
    const report = verifyZipArchive(
      buildZip([{ name: 'a.txt', content: HELLO, zip64: true }], { prepend: stub, zipRelativeOffsets: true, zip64: true }),
      [expected('a.txt', HELLO)],
    )

    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
    expect(report.archive.stubPrefix).toBe(stub.length)
  })

  it('verifies an archive with an end-of-directory comment and one with bytes after the end record', () => {
    const commented = verifyZipArchive(buildZip(TWO_SPECS, { comment: 'a comment' }), TWO_MANIFEST())
    const padded = verifyZipArchive(buildZip(TWO_SPECS, { append: enc.encode('tail junk') }), TWO_MANIFEST())

    expect(commented.verdict).toBe('verified')
    expect(padded.verdict).toBe('verified')
  })

  it('verifies a streaming writer that leaves the local header empty and repeats the numbers after the data', () => {
    const base = { name: 'a.txt', content: HELLO, dataDescriptor: true } as ZipEntrySpec
    const variants: Array<[string, Uint8Array]> = [
      ['honest', buildZip([base])],
      ['no signature', buildZip([{ ...base, descriptorSignature: false }])],
      ['eight-byte sizes', buildZip([{ ...base, descriptorZip64Sizes: true }])],
      ['numbers kept in both places', buildZip([{ ...base, descriptorLocalHonest: true }])],
      ['a zip64 entry', buildZip([{ ...base, zip64: true }], { zip64: true })],
    ]

    for (const [label, bytes] of variants) {
      const report = verifyZipArchive(bytes, [expected('a.txt', HELLO)])
      expect(report.verdict, label).toBe('verified')
      expect(report.codes, label).toEqual([])
    }
  })

  it('verifies a folder entry the manifest asked for, in either marking convention', () => {
    const unix = buildZip([{ name: 'd/', directory: true }, { name: 'd/a.txt', content: HELLO }])
    const dosBit = buildZip([{ name: 'd', directory: true, externalAttrsOverride: (0o40755 << 16) | 0x0010 }])

    expect(rows(verifyZipArchive(unix, [expected('d/', new Uint8Array(0), { directory: true }), expected('d/a.txt', HELLO)]))).toEqual([
      ['d/', 'verified', [], 0],
      ['d/a.txt', 'verified', [], 1],
    ])
    expect(verifyZipArchive(dosBit, [expected('d', new Uint8Array(0), { directory: true })]).verdict).toBe('verified')
  })

  it('verifies an empty archive against an empty manifest', () => {
    const report = verifyZipArchive(buildZip([]), [])

    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
    expect(report.counts.centralDirectory).toBe(0)
  })

  it('names the verifier-only reason codes so a caller can match against a fixed list', () => {
    expect(ZIP_VERIFY_ONLY_CODES).toEqual([
      'missing_entry',
      'unexpected_entry',
      'size_mismatch',
      'central_count_mismatch',
      'manifest_duplicate',
      'incomplete_verification',
    ])
  })
})

describe('the ZIP library is not an oracle', () => {
  it('hands back a forged-checksum file as if it were fine, while the verifier reads the bytes', () => {
    const bytes = buildZip([{ name: 'a.txt', content: HELLO, crcOverride: 0xdeadbeef }])

    // The library returns the corrupt entry without a word about the checksum it never compared.
    expect(Object.keys(unzipSync(bytes))).toEqual(['a.txt'])
    expect(unzipSync(bytes)['a.txt'].length).toBe(HELLO.length)

    const report = verifyZipArchive(bytes, [expected('a.txt', HELLO)])
    expect(summary(report)).toMatchObject({ verdict: 'refused', ok: false })
    expect(report.codes).toEqual(['crc_mismatch'])
    expect(report.counts.crcMismatch).toBe(1)
    // The manifest and the payload agree, so only a reader that recomputes catches the header's lie.
    expect(rowFor(report, 'a.txt').observedCrc32).toBe(crc32Of(HELLO))
  })

  it('catches the opposite direction too: an honest header beside a manifest that lies', () => {
    const bytes = buildZip([{ name: 'a.txt', content: HELLO }])
    const report = verifyZipArchive(bytes, [{ path: 'a.txt', crc32: 0x1234_5678, uncompressedSize: HELLO.length }])

    expect(report.verdict).toBe('refused')
    expect(report.codes).toEqual(['crc_mismatch'])
    expect(rowFor(report, 'a.txt').expectedCrc32).toBe(0x1234_5678)
    expect(rowFor(report, 'a.txt').observedCrc32).toBe(crc32Of(HELLO))
    expect(report.message).toContain('a.txt')
  })

  it('hides nothing from the library but a member the manifest never named, which the verifier counts', () => {
    const bytes = buildZip([{ name: 'a.txt', content: HELLO }, { name: 'secret.txt', content: 'sneak\n' }])

    expect(Object.keys(unzipSync(bytes))).toEqual(['a.txt', 'secret.txt'])

    const report = verifyZipArchive(bytes, [expected('a.txt', HELLO)])
    expect(report.codes).toEqual(['central_count_mismatch', 'unexpected_entry'])
    expect(rows(report)).toEqual([
      ['a.txt', 'verified', [], 0],
      ['secret.txt', 'unexpected', ['unexpected_entry'], 1],
    ])
    expect(report.message).toContain('central directory 2, expected 1')
  })

  it('accepts a traversal, an absolute path and a device name as ordinary keys', () => {
    const hostile = [
      '../../etc/passwd',
      '/absolute/path.txt',
      'C:\\Windows\\x.txt',
      'back\\slash.txt',
      'nul.txt',
      'COM1.dat',
      'a.txt\x00evil.txt',
      'dir//double.txt',
      '../ok.txt',
    ]
    const bytes = buildZip(hostile.map((name) => ({ name, content: X_BODY })))
    const report = verifyZipArchive(
      bytes,
      hostile.map((name) => expected(name, X_BODY)),
    )

    // The library hands every one of those names back unchanged, including the cut-short one.
    expect(Object.keys(unzipSync(bytes))).toEqual(hostile)

    expect(report.verdict).toBe('refused')
    expect(report.codes).toEqual([
      'path_traversal',
      'absolute_path',
      'drive_letter_path',
      'backslash_in_path',
      'reserved_device_name',
      'null_byte_in_name',
      'missing_entry',
      'unexpected_entry',
    ])
    expect(report.counts).toMatchObject({
      manifest: 9,
      centralDirectory: 9,
      verified: 1,
      refused: 7,
      missing: 1,
      unexpected: 1,
      collisions: 0,
    })
    expect(rows(report)).toEqual([
      ['../../etc/passwd', 'refused', ['path_traversal'], 0],
      ['/absolute/path.txt', 'refused', ['absolute_path'], 1],
      ['C:\\Windows\\x.txt', 'refused', ['drive_letter_path'], 2],
      ['back\\slash.txt', 'refused', ['backslash_in_path'], 3],
      ['nul.txt', 'refused', ['reserved_device_name'], 4],
      ['COM1.dat', 'refused', ['reserved_device_name'], 5],
      ['a.txt\x00evil.txt', 'missing', ['missing_entry'], null],
      ['dir//double.txt', 'verified', [], 7],
      ['../ok.txt', 'refused', ['path_traversal'], 8],
      // The NUL cuts the stored name to nothing, so the record cannot be the entry it claims to be.
      ['', 'unexpected', ['unexpected_entry', 'null_byte_in_name'], 6],
    ])
  })

  it('collapses two members with the same name into one key, which the verifier refuses', () => {
    const bytes = buildZip([{ name: 'a.txt', content: HELLO }, { name: 'a.txt', content: BEE }])

    expect(Object.keys(unzipSync(bytes))).toEqual(['a.txt'])

    const report = verifyZipArchive(bytes, [expected('a.txt', HELLO)])
    expect(report.verdict).toBe('refused')
    expect(report.codes).toEqual(['duplicate_name', 'central_count_mismatch'])
    // One row per path, and it carries the hidden member's defect rather than calling the path clean.
    expect(rows(report)).toEqual([['a.txt', 'refused', ['duplicate_name'], 0]])
    expect(report.counts).toMatchObject({ manifest: 1, centralDirectory: 2, verified: 0, refused: 1 })
    expect(report.message).toContain('same name')
  })
})

describe('checksums and lengths', () => {
  it('refuses a deflated body whose checksum was forged', () => {
    const body = enc.encode('repeat '.repeat(4000))
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: body, method: 8, crcOverride: 0xdeadbeef }]), [
      expected('a.txt', body),
    ])

    expect(report.codes).toEqual(['crc_mismatch'])
    expect(report.counts.crcMismatch).toBe(1)
  })

  it('refuses an index that understates how many bytes a member occupies', () => {
    const specs: ZipEntrySpec[] = [{ name: 'a.txt', content: HELLO, declaredCompressed: 40 }, { name: 'b.txt', content: BEE }]
    const report = verifyZipArchive(buildZip(specs), [
      { ...expected('a.txt', HELLO), compressedSize: 40 },
      expected('b.txt', BEE),
    ])

    // Reading past the member swallows the next header, so the bytes no longer match any claim.
    expect(report.codes).toEqual(['declared_size_understated', 'size_mismatch', 'crc_mismatch'])
    expect(rows(report)).toEqual([
      ['a.txt', 'refused', ['declared_size_understated', 'size_mismatch', 'crc_mismatch'], 0],
      ['b.txt', 'verified', [], 1],
    ])
    expect(report.counts).toMatchObject({ verified: 1, refused: 1, crcMismatch: 1, sizeMismatch: 1 })
  })

  it('refuses an uncompressed length that disagrees with the manifest and names the entry', () => {
    const body = enc.encode('repeat '.repeat(4000))
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: body, method: 8, declaredUncompressed: body.length - 5 }]), [
      expected('a.txt', body),
    ])

    expect(report.codes).toEqual(['size_mismatch'])
    expect(report.counts.sizeMismatch).toBe(1)
    expect(report.message).toContain('a.txt: the index says 27995 uncompressed bytes, the manifest says 28000')
  })

  it('refuses a compressed length so short the body cannot be expanded, and names the damage', () => {
    const body = enc.encode('repeat '.repeat(4000))
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: body, method: 8, declaredCompressed: 5 }]), [
      expected('a.txt', body),
    ])

    expect(report.verdict).toBe('refused')
    expect(report.codes).toEqual(['corrupt_deflate_stream'])
    expect(report.message).toContain('The compressed data for "a.txt"')
  })

  it('refuses a manifest length that disagrees with the index', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO }]), [
      { path: 'a.txt', crc32: crc32Of(HELLO), uncompressedSize: HELLO.length + 5 },
    ])

    expect(report.codes).toEqual(['size_mismatch'])
    expect(report.counts.sizeMismatch).toBe(1)
    expect(report.message).toContain('the index says 12 uncompressed bytes, the manifest says 17')
  })
})

describe('membership', () => {
  it('reports an expected entry with no record as missing rather than quietly short', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO }]), [
      expected('a.txt', HELLO),
      expected('gone.txt', BEE),
    ])

    expect(report.codes).toEqual(['central_count_mismatch', 'missing_entry'])
    expect(rows(report)).toEqual([
      ['a.txt', 'verified', [], 0],
      ['gone.txt', 'missing', ['missing_entry'], null],
    ])
  })

  it('separates a missing member from an extra one when the counts still agree', () => {
    const report = verifyZipArchive(buildZip(TWO_SPECS), [expected('a.txt', HELLO), expected('c.txt', enc.encode('cee\n'))])

    expect(report.codes).toEqual(['missing_entry', 'unexpected_entry'])
    expect(report.counts.missing).toBe(1)
    expect(report.counts.unexpected).toBe(1)
    expect(rows(report)).toEqual([
      ['a.txt', 'verified', [], 0],
      ['c.txt', 'missing', ['missing_entry'], null],
      ['b.txt', 'unexpected', ['unexpected_entry'], 1],
    ])
  })

  it('refuses a manifest that names the same path twice', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO }]), [
      expected('a.txt', HELLO),
      expected('a.txt', HELLO),
    ])

    expect(report.codes).toEqual(['manifest_duplicate'])
    expect(report.verdict).toBe('refused')
    expect(rows(report)).toEqual([
      ['a.txt', 'refused', ['manifest_duplicate'], null],
      ['a.txt', 'verified', [], 0],
    ])
    expect(rowFor(report, 'a.txt').codes).toEqual(['manifest_duplicate'])
    expect(report.message).toContain('more than once')
    expect(report.counts.manifest).toBe(1)
  })

  it('refuses two names differing only by case, because one write would hide the other', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO }, { name: 'A.TXT', content: BEE }]), [
      expected('a.txt', HELLO),
      expected('A.TXT', BEE),
    ])

    expect(report.codes).toEqual(['name_collision'])
    expect(report.counts.collisions).toBe(1)
    expect(rows(report)).toEqual([
      ['a.txt', 'verified', [], 0],
      ['A.TXT', 'refused', ['name_collision'], 1],
    ])
  })

  it('refuses an archive full of members the manifest never named', () => {
    const report = verifyZipArchive(buildZip(TWO_SPECS), [])

    expect(report.codes).toEqual(['central_count_mismatch', 'unexpected_entry'])
    expect(report.counts.unexpected).toBe(2)
    expect(report.verdict).toBe('refused')
    expect(report.message).toContain('central directory 2, expected 0')
  })
})

describe('unsafe paths', () => {
  it('refuses each shape and grades it as that entry’s own defect', () => {
    const cases: Array<[string, string, string]> = [
      ['../out.txt', 'path_traversal', 'points out of the archive'],
      ['/etc/passwd', 'absolute_path', 'starts with "/"'],
      ['C:\\Windows\\x.txt', 'drive_letter_path', 'contains a Windows drive letter'],
      ['src\\a.js', 'backslash_in_path', 'uses backslashes as separators'],
      ['nul.txt', 'reserved_device_name', 'Windows treats as a'],
      ['src/CON.txt', 'reserved_device_name', 'Windows treats as a'],
    ]

    for (const [name, code, fragment] of cases) {
      const report = verifyZipArchive(buildZip([{ name, content: X_BODY }]), [expected(name, X_BODY)])

      expect(report.codes, name).toEqual([code])
      expect(rowFor(report, name).codes, name).toEqual([code])
      expect(rowFor(report, name).verdict, name).toBe('refused')
      expect(report.message, name).toContain(fragment)
    }
  })

  it('refuses a NUL byte in a name and reports the record it produced', () => {
    const raw = new Uint8Array([0x61, 0x2e, 0x74, 0x78, 0x74, 0x00, 0x62])
    const bytes = buildZip([{ name: 'a.txt', content: X_BODY }], { rawNames: { 'a.txt': raw } })
    const report = verifyZipArchive(bytes, [expected('a.txt', X_BODY)])

    expect(report.codes).toEqual(['null_byte_in_name', 'missing_entry', 'unexpected_entry'])
    expect(rows(report)).toEqual([
      ['a.txt', 'missing', ['missing_entry'], null],
      ['', 'unexpected', ['unexpected_entry', 'null_byte_in_name'], 0],
    ])
    expect(report.message).toContain('cut short by a NUL byte')
  })

  it('finds the Windows device names in every spelling a writer may use and none beside them', () => {
    expect(reservedDeviceStem('nul.txt')).toBe('nul')
    expect(reservedDeviceStem('COM1.dat')).toBe('com1')
    expect(reservedDeviceStem('con')).toBe('con')
    expect(reservedDeviceStem('LPT9')).toBe('lpt9')
    expect(reservedDeviceStem('aux.exe')).toBe('aux')
    expect(reservedDeviceStem('clock$.txt')).toBe('clock$')
    expect(reservedDeviceStem('CON ')).toBe('con')
    expect(reservedDeviceStem('CO1.txt')).toBeNull()
    expect(reservedDeviceStem('nulx.txt')).toBeNull()
    expect(reservedDeviceStem('normal.txt')).toBeNull()
  })
})

describe('archive structure', () => {
  it('says an archive is not a zip when there is no end record anywhere', () => {
    const report = verifyZipArchive(enc.encode('this is plainly not an archive at all'), TWO_MANIFEST())

    expect(report.verdict).toBe('incomplete')
    expect(report.codes).toEqual(['not_a_zip'])
    expect(report.archive.truncated).toBe(false)
    expect(report.message).toContain('does not look like a .zip archive')
  })

  it('says an archive was cut off when the end record never arrived', () => {
    const report = verifyZipArchive(buildZip(TWO_SPECS, { omitEocd: true }), TWO_MANIFEST())

    expect(report.codes).toEqual(['archive_truncated'])
    expect(report.archive.truncated).toBe(true)
    expect(report.message).toContain('stops partway through')
  })

  it('grades every cut point as unfinished rather than as a clean refusal', () => {
    const bytes = buildZip(TWO_SPECS)

    for (const cut of [0, 4, 10, 30, 46, 60, 84, 100, 120, bytes.length - 1, bytes.length - 4, bytes.length - 22]) {
      const report = verifyZipArchive(bytes.subarray(0, cut), TWO_MANIFEST())

      expect(report.verdict, String(cut)).toBe('incomplete')
      expect(['not_a_zip', 'archive_truncated'], String(cut)).toContain(report.codes[0])
      expect(report.ok, String(cut)).toBe(false)
    }
  })

  it('refuses an index that claims to run past the end of the file', () => {
    const report = verifyZipArchive(buildZip(TWO_SPECS, { declaredCdSize: 400 }), TWO_MANIFEST())

    expect(report.codes).toEqual(['corrupt_central_directory'])
    expect(report.archive.truncated).toBe(true)
  })

  it('refuses an index too small for the gap it leaves instead of inventing a stub', () => {
    const report = verifyZipArchive(buildZip(TWO_SPECS, { declaredCdSize: 20 }), TWO_MANIFEST())

    expect(report.codes).toEqual(['corrupt_central_directory'])
  })

  it('refuses an end record that lies about how many members there are, in both directions', () => {
    const down = verifyZipArchive(buildZip(TWO_SPECS, { declaredEntryCount: 1 }), TWO_MANIFEST())
    const up = verifyZipArchive(buildZip(TWO_SPECS, { declaredEntryCount: 9 }), TWO_MANIFEST())

    expect(down.codes).toEqual(['central_count_mismatch'])
    expect(down.message).toContain('the end record declares 1, 2 records are present')
    expect(up.codes).toEqual(['central_count_mismatch'])
    expect(up.message).toContain('the end record declares 9, 2 records are present')
    // The members themselves verified, so both facts belong in the report.
    expect(down.counts.verified).toBe(2)
    expect(down.verdict).toBe('refused')
  })

  it('refuses an index that points at a place with no records', () => {
    const bytes = buildZip(TWO_SPECS)
    const report = verifyZipArchive(buildZip(TWO_SPECS, { declaredCdOffset: bytes.length + 10 }), TWO_MANIFEST())

    expect(report.codes).toEqual(['corrupt_central_directory'])
  })

  it('refuses an index moved to where the data is, rather than reading a member as a header', () => {
    const report = verifyZipArchive(buildZip(TWO_SPECS, { declaredCdOffset: 5 }), TWO_MANIFEST())

    expect(report.codes).toEqual(['corrupt_local_header'])
    expect(report.counts.refused).toBe(2)
  })

  it('refuses zip64 markers that resolve to nothing, and a locator that points elsewhere', () => {
    const noExtra = verifyZipArchive(
      buildZip([{ name: 'a.txt', content: HELLO, zip64: true, zip64ExtraOmitted: true }], { zip64: true }),
      [expected('a.txt', HELLO)],
    )
    const fakeMarkers = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO, declaredUncompressed: 0xffffffff }]), [
      expected('a.txt', HELLO),
    ])
    const forgedLocator = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO }], { zip64: true, zip64RecordOffset: 4 }), [
      expected('a.txt', HELLO),
    ])

    expect(noExtra.codes).toEqual(['corrupt_central_directory'])
    expect(fakeMarkers.codes).toEqual(['corrupt_central_directory'])
    expect(forgedLocator.codes).toEqual(['corrupt_central_directory'])
  })

  it('refuses a zip64 end record that lies about how many members there are', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO }], { zip64: true, zip64EntryCount: 7 }), [
      expected('a.txt', HELLO),
    ])

    expect(report.codes).toEqual(['central_count_mismatch'])
    expect(report.message).toContain('declares 7')
  })

  it('refuses an archive that says it is split across volumes in any of the three places', () => {
    const cases: Array<[string, Uint8Array]> = [
      ['end record', buildZip(TWO_SPECS, { diskNumber: 1 })],
      ['central directory', buildZip(TWO_SPECS, { centralDirectoryDisk: 1 })],
      ['one member record', patchCentralRecord(buildZip(FIVE_SPECS), 2, 34, 1)],
    ]

    for (const [label, bytes] of cases) {
      const report = verifyZipArchive(bytes, label === 'one member record' ? FIVE_MANIFEST() : TWO_MANIFEST())

      expect(report.codes, label).toEqual(['multi_disk_not_supported'])
      expect(report.verdict, label).toBe('incomplete')
    }

    // The same patch with a zero in it is the control: writing 0 there must not create a refusal.
    expect(verifyZipArchive(patchCentralRecord(buildZip(FIVE_SPECS), 2, 34, 0), FIVE_MANIFEST()).verdict).toBe('verified')
  })

  it('refuses a record whose local header disagrees with the index about anything it repeats', () => {
    const lies: Array<[string, ZipEntrySpec]> = [
      ['another name', { name: 'a.txt', content: HELLO, localNameOverride: 'b.txt' }],
      ['another method', { name: 'a.txt', content: HELLO, localMethodOverride: 8 }],
      ['another encryption flag', { name: 'a.txt', content: HELLO, localFlagsOverride: 0x0801 }],
      ['another length', { name: 'a.txt', content: HELLO, localDeclaredUncompressed: 99, localDeclaredCompressed: 99 }],
    ]

    for (const [label, spec] of lies) {
      const report = verifyZipArchive(buildZip([spec]), [expected('a.txt', HELLO)])

      expect(report.codes, label).toEqual(['local_central_disagreement'])
      expect(rowFor(report, 'a.txt').verdict, label).toBe('refused')
      expect(report.message, label).toContain('cannot tell which record is real')
    }
  })

  it('still verifies a local header carrying extra fields', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO, localExtra: enc.encode('junkjunk') }]), [
      expected('a.txt', HELLO),
    ])

    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
  })

  it('refuses a member whose data window overlaps the next member', () => {
    const specs: ZipEntrySpec[] = [{ name: 'a.txt', content: HELLO }, { name: 'b.txt', content: BEE, localHeaderOffsetOverride: 0 }]
    const report = verifyZipArchive(buildZip(specs), manifestOf(specs))

    // The forged position lands on a.txt's own header, and that is caught where the header is read.
    expect(report.codes).toEqual(['local_central_disagreement'])
    expect(report.verdict).toBe('refused')
    expect(rowFor(report, 'b.txt').verdict).toBe('refused')
  })

  it('refuses an index that points somewhere with no local header', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO, localHeaderOffsetOverride: 99_999 }]), [
      expected('a.txt', HELLO),
    ])

    expect(report.codes).toEqual(['corrupt_local_header'])
  })

  it('refuses a record with an empty name, which matches nothing and names nothing', () => {
    const report = verifyZipArchive(buildZip([{ name: '', content: X_BODY }]), [expected('', X_BODY)])

    expect(report.codes).toEqual(['corrupt_central_directory'])
    expect(report.verdict).toBe('refused')
    expect(rows(report)).toEqual([['', 'refused', ['corrupt_central_directory'], 0]])
  })
})

describe('entries a caller must not receive silently', () => {
  it('refuses a symbolic link whether or not the caller says it expects special entries', () => {
    const specs: ZipEntrySpec[] = [{ name: 'link.txt', content: 'a.txt', symlink: true }]

    for (const expectSpecialEntries of [false, true]) {
      const report = verifyZipArchive(buildZip(specs), manifestOf(specs), { expectSpecialEntries })

      expect(report.codes, String(expectSpecialEntries)).toEqual(['symlink_entry'])
      expect(report.verdict).toBe('refused')
      expect(report.message).toContain('never follows links')
    }
  })

  it('refuses a folder record the manifest did not ask for', () => {
    const report = verifyZipArchive(buildZip([{ name: 'd/', directory: true }, { name: 'd/a.txt', content: HELLO }]), [
      expected('d/a.txt', HELLO),
    ])

    expect(report.codes).toEqual(['central_count_mismatch', 'unexpected_entry'])
    expect(rowFor(report, 'd/').verdict).toBe('unexpected')
  })

  it('refuses a folder record that a manifest expects as a file', () => {
    const report = verifyZipArchive(buildZip([{ name: 'd/', directory: true }, { name: 'd/a.txt', content: HELLO }]), [
      expected('d/', new Uint8Array(0)),
      expected('d/a.txt', HELLO),
    ])

    expect(report.codes).toEqual(['directory_entry'])
    expect(report.message).toContain('Folder entries are not read as files')
  })

  it('refuses an encrypted member, since nothing here can hold a password', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO, encrypted: true }]), [expected('a.txt', HELLO)])

    expect(report.codes).toEqual(['encrypted_entry'])
  })

  it('refuses a compression method it will not attempt to unpack', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO, method: 12 }]), [expected('a.txt', HELLO)])

    expect(report.codes).toEqual(['unsupported_compression'])
  })

  it('marks later entries unverified instead of missing when the walk stopped early', () => {
    const report = verifyZipArchive(buildZip(FIVE_SPECS, { declaredEntryCount: 3 }), FIVE_MANIFEST(), {
      limits: limitsWith({ maxParsedEntryCount: 3 }),
    })

    expect(report.verdict).toBe('incomplete')
    expect(report.limitsHit).toEqual(['entry_count_exceeded'])
    expect(report.codes).toEqual(['incomplete_verification'])
    expect(report.counts).toMatchObject({ centralDirectory: 4, verified: 4, unverified: 1, missing: 0 })
    expect(rows(report)).toEqual([
      ['f0.txt', 'verified', [], 0],
      ['f1.txt', 'verified', [], 1],
      ['f2.txt', 'verified', [], 2],
      ['f3.txt', 'verified', [], 3],
      ['f4.txt', 'unverified', ['incomplete_verification'], null],
    ])
    expect(report.message).toContain('more than 3 files')
  })
})

describe('names real writers produce', () => {
  it('verifies a CP437 spelling whose header does not claim UTF-8', () => {
    const raw = new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x78, 0x74])
    const bytes = buildZip([{ name: 'caf\xe9.txt', content: X_BODY, cp437Name: true }], { rawNames: { 'caf\xe9.txt': raw } })
    const report = verifyZipArchive(bytes, [expected('caf\xe9.txt', X_BODY)])

    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
  })

  it('follows the UTF-8 flag rather than guessing, so a mislabelled CP437 name is refused not repaired', () => {
    const raw = new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x78, 0x74])
    const bytes = buildZip([{ name: 'caf\xe9.txt', content: X_BODY }], { rawNames: { 'caf\xe9.txt': raw } })
    const report = verifyZipArchive(bytes, [expected('caf\xe9.txt', X_BODY)])

    expect(report.codes).toEqual(['missing_entry', 'unexpected_entry'])
    expect(rowFor(report, 'caf\ufffd.txt').verdict).toBe('unexpected')
  })

  it('verifies the unicode path field whose checksum still describes the header bytes', () => {
    const bytes = buildZip([{ name: 'legacy.txt', content: X_BODY, unicodePathName: 'café.txt' }])
    const report = verifyZipArchive(bytes, [expected('café.txt', X_BODY)])

    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
    expect(rows(report)).toEqual([['café.txt', 'verified', [], 0]])
  })

  it('refuses the legacy spelling a unicode path field replaced, because the manifest is the contract', () => {
    const bytes = buildZip([{ name: 'legacy.txt', content: X_BODY, unicodePathName: 'café.txt' }])
    const report = verifyZipArchive(bytes, [expected('legacy.txt', X_BODY)])

    expect(report.codes).toEqual(['missing_entry', 'unexpected_entry'])
  })

  it('ignores a unicode path field whose checksum was forged and grades the header bytes', () => {
    const bytes = buildZip([{ name: 'legacy.txt', content: X_BODY, unicodePathName: 'café.txt', unicodePathCrcOverride: 1234 }])
    const report = verifyZipArchive(bytes, [expected('café.txt', X_BODY)])

    expect(report.codes).toEqual(['missing_entry', 'unexpected_entry'])
    expect(rowFor(report, 'legacy.txt').verdict).toBe('unexpected')
  })

  it('refuses a traversal carried only in the unicode path field', () => {
    const bytes = buildZip([{ name: 'legacy.txt', content: X_BODY, unicodePathName: '../evil.txt' }])
    const report = verifyZipArchive(bytes, [expected('../evil.txt', X_BODY)])

    expect(report.codes).toEqual(['path_traversal'])
    expect(report.verdict).toBe('refused')
  })

  it('verifies the CP437 plus unicode-path pair a Java writer emits', () => {
    const legacy = 'projeto c\xe1lculos/main.py'
    const bytes = buildZip([{ name: legacy, content: 'print(1)\n', cp437Name: true, unicodePathName: 'projeto cálculos/main.py' }], {
      rawNames: { [legacy]: new Uint8Array([...enc.encode('projeto c'), 0x81, ...enc.encode('lculos/main.py')]) },
    })
    const report = verifyZipArchive(bytes, [expected('projeto cálculos/main.py', enc.encode('print(1)\n'))])

    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
  })

  it('refuses an unsafe name the ignored half of the field is still carrying', () => {
    // §4.6.9 gives a reader two ways to tell the field has stopped describing the header bytes: the
    // checksum no longer matches them, or the version byte claims something this document never
    // defined. Either way the field is ignored for naming — and ignoring it is not the same as
    // certifying the archive, because a consumer that honours it anyway unpacks under the hostile
    // spelling. The header bytes here are clean and match the manifest, so each refusal is the veto
    // alone: this pass will not approve a path it can see another reader taking.
    const forgeries: Array<[string, ZipEntrySpec]> = [
      ['forged checksum', { name: 'a.txt', content: X_BODY, unicodePathName: '../evil.txt', unicodePathCrcOverride: 1234 }],
      ['version 2', { name: 'a.txt', content: X_BODY, unicodePathName: '../evil.txt', unicodePathVersion: 2 }],
      ['version 0', { name: 'a.txt', content: X_BODY, unicodePathName: '../evil.txt', unicodePathVersion: 0 }],
      ['device name behind a bad crc', { name: 'a.txt', content: X_BODY, unicodePathName: 'CON.txt', unicodePathCrcOverride: 9 }],
    ]

    for (const [label, spec] of forgeries) {
      const report = verifyZipArchive(buildZip([spec]), [expected('a.txt', X_BODY)])

      expect(report.codes, label).not.toEqual([])
      expect(report.verdict, label).toBe('refused')
      expect(rowFor(report, 'a.txt').verdict, label).toBe('refused')
    }

    // The veto names its own defect rather than hiding behind a manifest mismatch.
    expect(
      verifyZipArchive(buildZip([forgeries[0][1]]), [expected('a.txt', X_BODY)]).codes,
    ).toEqual(['path_traversal'])
    // A version-1 field whose checksum is honest gets believed, so the traversal stops being a rumour
    // and becomes the member's own name. The distinction the two paths have to keep: the veto above
    // leaves the header spelling graded and the manifest satisfied, so it names exactly one defect; here
    // the record genuinely renames itself, so the promised file is missing, the hostile path arrives as an
    // extra member, and the traversal is refused in its own right.
    expect(
      verifyZipArchive(buildZip([{ name: 'a.txt', content: X_BODY, unicodePathName: '../evil.txt' }]), [
        expected('a.txt', X_BODY),
      ]).codes,
    ).toEqual(['path_traversal', 'missing_entry', 'unexpected_entry'])

    // Control: the identical archive with no field at all verifies, so none of this is the fixture
    // damaging an ordinary name.
    expect(
      verifyZipArchive(buildZip([{ name: 'a.txt', content: X_BODY }]), [expected('a.txt', X_BODY)]).verdict,
    ).toBe('verified')
  })

  it('refuses a NUL hiding in the unicode path field, not only in the header bytes', () => {
    const spec: ZipEntrySpec = { name: 'a.txt', content: X_BODY, unicodePathName: 'evil\u0000.txt' }
    const report = verifyZipArchive(buildZip([spec]), [expected('a.txt', X_BODY)])

    // A NUL cannot survive the name decoder, so the field names nothing and the header spelling stays the
    // graded name — which is why the manifest still matches and this refusal stands alone instead of
    // dragging a pair of manifest mismatches along with it. The row pin is the point: the defect is read
    // from the field's own bytes, so an archive that looks like a clean a.txt in both headers and carries
    // the hostile spelling only in metadata is refused rather than certified.
    expect(report.codes).toEqual(['null_byte_in_name'])
    expect(report.verdict).toBe('refused')
    expect(rows(report)).toEqual([['a.txt', 'refused', ['null_byte_in_name'], 0]])
  })

  it('ignores a name-shaped body in an extra field that is not the Unicode Path id', () => {
    // 0x7855 is Info-ZIP UNIX (new): user and group ids, with no name in it anywhere. Taking a name from
    // the wrong field is how an archive sneaks a path past a reader, so the walk passes it by and grades
    // the entry by the header bytes every offset in the file was built from.
    const spec: ZipEntrySpec = {
      name: 'a.txt',
      content: X_BODY,
      unicodePathName: '../../etc/passwd',
      unicodePathFieldId: 0x7855,
    }
    const report = verifyZipArchive(buildZip([spec]), [expected('a.txt', X_BODY)])

    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
    expect(rows(report)).toEqual([['a.txt', 'verified', [], 0]])
  })

  it('grades a unicode path field carried only in the local header, where a streaming reader meets it', () => {
    const believed: ZipEntrySpec = { name: 'a.txt', content: HELLO, localUnicodePathName: '../evil.txt' }
    const rejected: ZipEntrySpec = { ...believed, localUnicodePathCrcOverride: 7 }

    // Believed and different: the two records describe different files, which is the disagreement the
    // local pass exists to find.
    const renamed = verifyZipArchive(buildZip([believed]), [expected('a.txt', HELLO)])
    expect(renamed.codes).toEqual(['local_central_disagreement'])
    expect(rowFor(renamed, 'a.txt').verdict).toBe('refused')

    // Rejected by its own checksum: still not waved through, for the same reason as the central case.
    const hostile = verifyZipArchive(buildZip([rejected]), [expected('a.txt', HELLO)])
    expect(hostile.codes).toEqual(['path_traversal'])
    expect(hostile.verdict).toBe('refused')

    // And the honest shape verifies: a local field agreeing with the index is ordinary metadata.
    expect(
      verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO, localUnicodePathName: 'a.txt' }]), [
        expected('a.txt', HELLO),
      ]).verdict,
    ).toBe('verified')
  })
})

describe('the bits and bounds a member is read by', () => {
  it('reads a deflate entry that advertises its compression options', () => {
    // §4.4.4 reserves bit 0 for encryption and gives bits 1-2 to the deflate compression option, which a
    // writer is free to set for its own tuning. Grading them as encryption refuses ordinary archives,
    // and these bytes are ordinary: they expand, they match, they verify.
    for (const bits of [0x0002, 0x0004, 0x0006]) {
      const spec: ZipEntrySpec = { name: 'a.txt', content: HELLO, method: 8, generalPurposeBits: bits }
      const report = verifyZipArchive(buildZip([spec]), [expected('a.txt', HELLO)])

      expect(summary(report), `bits 0b${bits.toString(2)}`).toEqual({ verdict: 'verified', ok: true, codes: [] })
      expect(rowFor(report, 'a.txt').method, `bits 0b${bits.toString(2)}`).toBe(8)
      expect(rowFor(report, 'a.txt').observedCrc32).toBe(crc32Of(HELLO))
    }
  })

  it('refuses encryption whichever of the three encryption bits the writer set', () => {
    const cases: Array<[string, number]> = [
      ['bit 0, ordinary encryption', 0x0001],
      ['bit 6, strong encryption', 0x0040],
      ['bit 13, encrypted index values', 0x2000],
    ]

    for (const [label, bit] of cases) {
      const report = verifyZipArchive(
        buildZip([{ name: 'a.txt', content: HELLO, generalPurposeBits: bit }]),
        [expected('a.txt', HELLO)],
      )

      expect(report.codes, label).toEqual(['encrypted_entry'])
      expect(report.verdict, label).toBe('refused')
    }
  })

  it('compares every bit that changes how the bytes must be read, not only the UTF-8 flag', () => {
    const lies: Array<[string, number]> = [
      ['encryption claimed locally only', 0x0001],
      ['deflate options locally only', 0x0006],
      ['a descriptor promised locally only', 0x0008],
      ['strong encryption locally only', 0x0040],
      ['UTF-8 claimed locally only', 0x0800],
      ['encrypted index values locally only', 0x2000],
    ]

    for (const [label, bit] of lies) {
      const report = verifyZipArchive(
        buildZip([{ name: 'a.txt', content: HELLO, localFlagsOverride: bit }]),
        [expected('a.txt', HELLO)],
      )

      expect(report.codes, label).toEqual(['local_central_disagreement'])
      expect(rowFor(report, 'a.txt').verdict, label).toBe('refused')
    }

    // The same fixture with matching flags verifies, so the six refusals are the difference between the
    // two records rather than an artifact of overriding the local header at all.
    expect(
      verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO }]), [expected('a.txt', HELLO)]).verdict,
    ).toBe('verified')
  })

  it('refuses a local header planted behind the index instead of reading it as a member', () => {
    const planted = plantedLocalEntry('a.txt', HELLO)
    // The planted record lands where `append` writes, which an honest build of the same entries reports.
    // Forging only the four-byte position leaves every other byte of both records correct, so the sole
    // thing wrong with the planted header is where it sits — and §4.3.6 puts a member before the index.
    const plantedAt = buildZip([{ name: 'a.txt', content: HELLO }]).length
    const bytes = buildZip([{ name: 'a.txt', content: HELLO, localHeaderOffsetOverride: plantedAt }], {
      append: planted,
    })
    const report = verifyZipArchive(bytes, [expected('a.txt', HELLO)])

    expect(report.codes).toEqual(['corrupt_local_header'])
    expect(report.verdict).toBe('refused')
    expect(rowFor(report, 'a.txt').verdict).toBe('refused')
    // Control: those exact trailing bytes are ordinary archive slack when the index points where it
    // should. It is the pointer into them, not the bytes, that gets refused.
    expect(
      verifyZipArchive(buildZip([{ name: 'a.txt', content: HELLO }], { append: planted }), [
        expected('a.txt', HELLO),
      ]).verdict,
    ).toBe('verified')
  })

  it('refuses a member whose declared data runs into the index', () => {
    // a.txt's data starts at 35 and the index starts at 86, so a declared length of 60 stays inside the
    // file while crossing into the records. Nothing is truncated; the range is simply not this member's,
    // and the bytes it would have graded belong to entries with other names.
    const specs: ZipEntrySpec[] = [
      { name: 'a.txt', content: HELLO, declaredCompressed: 60 },
      { name: 'b.txt', content: BEE },
    ]
    const report = verifyZipArchive(buildZip(specs), manifestOf(specs))

    expect(report.codes).toEqual(['corrupt_local_header'])
    expect(rowFor(report, 'a.txt').verdict).toBe('refused')
    // b.txt is untouched by the lie, so the pass keeps grading the members it can.
    expect(rowFor(report, 'b.txt').verdict).toBe('verified')
    expect(report.counts.refused).toBe(1)
    expect(report.counts.verified).toBe(1)
  })

  it('refuses a folder record carrying a payload, a length, or a checksum', () => {
    const cases: Array<[string, ZipEntrySpec]> = [
      ['bytes behind the folder', { name: 'd/', directory: true, directoryData: 'payload behind a folder\n' }],
      ['a length with no bytes', { name: 'd/', directory: true, declaredUncompressed: 7 }],
      ['a checksum for nothing', { name: 'd/', directory: true, crcOverride: 0x1234_5678 }],
    ]

    for (const [label, spec] of cases) {
      const report = verifyZipArchive(buildZip([spec, { name: 'd/a.txt', content: HELLO }]), [
        expected('d/', new Uint8Array(0), { directory: true }),
        expected('d/a.txt', HELLO),
      ])

      expect(report.codes, label).toEqual(['corrupt_central_directory'])
      expect(rowFor(report, 'd/').verdict, label).toBe('refused')
      // The folder's bytes were never expanded, so nothing may count them: a directory entry is where an
      // archive parks payload that would otherwise be certified without ever being read.
      expect(report.counts.verified, label).toBe(1)
      expect(report.counts.crcMismatch, label).toBe(0)
    }
  })
})

describe('data written after the member', () => {
  it('refuses a descriptor whose checksum or sizes disagree with the index', () => {
    for (const override of [
      { descriptorCrcOverride: 0x1234_abcd },
      { descriptorCompressedOverride: 99 },
      { descriptorUncompressedOverride: 99 },
    ]) {
      const spec: ZipEntrySpec = { name: 'a.txt', content: HELLO, dataDescriptor: true, ...override }
      const report = verifyZipArchive(buildZip([spec]), [expected('a.txt', HELLO)])

      expect(report.codes, JSON.stringify(override)).toEqual(['data_descriptor_mismatch'])
      expect(rowFor(report, 'a.txt').verdict).toBe('refused')
      expect(report.message).toContain('does not match the archive index')
    }
  })

  it('treats an advertised descriptor that never arrived as no evidence rather than a defect', () => {
    const spec: ZipEntrySpec = { name: 'a.txt', content: HELLO, dataDescriptor: true, descriptorOmitted: true }
    const report = verifyZipArchive(buildZip([spec]), [expected('a.txt', HELLO)])

    // The bytes are still proved against the index and the manifest; an absent descriptor cannot be
    // told apart from the next record's header, so refusing on it would be inventing a finding.
    expect(summary(report)).toEqual({ verdict: 'verified', ok: true, codes: [] })
  })
})

describe('the bounds that keep the tab alive', () => {
  it('refuses before reading anything an archive over the byte ceiling, quoting its size', () => {
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: enc.encode('y'.repeat(2048)) }]), [], {
      limits: limitsWith({ maxArchiveBytes: 100 }),
    })

    expect(report.codes).toEqual(['archive_too_large'])
    expect(report.verdict).toBe('incomplete')
    expect(report.message).toContain('This archive is 2156 bytes')
  })

  it('refuses an index too large to read in one piece and quotes what it claims', () => {
    const report = verifyZipArchive(buildZip(FIVE_SPECS), FIVE_MANIFEST(), {
      limits: limitsWith({ maxCentralDirectoryBytes: 30 }),
    })

    expect(report.codes).toEqual(['central_directory_too_large'])
    expect(report.verdict).toBe('incomplete')
    expect(report.message).toContain('claims to be 260 bytes')
  })

  it('refuses an archive with more records than the walk cap before parsing any', () => {
    const report = verifyZipArchive(buildZip(FIVE_SPECS), FIVE_MANIFEST(), {
      limits: limitsWith({ maxParsedEntryCount: 3 }),
    })

    expect(report.codes).toEqual(['entry_count_exceeded'])
    expect(report.entries).toEqual([])
    expect(report.message).toContain('more than 3 files')
  })

  it('refuses a name longer than the cap treats as a file', () => {
    const report = verifyZipArchive(buildZip([{ name: 'aaaaaaaa.txt', content: X_BODY }]), [expected('aaaaaaaa.txt', X_BODY)], {
      limits: limitsWith({ maxEntryNameBytes: 4 }),
    })

    expect(report.codes).toEqual(['name_too_long'])
    expect(report.verdict).toBe('incomplete')
  })

  it('skips a member over the per-file ceiling and says the run is unfinished', () => {
    const body = enc.encode('y'.repeat(2048))
    const report = verifyZipArchive(buildZip([{ name: 'a.txt', content: body }]), [expected('a.txt', body)], {
      limits: limitsWith({ maxSingleFileUncompressedBytes: 10 }),
    })

    expect(report.limitsHit).toEqual(['single_file_too_large'])
    expect(report.codes).toEqual(['single_file_too_large'])
    expect(report.verdict).toBe('incomplete')
    expect(report.message).toContain('"a.txt" is bigger than the per-file ceiling')
  })

  it('stops when the members add up past the unpacking budget', () => {
    const body = enc.encode('y'.repeat(2048))
    const specs: ZipEntrySpec[] = [{ name: 'a.txt', content: body }, { name: 'b.txt', content: body }]
    const report = verifyZipArchive(buildZip(specs), manifestOf(specs), {
      limits: limitsWith({ maxTotalUncompressedBytes: 3000 }),
    })

    expect(report.limitsHit).toEqual(['total_uncompressed_exceeded'])
    expect(report.verdict).toBe('incomplete')
    expect(report.counts.verified).toBe(1)
    expect(report.message).toContain('more than 3000 bytes')
  })

  it('stops on its reading budget without waiting for the clock, and marks every later entry unverified', () => {
    let tick = 0
    const report = verifyZipArchive(buildZip(Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.txt`, content: `body ${i}\n` }))), Array.from({ length: 6 }, (_, i) => expected(`f${i}.txt`, enc.encode(`body ${i}\n`))), {
      now: () => (tick += 1) * 10_000,
      limits: limitsWith({ maxChunkWallClockMs: 5 }),
    })

    expect(report.limitsHit).toEqual(['wall_clock_exceeded'])
    expect(report.verdict).toBe('incomplete')
    expect(report.codes).toEqual(['incomplete_verification'])
    expect(report.message).toContain('BugPilot reached the 5 ms reading budget for this pass.')
    expect(report.counts).toMatchObject({ verified: 1, missing: 0, unverified: 5 })
  })

  it('honours a cancellation and reports that nothing was read', () => {
    const controller = new AbortController()
    controller.abort()
    const report = verifyZipArchive(buildZip(TWO_SPECS), TWO_MANIFEST(), { signal: controller.signal })

    expect(report.codes).toEqual(['cancelled'])
    expect(report.verdict).toBe('incomplete')
    expect(report.ok).toBe(false)
    expect(report.entries).toEqual([])
    expect(report.message).toContain('nothing was read')
  })

  it('never reports a pass it did not finish as a pass', () => {
    const stopped = verifyZipArchive(buildZip(TWO_SPECS), TWO_MANIFEST(), {
      limits: limitsWith({ maxParsedEntryCount: 0 }),
    })

    expect(stopped.ok).toBe(false)
    expect(stopped.verdict).not.toBe('verified')
    expect(stopped.counts.verified).toBe(0)
  })
})
