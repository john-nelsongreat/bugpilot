import type { FileRange } from '../types'

/**
 * AN-1: the content identity of one finding.
 *
 * `fingerprint` answers "is this the same problem in the same text?", which `id` cannot, because
 * `stableFindingId` hashes the path and the line number: move a file and every finding in it is a
 * new finding. v1 hashes three things and nothing else — the rule id, the language, and the source
 * text the range covers, whitespace-normalized.
 *
 * What that buys and what it costs, stated rather than discovered later:
 * - A rename, a move, or a re-indent outside the reported span keeps the fingerprint. So does an
 *   unrelated edit above it, which is the whole point: correlation survives the edits that did not
 *   touch the finding.
 * - It does not survive an edit *inside* the span, including one that changes only the value the
 *   rule was complaining about, and it does not survive a rule id or a language reclassification.
 *   Both are intended; a fingerprint is a commitment to bytes, not to the meaning of a rule.
 * - Because the span text is in the digest, a fingerprint over a secret finding is a verifiable
 *   commitment to that secret: given the value, the digest can be reproduced. v1 does not salt it,
 *   since salting on anything path- or file-derived would break the correlation the field exists for.
 *   The digest is one-way and the span is already quoted (redacted) in the finding's evidence, so
 *   this stores nothing the report did not already show.
 *
 * The payload is length-prefixed (`bugpilot/fingerprint/v1|28:bugpilot/…|6:python|19:x = 1 …`)
 * rather than joined with a separator or with NUL, the way `stableFindingId` does. The reason is
 * that a span is attacker-controlled text and can contain any separator one might choose; a length
 * prefix makes the field boundaries injective whatever the fields contain and in whatever order
 * they are later written. Today only the span can carry a delimiter and it is last, so a NUL join
 * would also be injective — the corpus pins the shift-boundary cases so that if a field is ever
 * added before the span, the encoding cannot silently fuse two identities into one.
 *
 * SHA-256 is implemented here in plain JavaScript instead of `node:crypto`: this module sits on the
 * analyzer's emit path, which is reachable from `pages/AnalyzePage.tsx` and therefore ends up in the
 * browser bundle, where a `node:` specifier does not resolve. `npm run build` is the check, and the
 * corpus test both refuses any `node:` import in this file and cross-validates every fixture digest
 * against `node:crypto`, calibrated on the published FIPS 180-4 vectors so agreement cannot be two
 * copies of the same mistake.
 */

export const FINGERPRINT_VERSION = 1

const DOMAIN = `bugpilot/fingerprint/v${FINGERPRINT_VERSION}`

export interface FingerprintInput {
  ruleId: string
  language: string
  /** The source text the finding's range covers, before normalization. */
  spanText: string
}

