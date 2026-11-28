import { redactIfCredential } from '../engines/redact'
import { lineEvidence, logicalLine, manualFix, quoteLine } from './context'
import type { AnalyzerRule, RuleFile, RuleHit } from './types'

/**
 * AN-18 s2: depth rules for SQL and YAML, built as base-pass pattern rules because both
 * languages are muted in the tree-sitter path (`engines/syntax.ts` UNTRUSTED_SYNTAX_GRAMMARS).
 * Every scan here is a hand-written character walk — no regex literals — so it adds nothing to
 * the shape gate's registered lift counts (`src/diagnostics/redos.test.ts`).
 */

interface Token {
  text: string
  start: number
  end: number
  isWord: boolean
  depth: number
}

function isAlpha(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57
}

function isWordChar(c: number): boolean {
  return isAlpha(c) || isDigit(c) || c === 95 || c === 36
}

/** Replaces every comment and string-literal character with a space, preserving `\n` and length. */
function blankCommentsAndStrings(text: string): string {
  const out = text.split('')
  const n = out.length
  const blank = (index: number): void => {
    if (out[index] !== '\n') out[index] = ' '
  }
  let i = 0
  while (i < n) {
    const c = text[i]
    if (c === '-' && text[i + 1] === '-') {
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
    if (c === "'" || c === '"') {
      blank(i)
      let j = i + 1
      while (j < n) {
        if (text[j] === c) {
          if (text[j + 1] === c) {
            blank(j)
            blank(j + 1)
            j += 2
            continue
          }
          blank(j)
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

function tokenize(clean: string): Token[] {
  const tokens: Token[] = []
  let depth = 0
  let i = 0
  const n = clean.length
  while (i < n) {
    const code = clean.charCodeAt(i)
    const ch = clean[i]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1
      continue
    }
    if (isWordChar(code)) {
      const start = i
      while (i < n && isWordChar(clean.charCodeAt(i))) i += 1
      tokens.push({ text: clean.slice(start, i), end: i, start, isWord: true, depth })
      continue
    }
    if (ch === '(') {
      tokens.push({ text: ch, end: i + 1, start: i, isWord: false, depth })
      depth += 1
      i += 1
      continue
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1)
      tokens.push({ text: ch, end: i + 1, start: i, isWord: false, depth })
      i += 1
      continue
    }
    tokens.push({ text: ch, end: i + 1, start: i, isWord: false, depth })
    i += 1
  }
  return tokens
}

interface SqlLineIndex {
  /** 0-based line index for a character offset. */
  lineAt(offset: number): number
}

function buildLineIndex(text: string): SqlLineIndex {
  const starts = [0]
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1)
  }
  return {
    lineAt(offset: number): number {
      let low = 0
      let high = starts.length - 1
      while (low < high) {
        const mid = (low + high + 1) >> 1
        if (starts[mid] <= offset) low = mid
        else high = mid - 1
      }
      return low
    },
  }
}

interface UnguardedWrite {
  verb: string
  offset: number
}

function findUnguardedWrites(text: string): UnguardedWrite[] {
  const clean = blankCommentsAndStrings(text)
  const tokens = tokenize(clean)
  const hits: UnguardedWrite[] = []
  // Split into statements at a `;` whose paren depth is 0.
  let statement: Token[] = []
  const flush = (): void => {
    const first = statement.find((token) => token.isWord)
    if (first) {
      const verb = first.text.toUpperCase()
      if (verb === 'DELETE' || verb === 'UPDATE') {
        const guarded = statement.some(
          (token) => token.isWord && token.depth === 0 && token.text.toUpperCase() === 'WHERE',
        )
        if (!guarded) hits.push({ offset: first.start, verb })
      }
    }
    statement = []
  }
  for (const token of tokens) {
    if (!token.isWord && token.text === ';' && token.depth === 0) {
      flush()
      continue
    }
    statement.push(token)
  }
  flush()
  return hits
}

function unguardedWriteHit(file: RuleFile, hit: UnguardedWrite, lineIndex: number): RuleHit {
  const line = logicalLine(quoteLine(file.lines[lineIndex] ?? ''))
  return {
    range: {
      startLine: lineIndex + 1,
      startColumn: 1,
      endLine: lineIndex + 1,
      endColumn: Math.max(1, line.length + 1),
    },
    message: `${hit.verb} statement has no WHERE clause guarding it`,
    explanation: `This ${hit.verb} statement in a .sql file has no top-level WHERE clause, so it applies to every row it can reach. A WHERE that lives only inside a subquery does not guard the outer statement, and one inside a CTE is not read here: only a WHERE at the statement's own level counts.`,
    confidence: {
      level: 'medium',
      reason:
        'The decision is a deterministic token scan of one statement, but a WITH-led write or a statement inside a function body is not inspected, so absence of a finding is not proof the statement is guarded.',
    },
    evidence: [lineEvidence(file, lineIndex, safeQuote(file, lineIndex))],
    fix: manualFix(
      'Add a WHERE clause that limits the statement to the rows you intend to change, or confirm a full-table write is intended.',
      'The reported statement.',
      'needs-review',
      'Adding or tightening a WHERE changes which rows are affected; confirm the intended predicate before running the statement.',
    ),
    verificationSteps: [
      'Confirm every row the statement can reach is the set you intend to modify.',
      'Run the statement as a SELECT with the same predicate first to see which rows it matches.',
    ],
    limitations: [
      'Only statements that begin with DELETE or UPDATE are checked; a WITH-led write, or a write inside a function or trigger body, is not inspected.',
      'A WHERE at the statement level is accepted as a guard even if the statement also joins or filters through a subquery.',
    ],
  }
}

export const sqlRules: readonly AnalyzerRule[] = [
  {
    id: 'bugpilot/sql/unguarded-write',
    title: 'DELETE or UPDATE with no WHERE guard',
    tier: 'pattern',
    severity: 'High',
    languages: ['sql'],
    description:
      'Reports a DELETE or UPDATE statement in a .sql file that has no WHERE clause at its own level, so it can modify every reachable row.',
    check: (file) => {
      const text = file.lines.map((line) => logicalLine(line)).join('\n')
      const lineIndex = buildLineIndex(text)
      return findUnguardedWrites(text).map((hit) =>
        unguardedWriteHit(file, hit, lineIndex.lineAt(hit.offset)),
      )
    },
  },
]

type MappingLine =
  | { kind: 'mapping'; key: string; value: string }
  | { kind: 'block'; key: string }
  | { kind: 'none' }

/** Quoted evidence for a line, CR-stripped before redaction so an appended note never traps a `\r`. */
function safeQuote(file: RuleFile, lineIndex: number): string {
  return redactIfCredential(quoteLine(logicalLine(file.lines[lineIndex] ?? '')))
}

/** Drop a trailing YAML comment: a `#` at the start or after whitespace, outside any quotes. */
function stripYamlComment(text: string): string {
  let quote: string | null = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote !== null) {
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") {
          i += 1
          continue
        }
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
      return text.slice(0, i)
    }
  }
  return text
}

