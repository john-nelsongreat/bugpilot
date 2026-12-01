import { redactIfCredential } from '../engines/redact'
import {
  MAX_RULE_HITS,
  lineEvidence,
  lineIndexAt,
  logicalLine,
  manualFix,
  quoteLine,
  rangeForLine,
} from './context'
import type { AnalyzerRule, RuleFile, RuleHit } from './types'

/**
 * AN-18 s3: the JavaScript and TypeScript half of the pattern layer, for the classes the R5 roadmap
 * named (CWE-79, CWE-346, CWE-1321, CWE-95, CWE-330 here; CWE-78 in `pythonRules.ts`).
 *
 * Like `sqlYaml.ts` before it, every scan in this file is a hand-written character walk with no regex
 * literals, so it adds nothing to the shape gate's registered lift counts: `redos.test.ts`
 * `SHAPE_TARGETS` names only `secrets.ts` and `generic.ts`, and a file carrying no literals has
 * nothing to register. Keep it that way. If a literal is ever introduced here, register this path in
 * `SHAPE_TARGETS` with the count the gate prints, never with a number typed by hand.
 *
 * Rules one to five carry `bugpilot/javascript/` ids while declaring `['javascript', 'typescript']`.
 * The namespace names the defect class, not the file extension, and one prefix keeps the fixture
 * corpus greppable from a single pattern. That naming is deliberate; do not correct it.
 *
 * The walker masks before it matches: comment bodies and string bodies are blanked, so a sink named in
 * a comment or a payload inside a literal cannot produce a finding. Masking can hide code but cannot
 * invent it, so the failure mode of every approximation below (regex literals are not interpreted, an
 * unterminated literal blanks the rest of the file) is a missed finding, recorded in that rule's
 * `limitations`, not a false positive.
 */

interface Literal {
  start: number
  end: number
  quote: string
  body: string
}

interface Found {
  /** Offset the report points at. */
  offset: number
  /** Short noun phrase naming the sink or the target, interpolated into the message. */
  detail: string
}

interface Span {
  start: number
  end: number
}

function isWordCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36
  )
}

function isSpaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 13 || code === 10
}

function isQuote(ch: string): boolean {
  return ch === "'" || ch === '"' || ch === '`'
}

function isLower(ch: string): boolean {
  return ch >= 'a' && ch <= 'z'
}

function isUpper(ch: string): boolean {
  return ch >= 'A' && ch <= 'Z'
}

