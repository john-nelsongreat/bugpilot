import type { ArchiveEntry } from '../archive/guard'
import { makeRuleFile } from '../rules/context'
import { AST_RULES } from './astQueries'
import { evaluateAstRules } from './astRules'
import type { GrammarId } from './assets'
import { DownloadError, GrammarLoadCeilingError, loadGrammar } from './treeSitter'
import { Parser, Query, type Language } from './treeSitter'
import { enginesFor } from './registry'
import { RuffRunner, ruffHitToEngineHit } from './ruff'
import { scanSyntax, type SyntaxNode } from './syntax'
import type { EngineFileResult, EngineHit, EngineLimits } from './protocol'

const parserCache = new Map<GrammarId, Parser>()
const ruffRunner = new RuffRunner()

export interface EngineRunContext {
  limits: EngineLimits
  signal?: AbortSignal | null
  onDownloading?: (url: string) => void
  /** Set when the whole run started, so one file cannot starve the rest. */
  runStartedAt: number
  /**
   * AN-6: names the boundaries a per-file engine span is made of, so the time between the `[i/N]`
   * progress stamps has a owner. Optional: callers that do not pass it get identical behaviour.
   */
  onStage?: (stage: string, detail?: string) => void
  /**
   * AN-10: the macro names defined anywhere in the batch this file belongs to, so a syntax error
   * that stops on one can say so. Optional, and a caller that passes a per-file subset would be
   * worse off than one that passes nothing: the cross-file case is the one being explained.
   */
  macroNames?: ReadonlySet<string>
}

function parserFor(grammar: GrammarId, language: Language): Parser {
  const cached = parserCache.get(grammar)
  if (cached) {
    cached.setLanguage(language)
    return cached
  }
  const parser = new Parser()
  parser.setLanguage(language)
  parserCache.set(grammar, parser)
  return parser
}

function describeError(error: unknown): string {
  if (error instanceof DownloadError) return error.message
  return error instanceof Error ? error.message : 'an unknown error'
}

/** Two engines describing one line is one finding, not two. */
const EQUIVALENT_RULES: readonly [string, string][] = [
  ['ruff/E722', 'bugpilot/ast/python-bare-except'],
  ['ruff/S110', 'bugpilot/ast/empty-catch'],
  ['ruff/S608', 'bugpilot/ast/sql-built-by-concatenation'],
]

const CONFIDENCE_RANK: Record<'low' | 'medium' | 'high', number> = { low: 0, medium: 1, high: 2 }

export function dedupeEngineHits(hits: EngineHit[]): EngineHit[] {
  const kept: EngineHit[] = []
  for (const hit of hits) {
    const clash = kept.find(
      (candidate) =>
        candidate.range.startLine === hit.range.startLine &&
        (candidate.ruleId === hit.ruleId ||
          EQUIVALENT_RULES.some(
            ([left, right]) =>
              (left === candidate.ruleId && right === hit.ruleId) ||
              (right === candidate.ruleId && left === hit.ruleId),
          )),
    )
    if (!clash) {
      kept.push(hit)
      continue
    }
    if (CONFIDENCE_RANK[hit.confidence.level] > CONFIDENCE_RANK[clash.confidence.level]) {
      kept[kept.indexOf(clash)] = hit
    }
  }
  return kept
}

function sortHits(hits: EngineHit[]): void {
  hits.sort(
    (left, right) =>
      left.range.startLine - right.range.startLine ||
      (left.range.startColumn ?? 0) - (right.range.startColumn ?? 0) ||
      left.ruleId.localeCompare(right.ruleId),
  )
}

/**
 * Runs every engine that owns this language over one decoded file. Each engine call is
 * individually guarded: an engine that panics or cannot download leaves a coverage note,
 * it never aborts the run or the worker.
 */
