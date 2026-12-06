import {
  BUG_STATUSES,
  FIX_STATUSES,
  SEVERITIES,
  type Bug,
  type BugDraft,
  type BugStatus,
  type FixStatus,
  type Severity,
} from './types'
import { validateBugDraft, validateSavedDiagnosis } from './validation'
import { parseOriginFingerprints } from './originFingerprints'
import { createSampleBugs } from './samples'
import {
  ERASE_MARKER_STORAGE_KEY,
  hasPersistedEraseMarker,
  isSessionOnly,
  resolvePersistentStorage,
} from '../privacy/storageCore'

export const BUGS_STORAGE_KEY = 'bugpilot.bugs.v1'
export const BUG_RECOVERY_STORAGE_KEY = 'bugpilot.bugs.recovery.v1'
const SCHEMA_VERSION = 1

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export type StorageIssueCode = 'corrupt' | 'partial' | 'unreadable'

export interface StorageIssue {
  code: StorageIssueCode
  message: string
  skippedRecords?: number
}

export interface LoadBugStateResult {
  bugs: Bug[]
  seeded: boolean
  issue: StorageIssue | null
}

export type SaveBugsResult =
  | { ok: true }
  | { ok: false; message: string }

function getDefaultStorage(): StorageLike | null {
  return resolvePersistentStorage()
}

/**
 * Whether this browser already holds a recorded erase for the workspace the data key was read from.
 *
 * The active handle is the first authority, and outside session-only mode it is the only one: callers
 * pass their own storage in tests, and a marker picked up from somewhere else would suppress seeding for
 * a workspace the caller never asked about.
 *
 * Session-only mode is the case that has to look twice. There, `resolvePersistentStorage()` hands the
 * app this tab's memory, so after a reload the handle is empty by construction while the durable store
 * still carries the marker the erase wrote — and treating that as "never erased" writes the five sample
 * reports back over a deletion the user made. Slice 1 defect C. Only the marker is read from there: no
 * report content, diagnosis or analysis result ever moves into durable storage on this path, and the
 * mode's own opt-in default is untouched.
 */
