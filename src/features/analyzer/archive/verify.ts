import { Inflate } from 'fflate'
import { crc32, crc32Finish } from './crc32'
import { DEFAULT_ARCHIVE_LIMITS, type ArchiveLimits } from './limits'
import { normalizeEntryName, relativePathRefusal } from './paths'
import { archiveReasonMessage, type ArchiveRefusalCode, type ArchiveSkipCode } from './reasons'

/**
 * An independent ZIP verifier.
 *
 * Why this module exists, stated once so no later reader has to infer it: `fflate.unzipSync` was
 * measured (BATCH7_PRESERVATION_POC §5.3) returning `ok: true` on an archive whose CRC was
 * deliberately corrupted, silently returning 20 entries for an archive with 21 central-directory
 * records, and handing back traversal, absolute, backslash, NUL and reserved-device names without
 * comment. Asking that library to grade an archive is asking the writer to grade the writer. So
 * every decision below — which entries exist, what each name is, how long each member is, whether
 * its bytes match their checksum — is taken from bytes this file parsed itself, with the checksum
 * from `./crc32`. `fflate` appears exactly once, as a byte expander for method 8, and its verdicts
 * are never read.
 *
 * Scope discipline: this is a *verifier*, not an exporter. It does not build an archive, it does
 * not decide what a project contains, and nothing in the legacy text-only `clean.zip` path uses it.
 * A complete-project preservation claim still needs the builder, the walker and the reopen call that
 * AUD-7 describes; none of that exists here and none of it is implied by this file existing.
 *
 * Failure is collected, never thrown on the first problem: a caller deciding whether to trust an
 * archive needs the whole picture, and an operator debugging a hostile upload needs the specific
 * reason, not a boolean.
 */

const SIG_LOCAL_HEADER = 0x04034b50
const SIG_CENTRAL_HEADER = 0x02014b50
const SIG_END_OF_CENTRAL = 0x06054b50
const SIG_ZIP64_EOCD = 0x06064b50
const SIG_ZIP64_LOCATOR = 0x07064b50
const SIG_DATA_DESCRIPTOR = 0x08074b50

const END_OF_CENTRAL_MIN_SIZE = 22
const END_OF_CENTRAL_SCAN_WINDOW = 65_535 + END_OF_CENTRAL_MIN_SIZE
const CENTRAL_HEADER_SIZE = 46
const LOCAL_HEADER_SIZE = 30
const ZIP64_LOCATOR_SIZE = 20
const ZIP64_END_MIN_SIZE = 56
const ZIP64_END_SCAN_WINDOW = 64 * 1024

const UINT32_MAX = 0xffffffff
const UINT16_MAX = 0xffff

const EXTRA_ZIP64 = 0x0001
/**
 * PKWARE APPNOTE 6.3.10 §4.6.9 gives the Unicode Path extra field the id `0x7075` and lays it out as
 * Version(1) + NameCRC32(4) + UnicodeName(variable), where the checksum covers the File Name field of
 * the header the field hangs off. §4.5.2's table assigns `0x7855` to the Info-ZIP UNIX (new) field,
 * which carries uid/gid and says nothing about a name, so it is walked past rather than read as one.
 */
const EXTRA_UNICODE_PATH = 0x7075
/** §4.6.9 defines version 1 and says a reader SHOULD NOT use the field if it names another version. */
const UNICODE_PATH_VERSION = 1

const FLAG_ENCRYPTED = 0x0001
/**
 * §4.4.4 puts strong encryption on bit 6 (and requires bit 0 alongside it). Bits 1-2 are DEFLATE
 * compression *options*: a conforming compressor may set them to describe how it compressed, and they
 * are undefined for other methods. Masking them as encryption refuses archives any real deflate
 * writer is allowed to produce, so they get their own constant and no refusal.
 */
const FLAG_STRONG_ENCRYPTION = 0x0040
const FLAG_DEFLATE_OPTIONS = 0x0002 | 0x0004
const FLAG_DATA_DESCRIPTOR = 0x0008
const FLAG_NAME_IS_UTF8 = 0x0800
/** §4.4.13: the central record's encrypted values mask the local ones, which is a difference in itself. */
const FLAG_ENCRYPTED_CENTRAL_VALUES = 0x2000
/**
 * The bits that decide how a member's bytes must be read. A local header and a central record that
 * disagree about any of them describe two different files, which is the whole reason the local header
 * is opened instead of trusted. Bits 1-2 belong because they describe the stream; bit 5 (compressed
 * data patched) and bit 14 (encrypted header) are outside what this module reads at all, so a
 * disagreement there is still not something the verifier can grade byte by byte.
 */
const FLAG_LOCAL_CENTRAL_MUST_AGREE =
  FLAG_ENCRYPTED |
  FLAG_DEFLATE_OPTIONS |
  FLAG_DATA_DESCRIPTOR |
  FLAG_STRONG_ENCRYPTION |
  FLAG_NAME_IS_UTF8 |
  FLAG_ENCRYPTED_CENTRAL_VALUES

const UNIX_FILE_TYPE_MASK = 0xf000
const UNIX_SYMBOLIC_LINK = 0xa000
const UNIX_DIRECTORY = 0x4000
const DOS_DIRECTORY_BIT = 0x0010

const METHOD_STORE = 0
const METHOD_DEFLATE = 8

/** Codes this verifier can raise that the shared archive vocabulary does not already own. */
export const ZIP_VERIFY_ONLY_CODES = [
  'missing_entry',
  'unexpected_entry',
  'size_mismatch',
  'central_count_mismatch',
  'manifest_duplicate',
  'incomplete_verification',
] as const

export type ZipVerifyOnlyCode = (typeof ZIP_VERIFY_ONLY_CODES)[number]
export type ZipVerifyCode = ArchiveRefusalCode | ArchiveSkipCode | ZipVerifyOnlyCode

/**
 * The verifier's own reason text. `reasons.ts` speaks to a user who just tried to upload something;
 * these strings speak to a caller deciding whether an archive it wrote can be trusted, so they name
 * the field and the number rather than offering a workaround. Shared path shapes still take the
 * approved wording from `archiveReasonMessage` so the two never disagree about what is unsafe.
 */
const VERIFY_MESSAGES: Record<ZipVerifyOnlyCode, (subject: string | number) => string> = {
  missing_entry: (name) =>
    `The expected entry "${name}" has no record in the central directory, so the archive is incomplete.`,
  unexpected_entry: (name) =>
    `The archive carries an entry "${name}" that the expected manifest never named, so its contents are not the ones being claimed.`,
  size_mismatch: (detail) =>
    `An entry is not the length its manifest promised${detail ? ` (${detail})` : ''}.`,
  central_count_mismatch: (detail) =>
    `The number of central-directory records does not match what was expected (${detail}).`,
  manifest_duplicate: (name) =>
    `The expected manifest names "${name}" more than once, so there is nothing honest to compare the archive against.`,
  incomplete_verification: (detail) =>
    `Verification stopped before every entry was checked${detail ? ` (${detail})` : ''}, so no completeness claim may be made about this archive.`,
}

