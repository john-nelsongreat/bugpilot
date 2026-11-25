import type { DiagnosticConfidence, DiagnosticEvidence } from '../../../diagnostics/types'
import type { Severity } from '../../bugs/types'
import type { SourceLanguage } from '../archive/classify'
import type { AnalyzerFinding, AnalyzerTier, AnalyzerFixProposal, FileRange } from '../types'
import { fingerprintOf, spanTextForRange } from '../identity/fingerprint'

export interface FindingInput {
  ruleId: string
  analyzer: AnalyzerFinding['analyzer']
  tier: AnalyzerTier
  severity: Severity
  confidence: DiagnosticConfidence
  file: string
  range: FileRange
  evidence: DiagnosticEvidence[]
  message: string
  explanation: string
  fix: AnalyzerFixProposal | null
  verificationSteps: string[]
  limitations: string[]
  /** Identity inputs for `fingerprint`. Both are consumed and dropped: neither is stored. */
  language: SourceLanguage
  /** The full decoded text of the file, so the range can be resolved to the bytes it covers. */
  sourceText: string
}

function hashText(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * The same file bytes, rule and line always produce the same id, so a report can be
 * compared between runs without relying on array order.
 */
export function stableFindingId(
  input: Pick<FindingInput, 'ruleId' | 'file' | 'range' | 'message'>,
): string {
  const seed = [
    input.ruleId,
    input.file,
    input.range.startLine,
    input.range.startColumn ?? 0,
    input.message,
  ].join('\u0000')
  return `f-${hashText(seed)}-${input.range.startLine}`
}

export function makeFinding(input: FindingInput): AnalyzerFinding {
  const { language, sourceText, ...fields } = input
  const fingerprint = fingerprintOf({
    ruleId: fields.ruleId,
    language,
    spanText: spanTextForRange(sourceText, fields.range),
  })
  return { id: stableFindingId(fields), ...fields, fingerprint }
}
