import { useState } from 'react'
import {
  effectiveIgnores,
  readIgnoreEvents,
  recordIgnore,
  recordUnignore,
  resolveIgnoreStorage,
  type IgnoreAction,
  type IgnoreRecord,
} from '../ignores/store'

/**
 * The React seam over `ignores/store.ts`. The store owns the format, the append-only log and every
 * failure message; this hook only decides which port to write through and keeps the derived
 * effective map in state so a write and a re-render cannot drift apart.
 */

/** What an event needs besides the reason and the timestamp the store appends to it. */
export interface IgnoreTarget {
  /** `AnalyzerFinding.fingerprint`, never `id`: the id is a per-run ordinal. */
  id: string
  ruleId: string
  language: string
}

export type IgnoreMutationResult = { ok: true } | { ok: false; message: string }

/**
 * An un-ignore is an event, not a deletion, so it needs a reason of its own. The store would accept
 * any string, and an empty one would reach the exported "Ignored findings" section as a blank.
 */
export const UNIGNORE_REASON = 'Un-ignored from the interface.'

const STORAGE_UNAVAILABLE_MESSAGE =
  'The ignore could not be saved because this browser is not offering storage to the app.'

function initialIgnores(): Map<string, IgnoreRecord> {
  const port = resolveIgnoreStorage()
  return port === null ? new Map() : effectiveIgnores(readIgnoreEvents(port))
}

export function useIgnores() {
  const [ignores, setIgnores] = useState<Map<string, IgnoreRecord>>(initialIgnores)

  function mutate(action: IgnoreAction, target: IgnoreTarget, reason: string): IgnoreMutationResult {
    // Resolved per operation rather than once at mount: session-only can flip between two clicks, and
    // an ignore must follow the mode the user is in when they press the button.
    const port = resolveIgnoreStorage()
    if (port === null) return { ok: false, message: STORAGE_UNAVAILABLE_MESSAGE }

    const event = { ...target, projectId: null, reason, at: new Date().toISOString() }
    const result =
      action === 'ignore' ? recordIgnore(port, event) : recordUnignore(port, event)
    if (!result.ok) return result

    setIgnores(effectiveIgnores(result.events))
    return { ok: true }
  }

  return {
    ignores,
    ignore(target: IgnoreTarget, reason: string): IgnoreMutationResult {
      return mutate('ignore', target, reason)
    },
    unignore(target: IgnoreTarget): IgnoreMutationResult {
      return mutate('unignore', target, UNIGNORE_REASON)
    },
  }
}