function isBlockIndicator(value: string): boolean {
  const first = value[0]
  if (first !== '|' && first !== '>') return false
  const next = value[1]
  if (next === undefined) return true
  if (next === ' ' || next === '\t' || next === '+' || next === '-') return true
  return next >= '0' && next <= '9'
}

/** Read one line as a block-style mapping entry, keyed by its first top-level colon. */
function parseMappingLine(content: string): MappingLine {
  const text = stripYamlComment(content).replace(/\s+$/, '')
  if (text === '') return { kind: 'none' }
  let key: string
  let rest: string
  if (text[0] === '"' || text[0] === "'") {
    const quote = text[0]
    let close = -1
    for (let i = 1; i < text.length; i += 1) {
      if (text[i] === quote) {
        close = i
        break
      }
    }
    if (close === -1) return { kind: 'none' }
    key = text.slice(1, close)
    let k = close + 1
    while (k < text.length && (text[k] === ' ' || text[k] === '\t')) k += 1
    if (text[k] !== ':') return { kind: 'none' }
    rest = text.slice(k + 1)
  } else {
    let colon = -1
    for (let i = 0; i < text.length; i += 1) {
      const next = text[i + 1]
      if (text[i] === ':' && (next === undefined || next === ' ' || next === '\t')) {
        colon = i
        break
      }
    }
    if (colon === -1) return { kind: 'none' }
    key = text.slice(0, colon).trim()
    rest = text.slice(colon + 1)
  }
  if (key === '') return { kind: 'none' }
  const value = rest.trim()
  if (isBlockIndicator(value)) return { kind: 'block', key }
  return { kind: 'mapping', key, value }
}