function isDigitCh(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

/**
 * Blanks every comment body and every string or template body, preserving length, newlines and the
 * quote delimiters. The delimiters survive so `literalAt` can tell "a literal sits here" from the mask
 * alone and then read its value out of the original text at the same offsets.
 */
function maskCode(text: string): string {
  const out = text.split('')
  const n = out.length
  const blank = (index: number): void => {
    if (index < n && out[index] !== '\n') out[index] = ' '
  }
  let i = 0
  while (i < n) {
    const c = text[i] ?? ''
    if (c === '/' && text[i + 1] === '/') {
      let j = i
      while (j < n && text[j] !== '\n') {
        blank(j)
        j += 1
      }
      i = j
      continue
    }
    if (c === '/' && text[i + 1] === '*') {
      let j = i
      while (j < n && !(text[j] === '*' && text[j + 1] === '/')) {
        blank(j)
        j += 1
      }
      if (j < n) {
        blank(j)
        blank(j + 1)
        j += 2
      }
      i = j
      continue
    }
    if (isQuote(c)) {
      let j = i + 1
      while (j < n) {
        if (text[j] === '\\') {
          blank(j)
          blank(j + 1)
          j += 2
          continue
        }
        if (text[j] === c) {
          j += 1
          break
        }
        blank(j)
        j += 1
      }
      i = j
      continue
    }
    i += 1
  }
  return out.join('')
}

/** The literal starting at `at` in `mask`, its value read from `text`, or null when there is none. */
function literalAt(mask: string, text: string, at: number): Literal | null {
  const quote = mask[at] ?? ''
  if (!isQuote(quote)) return null
  for (let j = at + 1; j < mask.length; j += 1) {
    if (mask[j] === quote) return { body: text.slice(at + 1, j), end: j, quote, start: at }
    if (quote !== '`' && mask[j] === '\n') return null
  }
  return null
}

/** A template literal that interpolates is a value the author does not control at write time. */
function templateInterpolates(body: string): boolean {
  for (let i = 1; i < body.length; i += 1) {
    if (body[i] === '{' && body[i - 1] === '$' && body[i - 2] !== '\\') return true
  }
  return false
}

/**
 * Whether the value at `at` is text the author controls: one quoted literal, a template with no
 * interpolation, or those joined by `+`. Anything else, including a bare identifier or a call, is a
 * value built at run time, which is what every sink in this file is asking about.
 */
function isStaticValue(mask: string, text: string, at: number): boolean {
  let i = at
  for (;;) {
    const lit = literalAt(mask, text, i)
    if (lit === null) return false
    if (lit.quote === '`' && templateInterpolates(lit.body)) return false
    i = skipSpaces(mask, lit.end + 1)
    if (mask[i] !== '+') return true
    i = skipSpaces(mask, i + 1)
  }
}

function wordAt(hay: string, at: number, word: string): boolean {
  if (at < 0) return false
  const n = hay.length
  if (at + word.length > n) return false
  for (let k = 0; k < word.length; k += 1) {
    if (hay[at + k] !== word[k]) return false
  }
  if (isWordCode(hay.charCodeAt(at - 1))) return false
  if (at + word.length < n && isWordCode(hay.charCodeAt(at + word.length))) return false
  return true
}

function findWord(hay: string, from: number, word: string): number {
  for (let i = Math.max(0, from); i + word.length <= hay.length; i += 1) {
    if (wordAt(hay, i, word)) return i
  }
  return -1
}

function skipSpaces(mask: string, at: number): number {
  let i = at
  while (i < mask.length && (mask[i] === ' ' || mask[i] === '\t' || mask[i] === '\r')) i += 1
  return i
}

function skipBlanks(mask: string, at: number): number {
  let i = at
  while (i < mask.length && isSpaceCode(mask.charCodeAt(i))) i += 1
  return i
}

function skipSpacesBackward(mask: string, at: number): number {
  let i = at
  while (i >= 0 && (mask[i] === ' ' || mask[i] === '\t' || mask[i] === '\r')) i -= 1
  return i
}

const OPENERS = '([{'
const CLOSERS = ')]}'

/** The offset of the bracket closing the one at `open`, or -1 when the file never closes it. */
function matchPair(mask: string, open: number, opening: string, closing: string): number {
  let depth = 0
  for (let i = open; i < mask.length; i += 1) {
    const c = mask[i] ?? ''
    if (c === opening) depth += 1
    else if (c === closing) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

/** The comma-separated slots of the call whose `(` sits at `open`, ignoring nested groups. */
function topLevelArgs(mask: string, open: number, close: number): Span[] {
  const args: Span[] = []
  let depth = 1
  let start = open + 1
  for (let i = open + 1; i < close; i += 1) {
    const c = mask[i] ?? ''
    const oi = OPENERS.indexOf(c)
    if (oi !== -1) depth += 1
    else if (CLOSERS.indexOf(c) !== -1) depth -= 1
    else if (c === ',' && depth === 1) {
      args.push({ end: i, start })
      start = i + 1
    }
  }
  args.push({ end: close, start })
  return args
}

/** Characters that can appear in an operator, so a run of them can be read back as one operator. */
const OPERATOR_CHARS = '=+-*/%&|^<>!?~'
/** Operators that write to their left-hand side. Comparisons and arrow functions are absent. */
const WRITE_OPERATORS = [
  '=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '<<=',
  '>>=',
  '>>>=',
  '**=',
  '||=',
  '&&=',
  '??=',
]

/**
 * When the operator ending at `eq` writes, the offset where its left-hand side ends; otherwise null.
 * The following character is tested first because `==` and `=>` both start with the `=` being sought.
 */
function writeOperatorStart(mask: string, eq: number): number | null {
  if (mask[eq] !== '=') return null
  const next = mask[eq + 1]
  if (next === '=' || next === '>') return null
  let start = eq
  while (start > 0 && OPERATOR_CHARS.includes(mask[start - 1] ?? '')) start -= 1
  return WRITE_OPERATORS.includes(mask.slice(start, eq + 1)) ? start : null
}

/** The operator that writes the value starting at `valuePos`, read backwards from it. */
function writeOperatorLeft(mask: string, valuePos: number): number | null {
  const eq = skipSpacesBackward(mask, valuePos - 1)
  return eq < 0 ? null : writeOperatorStart(mask, eq)
}

const EXPRESSION_BREAK = ';{}(),?:'

/** The earliest offset that can still belong to the expression containing `at`. */
function expressionStart(mask: string, at: number): number {
  for (let i = at - 1; i >= 0; i -= 1) {
    const c = mask[i] ?? ''
    if (c === '\n' || EXPRESSION_BREAK.includes(c)) return i + 1
  }
  return 0
}

/**
 * The names an access chain touches, in order, with bracket-string keys folded into dot form and a
 * non-string index group dropped: `payload['constructor']['prototype']` and `payload.a.b` both yield
 * the segments they name. Case is preserved, because `__proto__` and `Prototype` are different keys.
 */
function chainNames(mask: string, text: string, from: number, to: number): string[] {
  const names: string[] = []
  let i = from
  while (i < to) {
    const c = mask[i] ?? ''
    if (isWordCode(c.charCodeAt(0))) {
      let j = i
      while (j < to && isWordCode(mask.charCodeAt(j))) j += 1
      names.push(mask.slice(i, j))
      i = j
      continue
    }
    if (c === '[') {
      const key = skipSpaces(mask, i + 1)
      const lit = literalAt(mask, text, key)
      if (lit !== null && lit.end < to) {
        const after = skipSpaces(mask, lit.end + 1)
        if (after < to && mask[after] === ']') {
          names.push(lit.body)
          i = after + 1
          continue
        }
      }
      const close = matchPair(mask, i, '[', ']')
      i = close === -1 ? i + 1 : close + 1
      continue
    }
    i += 1
  }
  return names
}

/** Where the final word of a chain begins, so a finding points at the name it is naming. */
function lastWordStart(mask: string, from: number, to: number): number {
  let end = to
  while (end > from && !isWordCode(mask.charCodeAt(end - 1))) end -= 1
  let start = end
  while (start > from && isWordCode(mask.charCodeAt(start - 1))) start -= 1
  return start
}

function safeQuote(file: RuleFile, lineIndex: number): string {
  return redactIfCredential(quoteLine(logicalLine(file.lines[lineIndex] ?? '')))
}

/** Turns a scan result into a hit on the line containing `offset`, quoting that line as evidence. */
function lineHit(file: RuleFile, offset: number, body: Omit<RuleHit, 'range' | 'evidence'>): RuleHit {
  const lineIndex = lineIndexAt(file.lineStarts, offset)
  const line = logicalLine(file.lines[lineIndex] ?? '')
  return {
    ...body,
    evidence: [lineEvidence(file, lineIndex, safeQuote(file, lineIndex))],
    range: rangeForLine(lineIndex, line),
  }
}

const MARKUP_SINKS = ['innerHTML', 'outerHTML']
const DOCUMENT_SINKS = ['write', 'writeln']

/** The offset of the value an `=`-style assignment writes, or null when `from` is not one. */
function assignmentValueAt(mask: string, from: number): number | null {
  let i = skipSpaces(mask, from)
  const c = mask[i] ?? ''
  if ('+-*/%&|^'.includes(c)) {
    if (mask[i + 1] !== '=') return null
    i += 1
  }
  if (mask[i] !== '=') return null
  const next = mask[i + 1]
  if (next === '=' || next === '>') return null
  return skipBlanks(mask, i + 1)
}

/** The offset of a call's first argument, or null when `at` is not a call or the call takes nothing. */
function argumentValueAt(mask: string, at: number): number | null {
  const open = skipSpaces(mask, at)
  if (mask[open] !== '(') return null
  const arg = skipSpaces(mask, open + 1)
  return mask[arg] === ')' ? null : arg
}

function findMarkupWrites(mask: string, text: string): Found[] {
  const found: Found[] = []
  for (const sink of MARKUP_SINKS) {
    let at = findWord(mask, 0, sink)
    while (at !== -1) {
      const after = at + sink.length
      if (at > 0 && mask[at - 1] === '.') {
        const value = assignmentValueAt(mask, after)
        if (value !== null && !isStaticValue(mask, text, value) && found.length < MAX_RULE_HITS) {
          found.push({ detail: `.${sink}`, offset: at })
        }
      }
      at = findWord(mask, after, sink)
    }
  }
  let at = findWord(mask, 0, 'document')
  while (at !== -1 && found.length < MAX_RULE_HITS) {
    const dot = at + 'document'.length
    if (mask[dot] === '.') {
      for (const sink of DOCUMENT_SINKS) {
        if (!wordAt(mask, dot + 1, sink)) continue
        const value = argumentValueAt(mask, dot + 1 + sink.length)
        if (value !== null && !isStaticValue(mask, text, value) && found.length < MAX_RULE_HITS) {
          found.push({ detail: `document.${sink}()`, offset: at })
        }
      }
    }
    at = findWord(mask, dot, 'document')
  }
  return found
}

/** Whether the whole of a span is one string literal holding exactly `*`. */
function isStarLiteral(mask: string, text: string, start: number, end: number): boolean {
  const at = skipBlanks(mask, start)
  const lit = literalAt(mask, text, at)
  if (lit === null || lit.end >= end) return false
  if (lit.body.trim() !== '*') return false
  return skipBlanks(mask, lit.end + 1) >= end
}

/** `targetOrigin: '*'` anywhere inside the call, which is how the options-object form carries it. */
function findsTargetOriginStar(mask: string, text: string, open: number, close: number): boolean {
  let at = findWord(mask, open, 'targetOrigin')
  while (at !== -1 && at < close) {
    const colon = skipSpaces(mask, at + 'targetOrigin'.length)
    if (mask[colon] === ':') {
      const lit = literalAt(mask, text, skipBlanks(mask, colon + 1))
      if (lit !== null && lit.body.trim() === '*') {
        // The literal has to be the whole property value, so the object closes or the next key starts.
        const after = skipSpaces(mask, lit.end + 1)
        const next = mask[after] ?? ''
        if (after >= close || next === '}' || next === ',') return true
      }
    }
    at = findWord(mask, at + 1, 'targetOrigin')
  }
  return false
}

function findWildcardPosts(mask: string, text: string): Found[] {
  const found: Found[] = []
  let at = findWord(mask, 0, 'postMessage')
  while (at !== -1 && found.length < MAX_RULE_HITS) {
    const open = skipSpaces(mask, at + 'postMessage'.length)
    const close = mask[open] === '(' ? matchPair(mask, open, '(', ')') : -1
    if (close !== -1) {
      const args = topLevelArgs(mask, open, close)
      const second = args[1]
      if (second !== undefined && isStarLiteral(mask, text, second.start, second.end)) {
        found.push({ detail: '* as its target origin', offset: at })
      } else if (findsTargetOriginStar(mask, text, open, close)) {
        found.push({ detail: 'a targetOrigin of *', offset: at })
      }
    }
    at = findWord(mask, Math.max(open, at) + 1, 'postMessage')
  }
  return found
}

/** A chain pollutes when it names `__proto__`, or names `prototype` under `constructor`. */
function pollutingChain(names: readonly string[]): boolean {
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i] ?? ''
    if (name === '__proto__') return true
    const before = i > 0 ? (names[i - 1] ?? '') : ''
    if (name === 'prototype' && (before === 'constructor' || before === '__proto__')) return true
  }
  return false
}

function findPrototypeWrites(mask: string, text: string): Found[] {
  const found: Found[] = []
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] !== '=') continue
    const lhsEnd = writeOperatorStart(mask, i)
    if (lhsEnd === null) continue
    const lhsStart = expressionStart(mask, lhsEnd)
    if (lhsEnd - lhsStart < 2) continue
    const names = chainNames(mask, text, lhsStart, lhsEnd)
    if (!pollutingChain(names)) continue
    found.push({ detail: names.join('.'), offset: lastWordStart(mask, lhsStart, lhsEnd) })
    if (found.length >= MAX_RULE_HITS) break
  }
  return found
}