export async function runEngineFile(entry: ArchiveEntry, ctx: EngineRunContext): Promise<EngineFileResult> {
  const result: EngineFileResult = {
    file: entry.name,
    hits: [],
    enginesRan: [],
    parse: 'not-attempted',
    notes: [],
  }
  const profile = enginesFor(entry.language)
  if (!profile || profile.engines.length === 0) {
    result.parse = 'no-grammar'
    return result
  }
  if (entry.text.length > ctx.limits.maxFileBytes) {
    result.notes.push(
      `The deep engines skipped this file: ${entry.text.length} characters is over the ${ctx.limits.maxFileBytes} character engine limit.`,
    )
    return result
  }

  // The per-file work budget is measured from here on, but the base is moved past the grammar
  // load window below: a cold load is capped by its own ceiling and must not be charged to the
  // file's work clock. `totalBudgetMs` is unaffected and still counts from `runStartedAt`.
  let workStartedAt = Date.now()
  const file = makeRuleFile(entry)
  ctx.onStage?.('rulefile-returned', `${entry.text.length} chars`)
  const outOfTime = (): boolean =>
    ctx.signal?.aborted === true ||
    Date.now() - workStartedAt > ctx.limits.perFileBudgetMs ||
    Date.now() - ctx.runStartedAt > ctx.limits.totalBudgetMs

  if (profile.grammar) {
    let language: Language | null = null
    try {
      ctx.onStage?.('load-entered', profile.grammar)
      language = await loadGrammar(
        profile.grammar,
        ctx.limits.maxDownloadBytes,
        ctx.signal,
        ctx.onDownloading,
        ctx.onStage,
        ctx.limits.grammarLoadBudgetMs,
      )
      ctx.onStage?.(language ? 'load-returned' : 'load-returned-null', profile.grammar)
    } catch (error) {
      ctx.onStage?.('load-failed', profile.grammar)
      result.parse = 'engine-unavailable'
      if (error instanceof GrammarLoadCeilingError) {
        result.notes.push(
          `The ${profile.grammar} grammar did not finish loading within the ${error.ceilingMs} ms grammar load budget; it was skipped.`,
        )
      } else {
        result.notes.push(`The ${profile.grammar} grammar could not be loaded: ${describeError(error)}`)
      }
    }

    // The load window is closed; the work budget starts now so compile time is not charged to it.
    workStartedAt = Date.now()

    if (language) {
      ctx.onStage?.('budget-check-entered', profile.grammar)
      if (outOfTime()) {
        result.parse = 'engine-stopped-early'
        result.notes.push('The time budget ran out before this file could be parsed.')
        return result
      }
      let tree: ReturnType<Parser['parse']> = null
      try {
        const parser = parserFor(profile.grammar, language)
        ctx.onStage?.('parse-entered', profile.grammar)
        tree = parser.parse(entry.text)
        ctx.onStage?.('parse-returned', tree ? 'tree' : 'null-tree')
        if (!tree) {
          result.parse = 'engine-stopped-early'
          result.notes.push('The parser returned no tree for this file.')
        } else {
          const root = tree.rootNode
          const syntax = scanSyntax({
            file,
            root: root as unknown as SyntaxNode,
            grammar: profile.grammar,
            macroNames: ctx.macroNames,
          })
          ctx.onStage?.('scan-returned', syntax.understood ? 'understood' : 'not-understood')
          result.parse = syntax.understood ? 'parsed' : 'grammar-did-not-understand'
          result.notes.push(...syntax.notes)
          result.hits.push(...syntax.hits)
          result.enginesRan.push('tree-sitter')

          const runQuery = (source: string) => {
            const query = new Query(language, source)
            try {
              return query.matches(root)
            } finally {
              query.delete()
            }
          }
          const astHits = evaluateAstRules(AST_RULES, {
            file,
            grammar: profile.grammar,
            runQuery,
            maxHits: ctx.limits.maxHitsPerFile,
            firstErrorIndex: syntax.firstErrorIndex,
          })
          ctx.onStage?.('ast-queries-returned', `${astHits.length} hits`)
          result.hits.push(...astHits)
          tree.delete()
          ctx.onStage?.('tree-deleted', profile.grammar)
        }
      } catch (error) {
        result.parse = result.parse === 'parsed' ? result.parse : 'engine-stopped-early'
        result.notes.push(
          `The tree-sitter engine stopped on this file (${describeError(error)}); the file may be partly unanalysed.`,
        )
      }
    }
  } else {
    result.parse = 'no-grammar'
  }

  if (profile.engines.includes('ruff')) {
    ctx.onStage?.('ruff-budget-check-entered', 'ruff')
    if (outOfTime()) {
      result.notes.push('The time budget ran out before Ruff could check this file.')
    } else {
      try {
        ctx.onStage?.('ruff-start-entered', 'ruff')
        await ruffRunner.start(ctx.limits.maxDownloadBytes, ctx.signal, ctx.onDownloading)
        ctx.onStage?.('ruff-start-returned', 'ruff')
        const diagnostics = ruffRunner.check(entry.text)
        ctx.onStage?.('ruff-check-returned', `${diagnostics.length} diagnostics`)
        result.enginesRan.push('ruff')
        for (const diagnostic of diagnostics) {
          const hit = ruffHitToEngineHit(diagnostic, file)
          if (hit) result.hits.push(hit)
        }
      } catch (error) {
        result.notes.push(`Ruff could not check this file: ${describeError(error)}`)
      }
    }
  }

  sortHits(result.hits)
  const deduped = dedupeEngineHits(result.hits)
  if (deduped.length > ctx.limits.maxHitsPerFile) {
    const dropped = deduped.length - ctx.limits.maxHitsPerFile
    result.notes.push(`Only the first ${ctx.limits.maxHitsPerFile} engine findings are kept; ${dropped} more were dropped.`)
  }
  result.hits = deduped.slice(0, ctx.limits.maxHitsPerFile)
  ctx.onStage?.('runfile-returning', `${result.hits.length} hits parse=${result.parse}`)
  return result
}
