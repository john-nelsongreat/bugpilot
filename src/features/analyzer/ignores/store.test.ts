import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  APP_STORAGE_ENTRIES,
  clearAllBugPilotData,
  getEphemeralStorage,
  resolvePersistentStorage,
  setSessionOnly,
} from '../../privacy/storageCore'
import { fingerprintOf } from '../identity/fingerprint'
import {
  IGNORES_STORAGE_KEY,
  effectiveIgnores,
  ignoreReasonFor,
  readIgnoreEvents,
  recordIgnore,
  recordUnignore,
  resolveIgnoreStorage,
  type IgnoreEvent,
} from './store'

const RULE_ID = 'bugpilot/generic/empty-catch'
const LANGUAGE = 'typescript'
const REASON = 'The swallow is deliberate at this boundary.'
const AT = '2026-03-05T10:11:12.000Z'

interface FakePort {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  keys(): string[]
  writes: string[]
  removes: string[]
  backing: Map<string, string>
}

/**
 * The store is pure over an injected port, so these tests need no DOM. `backing` is passed in so a
 * test can build a second port over the same bytes, which is what a reload is.
 */
function makePort(backing = new Map<string, string>()): FakePort {
  const port: FakePort = {
    backing,
    writes: [],
    removes: [],
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => {
      port.writes.push(key)
      backing.set(key, value)
    },
    removeItem: (key) => {
      port.removes.push(key)
      backing.delete(key)
    },
    keys: () => [...backing.keys()],
  }
  return port
}

const event = (overrides: Partial<Omit<IgnoreEvent, 'action'>> = {}) => ({
  id: fingerprintOf({ ruleId: RULE_ID, language: LANGUAGE, spanText: 'catch {}' }),
  ruleId: RULE_ID,
  language: LANGUAGE,
  projectId: null,
  reason: REASON,
  at: AT,
  ...overrides,
})

const clearedKeys = APP_STORAGE_ENTRIES.filter(
  (entry) => entry.kind === 'report-data' || entry.kind === 'app-noise',
)

beforeEach(() => {
  setSessionOnly(false)
  clearAllBugPilotData()
})

afterEach(() => {
  setSessionOnly(false)
  clearAllBugPilotData()
  window.localStorage.removeItem(IGNORES_STORAGE_KEY)
  window.sessionStorage.removeItem(IGNORES_STORAGE_KEY)
  getEphemeralStorage().removeItem(IGNORES_STORAGE_KEY)
})