function findDynamicCode(mask: string, text: string): Found[] {
  const found: Found[] = []
  let at = findWord(mask, 0, 'eval')
  while (at !== -1 && found.length < MAX_RULE_HITS) {
    const value = argumentValueAt(mask, at + 'eval'.length)
    if (value !== null && !isStaticValue(mask, text, value)) {
      found.push({ detail: 'eval()', offset: at })
    }
    at = findWord(mask, Math.max(at, value ?? at) + 1, 'eval')
  }
  let fn = findWord(mask, 0, 'Function')
  while (fn !== -1 && found.length < MAX_RULE_HITS) {
    const open = skipSpaces(mask, fn + 'Function'.length)
    const prevEnd = skipSpacesBackward(mask, fn - 1) + 1
    const value = mask[open] === '(' ? argumentValueAt(mask, open) : null
    if (wordAt(mask, prevEnd - 3, 'new') && value !== null && !isStaticValue(mask, text, value)) {
      found.push({ detail: 'new Function()', offset: fn })
    }
    fn = findWord(mask, Math.max(fn, open) + 1, 'Function')
  }
  return found
}

/**
 * The only name shapes rule five may report. `id` and `uuid` are absent on purpose: a non-cryptographic
 * record identifier is not a secret, and this repository's own bug ids are the counter-example that
 * keeps the exclusion honest. `key` alone is absent for the same reason (a map key is not a credential).
 */
