import { describe, expect, it } from 'vitest'
import { makeBug } from '../../test/factories'
import {
  BUGS_STORAGE_KEY,
  loadBugState,
  saveBugs,
  type StorageLike,
} from './storage'
import {
  applyBugImport,
  buildBugExport,
  parseBugImport,
  serializeBugExport,
  type ImportParseResult,
  type ImportParseSuccess,
} from './exportImport'
import type { Bug } from './types'

/**
 * AN-2: `originFingerprints` is a top-level optional field on `Bug`, so every path that rebuilds a
 * stored report from an explicit field whitelist (the storage loader and the export/import
 * normaliser) silently drops it unless it is named. These tests pin the two legs the brief calls
 * out; they are measured red on the unmodified tree before either whitelist is extended.
 */

const EXPORTED_AT = new Date('2026-11-27T10:00:00.000Z')
const TWO = ['a'.repeat(64), 'b'.repeat(64)]

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  const storage: StorageLike & { values: Map<string, string> } = {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
    removeItem: (key) => {
      values.delete(key)
    },
  }
  return storage
}

function expectParseOk(result: ImportParseResult): ImportParseSuccess {
  if (!result.ok) throw new Error(`Expected parse success: ${result.message}`)
  return result
}

function recordFor(bug: Bug): Record<string, unknown> {
  return JSON.parse(JSON.stringify(bug)) as Record<string, unknown>
}

describe('origin fingerprints survive storage', () => {
  it('round-trips the fingerprints a report was filed from', () => {
    const bug = makeBug({ id: 'filed-from-two', originFingerprints: TWO })
    const storage = memoryStorage()
    expect(saveBugs([bug], storage).ok).toBe(true)

    const loaded = loadBugState(storage)

    expect(loaded.issue).toBeNull()
    expect(loaded.bugs[0]?.originFingerprints).toEqual(TWO)
    expect(loaded.bugs).toEqual([bug])
  })

  it('does not add an origin fingerprint key to a report that has none', () => {
    const bug = makeBug({ id: 'plain-origin-bug' })
    const storage = memoryStorage()
    expect(saveBugs([bug], storage).ok).toBe(true)

    const raw = storage.getItem(BUGS_STORAGE_KEY) as string
    const loaded = loadBugState(storage)

    expect(raw).not.toContain('originFingerprints')
    expect('originFingerprints' in loaded.bugs[0]).toBe(false)
    expect(loaded.bugs).toEqual([bug])
  })

  it.each([
    ['a string', 'not-a-list'],
    ['a list with a non-string', ['a'.repeat(64), 7]],
    ['a list with an empty string', ['']],
  ])(
    'drops only %s from a stored record and keeps the report',
    (_label, originFingerprints) => {
      const bug = makeBug({ id: 'malformed-origin' })
      const raw = JSON.stringify({
        schemaVersion: 1,
        bugs: [{ ...bug, originFingerprints }],
      })
      const storage = memoryStorage({ [BUGS_STORAGE_KEY]: raw })

      const loaded = loadBugState(storage)

      expect(loaded.issue).toBeNull()
      expect(loaded.bugs).toHaveLength(1)
      expect(loaded.bugs[0]?.id).toBe('malformed-origin')
      expect('originFingerprints' in loaded.bugs[0]).toBe(false)
      expect(storage.getItem(BUGS_STORAGE_KEY)).toBe(raw)
    },
  )
})

describe('origin fingerprints survive export and import', () => {
  it('carries the links through export, import and the real loader', () => {
    const bug = makeBug({ id: 'machine-move', originFingerprints: TWO })

    const result = expectParseOk(parseBugImport(serializeBugExport([bug], EXPORTED_AT)))
    expect(result.bugs[0]?.originFingerprints).toEqual(TWO)

    const storage = memoryStorage()
    const applied = applyBugImport({
      currentBugs: [],
      importedBugs: result.bugs,
      invalidCount: 0,
      mode: 'merge',
      storage,
    })
    expect(applied.ok).toBe(true)

    const loaded = loadBugState(storage)
    expect(loaded.bugs[0]?.originFingerprints).toEqual(TWO)
  })

  it('omits the field from an export of a report that has none', () => {
    const payload = buildBugExport([makeBug({ id: 'plain-origin' })], EXPORTED_AT)

    expect(payload.bugs[0]).not.toHaveProperty('originFingerprints')
  })

  it('imports an older payload that has no origin fingerprints', () => {
    const record = recordFor(makeBug({ id: 'older-build' }))
    const text = JSON.stringify({
      app: 'bugpilot',
      schemaVersion: 1,
      exportedAt: EXPORTED_AT.toISOString(),
      bugs: [record],
    })

    const result = expectParseOk(parseBugImport(text))

    expect('originFingerprints' in result.bugs[0]).toBe(false)
    expect(result.bugs[0]?.id).toBe('older-build')
  })

  it('drops a malformed origin fingerprint list and keeps the report', () => {
    const record = {
      ...recordFor(makeBug({ id: 'hostile-origin' })),
      originFingerprints: ['e'.repeat(64), 3],
    }
    const text = JSON.stringify({
      app: 'bugpilot',
      schemaVersion: 1,
      exportedAt: EXPORTED_AT.toISOString(),
      bugs: [record],
    })

    const result = expectParseOk(parseBugImport(text))

    expect(result.invalidCount).toBe(0)
    expect('originFingerprints' in result.bugs[0]).toBe(false)
  })
})