/** Trim, then collapse every internal whitespace run to one space. Nothing else changes. */
export function normalizeSpanText(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

/** The exact string that gets hashed, exposed so a test can pin its shape instead of guessing it. */
export function identityPayload(input: FingerprintInput): string {
  const fields = [input.ruleId, input.language, normalizeSpanText(input.spanText)]
  return [DOMAIN, ...fields.map((field) => `${field.length}:${field}`)].join('|')
}

export function fingerprintOf(input: FingerprintInput): string {
  return sha256Hex(identityPayload(input))
}

/**
 * The text a range covers. Columns are 1-based and `endColumn` is exclusive, matching
 * `rangeFromOffsets`; a missing column means the line edge, a reversed or out-of-file range clamps
 * rather than throwing, and the result can legitimately be empty.
 */
export function spanTextForRange(source: string, range: FileRange): string {
  const lines = source.split('\n')
  const first = Math.min(Math.max(0, range.startLine - 1), lines.length - 1)
  const last = Math.min(Math.max(first, range.endLine - 1), lines.length - 1)
  const from = range.startColumn === undefined ? 0 : Math.max(0, range.startColumn - 1)
  const to = range.endColumn === undefined ? undefined : Math.max(0, range.endColumn - 1)
  if (first === last) return (lines[first] ?? '').slice(from, to)
  const out: string[] = []
  for (let index = first; index <= last; index += 1) {
    const line = lines[index] ?? ''
    if (index === first) out.push(line.slice(from))
    else if (index === last) out.push(to === undefined ? line : line.slice(0, to))
    else out.push(line)
  }
  return out.join('\n')
}

const ROUND_CONSTANTS: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

/** UTF-8, with unpaired surrogates replaced by U+FFFD exactly as TextEncoder does. */
function utf8Bytes(text: string): number[] {
  const bytes: number[] = []
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    let codePoint = unit
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const trail = index + 1 < text.length ? text.charCodeAt(index + 1) : 0
      if (trail >= 0xdc00 && trail <= 0xdfff) {
        codePoint = 0x10000 + ((unit - 0xd800) << 10) + (trail - 0xdc00)
        index += 1
      } else {
        codePoint = 0xfffd
      }
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      codePoint = 0xfffd
    }
    if (codePoint < 0x80) bytes.push(codePoint)
    else if (codePoint < 0x800) bytes.push(0xc0 | (codePoint >>> 6), 0x80 | (codePoint & 0x3f))
    else if (codePoint < 0x10000) {
      bytes.push(0xe0 | (codePoint >>> 12), 0x80 | ((codePoint >>> 6) & 0x3f), 0x80 | (codePoint & 0x3f))
    } else {
      bytes.push(
        0xf0 | (codePoint >>> 18),
        0x80 | ((codePoint >>> 12) & 0x3f),
        0x80 | ((codePoint >>> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      )
    }
  }
  return bytes
}

const HEX = '0123456789abcdef'

function toHex(words: readonly number[]): string {
  let out = ''
  for (const word of words) {
    for (let shift = 28; shift >= 0; shift -= 4) out += HEX[(word >>> shift) & 0xf]
  }
  return out
}

/** FIPS 180-4 SHA-256 over the UTF-8 bytes of `message`, lowercase hex. */
export function sha256Hex(message: string): string {
  const bytes = utf8Bytes(message)
  const bitLength = bytes.length * 8
  bytes.push(0x80)
  while (bytes.length % 64 !== 56) bytes.push(0)
  const high = Math.floor(bitLength / 0x100000000)
  const low = bitLength % 0x100000000
  bytes.push(
    (high >>> 24) & 0xff,
    (high >>> 16) & 0xff,
    (high >>> 8) & 0xff,
    high & 0xff,
    (low >>> 24) & 0xff,
    (low >>> 16) & 0xff,
    (low >>> 8) & 0xff,
    low & 0xff,
  )

  let hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const schedule = new Array<number>(64)
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      const at = offset + index * 4
      schedule[index] = ((bytes[at] ?? 0) << 24) | ((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0)
    }
    for (let index = 16; index < 64; index += 1) {
      const one = schedule[index - 15]
      const two = schedule[index - 2]
      const s0 = rotateRight(one, 7) ^ rotateRight(one, 18) ^ (one >>> 3)
      const s1 = rotateRight(two, 17) ^ rotateRight(two, 19) ^ (two >>> 10)
      schedule[index] = (schedule[index - 16] + s0 + schedule[index - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = hash
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)
      const choose = (e & f) ^ (~e & g)
      const temp1 = (h + s1 + choose + ROUND_CONSTANTS[index] + schedule[index]) >>> 0
      const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (s0 + majority) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    hash = [
      (hash[0] + a) >>> 0,
      (hash[1] + b) >>> 0,
      (hash[2] + c) >>> 0,
      (hash[3] + d) >>> 0,
      (hash[4] + e) >>> 0,
      (hash[5] + f) >>> 0,
      (hash[6] + g) >>> 0,
      (hash[7] + h) >>> 0,
    ]
  }
  return toHex(hash)
}