const SECRET_NAME_WORDS = [
  'apikey',
  'auth',
  'credential',
  'nonce',
  'passwd',
  'password',
  'otp',
  'secret',
  'session',
  'token',
]
/** Two-word spellings that collapse onto one permitted name. */
const SECRET_NAME_PAIRS = ['apikey', 'resetcode']

/** Splits camelCase, PascalCase and snake_case into lower-case words in one pass. */
function splitCamel(name: string): string[] {
  const words: string[] = []
  let cur = ''
  for (let i = 0; i < name.length; i += 1) {
    const c = name[i] ?? ''
    if (!isWordCode(c.charCodeAt(0)) || c === '_') {
      if (cur !== '') words.push(cur)
      cur = ''
      continue
    }
    const last = cur.length > 0 ? (cur[cur.length - 1] ?? '') : ''
    const next = name[i + 1] ?? ''
    const startsWord =
      isUpper(c) &&
      cur !== '' &&
      (isLower(last) || isDigitCh(last) || (isUpper(last) && (isLower(next) || isDigitCh(next))))
    if (startsWord) {
      words.push(cur)
      cur = c.toLowerCase()
      continue
    }
    cur += c.toLowerCase()
  }
  if (cur !== '') words.push(cur)
  return words
}

function secretNamed(name: string): boolean {
  const words = splitCamel(name)
  if (words.some((word) => SECRET_NAME_WORDS.includes(word))) return true
  for (let i = 0; i + 1 < words.length; i += 1) {
    if (SECRET_NAME_PAIRS.includes(`${words[i]}${words[i + 1]}`)) return true
  }
  return false
}

