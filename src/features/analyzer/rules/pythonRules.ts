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
 * AN-18 s3: the Python half of the pattern layer. One rule (CWE-78), because this is the class the R5
 * roadmap named for the language, and a second Python rule would need its own measured fixture corpus
 * rather than an inherited one.
 *
 * No regex literals, for the reason given in `javascriptTs.ts`: the shape gate registers files by the
 * literals they carry, and a walk carries none.
 *
 * The scan masks comments and string bodies before matching, so `shell=True` written in a comment or
 * inside a command string cannot produce a finding. That is the quiet arm the corpus depends on.
 */

function isWordCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  )
}

/**
 * Blanks Python comment bodies and string bodies, preserving length and newlines but keeping the quote
 * delimiters, so `literalAt` can see that a literal sits at an offset and read its text from the
 * original. Triple-quoted bodies keep their newlines because they can span lines and a collapsed
 * newline would misreport every line below one.
 */
function maskPython(text: string): string {
  const out = text.split('')
  const n = out.length
  const blank = (index: number): void => {
    if (index < n && out[index] !== '\n') out[index] = ' '
  }
  let i = 0
  while (i < n) {
    const c = text[i] ?? ''
    if (c === '#') {
      let j = i
      while (j < n && text[j] !== '\n') {
        blank(j)
        j += 1
      }
      i = j
      continue
    }
    const triple = text[i + 1] === c && text[i + 2] === c
    if ((c === "'" || c === '"') && triple) {
      let j = i + 3
      while (j < n && !(text[j] === c && text[j + 1] === c && text[j + 2] === c)) {
        blank(j)
        j += 1
      }
      blank(j)
      blank(j + 1)
      blank(j + 2)
      i = j + 3
      continue
    }
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < n && text[j] !== '\n') {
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
  while (i < mask.length && (mask[i] === ' ' || mask[i] === '\t')) i += 1
  return i
}

/**
 * Offsets where `shell` is a keyword argument set to the literal `True`. The `=` is accepted only when
 * the next character is not another `=` or `>`, so a comparison stays quiet, and only on the line,
 * because a keyword argument cannot be split across lines by a newline alone.
 */
function findShellTrue(mask: string): number[] {
  const hits: number[] = []
  let at = findWord(mask, 0, 'shell')
  while (at !== -1 && hits.length < MAX_RULE_HITS) {
    const eq = skipSpaces(mask, at + 'shell'.length)
    if (mask[eq] === '=') {
      const next = mask[eq + 1]
      if (next !== '=' && next !== '>') {
        const value = skipSpaces(mask, eq + 1)
        if (wordAt(mask, value, 'True')) hits.push(at)
      }
    }
    at = findWord(mask, at + 1, 'shell')
  }
  return hits
}

function safeQuote(file: RuleFile, lineIndex: number): string {
  return redactIfCredential(quoteLine(logicalLine(file.lines[lineIndex] ?? '')))
}

export const pythonRules: readonly AnalyzerRule[] = [
  {
    id: 'bugpilot/python/subprocess-shell-true',
    title: 'subprocess call with shell=True',
    tier: 'pattern',
    severity: 'High',
    languages: ['python'],
    description:
      'Reports a call that passes the keyword argument shell=True, which hands the command to a shell so metacharacters in it are interpreted (CWE-78).',
    check: (file) => {
      const offsets = findShellTrue(maskPython(file.text))
      return offsets.map((offset) => {
        const lineIndex = lineIndexAt(file.lineStarts, offset)
        const line = logicalLine(file.lines[lineIndex] ?? '')
        const hit: RuleHit = {
          message: 'shell=True passes the command to a shell, which interprets its metacharacters',
          explanation: `With shell=True, Python does not run the program directly: it hands the whole command to /bin/sh or cmd.exe, which parses it first. Any character in the string that the shell treats specially becomes control rather than data, so a value that a caller can influence can end the intended command and start another. Dropping the flag and passing the arguments as a list keeps each element a single argument, which is what makes the command safe to build from input.`,
          confidence: {
            level: 'high',
            reason:
              'The flag is read from a literal in the source, so the finding is not an inference. The scan does not decide whether the command string is attacker-influenced, which is what sets the impact.',
          },
          evidence: [lineEvidence(file, lineIndex, safeQuote(file, lineIndex))],
          range: rangeForLine(lineIndex, line),
          fix: manualFix(
            'Remove shell=True and pass the command as a list of arguments, so no shell parses it.',
            'The reported call.',
            'needs-review',
            'Without a shell, pipeline characters, globs, redirects and variable expansion stop working, so a command relying on them needs restructuring.',
          ),
          verificationSteps: [
            'Confirm which parts of the command come from outside the file, since those are the parts a shell would interpret.',
            'Run the rewritten call once and confirm it still produces the same result without a shell.',
            'If a shell is genuinely required, quote every interpolated value with shlex.quote and say why in the code.',
          ],
          limitations: [
            'Only the literal True is reported, so a flag set from a variable or a configuration value stays quiet.',
            'The scan reads the keyword argument, not the callee, so shell=True passed to a wrapper of your own is reported the same way as one passed to subprocess.',
            'A shell reached through os.system or a bare string passed to Popen is not covered by this rule.',
          ],
        }
        return hit
      })
    },
  },
]