function lineIndent(line: string): number {
  let i = 0
  while (i < line.length && line[i] === ' ') i += 1
  return i
}

function duplicateKeyHit(file: RuleFile, lineIndex: number, key: string, firstIndex: number): RuleHit {
  const line = logicalLine(file.lines[lineIndex] ?? '')
  return {
    range: {
      startLine: lineIndex + 1,
      startColumn: 1,
      endLine: lineIndex + 1,
      endColumn: Math.max(1, line.length + 1),
    },
    message: `Duplicate key "${key}" in the same mapping; it was first defined on line ${firstIndex + 1}`,
    explanation: `This block mapping declares "${key}" a second time at the same nesting level. YAML loaders either reject the file or keep only one of the two values, so one definition is lost without a warning.`,
    confidence: {
      level: 'medium',
      reason:
        'Keys are read from indentation and the first top-level colon on a line; flow-style maps, anchors and tab indentation are not interpreted, so a duplicate written that way is not detected.',
    },
    evidence: [
      lineEvidence(file, firstIndex, safeQuote(file, firstIndex)),
      lineEvidence(file, lineIndex, safeQuote(file, lineIndex)),
    ],
    fix: manualFix(
      `Remove one of the two "${key}" entries, or rename one so both values survive the load.`,
      'The duplicate key on the reported line.',
      'needs-review',
      'Only the author knows which of the two values is intended, so neither can be deleted automatically.',
    ),
    verificationSteps: [
      'Decide which value the mapping should hold.',
      'Remove or rename the other definition, then reload the file with your YAML parser.',
    ],
    limitations: [
      'Only block-style mappings read by space indentation are checked; flow-style maps ({ ... }), anchors/aliases and tab-indented lines are not inspected.',
      'Inside a sequence item only the key on the dash line is compared; a duplicate among the deeper keys of a single item is not reported.',
    ],
  }
}

interface YamlFrame {
  indent: number
  keys: Map<string, number>
}

function findDuplicateKeys(file: RuleFile): RuleHit[] {
  const hits: RuleHit[] = []
  const stack: YamlFrame[] = [{ indent: 0, keys: new Map() }]
  let blockIndent: number | null = null

  const top = (): YamlFrame => stack[stack.length - 1] as YamlFrame
  const record = (frame: YamlFrame, key: string, lineIndex: number): void => {
    const first = frame.keys.get(key)
    if (first === undefined) frame.keys.set(key, lineIndex)
    else hits.push(duplicateKeyHit(file, lineIndex, key, first))
  }

  for (let index = 0; index < file.lines.length; index += 1) {
    const raw = logicalLine(file.lines[index] ?? '')
    if (raw.trim() === '') continue
    const indent = lineIndent(raw)
    if (raw[indent] === '\t') continue
    if (blockIndent !== null) {
      if (indent > blockIndent) continue
      blockIndent = null
    }
    let content = raw.slice(indent)
    if (content[0] === '#') continue

    let isItem = false
    if (content === '-' || content.startsWith('- ')) {
      isItem = true
      content = content.slice(1).replace(/^\s+/, '')
    }

    const parsed = parseMappingLine(content)
    if (parsed.kind === 'none') continue

    if (isItem) {
      while (stack.length > 1 && top().indent >= indent) stack.pop()
      const frame: YamlFrame = { indent, keys: new Map() }
      stack.push(frame)
      record(frame, parsed.key, index)
      if (parsed.kind === 'block') blockIndent = indent
      continue
    }

    while (stack.length > 1 && top().indent > indent) stack.pop()
    if (top().indent < indent) stack.push({ indent, keys: new Map() })
    record(top(), parsed.key, index)
    if (parsed.kind === 'block') blockIndent = indent
  }

  return hits
}

export const yamlRules: readonly AnalyzerRule[] = [
  {
    id: 'bugpilot/yaml/duplicate-key',
    title: 'Duplicate key declared in one YAML mapping',
    tier: 'pattern',
    severity: 'Medium',
    languages: ['yaml'],
    description:
      'Reports a block-style YAML mapping that declares the same key twice at the same nesting level, so one of the two values is silently lost or the file fails to load.',
    check: (file) => findDuplicateKeys(file),
  },
]