function verifyMessage(code: ZipVerifyCode, subject: string | number = ''): string {
  if ((ZIP_VERIFY_ONLY_CODES as readonly string[]).includes(code)) {
    return VERIFY_MESSAGES[code as ZipVerifyOnlyCode](subject)
  }
  return archiveReasonMessage(code as ArchiveRefusalCode | ArchiveSkipCode, subject)
}

/**
 * Windows reserves these device names in every directory, with or without an extension, so a name
 * like `CON.txt` cannot be created on that platform even though the ZIP bytes look ordinary.
 * R-07 makes a reserved name an unsafe path; a verifier that let it through would hand the writer a
 * file the reader can never get back.
 */
const RESERVED_STEMS = ['con', 'prn', 'aux', 'nul', 'clock$']

export function reservedDeviceStem(name: string): string | null {
  const base = name.slice(name.lastIndexOf('/') + 1)
  // Everything from the first dot is an extension to Windows, and a trailing dot or space is
  // folded away before the comparison, so `CON`, `con.txt`, `CON.` and `CON ` are all the device.
  const stem = base.split('.')[0].replace(/[ .]+$/, '').toLowerCase()
  if (RESERVED_STEMS.includes(stem)) return stem
  if (/^(com|lpt)[0-9]$/.test(stem)) return stem
  return null
}

export interface ZipExpectedEntry {
  /** The path as it must appear in the archive, "/" separated and relative. */
  readonly path: string
  /** CRC-32 of the uncompressed bytes, the value the entry's own header must agree with. */
  readonly crc32: number
  readonly uncompressedSize: number
  /** Optional: checked when given, because a truncated member is invisible to a CRC of stored data. */
  readonly compressedSize?: number
  /** Directory records are compared as paths only; they carry no bytes. */
  readonly directory?: boolean
}

export interface ZipVerifyOptions {
  readonly limits?: ArchiveLimits
  readonly signal?: AbortSignal
  /** Injectable clock so the wall-clock ceiling is testable without waiting for it. */
  readonly now?: () => number
  /**
   * A directory record is refused by default, matching the conservative D3 decision, because an
   * unexpected folder entry is as much a surprise as an unexpected file. A caller that *expects*
   * folders sets this and the record is graded like any other entry. Symlink and special-file
   * records stay refused either way: they name a write target that could land outside the folder
   * being unpacked, so no manifest expectation makes them safe.
   */
  readonly expectSpecialEntries?: boolean
}

export type ZipEntryVerdict = 'verified' | 'refused' | 'missing' | 'unexpected' | 'unverified'

export interface ZipEntryVerification {
  readonly path: string
  readonly verdict: ZipEntryVerdict
  readonly codes: readonly ZipVerifyCode[]
  readonly message: string
  readonly expectedCrc32: number | null
  readonly observedCrc32: number | null
  readonly expectedUncompressedSize: number | null
  readonly observedUncompressedSize: number | null
  readonly observedCompressedSize: number | null
  readonly method: number | null
  readonly centralDirectoryIndex: number | null
}

export type ZipVerifyVerdict = 'verified' | 'refused' | 'incomplete'

export interface ZipVerificationReport {
  readonly verdict: ZipVerifyVerdict
  /** True only for `verdict: 'verified'`. Never inferred from the absence of a thrown error. */
  readonly ok: boolean
  readonly codes: readonly ZipVerifyCode[]
  readonly message: string
  readonly entries: readonly ZipEntryVerification[]
  readonly counts: {
    readonly manifest: number
    readonly centralDirectory: number
    readonly verified: number
    readonly refused: number
    readonly missing: number
    readonly unexpected: number
    readonly unverified: number
    readonly crcMismatch: number
    readonly sizeMismatch: number
    readonly collisions: number
  }
  readonly archive: {
    readonly bytes: number
    readonly endOfCentralDirectoryAt: number | null
    readonly centralDirectoryOffset: number | null
    readonly centralDirectorySize: number | null
    readonly declaredEntryCount: number | null
    readonly zip64: boolean
    readonly truncated: boolean
    /** Bytes of non-zip prefix inferred ahead of the zip part (a self-extracting stub). */
    readonly stubPrefix: number
  }
  readonly limitsHit: readonly ZipVerifyCode[]
}

interface CentralRecord {
  name: string
  rawName: string
  nameBytes: Uint8Array
  flags: number
  method: number
  crc: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  externalAttrs: number
  index: number
  /** True when the sizes came out of a zip64 extra field, which also widens the data descriptor. */
  zip64Sizes: boolean
  /** Set when the name itself is unsafe, so no byte of that member is ever inflated. */
  refusal: ZipVerifyCode | null
}

class Bailed extends Error {
  // Written as fields rather than constructor parameter properties: `erasableSyntaxOnly` is on in
  // this project, so a parameter property is a compile error, not just a style choice.
  readonly code: ZipVerifyCode
  readonly subject: string | number