function findWeakSecretRandoms(mask: string, text: string): Found[] {
  const found: Found[] = []
  let at = findWord(mask, 0, 'Math')
  while (at !== -1 && found.length < MAX_RULE_HITS) {
    const dot = at + 'Math'.length
    let next = dot
    if (mask[dot] === '.' && wordAt(mask, dot + 1, 'random')) {
      next = dot + 1 + 'random'.length
      const lhsEnd = writeOperatorLeft(mask, at)
      if (lhsEnd !== null) {
        const lhsStart = expressionStart(mask, lhsEnd)
        const names = chainNames(mask, text, lhsStart, lhsEnd)
        const target = names[names.length - 1]
        if (target !== undefined && secretNamed(target)) {
          found.push({ detail: target, offset: lastWordStart(mask, lhsStart, lhsEnd) })
        }
      }
    }
    at = findWord(mask, next, 'Math')
  }
  return found
}

const SHAPE_CONFIDENCE = {
  level: 'medium' as const,
  reason:
    'The scan reads the shape of the write, not the value, so it cannot tell untrusted input from a constant it happens to trust. A finding marks a place to look; it is not proof that an attacker can reach it.',
}

export const jsTsRules: readonly AnalyzerRule[] = [
  {
    id: 'bugpilot/javascript/inner-html-assignment',
    title: 'HTML sink written with a non-literal value',
    tier: 'pattern',
    severity: 'High',
    languages: ['javascript', 'typescript'],
    description:
      'Reports an innerHTML or outerHTML assignment, or a document.write or document.writeln call, that receives a value other than a static string literal (CWE-79).',
    check: (file) => {
      const text = file.text
      const mask = maskCode(text)
      return findMarkupWrites(mask, text).map((hit) =>
        lineHit(file, hit.offset, {
          message: `${hit.detail} is written with a value that is not a static string literal`,
          explanation: `This write hands ${hit.detail} a value built at run time, so whatever that value holds is parsed as markup rather than shown as text. Text arriving from a user, a response body or stored data can carry a tag with it, and that tag runs with the page's own privileges. Assigning to textContent or innerText, or building the node with createElement and text nodes, writes the same characters in a way that cannot start a tag.`,
          confidence: SHAPE_CONFIDENCE,
          fix: manualFix(
            `Write the value through textContent, or build the node with createElement and text nodes instead of assigning ${hit.detail}.`,
            `The ${hit.detail} write on the reported line.`,
            'needs-review',
            'Switching from markup to text changes what the page renders, and a value that is genuinely meant as markup would stop working.',
          ),
          verificationSteps: [
            `Trace where the value assigned to ${hit.detail} comes from and confirm whether any path reaches it from outside this file.`,
            'Render the page once after the change and confirm the intended text still appears.',
          ],
          limitations: [
            'Declared for JavaScript and TypeScript only, so the same shape written in a .jsx or .tsx file is not reported here.',
            'A template literal containing an interpolation counts as dynamic, and literals joined by + still count as static; a value assembled any other way is treated as run-time.',
            'The value is not followed back through earlier statements, so a variable assigned from trusted data still reads as untrusted here.',
            'A sink reached through a computed property name, or an alias of the element held in another variable, is not recognised.',
          ],
        }),
      )
    },
  },
  {
    id: 'bugpilot/javascript/post-message-wildcard-origin',
    title: 'postMessage sent with a wildcard target origin',
    tier: 'pattern',
    severity: 'High',
    languages: ['javascript', 'typescript'],
    description:
      'Reports a postMessage call that passes the literal * as its target origin, or sets a targetOrigin of * in its options object, so any page can receive the message (CWE-346).',
    check: (file) => {
      const text = file.text
      const mask = maskCode(text)
      return findWildcardPosts(mask, text).map((hit) =>
        lineHit(file, hit.offset, {
          message: `postMessage is called with ${hit.detail}`,
          explanation: 'The browser delivers a postMessage to whichever document is loaded in the target window, and the target origin is the only thing restricting it. A wildcard means the message leaves no matter who is listening, so a page that replaced or embeds that frame reads whatever the payload holds. Naming the exact origin you post to makes the browser drop the message everywhere else.',
          confidence: {
            level: 'high',
            reason:
              'The wildcard is read from a literal in the source, so the finding is not an inference. What the scan cannot see is whether the payload is sensitive enough for it to matter.',
          },
          fix: manualFix(
            'Pass the exact origin that owns the receiving document, taken from the same configuration the receiver trusts.',
            'The postMessage call on the reported line.',
            'needs-review',
            'A wrong origin drops the message silently, so the intended recipient has to be confirmed before the change ships.',
          ),
          verificationSteps: [
            'Name the origin that owns the receiving document and confirm the receiver still gets the message.',
            'Check the receiving side too: a listener that ignores event.origin is the other half of the same defect.',
          ],
          limitations: [
            'Declared for JavaScript and TypeScript only, so the same shape written in a .jsx or .tsx file is not reported here.',
            'Only the literal * is reported, so a wildcard held in a variable and passed in is missed.',
            'A call with one argument is quiet, which is correct for the overload that takes no target origin at all.',
          ],
        }),
      )
    },
  },
  {
    id: 'bugpilot/javascript/prototype-pollution-write',
    title: 'Write through __proto__ or a constructor prototype',
    tier: 'pattern',
    severity: 'High',
    languages: ['javascript', 'typescript'],
    description:
      'Reports an assignment whose target reaches __proto__, or reaches prototype under constructor, where one write can change the behaviour of every object (CWE-1321).',
    check: (file) => {
      const text = file.text
      const mask = maskCode(text)
      return findPrototypeWrites(mask, text).map((hit) =>
        lineHit(file, hit.offset, {
          message: `Write through the prototype chain: ${hit.detail}`,
          explanation: `This assignment resolves to an internal prototype link rather than a plain property, so the object it changes is not the one named on the left. It is the prototype other objects inherit from, which means a key written here is read back everywhere. That is how one merged field becomes changed logic in code that never set it. Refuse or copy around the keys named __proto__, constructor and prototype before assigning anything that arrived from outside.`,
          confidence: SHAPE_CONFIDENCE,
          fix: manualFix(
            'Reject __proto__, constructor and prototype as keys before the assignment, or merge into an object created with Object.create(null) so no prototype is reachable through it.',
            'The write on the reported line.',
            'needs-review',
            'Filtering keys changes what a caller can store, so confirm no legitimate feature depends on a key the guard would now drop.',
          ),
          verificationSteps: [
            'Confirm where the assigned value comes from and whether an outside caller can choose the key.',
            'After the guard, attempt the same write again and confirm it is refused or lands on the object itself.',
          ],
          limitations: [
            'Declared for JavaScript and TypeScript only, so the same shape written in a .jsx or .tsx file is not reported here.',
            'A write is read as an assignment operator, so reads and comparisons stay quiet; a destructuring default naming one of these keys does read as a write.',
            'Only literal names are matched, so a key held in a variable is not resolved and a computed name that becomes __proto__ at run time is missed.',
            'A direct Object.prototype write is not reported unless the chain names prototype under constructor or __proto__.',
          ],
        }),
      )
    },
  },
  {
    id: 'bugpilot/javascript/dynamic-code-execution',
    title: 'eval or new Function called with a non-literal argument',
    tier: 'pattern',
    severity: 'High',
    languages: ['javascript', 'typescript'],
    description:
      'Reports an eval call or a new Function call whose first argument is not a static string literal, so a run-time value becomes executable code (CWE-95).',
    check: (file) => {
      const text = file.text
      const mask = maskCode(text)
      return findDynamicCode(mask, text).map((hit) =>
        lineHit(file, hit.offset, {
          message: `${hit.detail} is called with an argument that is not a static string literal`,
          explanation: `${hit.detail} compiles the text it receives and runs it in this scope, with this scope's privileges. Because that text is built at run time, anything able to influence it can run code here, which is the same reach as an injected script and cannot be contained from inside. Parse the data instead of evaluating it, or narrow the case to the operations the value can actually need.`,
          confidence: {
            level: 'medium',
            reason:
              'The call and the non-literal argument are both read from the source, but the scan does not follow where the argument came from, so it cannot say whether an outside caller can reach it.',
          },
          fix: manualFix(
            `Replace the ${hit.detail} call with explicit parsing or a lookup over the cases the value can actually hold.`,
            `The ${hit.detail} call on the reported line.`,
            'needs-review',
            'Removing the evaluator changes behaviour for any input that relied on it, so the real set of cases has to be enumerated first.',
          ),
          verificationSteps: [
            'List the values the argument can hold and confirm a non-evaluating path covers all of them.',
            'Confirm no caller depends on evaluating text that arrives from a request, a file or storage.',
          ],
          limitations: [
            'Declared for JavaScript and TypeScript only, so the same shape written in a .jsx or .tsx file is not reported here.',
            'Only the first argument is judged, so a literal first argument with a computed body elsewhere is quiet.',
            'A method named eval on another object is read as the global evaluator, and a Function constructor reached through an alias is not.',
          ],
        }),
      )
    },
  },
  {
    id: 'bugpilot/javascript/weak-random-for-secret',
    title: 'Math.random used to build a value named as a secret',
    tier: 'pattern',
    severity: 'Medium',
    languages: ['javascript', 'typescript'],
    description:
      'Reports Math.random assigned to a name that reads as a secret, such as a token, nonce or session identifier, where the value has to stay unpredictable (CWE-330).',
    check: (file) => {
      const text = file.text
      const mask = maskCode(text)
      return findWeakSecretRandoms(mask, text).map((hit) =>
        lineHit(file, hit.offset, {
          message: `Math.random() is used to build ${hit.detail}`,
          explanation: `${hit.detail} is named as something a caller must not be able to guess, and Math.random() is not that: it is a double-precision generator whose state is small enough to recover from a few observed outputs, and each call exposes only 52 bits of mantissa at best. Build the value from crypto.getRandomValues or a platform random-bytes helper instead, which is not derived from a recoverable state.`,
          confidence: {
            level: 'medium',
            reason:
              'The assignment and the name are read directly from the source, but the name is the only evidence of intent, so a value that is genuinely not a secret still reads as one here.',
          },
          fix: manualFix(
            `Generate ${hit.detail} from crypto.getRandomValues or the platform random-bytes helper instead of Math.random().`,
            `The assignment to ${hit.detail} on the reported line.`,
            'needs-review',
            'A different generator changes the length and alphabet of the value, so anything that parses, stores or compares it has to be checked.',
          ),
          verificationSteps: [
            `Confirm ${hit.detail} is checked for validity somewhere, since that is what makes a guessable value worth attacking.`,
            'After the change, confirm the new value still fits the format its consumers expect.',
          ],
          limitations: [
            'Declared for JavaScript and TypeScript only, so the same shape written in a .jsx or .tsx file is not reported here.',
            'Only names spelled from the accepted secret vocabulary are reported, and id and uuid are excluded on purpose: a record identifier is not a secret.',
            'Randomness generated inside a helper and returned from it is not followed, so only a direct assignment to a named target is seen.',
          ],
        }),
      )
    },
  },
]
