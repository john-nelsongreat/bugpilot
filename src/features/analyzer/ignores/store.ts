import { resolvePersistentStorage, type StoragePort } from '../../privacy/storageCore'

/**
 * The fourth dismissal mechanism: a per-finding ignore the user chose in the interface. The other
 * three are already named elsewhere and are not touched here — the hit-cap truncation
 * (`analysis/reportModel.ts` `truncation.suppressed`), the path manifest
 * (`suppression/manifest.ts` `.bugpilotignore`) and the inline waivers
 * (`suppression/waivers.ts` `bugpilot:ignore`). Our own export formats call this one
 * `ignored`/`ignore`; the word `suppressions` appears only inside a SARIF document, because the
 * SARIF 2.1.0 spec names the field that.
 *
 * The store is an append-only event log: nothing is ever removed from the array, so an ignore can be
 * traced to the moment it was set and lifted again. The effective state is the last event per id.
 *
 * The key is declared as a literal in `APP_STORAGE_ENTRIES` (privacy/storageCore.ts) rather than
 * imported there, which would make the privacy module import this domain back.
 * `storageCore.test.ts` pins the literal against `IGNORES_STORAGE_KEY`, the same way it pins the
 * other domains' keys.
 */
export const IGNORES_STORAGE_KEY = 'bugpilot.ignores.v1'

export type IgnoreAction = 'ignore' | 'unignore'

export interface IgnoreEvent {
  action: IgnoreAction
  /** The finding's content identity, i.e. `AnalyzerFinding.fingerprint`. */
  id: string
  ruleId: string
  language: string
  /**
   * Reserved: v1 has one project, so this never separates two ignore sets. It is written with every
   * event so the record is already honest about the project it was made under.
   */
  projectId: string | null
  reason: string
  at: string
}

export type IgnoreEventInput = Omit<IgnoreEvent, 'action'>

/** The effective state of one id, carried by the last `ignore` event for it. */
export interface IgnoreRecord {
  ruleId: string
  language: string
  projectId: string | null
  reason: string
  at: string
}

export type IgnoreWriteResult =
  | { ok: true; events: IgnoreEvent[] }
  | { ok: false; message: string }

function isIgnoreEvent(value: unknown): value is IgnoreEvent {
  if (typeof value !== 'object' || value === null) return false
  const event = value as Record<string, unknown>
  return (
    (event.action === 'ignore' || event.action === 'unignore') &&
    typeof event.id === 'string' &&
    typeof event.ruleId === 'string' &&
    typeof event.language === 'string' &&
    (typeof event.projectId === 'string' || event.projectId === null) &&
    typeof event.reason === 'string' &&
    typeof event.at === 'string'
  )
}

/**
 * The single degradation rule: absent, unparseable, or not a well-formed event array all read as
 * "no events", and the stored bytes are left exactly as they were. A corrupt value is never repaired
 * or deleted on a read path; only an explicit write replaces it.
 */
function storedEvents(port: StoragePort): IgnoreEvent[] | null {
  const raw = port.getItem(IGNORES_STORAGE_KEY)
  if (raw === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || !parsed.every(isIgnoreEvent)) return null
  return parsed as IgnoreEvent[]
}

export function readIgnoreEvents(port: StoragePort): IgnoreEvent[] {
  return storedEvents(port) ?? []
}

export function effectiveIgnores(events: readonly IgnoreEvent[]): Map<string, IgnoreRecord> {
  const effective = new Map<string, IgnoreRecord>()
  for (const event of events) {
    const record: IgnoreRecord = {
      ruleId: event.ruleId,
      language: event.language,
      projectId: event.projectId,
      reason: event.reason,
      at: event.at,
    }
    if (event.action === 'ignore') effective.set(event.id, record)
    else effective.delete(event.id)
  }
  return effective
}

function appendEvent(
  port: StoragePort,
  action: IgnoreAction,
  input: IgnoreEventInput,
): IgnoreWriteResult {
  const events = [...readIgnoreEvents(port), { action, ...input }]
  let payload: string
  try {
    payload = JSON.stringify(events)
  } catch {
    return {
      ok: false,
      message: 'The ignore could not be saved because it could not be encoded.',
    }
  }

  try {
    port.setItem(IGNORES_STORAGE_KEY, payload)
    return { ok: true, events }
  } catch {
    return {
      ok: false,
      message:
        'The ignore could not be saved. Browser storage may be full or blocked.',
    }
  }
}

export function recordIgnore(port: StoragePort, input: IgnoreEventInput): IgnoreWriteResult {
  return appendEvent(port, 'ignore', input)
}

export function recordUnignore(port: StoragePort, input: IgnoreEventInput): IgnoreWriteResult {
  return appendEvent(port, 'unignore', input)
}

export function ignoreReasonFor(port: StoragePort, id: string): string | null {
  return effectiveIgnores(readIgnoreEvents(port)).get(id)?.reason ?? null
}

/**
 * The store never reaches for a global: it is handed a port. This is the seam that keeps session-only
 * honest, because `resolvePersistentStorage()` answers with the in-memory store while session-only is
 * on, so an ignore written through here cannot land in `localStorage`.
 */
export function resolveIgnoreStorage(): StoragePort | null {
  return resolvePersistentStorage()
}