describe('the ignore event log', () => {
  it('appends an ignore event and reads it back as effective state', () => {
    const port = makePort()

    const result = recordIgnore(port, event())

    expect(result.ok).toBe(true)
    expect(result.ok && result.events).toHaveLength(1)
    expect(readIgnoreEvents(port)).toHaveLength(1)
    const effective = effectiveIgnores(readIgnoreEvents(port))
    expect(effective.get(event().id)?.reason).toBe(REASON)
    expect(effective.get(event().id)?.ruleId).toBe(RULE_ID)
    expect(Array.isArray(JSON.parse(String(port.getItem(IGNORES_STORAGE_KEY))))).toBe(true)
  })

  it('declares bugpilot.ignores.v1 in the registry as local report-data and pins it to the exported constant', () => {
    expect(IGNORES_STORAGE_KEY).toBe('bugpilot.ignores.v1')
    const declared = APP_STORAGE_ENTRIES.filter((entry) => entry.key === IGNORES_STORAGE_KEY)
    expect(declared).toHaveLength(1)
    expect(declared.map((entry) => `${entry.medium}:${entry.kind}:${entry.prefix}`)).toEqual([
      'local:report-data:false',
    ])
  })

  it('keeps the last event per id as the effective state', () => {
    const port = makePort()
    recordIgnore(port, event({ reason: 'First reason.' }))
    recordIgnore(port, event({ reason: 'Second reason.' }))

    const effective = effectiveIgnores(readIgnoreEvents(port))

    expect(effective.size).toBe(1)
    expect(effective.get(event().id)?.reason).toBe('Second reason.')
  })

  it('appends a second ignore event for one id and removes nothing from the log', () => {
    const port = makePort()
    recordIgnore(port, event({ reason: 'First reason.' }))
    recordIgnore(port, event({ reason: 'Second reason.' }))

    const events = readIgnoreEvents(port)
    expect(events.map((entry) => entry.reason)).toEqual(['First reason.', 'Second reason.'])
    expect(events.map((entry) => entry.action)).toEqual(['ignore', 'ignore'])
    expect(port.removes).toEqual([])
  })

  it('appends an unignore event, restores normal status and keeps both events', () => {
    const port = makePort()
    recordIgnore(port, event())
    const result = recordUnignore(port, event({ reason: 'No longer waived.' }))

    expect(result.ok && result.events.map((entry) => entry.action)).toEqual(['ignore', 'unignore'])
    expect(effectiveIgnores(readIgnoreEvents(port)).size).toBe(0)
    expect(ignoreReasonFor(port, event().id)).toBeNull()
  })

  it('reads an absent value as an empty map without writing to the port', () => {
    const port = makePort()

    expect(readIgnoreEvents(port)).toEqual([])
    expect(effectiveIgnores(readIgnoreEvents(port)).size).toBe(0)
    expect(ignoreReasonFor(port, event().id)).toBeNull()
    expect(port.writes).toEqual([])
    expect(port.getItem(IGNORES_STORAGE_KEY)).toBeNull()
  })

  it('reads an unparseable value as an empty map and leaves the stored bytes untouched', () => {
    const port = makePort()
    const corrupt = '{ definitely not valid JSON'
    port.setItem(IGNORES_STORAGE_KEY, corrupt)
    port.writes.length = 0

    expect(readIgnoreEvents(port)).toEqual([])
    expect(port.getItem(IGNORES_STORAGE_KEY)).toBe(corrupt)
    expect(port.writes).toEqual([])
    expect(port.removes).toEqual([])
  })

  it('reads a JSON object that is not an event array as corrupt and preserves it', () => {
    const port = makePort()
    port.setItem(IGNORES_STORAGE_KEY, '{"events":[]}')
    port.writes.length = 0

    expect(readIgnoreEvents(port)).toEqual([])
    expect(port.getItem(IGNORES_STORAGE_KEY)).toBe('{"events":[]}')

    const halfWritten = makePort()
    halfWritten.setItem(IGNORES_STORAGE_KEY, '["not an event object"]')
    halfWritten.writes.length = 0

    expect(readIgnoreEvents(halfWritten)).toEqual([])
    expect(halfWritten.getItem(IGNORES_STORAGE_KEY)).toBe('["not an event object"]')
    expect(halfWritten.writes).toEqual([])
  })

  it('never writes on any read path', () => {
    const port = makePort()
    recordIgnore(port, event())
    recordUnignore(port, event())
    port.writes.length = 0
    port.removes.length = 0

    const events = readIgnoreEvents(port)
    effectiveIgnores(events)
    ignoreReasonFor(port, event().id)

    expect(port.writes).toEqual([])
    expect(port.removes).toEqual([])
    expect(readIgnoreEvents(port)).toHaveLength(2)
  })

  it('survives a reload: a fresh port over the same backing store still reports the ignore', () => {
    const backing = new Map<string, string>()
    const first = makePort(backing)
    recordIgnore(first, event())

    const reloaded = makePort(backing)
    expect(ignoreReasonFor(reloaded, event().id)).toBe(REASON)
    expect(effectiveIgnores(readIgnoreEvents(reloaded)).size).toBe(1)

    const newSession = makePort(new Map(backing))
    expect(readIgnoreEvents(newSession)).toHaveLength(1)
    expect(ignoreReasonFor(newSession, event().id)).toBe(REASON)
  })

  it('keeps ignores out of localStorage while session-only is on, through the real resolver', () => {
    setSessionOnly(true)
    const port = resolveIgnoreStorage()

    expect(port).not.toBeNull()
    expect(port).toBe(resolvePersistentStorage())
    expect(port).toBe(getEphemeralStorage())
    if (!port) return
    expect(recordIgnore(port, event()).ok).toBe(true)
    expect(window.localStorage.getItem(IGNORES_STORAGE_KEY)).toBeNull()
    expect(port.getItem(IGNORES_STORAGE_KEY)).not.toBeNull()
    expect(ignoreReasonFor(port, event().id)).toBe(REASON)

    setSessionOnly(false)
    expect(resolveIgnoreStorage()).not.toBe(getEphemeralStorage())
    expect(resolveIgnoreStorage()?.getItem(IGNORES_STORAGE_KEY)).toBeNull()
  })

  it('honours an event whose projectId differs from the report context under v1 single-project semantics', () => {
    const port = makePort()
    recordIgnore(port, event({ projectId: 'vendor' }))

    const events = readIgnoreEvents(port)
    expect(effectiveIgnores(events).get(event().id)?.projectId).toBe('vendor')
    expect(ignoreReasonFor(port, event().id)).toBe(REASON)
    expect(Object.keys(events[0]).sort()).toEqual([
      'action',
      'at',
      'id',
      'language',
      'projectId',
      'reason',
      'ruleId',
    ])
  })

  it('is cleared by clearAllBugPilotData and passes the enumeration guard derived from APP_STORAGE_ENTRIES', () => {
    const local = getEphemeralStorage()
    // Every cleared key is planted from the registry itself, so this row cannot pass by naming the
    // keys it remembers: a declared report-data entry nobody planted would show up as `absent`.
    for (const entry of clearedKeys) {
      if (entry.medium !== 'local' || entry.prefix) continue
      local.setItem(entry.key, '[]')
    }
    const plantedNoise = 'bugpilot.footerJoke.guard'
    window.sessionStorage.setItem(plantedNoise, '1')
    expect(clearedKeys.some((entry) => entry.key === IGNORES_STORAGE_KEY)).toBe(true)

    const result = clearAllBugPilotData()

    const expectedLocal = clearedKeys
      .filter((entry) => entry.medium === 'local' && !entry.prefix)
      .map((entry) => entry.key)
    expect(expectedLocal).toContain(IGNORES_STORAGE_KEY)
    for (const key of expectedLocal) {
      expect(result.removed).toContain(key)
      expect(local.getItem(key)).toBeNull()
    }
    expect(result.removed).toContain(plantedNoise)
    expect(result.absent).toEqual([])
  })

  it('reports a refused write and leaves the stored log unchanged when the port throws', () => {
    const port = makePort()
    recordIgnore(port, event({ reason: 'First reason.' }))
    const before = port.getItem(IGNORES_STORAGE_KEY)
    const write = port.setItem

    port.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    const result = recordIgnore(port, event({ reason: 'Second reason.' }))
    port.setItem = write

    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.message).toMatch(/storage may be full or blocked/i)
    expect(port.getItem(IGNORES_STORAGE_KEY)).toBe(before)
    expect(readIgnoreEvents(port).map((entry) => entry.reason)).toEqual(['First reason.'])
  })
})