  constructor(code: ZipVerifyCode, subject: string | number = '') {
    super(code)
    this.name = 'Bailed'
    this.code = code
    this.subject = subject
  }
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

const nameDecoder = new TextDecoder('utf-8', { fatal: false })
const legacyNameDecoder = new TextDecoder('iso-8859-1')

/**
 * NUL bytes terminate a C path, so a name containing one names a different file to every consumer
 * that ever touches the archive on disk. Rejected on the raw bytes, before any decoding, because a
 * decoder happily turns 0x00 into a character that no filesystem will accept.
 */
function decodeEntryName(bytes: Uint8Array, flags: number): string {
  for (let i = 0; i < bytes.length; i += 1) if (bytes[i] === 0) return ''
  // The reader's own rule: bit 11 says the name is UTF-8, and its absence says the legacy
  // single-byte spelling. Decoding a CP437 name as UTF-8 turns "café.txt" into replacement
  // characters no manifest can match, which would refuse an honest archive; every unsafe shape
  // still survives either decoding, so nothing dangerous is made readable by this choice.
  return flags & FLAG_NAME_IS_UTF8 ? nameDecoder.decode(bytes) : legacyNameDecoder.decode(bytes)
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const view = viewOf(bytes)
  const start = Math.max(0, bytes.length - END_OF_CENTRAL_SCAN_WINDOW)
  let trailing = -1
  for (let pos = bytes.length - END_OF_CENTRAL_MIN_SIZE; pos >= start; pos -= 1) {
    if (view.getUint32(pos, true) !== SIG_END_OF_CENTRAL) continue
    const commentLength = view.getUint16(pos + 20, true)
    if (pos + END_OF_CENTRAL_MIN_SIZE + commentLength === bytes.length) return pos
    if (trailing < 0 && pos + END_OF_CENTRAL_MIN_SIZE + commentLength < bytes.length) trailing = pos
  }
  return trailing
}

export function verifyZipArchive(
  bytes: Uint8Array,
  expected: readonly ZipExpectedEntry[],
  options: ZipVerifyOptions = {},
): ZipVerificationReport {
  const limits = options.limits ?? DEFAULT_ARCHIVE_LIMITS
  const now = options.now ?? Date.now
  const started = now()
  const view = viewOf(bytes)

  const codes: ZipVerifyCode[] = []
  const limitsHit: ZipVerifyCode[] = []
  const entries: ZipEntryVerification[] = []
  let hitLimit: ZipVerifyCode | null = null
  // The cap sentences quote a number or a name, so the value each template expects is kept beside
  // the code rather than reconstructed later.
  let hitLimitDetail: string | number = ''
  let truncated = false
  let collisions = 0
  // The explanation that goes with the *first* collected code, so the top-level message names the
  // number that led the refusal instead of the bare code.
  let leadDetail: string | number = ''

  const collect = (code: ZipVerifyCode, detail: string | number = ''): void => {
    if (codes.includes(code)) return
    codes.push(code)
    if (codes.length === 1) leadDetail = detail
  }

  /**
   * What stopped this run, in a sentence that does not overstate it. The shared cap wording names
   * the ceiling in the unit its own sentence assumes, and the reading budget is held in
   * milliseconds, so the clock case is quoted in milliseconds rather than rounded up to a whole
   * second the run never spent.
   */
  const limitSentence = (code: ZipVerifyCode): string =>
    code === 'wall_clock_exceeded'
      ? `BugPilot reached the ${limits.maxChunkWallClockMs} ms reading budget for this pass.`
      : verifyMessage(code, hitLimitDetail)

  const bail = (code: ZipVerifyCode, subject: string | number = ''): never => {
    throw new Bailed(code, subject)
  }
  // Void, not boolean: both call sites want the throw, and neither branches on the answer. Making it
  // boolean forced a terminating return that the reader would have to prove is unreachable.
  const aborted = (): void => {
    if (options.signal?.aborted === true) bail('cancelled')
  }

  // ---- expected manifest: its own integrity is checked first, or "the archive does not match" is
  // a statement about a document that was never well-formed.
  const manifest = new Map<string, ZipExpectedEntry>()
  const manifestOrder: string[] = []
  for (const item of expected) {
    const key = normalizeEntryName(item.path)
    if (manifest.has(key)) {
      collect('manifest_duplicate', item.path)
      entries.push({
        path: item.path,
        verdict: 'refused',
        codes: ['manifest_duplicate'],
        message: verifyMessage('manifest_duplicate', item.path),
        expectedCrc32: item.crc32,
        observedCrc32: null,
        expectedUncompressedSize: item.uncompressedSize,
        observedUncompressedSize: null,
        observedCompressedSize: null,
        method: null,
        centralDirectoryIndex: null,
      })
      continue
    }
    manifest.set(key, item)
    manifestOrder.push(key)
  }

  const archive = {
    bytes: bytes.length,
    endOfCentralDirectoryAt: null as number | null,
    centralDirectoryOffset: null as number | null,
    centralDirectorySize: null as number | null,
    declaredEntryCount: null as number | null,
    zip64: false,
    truncated: false,
    stubPrefix: 0,
  }

  try {
    if (bytes.length > limits.maxArchiveBytes) bail('archive_too_large', bytes.length)
    if (bytes.length < END_OF_CENTRAL_MIN_SIZE) {
      truncated = true
      bail('archive_truncated', bytes.length)
    }

    const eocdAt = findEndOfCentralDirectory(bytes)
    archive.endOfCentralDirectoryAt = eocdAt < 0 ? null : eocdAt
    if (eocdAt < 0) {
      // Distinguish "no structure at all" from "structure with its end missing": the first is not an
      // archive, the second is an archive that stopped arriving.
      let sawCentral = false
      for (let pos = 0; pos + 4 <= bytes.length; pos += 1) {
        if (view.getUint32(pos, true) === SIG_CENTRAL_HEADER) {
          sawCentral = true
          break
        }
      }
      truncated = sawCentral
      bail(sawCentral ? 'archive_truncated' : 'not_a_zip')
    }

    const eocd = viewOf(bytes.subarray(eocdAt))
    let declaredCount = eocd.getUint16(8, true)
    let cdSize = eocd.getUint32(12, true)
    let cdOffset = eocd.getUint32(16, true)
    archive.declaredEntryCount = declaredCount
    if (eocd.getUint16(4, true) !== 0 || eocd.getUint16(6, true) !== 0) {
      bail('multi_disk_not_supported', 'the archive is split across volumes')
    }

    // A zip64 locator sits immediately before the end record; the real numbers live in the record it
    // points at, which is found by position because a self-extracting prefix offsets its own fields.
    const locatorAt = eocdAt - ZIP64_LOCATOR_SIZE
    let zip64At: number | null = null
    let declaredRecordAt: number | null = null
    if (locatorAt >= 0 && viewOf(bytes.subarray(locatorAt)).getUint32(0, true) === SIG_ZIP64_LOCATOR) {
      const claimed = view.getBigUint64(locatorAt + 8, true)
      if (claimed <= BigInt(Number.MAX_SAFE_INTEGER)) declaredRecordAt = Number(claimed)
      const scanFrom = Math.max(0, locatorAt - ZIP64_END_SCAN_WINDOW)
      for (let pos = locatorAt - ZIP64_END_MIN_SIZE; pos >= scanFrom; pos -= 1) {
        if (view.getUint32(pos, true) !== SIG_ZIP64_EOCD) continue
        const wide = view.getBigUint64(pos + 4, true)
        if (wide > BigInt(Number.MAX_SAFE_INTEGER)) continue
        const recordSize = Number(wide)
        if (recordSize < ZIP64_END_MIN_SIZE - 12) continue
        if (pos + 12 + recordSize !== locatorAt) continue
        archive.zip64 = true
        zip64At = pos
        declaredCount = Number(view.getBigUint64(pos + 32, true))
        cdSize = Number(view.getBigUint64(pos + 40, true))
        cdOffset = Number(view.getBigUint64(pos + 48, true))
        archive.declaredEntryCount = declaredCount
        break
      }
    }
    if (declaredCount === UINT16_MAX || cdSize === UINT32_MAX || cdOffset === UINT32_MAX) {
      bail('corrupt_central_directory', 'the end record marks zip64 sizes with no zip64 record')
    }

    // A self-extracting stub stores every offset relative to the start of the zip part rather than
    // the file. The prefix is derived from the end records the same way the reader derives it — the
    // index really ends where the end records begin, so the prefix is the gap between that and the
    // declared offset — and then re-validated: the shifted position has to carry a central-header
    // signature, each shifted local offset is re-checked against its own signature, and a locator
    // that disagrees with the derived prefix is refused. A prefix invented from a lie therefore
    // still fails, and a plain archive computes a prefix of exactly zero.
    const indexEnd = zip64At ?? eocdAt
    const prefix = indexEnd - cdSize - cdOffset
    if (prefix < 0) {
      truncated = true
      bail('corrupt_central_directory', 'the central directory is declared past the end records')
    }
    if (zip64At !== null && declaredRecordAt !== null && declaredRecordAt + prefix !== zip64At) {
      bail('corrupt_central_directory', 'the zip64 locator points somewhere other than the record in place')
    }
    archive.stubPrefix = prefix
    archive.centralDirectoryOffset = cdOffset + prefix
    archive.centralDirectorySize = cdSize
    cdOffset += prefix
    if (cdOffset + cdSize > bytes.length) {
      truncated = true
      bail('archive_truncated', 'the central directory runs past the end of the file')
    }
    if (cdSize > limits.maxCentralDirectoryBytes) bail('central_directory_too_large', cdSize)
    if (declaredCount > limits.maxParsedEntryCount) bail('entry_count_exceeded', limits.maxParsedEntryCount)

    // ---- central directory
    const records: CentralRecord[] = []
    const seenRaw = new Map<string, number>()
    const seenFolded = new Map<string, string>()
    const seenFoldedOriginal = new Map<string, string>()
    let pos = cdOffset
    let index = 0
    while (pos < cdOffset + cdSize) {
      aborted()
      if (index > limits.maxParsedEntryCount) {
        hitLimit = 'entry_count_exceeded'
        hitLimitDetail = limits.maxParsedEntryCount
        break
      }
      if (pos + CENTRAL_HEADER_SIZE > bytes.length) {
        truncated = true
        bail('corrupt_central_directory', 'a record runs past the end of the file')
      }
      const head = viewOf(bytes.subarray(pos))
      if (head.getUint32(0, true) !== SIG_CENTRAL_HEADER) {
        bail('corrupt_central_directory', `record ${index} has no central-header signature`)
      }
      const flags = head.getUint16(8, true)
      const method = head.getUint16(10, true)
      const crc = head.getUint32(16, true)
      let compressedSize = head.getUint32(20, true)
      let uncompressedSize = head.getUint32(24, true)
      const nameLength = head.getUint16(28, true)
      const extraLength = head.getUint16(30, true)
      const commentLength = head.getUint16(32, true)
      const startDisk = head.getUint16(34, true)
      const externalAttrs = head.getUint32(38, true) >>> 0
      let localHeaderOffset = head.getUint32(42, true)
      // Captured before the zip64 extra rewrites them: a descriptor written by the same zip64 writer
      // carries 8-byte sizes, and without this the descriptor would be read at the wrong offset.
      const sizesWereMarked = uncompressedSize === UINT32_MAX || compressedSize === UINT32_MAX
      const recordEnd = pos + CENTRAL_HEADER_SIZE + nameLength + extraLength + commentLength
      if (recordEnd > bytes.length) {
        truncated = true
        bail('corrupt_central_directory', `record ${index} runs past the end of the file`)
      }
      if (startDisk !== 0) bail('multi_disk_not_supported', `record ${index} starts on another volume`)

      const nameBytes = bytes.subarray(pos + CENTRAL_HEADER_SIZE, pos + CENTRAL_HEADER_SIZE + nameLength)
      const extra = bytes.subarray(pos + CENTRAL_HEADER_SIZE + nameLength, pos + CENTRAL_HEADER_SIZE + nameLength + extraLength)

      let unicodeBody: Uint8Array | null = null
      let zip64Body: Uint8Array | null = null
      let cursor = 0
      while (cursor + 4 <= extra.length) {
        const field = viewOf(extra.subarray(cursor, cursor + 4))
        const headerId = field.getUint16(0, true)
        const size = field.getUint16(2, true)
        if (cursor + 4 + size > extra.length) bail('corrupt_central_directory', `record ${index} has a truncated extra field`)
        if (headerId === EXTRA_ZIP64 && zip64Body === null) zip64Body = extra.subarray(cursor + 4, cursor + 4 + size)
        // Only `0x7075` carries a name. The `0x7855` Info-ZIP UNIX field, which an earlier revision of
        // this module read as one, is walked past by the loop's own arithmetic like any other metadata.
        if (headerId === EXTRA_UNICODE_PATH && unicodeBody === null) {
          unicodeBody = size >= 4 ? extra.subarray(cursor + 4, cursor + 4 + size) : null
        }
        cursor += 4 + size
      }
      if (zip64Body !== null) {
        const body = viewOf(zip64Body)
        const dense = body.byteLength === 24 || body.byteLength === 28
        let at = 0
        const wide = (where: number): number => {
          if (where + 8 > body.byteLength) bail('corrupt_central_directory', `record ${index} has a short zip64 field`)
          const value = body.getBigUint64(where, true)
          if (value > BigInt(Number.MAX_SAFE_INTEGER)) bail('corrupt_central_directory', `record ${index} has an unrepresentable zip64 size`)
          return Number(value)
        }
        if (uncompressedSize === UINT32_MAX) {
          uncompressedSize = wide(dense ? 0 : at)
          if (!dense) at += 8
        }
        if (compressedSize === UINT32_MAX) {
          compressedSize = wide(dense ? 8 : at)
          if (!dense) at += 8
        }
        if (localHeaderOffset === UINT32_MAX) {
          localHeaderOffset = wide(dense ? 16 : at)
          if (!dense) at += 8
        }
      } else if (
        uncompressedSize === UINT32_MAX ||
        compressedSize === UINT32_MAX ||
        localHeaderOffset === UINT32_MAX
      ) {
        bail('corrupt_central_directory', `record ${index} marks a zip64 size it cannot resolve`)
      }

      if (nameBytes.length > limits.maxEntryNameBytes) bail('name_too_long', nameBytes.length)
      const rawName = decodeEntryName(nameBytes, flags)
      // A NUL is this record's own refusal, not a reason to stop reading. Bailing here would hide
      // every other hostile name in the same directory behind the first one, and the rest of the
      // record is already parsed. `shapeRefusal` below carries the code.

      // The Unicode Path field carries the real name behind a legacy placeholder, and a checksum over
      // the header bytes says whether the placeholder still describes it. §4.6.9 orders the field as
      // version, checksum, name. An unknown version or a checksum that does not match means the field
      // is ignored for naming: the header bytes every offset in the archive was built from stay the
      // graded name.
      const unicodeField = readUnicodePathField(unicodeBody, nameBytes)
      let resolvedName = unicodeField === null || !unicodeField.believable ? rawName : unicodeField.name
      // The other half of the rule, and the half a caller depends on. A consumer that honours `0x7075`
      // unpacks under the rejected spelling, so an archive that hides an unsafe name behind a bad
      // checksum cannot be certified either. Preferring the safe header bytes is not the same as
      // proving the archive only ever names that file.
      const alternativeRefusal =
        unicodeField === null || unicodeField.believable
          ? null
          : (relativePathRefusal(unicodeField.name) ?? reservedDeviceNameRefusal(unicodeField.name))

      // R-07 is a rule about what may be *written*, so it is judged on the name the archive actually
      // carries. The reader folds backslashes because Windows writers emit them; a verifier that
      // folded first would grade a hostile name as if it had already been sanitised.
      const nullByte = nameBytes.includes(0) || unicodeBodyContainsNull(unicodeBody)
      const shapeRefusal: ZipVerifyCode | null = nullByte
        ? 'null_byte_in_name'
        : // A record that names nothing cannot be matched to an expectation and cannot be written to
          // disk. That is a broken index entry rather than an unsafe path, and it is this record's
          // problem: the other records still get graded.
          nameBytes.length === 0
          ? 'corrupt_central_directory'
          : (relativePathRefusal(resolvedName) ??
            reservedDeviceNameRefusal(resolvedName) ??
            alternativeRefusal)
      const normalised = normalizeEntryName(resolvedName)

      const duplicateAt = seenRaw.get(normalised)
      const foldedKey = normalised.toLowerCase()
      const foldedAt = seenFolded.get(foldedKey)
      let refusal: ZipVerifyCode | null = shapeRefusal
      if (refusal === null && duplicateAt !== undefined) refusal = 'duplicate_name'
      if (refusal === null && foldedAt !== undefined && foldedAt !== normalised) {
        refusal = 'name_collision'
        collisions += 1
      }
      seenRaw.set(normalised, index)
      seenFolded.set(foldedKey, normalised)
      seenFoldedOriginal.set(foldedKey, resolvedName)

      records.push({
        name: normalised,
        rawName: resolvedName,
        nameBytes,
        flags,
        method,
        crc: crc >>> 0,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
        externalAttrs,
        index,
        zip64Sizes: zip64Body !== null && sizesWereMarked,
        refusal,
      })
      if (refusal !== null) collect(refusal, resolvedName)
      index += 1
      pos = recordEnd

      if (now() - started > limits.maxChunkWallClockMs) {
        hitLimit = 'wall_clock_exceeded'
        break
      }
    }

    // Stored offsets were read zip-relative, as a stubbed writer leaves them; the derived prefix
    // turns them back into file positions so the local-header pass reads the record it means to.
    if (prefix !== 0) for (const record of records) record.localHeaderOffset += prefix

    // A short parse is only corruption if the loop stopped on its own. When a cap or the clock ended
    // it, the remaining gap is what `limitsHit` already reports, and calling it corruption would
    // describe a deliberate stop as a defect in the archive.
    if (hitLimit === null && pos !== cdOffset + cdSize) {
      truncated = true
      collect('corrupt_central_directory', 'a record runs past the size the end record declared')
    }
    archive.centralDirectorySize = pos - cdOffset

    // Two counts are reported, and neither one stops the read. The first is what the parse found
    // against what the manifest promised; the second is what the end record itself claims, because a
    // writer that under-declares makes a library which trusts that field unpack a subset and call it
    // complete — measured: `fflate.unzipSync` returns 20 entries for an archive holding 21 records.
    // Collecting them instead of throwing keeps the per-entry comparison below running, so the caller
    // learns *which* entries are missing or extra rather than only that something is out by one.
    if (hitLimit === null && records.length !== manifest.size) {
      collect(
        'central_count_mismatch',
        `central directory ${records.length}, expected ${manifest.size}`,
      )
    }
    if (
      hitLimit === null &&
      archive.declaredEntryCount !== null &&
      archive.declaredEntryCount !== records.length &&
      !(archive.zip64 && archive.declaredEntryCount === UINT16_MAX)
    ) {
      collect(
        'central_count_mismatch',
        `the end record declares ${archive.declaredEntryCount}, ${records.length} ${records.length === 1 ? 'record is' : 'records are'} present`,
      )
    }

    // ---- per-entry verification, in manifest order so a caller can zip two lists together.
    const dataRanges: Array<[number, number]> = []
    let producedTotal = 0
    const byName = new Map<string, CentralRecord>()
    // Rows are keyed by path, so a second record reusing a name an earlier record already took gets no
    // row of its own. Its defect still has to land somewhere a caller can see: leaving it out would let
    // the report say "a.txt verified" for an archive that hides another member behind that name, which
    // is precisely the duplicate-path case this verifier exists to catch.
    const hiddenRefusals = new Map<string, ZipVerifyCode[]>()
    for (const record of records) {
      if (byName.has(record.name)) {
        if (record.refusal !== null) {
          const carried = hiddenRefusals.get(record.name) ?? []
          if (!carried.includes(record.refusal)) carried.push(record.refusal)
          hiddenRefusals.set(record.name, carried)
        }
        continue
      }
      byName.set(record.name, record)
    }

    for (const key of manifestOrder) {
      aborted()
      const want = manifest.get(key) as ZipExpectedEntry
      const record = byName.get(key)

      if (!record) {
        // When a cap or the clock ended the scan, an entry with no record was never reached rather
        // than proven absent. Calling it missing would be a completeness claim this run cannot make.
        const unchecked = hitLimit !== null
        const code: ZipVerifyCode = unchecked ? 'incomplete_verification' : 'missing_entry'
        collect(code, want.path)
        entries.push({
          path: want.path,
          verdict: unchecked ? 'unverified' : 'missing',
          codes: [code],
          message: verifyMessage(code, want.path),
          expectedCrc32: want.crc32,
          observedCrc32: null,
          expectedUncompressedSize: want.uncompressedSize,
          observedUncompressedSize: null,
          observedCompressedSize: null,
          method: null,
          centralDirectoryIndex: null,
        })
        continue
      }

      const entryCodes: ZipVerifyCode[] = []
      const push = (code: ZipVerifyCode, subject?: string | number): void => {
        if (!entryCodes.includes(code)) entryCodes.push(code)
        // Shared-vocabulary codes read the name into their sentence; the verifier's own codes carry
        // their own numbers, so a caller that passes nothing keeps their wording intact.
        collect(
          code,
          subject ?? ((ZIP_VERIFY_ONLY_CODES as readonly string[]).includes(code) ? '' : record.rawName),
        )
      }

      if (record.refusal !== null) push(record.refusal)
      for (const code of hiddenRefusals.get(key) ?? []) push(code)
      if (record.flags & FLAG_ENCRYPTED) push('encrypted_entry')
      // Only bit 6. Bits 1-2 are the deflate compression options the writer may advertise, so an
      // archive carrying them is ordinary and gets read.
      if (record.flags & FLAG_STRONG_ENCRYPTION) push('encrypted_entry')
      // Bit 13 says the numbers in this record are not the numbers: an archive that encrypts the values
      // in the index keeps the real checksum and sizes in a field this pass does not read, so grading
      // the visible ones would be certifying placeholders.
      if (record.flags & FLAG_ENCRYPTED_CENTRAL_VALUES) push('encrypted_entry')
      const unixType = (record.externalAttrs & UNIX_FILE_TYPE_MASK) >>> 0
      const isDirectory =
        record.name.endsWith('/') ||
        (record.externalAttrs & DOS_DIRECTORY_BIT) !== 0 ||
        unixType === UNIX_DIRECTORY
      // §4.3.8: a directory record MUST NOT carry file data, so its two sizes and its checksum are
      // zero by definition. A folder entry that claims bytes is where an archive parks an unverified
      // payload, because nothing below reads a directory's data and the manifest comparison skips
      // folders too — the bytes would be counted as verified without ever being checked.
      if (
        isDirectory &&
        (record.compressedSize !== 0 || record.uncompressedSize !== 0 || record.crc !== 0)
      ) {
        push('corrupt_central_directory')
      }
      const isSymlink = unixType === UNIX_SYMBOLIC_LINK
      const isSpecial = !isDirectory && !isSymlink && unixType !== 0 && unixType !== 0o100000
      if (isSymlink) push('symlink_entry')
      if (isSpecial) push('special_entry')
      if (isDirectory && !want.directory && !options.expectSpecialEntries) push('directory_entry')
      if (!isDirectory && want.directory) push('directory_entry')
      if (record.method !== METHOD_STORE && record.method !== METHOD_DEFLATE) {
        push('unsupported_compression')
      }

      // A name the archive itself declares is cross-checked against the local header, because a
      // reader that trusts the central directory alone will happily unpack a member the writer never
      // meant to put there. The index's own start position is the bound: §4.3.6 puts every member's
      // header, data and descriptor before it, so a range that reaches into the index is not a member.
      const local = checkLocalHeader(bytes, record, cdOffset)
      for (const code of local.codes) push(code)

      if (!isDirectory) {
        const notes: string[] = []
        if (record.uncompressedSize !== want.uncompressedSize) {
          notes.push(`the index says ${record.uncompressedSize} uncompressed bytes, the manifest says ${want.uncompressedSize}`)
        }
        if (want.compressedSize !== undefined && record.compressedSize !== want.compressedSize) {
          notes.push(`the index says ${record.compressedSize} compressed bytes, the manifest says ${want.compressedSize}`)
        }
        if (notes.length > 0) push('size_mismatch', `${record.rawName}: ${notes.join('; ')}`)
      }

      const canReadBytes =
        !isDirectory &&
        entryCodes.length === 0 &&
        local.dataStart !== null &&
        local.dataEnd !== null

      let observedCrc: number | null = null
      let observedSize: number | null = null

      if (canReadBytes) {
        const start = local.dataStart as number
        const end = local.dataEnd as number
        if (end > bytes.length) {
          truncated = true
          push('archive_truncated')
        } else if (overlaps(dataRanges, start, end)) {
          push('overlapping_entries')
        } else if (record.uncompressedSize > limits.maxSingleFileUncompressedBytes) {
          hitLimit = 'single_file_too_large'
          hitLimitDetail = record.rawName
          push('single_file_too_large')
        } else if (producedTotal + record.uncompressedSize > limits.maxTotalUncompressedBytes) {
          hitLimit = 'total_uncompressed_exceeded'
          hitLimitDetail = limits.maxTotalUncompressedBytes
          push('total_uncompressed_exceeded')
        } else {
          dataRanges.push([start, end])
          const payload = bytes.subarray(start, end)
          let out: Uint8Array | null = null
          if (record.method === METHOD_STORE) {
            out = payload
            if (payload.length !== record.uncompressedSize) push('declared_size_understated')
          } else {
            out = inflateBounded(payload, record, limits, bail)
          }
          if (out !== null) {
            observedSize = out.length
            producedTotal += out.length
            observedCrc = crc32Finish(crc32(out))
            if (out.length !== want.uncompressedSize) {
              push('size_mismatch', `${record.rawName}: ${out.length} bytes produced, the manifest promises ${want.uncompressedSize}`)
            }
            if (observedCrc !== (want.crc32 >>> 0)) push('crc_mismatch')
            if (observedCrc !== record.crc) push('crc_mismatch')
          } else {
            // A body that will not expand at all is a defect in this entry, not a run that simply
            // stopped: without a code here the report would say the archive was refused while
            // naming no reason, which is exactly the unhelpful answer this module exists to avoid.
            push('corrupt_deflate_stream', record.rawName)
          }
        }
      }

      // A directory record carries no bytes, so there is no checksum for it to agree with. What can
      // be proved is that the archive holds the folder the manifest named and that nothing else about
      // the record is wrong. Every real project archive contains folder entries, so grading them by
      // crc would fail honest archives; trusting the writer's empty crc instead would prove nothing.
      const directoryConfirmed = isDirectory && want.directory === true && entryCodes.length === 0
      if (directoryConfirmed) observedSize = 0

      const refused = entryCodes.length > 0
      const verified =
        directoryConfirmed ||
        (!refused && observedCrc !== null && observedCrc === (want.crc32 >>> 0))
      entries.push({
        path: want.path,
        verdict: verified ? 'verified' : refused ? 'refused' : 'unverified',
        codes: entryCodes,
        message:
          entryCodes.length > 0
            ? verifyMessage(entryCodes[0], record.rawName)
            : directoryConfirmed
              ? `${record.rawName} verified as a directory entry.`
              : observedCrc === null
                ? verifyMessage('incomplete_verification', record.rawName)
                : `${record.rawName} verified at ${observedSize} bytes.`,
        expectedCrc32: want.crc32 >>> 0,
        observedCrc32: observedCrc,
        expectedUncompressedSize: want.uncompressedSize,
        observedUncompressedSize: observedSize,
        observedCompressedSize: record.compressedSize,
        method: record.method,
        centralDirectoryIndex: record.index,
      })
    }

    for (const record of records) {
      if (manifest.has(record.name)) continue
      collect('unexpected_entry', record.rawName)
      entries.push({
        path: record.rawName,
        verdict: 'unexpected',
        codes: record.refusal === null ? ['unexpected_entry'] : ['unexpected_entry', record.refusal],
        message: verifyMessage('unexpected_entry', record.rawName),
        expectedCrc32: null,
        observedCrc32: null,
        expectedUncompressedSize: null,
        observedUncompressedSize: record.uncompressedSize,
        observedCompressedSize: record.compressedSize,
        method: record.method,
        centralDirectoryIndex: record.index,
      })
    }

    archive.truncated = truncated
    if (hitLimit !== null && !limitsHit.includes(hitLimit)) limitsHit.push(hitLimit)

    const refusedCount = entries.filter((entry) => entry.verdict === 'refused').length
    const missingCount = entries.filter((entry) => entry.verdict === 'missing').length
    const unexpectedCount = entries.filter((entry) => entry.verdict === 'unexpected').length
    const unverifiedCount = entries.filter((entry) => entry.verdict === 'unverified').length
    const verifiedCount = entries.filter((entry) => entry.verdict === 'verified').length
    const crcMismatch = entries.filter((entry) => entry.codes.includes('crc_mismatch')).length
    const sizeMismatch = entries.filter((entry) => entry.codes.includes('size_mismatch')).length
    const collisionCount = entries.filter((entry) => entry.codes.includes('name_collision')).length

    // Fail closed. Anything other than "every manifest entry verified and nothing else arrived" is
    // not a pass, and a run that stopped early is reported separately from a run that found a defect.
    const complete = hitLimit === null && truncated === false
    const clean =
      complete &&
      verifiedCount === manifest.size &&
      manifest.size === expected.length &&
      refusedCount === 0 &&
      missingCount === 0 &&
      unexpectedCount === 0 &&
      unverifiedCount === 0 &&
      codes.length === 0

    const verdict: ZipVerifyVerdict = clean ? 'verified' : complete ? 'refused' : 'incomplete'
    return {
      verdict,
      ok: clean,
      codes,
      message: clean
        ? `All ${verifiedCount} expected ${verifiedCount === 1 ? 'entry' : 'entries'} verified independently.`
        : hitLimit !== null
          ? verifyMessage('incomplete_verification', limitSentence(hitLimit))
          : codes.length > 0
            ? verifyMessage(codes[0], leadDetail)
            : verifyMessage('incomplete_verification', ''),
      entries,
      counts: {
        manifest: manifest.size,
        centralDirectory: records.length,
        verified: verifiedCount,
        refused: refusedCount,
        missing: missingCount,
        unexpected: unexpectedCount,
        unverified: unverifiedCount,
        crcMismatch,
        sizeMismatch,
        collisions: collisionCount,
      },
      archive,
      limitsHit,
    }
  } catch (error) {
    if (error instanceof Bailed) {
      codes.push(error.code)
      archive.truncated = truncated
      const unique = [...new Set(codes)]
      return {
        verdict: 'incomplete',
        ok: false,
        codes: unique,
        message: verifyMessage(error.code, error.subject),
        entries,
        counts: {
          manifest: manifest.size,
          centralDirectory: 0,
          verified: entries.filter((entry) => entry.verdict === 'verified').length,
          refused: entries.filter((entry) => entry.verdict === 'refused').length,
          missing: 0,
          unexpected: 0,
          unverified: 0,
          crcMismatch: entries.filter((entry) => entry.codes.includes('crc_mismatch')).length,
          sizeMismatch: entries.filter((entry) => entry.codes.includes('size_mismatch')).length,
          collisions,
        },
        archive,
        limitsHit,
      }
    }
    // Anything unexpected is a failure of the verifier, not a clean archive. Reported, never swallowed.
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    return {
      verdict: 'incomplete',
      ok: false,
      codes: ['incomplete_verification'],
      message: verifyMessage('incomplete_verification', detail),
      entries,
      counts: {
        manifest: manifest.size,
        centralDirectory: 0,
        verified: 0,
        refused: 0,
        missing: 0,
        unexpected: 0,
        unverified: 0,
        crcMismatch: 0,
        sizeMismatch: 0,
        collisions,
      },
      archive,
      limitsHit,
    }
  }
}

function unicodeBodyContainsNull(body: Uint8Array | null): boolean {
  if (body === null || body.length < 6) return false
  return body.subarray(5).includes(0)
}

/**
 * Read a `0x7075` Unicode Path field the way §4.6.9 writes it: Version(1) + NameCRC32(4) + UTF-8 name.
 * `believable` is true only when the version is the one the specification defines and the checksum
 * covers the header name bytes the field claims to describe. The decoded name comes back either way,
 * because a verifier has to be able to say what a downstream reader might follow even when it declines
 * to follow it itself.
 */
function readUnicodePathField(
  body: Uint8Array | null,
  nameBytes: Uint8Array,
): { name: string; believable: boolean } | null {
  if (body === null || body.length < 5) return null
  const name = decodeEntryName(body.subarray(5), FLAG_NAME_IS_UTF8)
  if (name === '') return null
  if (body[0] !== UNICODE_PATH_VERSION) return { name, believable: false }
  const guard = viewOf(body).getUint32(1, true)
  return { name, believable: guard === crc32Finish(crc32(nameBytes)) }
}

function reservedDeviceNameRefusal(name: string): ArchiveRefusalCode | 'reserved_device_name' | null {
  const stem = reservedDeviceStem(name)
  return stem === null ? null : 'reserved_device_name'
}

interface LocalCheck {
  codes: ZipVerifyCode[]
  dataStart: number | null
  dataEnd: number | null
}

/**
 * The local header is the only place a reader can see the byte offset the member data starts at, so
 * it is checked rather than trusted: a name, method, flag or size that disagrees with the central
 * directory means the two records describe different files. `centralDirectoryStart` bounds the walk
 * because §4.3.6 puts a member's header, data and descriptor all before the index — bytes inside the
 * index belong to no member, however well they are formed.
 */
function checkLocalHeader(bytes: Uint8Array, record: CentralRecord, centralDirectoryStart: number): LocalCheck {
  const codes: ZipVerifyCode[] = []
  const offset = record.localHeaderOffset
  if (offset < 0 || offset + LOCAL_HEADER_SIZE > bytes.length) {
    codes.push('corrupt_local_header')
    return { codes, dataStart: null, dataEnd: null }
  }
  const head = viewOf(bytes.subarray(offset))
  if (head.getUint32(0, true) !== SIG_LOCAL_HEADER) {
    codes.push('corrupt_local_header')
    return { codes, dataStart: null, dataEnd: null }
  }
  // Checked after the signature so a record pointing at the index reports the one defect it has: the
  // bytes there may be a perfectly good local header, planted where no entry may live.
  if (offset >= centralDirectoryStart) {
    codes.push('corrupt_local_header')
    return { codes, dataStart: null, dataEnd: null }
  }
  const localNameLength = head.getUint16(26, true)
  const localExtraLength = head.getUint16(28, true)
  const localNameStart = offset + LOCAL_HEADER_SIZE
  const localNameEnd = localNameStart + localNameLength
  const dataStart = localNameEnd + localExtraLength
  if (localNameEnd > bytes.length || dataStart > bytes.length) {
    codes.push('archive_truncated')
    return { codes, dataStart: null, dataEnd: null }
  }
  const localFlags = head.getUint16(6, true)
  const localMethod = head.getUint16(8, true)
  const localName = bytes.subarray(localNameStart, localNameEnd)
  // Compared as bytes, not as decoded text: a `0x7075` field legitimately replaces the central
  // directory's spelling, and the local header still carries the legacy bytes. Comparing the
  // resolved name would refuse every archive written that way, and comparing bytes catches the
  // forgery that matters — two headers naming different files.
  if (!sameBytes(localName, record.nameBytes)) codes.push('local_central_disagreement')
  // Every bit that changes how the bytes must be read, not only the UTF-8 flag: an encryption bit or a
  // data-descriptor bit set on one side of the pair alone describes a different member, and a reader
  // following the local header would extract it under semantics this pass never graded.
  if ((localFlags & FLAG_LOCAL_CENTRAL_MUST_AGREE) !== (record.flags & FLAG_LOCAL_CENTRAL_MUST_AGREE)) {
    codes.push('local_central_disagreement')
  }
  if (localMethod !== record.method) codes.push('local_central_disagreement')

  // A streaming reader meets the name here first and never looks at the index, so the field is graded
  // in this header too. Believed, it has to agree with the name the central directory settled on;
  // rejected, it still cannot be waved through when it names something unsafe.
  const localField = readUnicodePathField(localUnicodePathBody(bytes, localNameEnd, localExtraLength), localName)
  if (localField !== null) {
    if (localField.believable) {
      if (localField.name !== record.rawName) codes.push('local_central_disagreement')
    } else {
      const unsafe = relativePathRefusal(localField.name) ?? reservedDeviceNameRefusal(localField.name)
      if (unsafe !== null) codes.push(unsafe)
    }
  }

  // Bit 3 says the real crc and sizes follow the data instead of sitting in this header, so their
  // absence here is the documented shape rather than a disagreement.
  const deferred = (record.flags & FLAG_DATA_DESCRIPTOR) !== 0
  if (!deferred) {
    if (head.getUint32(14, true) !== record.crc) codes.push('local_central_disagreement')
    if (head.getUint32(18, true) !== record.compressedSize) codes.push('local_central_disagreement')
    if (head.getUint32(22, true) !== record.uncompressedSize) codes.push('local_central_disagreement')
  } else {
    // A streaming writer gets one more chance to contradict itself: the descriptor after the data
    // repeats the checksum and the sizes. Only a record that carries the `0x08074b50` signature is
    // graded, because a descriptor written without it is indistinguishable from the next entry's
    // header, and guessing there would refuse honest archives.
    //
    // The size fields are four bytes wide unless the entry is zip64, and a bit-3 entry leaves the
    // local header empty, so the only in-file signal is the central directory's own zip64 marker.
    // Writers get that signal differently, so both widths are read and the descriptor passes if
    // either one agrees with the index. Agreement by coincidence needs all three fields to line up
    // under a width that was not used to write them.
    const descriptorAt = dataStart + record.compressedSize
    const primary = readDataDescriptor(bytes, descriptorAt, record.zip64Sizes)
    const secondary = readDataDescriptor(bytes, descriptorAt, !record.zip64Sizes)
    const descriptor = primary ?? secondary
    const matches = (candidate: DataDescriptor | null): boolean =>
      candidate !== null &&
      candidate.crc === record.crc &&
      candidate.compressed === record.compressedSize &&
      candidate.uncompressed === record.uncompressedSize
    if (descriptor !== null && !matches(primary) && !matches(secondary)) {
      codes.push('data_descriptor_mismatch')
    }
  }

  if (record.compressedSize > bytes.length - dataStart) {
    codes.push('archive_truncated')
    return { codes, dataStart: null, dataEnd: null }
  }
  // The data range itself, after the truncation question is settled: bytes from here on belong to the
  // index, so a member whose payload runs into them is being verified against records that name other
  // members. A descriptor that follows the data is the one part of the entry this rule does not bound;
  // it is graded by its own signature and numbers above, which is what makes it identifiable at all.
  if (dataStart + record.compressedSize > centralDirectoryStart) {
    codes.push('corrupt_local_header')
    return { codes, dataStart: null, dataEnd: null }
  }
  return { codes, dataStart, dataEnd: dataStart + record.compressedSize }
}

/**
 * Find a Unicode Path field inside a local header's extra area. A field this walk cannot make sense of
 * is not a finding: the specification hands extra-field ids to other documents, and refusing every
 * archive whose local extra carries somebody else's metadata would be inventing a defect. So the scan
 * is tolerant and returns null, while a well-formed hostile field is still caught.
 */
function localUnicodePathBody(bytes: Uint8Array, at: number, length: number): Uint8Array | null {
  const end = at + length
  if (length < 4 || end > bytes.length) return null
  const view = viewOf(bytes.subarray(at, end))
  let cursor = 0
  while (cursor + 4 <= length) {
    const headerId = view.getUint16(cursor, true)
    const size = view.getUint16(cursor + 2, true)
    if (cursor + 4 + size > length) return null
    if (headerId === EXTRA_UNICODE_PATH) return bytes.subarray(at + cursor + 4, at + cursor + 4 + size)
    cursor += 4 + size
  }
  return null
}

/**
 * The optional descriptor a streaming writer puts after the data. Returning `null` means "nothing
 * here can be read as a descriptor": without the `0x08074b50` marker there is no way to tell a
 * descriptor from the next entry's header, and a verifier that guessed would refuse archives that
 * are perfectly formed. Absence is therefore not a finding; a readable disagreement is.
 */
/** The three numbers a data descriptor repeats. */
interface DataDescriptor {
  crc: number
  compressed: number
  uncompressed: number
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false
  return true
}

function readDataDescriptor(
  bytes: Uint8Array,
  at: number,
  wide: boolean,
): DataDescriptor | null {
  const need = wide ? 20 : 12
  if (at < 0 || at + 4 + need > bytes.length) return null
  const head = viewOf(bytes.subarray(at))
  if (head.getUint32(0, true) !== SIG_DATA_DESCRIPTOR) return null
  if (wide) {
    return {
      crc: head.getUint32(4, true),
      compressed: Number(head.getBigUint64(8, true)),
      uncompressed: Number(head.getBigUint64(16, true)),
    }
  }
  return {
    crc: head.getUint32(4, true),
    compressed: head.getUint32(8, true),
    uncompressed: head.getUint32(12, true),
  }
}

function overlaps(ranges: Array<[number, number]>, start: number, end: number): boolean {
  for (const [from, to] of ranges) {
    if (start < to && from < end) return true
  }
  return false
}

/**
 * fflate is used here for one job: turning a DEFLATE member back into its bytes. It is never asked
 * whether the archive is sound. The output ceiling is enforced inside the callback so a bomb stops
 * on the byte that crosses the line rather than after the whole member exists in memory.
 */
function inflateBounded(
  payload: Uint8Array,
  record: CentralRecord,
  limits: ArchiveLimits,
  bail: (code: ZipVerifyCode, subject?: string | number) => never,
): Uint8Array | null {
  const chunks: Uint8Array[] = []
  let produced = 0
  let finished = false
  const inflate = new Inflate((chunk, final) => {
    if (chunk.length > 0) {
      produced += chunk.length
      if (produced > record.uncompressedSize || produced > limits.maxSingleFileUncompressedBytes) {
        bail('declared_size_understated', record.name)
      }
      chunks.push(chunk)
    }
    if (final) finished = true
  })
  try {
    for (let at = 0; at < payload.length; at += limits.inflateChunkBytes) {
      inflate.push(
        payload.subarray(at, Math.min(at + limits.inflateChunkBytes, payload.length)),
        at + limits.inflateChunkBytes >= payload.length,
      )
    }
  } catch (error) {
    if (error instanceof Bailed) throw error
    return null
  }
  if (!finished) return null
  const out = new Uint8Array(produced)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}