function erasureRecorded(target: StorageLike): boolean {
  let own: string | null
  try {
    own = target.getItem(ERASE_MARKER_STORAGE_KEY)
  } catch {
    // The data key was already read from this handle without throwing, so this is a store behaving
    // oddly rather than a normal path. Un-erased is the answer that keeps first-run behaviour, and a
    // handle that cannot answer about its own marker is not one to trust with another store's.
    return false
  }
  if (own !== null) return true
  return isSessionOnly() && hasPersistedEraseMarker()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const DRAFT_TEXT_FIELDS: Array<keyof BugDraft> = [
  'title',
  'description',
  'projectName',
  'language',
  'errorMessage',
  'stepsToReproduce',
  'expectedBehavior',
  'actualBehavior',
  'notes',
  'proposedFix',
  'verificationNotes',
]

function parseStoredBug(value: unknown): Bug | null {
  if (!isRecord(value)) return null

  if (typeof value.id !== 'string' || value.id.trim() === '') return null
  if (
    typeof value.createdAt !== 'string' ||
    Number.isNaN(Date.parse(value.createdAt))
  ) {
    return null
  }
  if (
    typeof value.updatedAt !== 'string' ||
    Number.isNaN(Date.parse(value.updatedAt))
  ) {
    return null
  }

  for (const field of DRAFT_TEXT_FIELDS) {
    if (typeof value[field] !== 'string') return null
  }

  if (!SEVERITIES.includes(value.severity as Severity)) return null
  if (!BUG_STATUSES.includes(value.status as BugStatus)) return null
  if (
    value.fixStatus !== null &&
    !FIX_STATUSES.includes(value.fixStatus as FixStatus)
  ) {
    return null
  }

  const draft: BugDraft = {
    title: value.title as string,
    description: value.description as string,
    projectName: value.projectName as string,
    language: value.language as string,
    errorMessage: value.errorMessage as string,
    stepsToReproduce: value.stepsToReproduce as string,
    expectedBehavior: value.expectedBehavior as string,
    actualBehavior: value.actualBehavior as string,
    severity: value.severity as Severity,
    status: value.status as BugStatus,
    notes: value.notes as string,
    proposedFix: value.proposedFix as string,
    fixStatus: value.fixStatus as FixStatus | null,
    verificationNotes: value.verificationNotes as string,
  }

  if (Object.keys(validateBugDraft(draft)).length > 0) return null

  const diagnosis = Object.hasOwn(value, 'diagnosis')
    ? validateSavedDiagnosis(value.diagnosis)
    : null

  // AN-2: named explicitly, like `diagnosis`. This function rebuilds each report from a field
  // whitelist, so a top-level field that is not listed here is silently dropped on every reload.
  const originFingerprints = Object.hasOwn(value, 'originFingerprints')
    ? parseOriginFingerprints(value.originFingerprints)
    : null

  return {
    ...draft,
    id: value.id,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    ...(diagnosis?.ok ? { diagnosis: diagnosis.diagnosis } : {}),
    ...(originFingerprints !== null ? { originFingerprints } : {}),
  }
}

function copyToRecovery(storage: StorageLike, raw: string): void {
  try {
    storage.setItem(BUG_RECOVERY_STORAGE_KEY, raw)
  } catch {
    // The original entry is still untouched; recovery copy is best-effort.
  }
}

function corruptIssue(): StorageIssue {
  return {
    code: 'corrupt',
    message:
      'Stored bug data could not be read, so no saved reports are shown. The original entry was left untouched and a copy was kept in a recovery key.',
  }
}

export function loadBugState(
  storage?: StorageLike | null,
  now: Date = new Date(),
): LoadBugStateResult {
  const target = storage ?? getDefaultStorage()
  if (!target) {
    return {
      bugs: [],
      seeded: false,
      issue: {
        code: 'unreadable',
        message:
          'Browser storage is unavailable, so bug reports cannot be loaded or saved in this browser.',
      },
    }
  }

  let raw: string | null
  try {
    raw = target.getItem(BUGS_STORAGE_KEY)
  } catch {
    return {
      bugs: [],
      seeded: false,
      issue: {
        code: 'unreadable',
        message:
          'Browser storage could not be read. Bug reports are unavailable until storage access is restored.',
      },
    }
  }

  if (raw === null) {
    // An absent data key means one of two very different things, and the app has been treating them
    // as the same: nobody has ever used this browser, or the user just erased everything. Only the
    // first should produce five sample bugs. Without this check an erase is silently undone the next
    // time the page loads, and the user is shown data they deleted.
    if (erasureRecorded(target)) {
      return { bugs: [], seeded: false, issue: null }
    }
    const samples = createSampleBugs(now)
    const result = saveBugs(samples, target)
    if (!result.ok) {
      return {
        bugs: samples,
        seeded: true,
        issue: {
          code: 'unreadable',
          message: result.message,
        },
      }
    }
    return { bugs: samples, seeded: true, issue: null }
  }

  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    copyToRecovery(target, raw)
    return { bugs: [], seeded: false, issue: corruptIssue() }
  }

  if (
    !isRecord(payload) ||
    payload.schemaVersion !== SCHEMA_VERSION ||
    !Array.isArray(payload.bugs)
  ) {
    copyToRecovery(target, raw)
    return { bugs: [], seeded: false, issue: corruptIssue() }
  }

  const bugs: Bug[] = []
  let skippedRecords = 0

  for (const record of payload.bugs) {
    const bug = parseStoredBug(record)
    if (bug) {
      bugs.push(bug)
    } else {
      skippedRecords += 1
    }
  }

  if (skippedRecords > 0) {
    copyToRecovery(target, raw)
    return {
      bugs,
      seeded: false,
      issue: {
        code: 'partial',
        message: `${skippedRecords} saved ${
          skippedRecords === 1 ? 'report was' : 'reports were'
        } unreadable and skipped. The original entry was left untouched and a copy was kept in a recovery key.`,
        skippedRecords,
      },
    }
  }

  return { bugs, seeded: false, issue: null }
}

export function saveBugs(
  bugs: Bug[],
  storage?: StorageLike | null,
): SaveBugsResult {
  const target = storage ?? getDefaultStorage()
  if (!target) {
    return {
      ok: false,
      message:
        'Bug data could not be saved because browser storage is unavailable.',
    }
  }

  let payload: string
  try {
    payload = JSON.stringify({ schemaVersion: SCHEMA_VERSION, bugs })
  } catch {
    return {
      ok: false,
      message: 'Bug data could not be saved because it could not be encoded.',
    }
  }

  try {
    target.setItem(BUGS_STORAGE_KEY, payload)
    return { ok: true }
  } catch {
    return {
      ok: false,
      message:
        'Bug data could not be saved. Browser storage may be full or blocked.',
    }
  }
}
