import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeBug } from '../../test/factories'
import {
  BUG_RECOVERY_STORAGE_KEY,
  BUGS_STORAGE_KEY,
  loadBugState,
  saveBugs,
} from '../bugs/storage'
import { PREIMPORT_STORAGE_KEY } from '../bugs/exportImport'
import { FOOTER_JOKE_STORAGE_PREFIX } from '../footer/footerJoke'
import { THEME_STORAGE_KEY, saveTheme } from '../theme/theme'
import { IGNORES_STORAGE_KEY } from '../analyzer/ignores/store'
import {
  APP_STORAGE_ENTRIES,
  ERASE_MARKER_STORAGE_KEY,
  PROBE_STORAGE_KEY,
  SESSION_ONLY_STORAGE_KEY,
  clearAllBugPilotData,
  describeRetention,
  entriesClearedByErase,
  eraseAllBugPilotData,
  getEphemeralStorage,
  hasPersistedEraseMarker,
  inventoryStores,
  isSessionOnly,
  probeStores,
  registerStore,
  resolvePersistentStorage,
  setSessionOnly,
  type StorageEntry,
} from './storageCore'

const RECOVERY_VALUE = '{ definitely not valid JSON'
const PREIMPORT_VALUE = '{"schemaVersion":1,"bugs":[]}'
const FOREIGN_APP_KEY = 'unrelated-app.v1'
const FOREIGN_BUGPILOT_KEY = 'bugpilot.notinregistry'
const PLANTED_JOKE_KEY = `${FOOTER_JOKE_STORAGE_PREFIX}about`

interface StoreSpy {
  localWrites: string[]
  localRemoves: string[]
  localClears: string[]
  sessionWrites: string[]
}

// jsdom hands out `window.localStorage` as a Proxy: a spy defined on the instance is never reached
// by the property lookup, so it records nothing while the write still lands
// (../handoff-audit/evidence/loop2l9/worker/probe-storage-identity.cjs). The prototype spy does intercept, and
// `window.localStorage === window.localStorage` holds, so `this` separates the two media.
function spyStoragePrototype(): StoreSpy {
  const spy: StoreSpy = { localWrites: [], localRemoves: [], localClears: [], sessionWrites: [] }
  const originals = {
    setItem: Storage.prototype.setItem,
    removeItem: Storage.prototype.removeItem,
    clear: Storage.prototype.clear,
  }
  const medium = (self: Storage): 'local' | 'session' | 'other' => {
    if (self === window.localStorage) return 'local'
    if (self === window.sessionStorage) return 'session'
    return 'other'
  }

  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(
    function recording(this: Storage, key: string, value: string) {
      if (medium(this) === 'local') spy.localWrites.push(key)
      if (medium(this) === 'session') spy.sessionWrites.push(key)
      originals.setItem.call(this, key, value)
    },
  )
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(
    function recording(this: Storage, key: string) {
      if (medium(this) === 'local') spy.localRemoves.push(key)
      originals.removeItem.call(this, key)
    },
  )
  vi.spyOn(Storage.prototype, 'clear').mockImplementation(
    function recording(this: Storage) {
      if (medium(this) === 'local') spy.localClears.push('clear')
      originals.clear.call(this)
    },
  )

  return spy
}

beforeEach(() => {
  clearAllBugPilotData()
  // The erase marker is a preference on purpose, so the sweep will not take it. These files assert
  // first-run seeding, which the marker suppresses, so each test starts as a visitor who has never
  // erased. Without this, test order would decide whether samples appear.
  getEphemeralStorage().removeItem(ERASE_MARKER_STORAGE_KEY)
  window.localStorage.removeItem(ERASE_MARKER_STORAGE_KEY)
  window.sessionStorage.removeItem(ERASE_MARKER_STORAGE_KEY)
  setSessionOnly(false)
})

afterEach(() => {
  setSessionOnly(false)
  clearAllBugPilotData()
  getEphemeralStorage().removeItem(ERASE_MARKER_STORAGE_KEY)
  window.localStorage.removeItem(ERASE_MARKER_STORAGE_KEY)
  getEphemeralStorage().removeItem(FOREIGN_APP_KEY)
  getEphemeralStorage().removeItem(FOREIGN_BUGPILOT_KEY)
  window.sessionStorage.removeItem(PLANTED_JOKE_KEY)
})

describe('the storage registry', () => {
  it('lists the nine entries in the documented order, medium, kind and prefix', () => {
    expect(APP_STORAGE_ENTRIES.map((entry) => entry.key)).toEqual([
      BUGS_STORAGE_KEY,
      BUG_RECOVERY_STORAGE_KEY,
      PREIMPORT_STORAGE_KEY,
      IGNORES_STORAGE_KEY,
      THEME_STORAGE_KEY,
      FOOTER_JOKE_STORAGE_PREFIX,
      SESSION_ONLY_STORAGE_KEY,
      ERASE_MARKER_STORAGE_KEY,
      PROBE_STORAGE_KEY,
    ])
    expect(APP_STORAGE_ENTRIES.map((entry) => `${entry.medium}:${entry.kind}:${entry.prefix}`))
      .toEqual([
        'local:report-data:false',
        'local:report-data:false',
        'local:report-data:false',
        'local:report-data:false',
        'local:preference:false',
        'session:app-noise:true',
        'session:mode:false',
        'local:preference:false',
        'local:app-noise:false',
      ])
  })

  // Re-pinned 2026-12-06 for the two entries this slice adds. The count moved seven to nine; every
  // original row keeps its position, medium, kind and prefix, and the two additions are the last two
  // rows. Nothing here was loosened: `toEqual` over a complete list is still the assertion.
  it('names the two entries that survive an erase, and why each one has to', () => {
    const kept = APP_STORAGE_ENTRIES.filter(
      (entry) => !entriesClearedByErase().some((cleared) => cleared.key === entry.key),
    ).map((entry) => entry.key)
    // Theme and session-only mode are preferences the contract says an erase must not touch, the
    // erase marker must outlive the sweep it belongs to or the sample-reseed bug returns, and the
    // probe key is registered only so it is never mistaken for an unaccounted-for writer.
    expect(kept).toEqual([
      THEME_STORAGE_KEY,
      SESSION_ONLY_STORAGE_KEY,
      ERASE_MARKER_STORAGE_KEY,
    ])
  })

  it('hands the persistent resolver the ephemeral store while session-only is on', () => {
    setSessionOnly(true)
    expect(resolvePersistentStorage()).toBe(getEphemeralStorage())
    setSessionOnly(false)
    expect(resolvePersistentStorage()).not.toBe(getEphemeralStorage())
  })
})

describe('session-only routing', () => {
  it('keeps every report and theme write out of localStorage while session-only is on (media separated by spying Storage.prototype and filtering on this)', () => {
    const spy = spyStoragePrototype()
    const bug = makeBug({ id: 'session-only-bug' })

    setSessionOnly(true)
    expect(saveBugs([bug]).ok).toBe(true)
    expect(loadBugState().bugs).toEqual([bug])
    expect(saveTheme('dark')).toBe(true)

    expect(spy.localWrites).toEqual([])
    expect(spy.localRemoves).toEqual([])
    expect(spy.localClears).toEqual([])
    expect(spy.sessionWrites).toEqual([SESSION_ONLY_STORAGE_KEY])
    expect(getEphemeralStorage().getItem(BUGS_STORAGE_KEY)).not.toBeNull()
    expect(getEphemeralStorage().getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('sends the same flow to localStorage when session-only is off, which is the control arm above', () => {
    const spy = spyStoragePrototype()
    const bug = makeBug({ id: 'persisted-bug' })

    setSessionOnly(false)
    expect(saveBugs([bug]).ok).toBe(true)
    expect(loadBugState().bugs).toEqual([bug])
    expect(saveTheme('dark')).toBe(true)

    expect(spy.localWrites).toEqual([BUGS_STORAGE_KEY, THEME_STORAGE_KEY])
    expect(spy.sessionWrites).toEqual([])
  })
})

describe('clearAllBugPilotData', () => {
  it('leaves the recovery and preimport copies standing after deleting every report, then clears them', () => {
    const store = getEphemeralStorage()
    setSessionOnly(true)
    expect(saveBugs([makeBug({ id: 'copy-leak' })]).ok).toBe(true)
    store.setItem(BUG_RECOVERY_STORAGE_KEY, RECOVERY_VALUE)
    store.setItem(PREIMPORT_STORAGE_KEY, PREIMPORT_VALUE)

    expect(saveBugs([]).ok).toBe(true)
    expect(store.getItem(BUG_RECOVERY_STORAGE_KEY)).toBe(RECOVERY_VALUE)
    expect(store.getItem(PREIMPORT_STORAGE_KEY)).toBe(PREIMPORT_VALUE)

    const result = clearAllBugPilotData()

    expect(store.getItem(BUG_RECOVERY_STORAGE_KEY)).toBeNull()
    expect(store.getItem(PREIMPORT_STORAGE_KEY)).toBeNull()
    expect(result.removed).toContain(BUG_RECOVERY_STORAGE_KEY)
    expect(result.removed).toContain(PREIMPORT_STORAGE_KEY)
  })

  it('re-seeds the five samples when a clear is not followed by a write, and the shipped composition prevents that', () => {
    const store = getEphemeralStorage()
    setSessionOnly(true)
    expect(saveBugs([makeBug({ id: 'about-to-vanish' })]).ok).toBe(true)

    clearAllBugPilotData()
    const reseeded = loadBugState()
    expect(reseeded.seeded).toBe(true)
    expect(reseeded.bugs).toHaveLength(5)

    clearAllBugPilotData()
    expect(saveBugs([]).ok).toBe(true)
    const second = loadBugState()
    expect(second.seeded).toBe(false)
    expect(second.bugs).toEqual([])
    expect(store.getItem(BUGS_STORAGE_KEY)).not.toBeNull()
  })

  it('spares foreign keys, the preference and the mode flag, and removes planted footer jokes', () => {
    const store = getEphemeralStorage()
    setSessionOnly(true)
    const baseline = clearAllBugPilotData().foreignKeys
    store.setItem(FOREIGN_APP_KEY, 'someone else')
    store.setItem(FOREIGN_BUGPILOT_KEY, 'almost ours')
    window.sessionStorage.setItem(PLANTED_JOKE_KEY, '2')
    expect(saveTheme('dark')).toBe(true)

    const result = clearAllBugPilotData()

    expect(store.getItem(FOREIGN_APP_KEY)).toBe('someone else')
    expect(store.getItem(FOREIGN_BUGPILOT_KEY)).toBe('almost ours')
    // §4.1 defines `foreignKeys` as the `bugpilot.`-prefixed keys no registry entry owns, so the
    // other application's key survives without being counted. §4.5's "counts them" is the looser
    // wording; the spec clause wins and the difference is asserted here rather than left implied.
    expect(result.foreignKeys).toBe(baseline + 1)
    expect(result.removed).toContain(PLANTED_JOKE_KEY)
    expect(window.sessionStorage.getItem(PLANTED_JOKE_KEY)).toBeNull()
    expect(store.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(result.removed).not.toContain(THEME_STORAGE_KEY)
    expect(result.absent).not.toContain(THEME_STORAGE_KEY)
    expect(isSessionOnly()).toBe(true)
    expect(window.sessionStorage.getItem(SESSION_ONLY_STORAGE_KEY)).toBe('1')
  })
})

describe('erase through the single authority (R-14 to R-17, AC-17 to AC-21)', () => {
  it('removes every owned entry and proves each store empty by reading it back', () => {
    setSessionOnly(true)
    expect(saveBugs([makeBug({ id: 'must-not-survive' })]).ok).toBe(true)
    window.localStorage.setItem(BUG_RECOVERY_STORAGE_KEY, RECOVERY_VALUE)
    window.localStorage.setItem(PREIMPORT_STORAGE_KEY, PREIMPORT_VALUE)
    window.localStorage.setItem(IGNORES_STORAGE_KEY, '[]')
    window.sessionStorage.setItem(PLANTED_JOKE_KEY, '2')

    const report = eraseAllBugPilotData()

    expect(report.verified).toBe(true)
    expect(report.complete).toBe(true)
    expect(report.failures).toEqual([])
    expect(report.unverifiable).toEqual([])
    expect(report.marker).toBe('written')
    for (const entry of entriesClearedByErase()) {
      const row = report.stores.find((store) => store.key === entry.key)
      expect(row, `no verification row for ${entry.key}`).toBeDefined()
      expect(['cleared', 'absent-before-erase'], `${entry.key}: ${row?.message}`).toContain(
        row?.verdict,
      )
      expect(row?.observed).toEqual([])
    }
    // The report is keyed off the registry, so an entry that gained a writer can never be missing
    // from the verification the UI shows.
    expect(report.stores.map((store) => store.key)).toEqual(
      entriesClearedByErase().map((entry) => entry.key),
    )
    expect(getEphemeralStorage().getItem(BUGS_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(BUG_RECOVERY_STORAGE_KEY)).toBeNull()
    expect(window.sessionStorage.getItem(PLANTED_JOKE_KEY)).toBeNull()
  })

  it('is the difference between an erase and a clear: the samples come back after one and not the other', () => {
    // Two arms, one test, same setup. The first arm is the defect this slice fixes, kept on purpose
    // so nobody "fixes" it by making the bare primitive stop seeding and silently changes every
    // other caller. The second arm is the product path.
    setSessionOnly(true)
    expect(saveBugs([makeBug({ id: 'arm-one' })]).ok).toBe(true)
    clearAllBugPilotData()
    const afterClear = loadBugState()
    expect(afterClear.seeded).toBe(true)
    expect(afterClear.bugs).toHaveLength(5)

    getEphemeralStorage().removeItem(ERASE_MARKER_STORAGE_KEY)
    expect(saveBugs([makeBug({ id: 'arm-two' })]).ok).toBe(true)
    const report = eraseAllBugPilotData()
    expect(report.complete).toBe(true)

    const afterErase = loadBugState()
    expect(afterErase.seeded).toBe(false)
    expect(afterErase.bugs).toEqual([])
    expect(afterErase.issue).toBeNull()
    expect(getEphemeralStorage().getItem(ERASE_MARKER_STORAGE_KEY)).not.toBeNull()
  })

  it('reports a store that ignored the removal as a failure instead of a success', () => {
    const originals = { remove: Storage.prototype.removeItem }
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      // A store that accepts the call and does nothing is the case a "removed" list cannot see.
      if (key === BUG_RECOVERY_STORAGE_KEY) return
      originals.remove.call(this, key)
    })
    setSessionOnly(true)
    window.localStorage.setItem(BUG_RECOVERY_STORAGE_KEY, RECOVERY_VALUE)
    expect(window.localStorage.getItem(BUG_RECOVERY_STORAGE_KEY)).toBe(RECOVERY_VALUE)

    const report = eraseAllBugPilotData()

    const row = report.stores.find((store) => store.key === BUG_RECOVERY_STORAGE_KEY)
    expect(row?.verdict).toBe('failed')
    expect(row?.observed).toEqual([BUG_RECOVERY_STORAGE_KEY])
    expect(report.failures).toEqual([BUG_RECOVERY_STORAGE_KEY])
    expect(report.verified).toBe(false)
    expect(report.complete).toBe(false)
    // It must not be reported as removed either, or the list and the verdict disagree.
    expect(report.removed).not.toContain(BUG_RECOVERY_STORAGE_KEY)
  })

  it('says unverifiable rather than empty when no browser store can be read', () => {
    setSessionOnly(true)
    expect(saveBugs([makeBug({ id: 'unreadable-arm' })]).ok).toBe(true)
    vi.stubGlobal('window', undefined)
    try {
      const report = eraseAllBugPilotData()
      expect(report.verified).toBe(false)
      expect(report.complete).toBe(false)
      expect(report.failures).toEqual([])
      expect(report.unverifiable).toContain(BUGS_STORAGE_KEY)
      const row = report.stores.find((store) => store.key === BUGS_STORAGE_KEY)
      expect(row?.verdict).toBe('unverifiable')
      expect(row?.message).toContain('could not be confirmed')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  // Slice 1 defect B. `complete` used to ask only that the marker not be `refused`, so an erase that
  // recorded itself in one local store and lost the write in the other was still handed to the UI as a
  // complete erasure. Two arms and one variable — whether the durable store takes the write — so the
  // red below cannot be the work of a rule that was never able to go green.
  it('calls a half-recorded erase incomplete even when every store read back empty', () => {
    setSessionOnly(true)

    expect(saveBugs([makeBug({ id: 'marker-control' })]).ok).toBe(true)
    const control = eraseAllBugPilotData()
    expect(control.verified).toBe(true)
    expect(control.marker).toBe('written')
    expect(control.complete).toBe(true)

    // Back to a visitor who has never erased, so the second arm differs by the write alone.
    getEphemeralStorage().removeItem(ERASE_MARKER_STORAGE_KEY)
    window.localStorage.removeItem(ERASE_MARKER_STORAGE_KEY)
    expect(saveBugs([makeBug({ id: 'marker-arm' })]).ok).toBe(true)

    const original = Storage.prototype.setItem
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      // The in-memory port is a Map and never throws here, so 1 of 2 reachable stores is confirmed.
      if (key === ERASE_MARKER_STORAGE_KEY && this === window.localStorage) {
        throw new Error('QuotaExceededError')
      }
      original.call(this, key, value)
    })
    try {
      const report = eraseAllBugPilotData()
      expect(report.marker).toBe('partial')
      expect(report.verified).toBe(true)
      expect(report.failures).toEqual([])
      // Defect B in one line: the stores proved empty, and that is no longer sufficient.
      expect(report.complete).toBe(false)
      expect(window.localStorage.getItem(ERASE_MARKER_STORAGE_KEY)).toBeNull()
      expect(getEphemeralStorage().getItem(ERASE_MARKER_STORAGE_KEY)).not.toBeNull()
    } finally {
      spy.mockRestore()
    }

    // With the durable store answering again the same flow is complete, which is the difference between
    // this guard and a blanket refusal ever to claim success.
    const again = eraseAllBugPilotData()
    expect(again.marker).toBe('written')
    expect(again.complete).toBe(true)
  })

  // Slice 1 defect C: the lookup `loadBugState` depends on has to be able to see a marker that outlived
  // the tab which wrote it, without ever mistaking this tab's memory for durable storage.
  it('reads a persisted marker out of the durable store and never out of this tab memory', () => {
    expect(hasPersistedEraseMarker()).toBe(false)
    getEphemeralStorage().setItem(ERASE_MARKER_STORAGE_KEY, '2026-12-06T00:00:00.000Z')
    expect(hasPersistedEraseMarker()).toBe(false)
    getEphemeralStorage().removeItem(ERASE_MARKER_STORAGE_KEY)
    window.localStorage.setItem(ERASE_MARKER_STORAGE_KEY, '2026-12-06T00:00:00.000Z')
    expect(hasPersistedEraseMarker()).toBe(true)
    window.localStorage.removeItem(ERASE_MARKER_STORAGE_KEY)
    expect(hasPersistedEraseMarker()).toBe(false)

    // No browser means no durable store, and the answer stays false rather than falling back to the
    // in-memory port, which would report an erase the browser never recorded.
    vi.stubGlobal('window', undefined)
    try {
      getEphemeralStorage().setItem(ERASE_MARKER_STORAGE_KEY, '2026-12-06T00:00:00.000Z')
      expect(hasPersistedEraseMarker()).toBe(false)
    } finally {
      vi.unstubAllGlobals()
      getEphemeralStorage().removeItem(ERASE_MARKER_STORAGE_KEY)
    }
  })

  it('leaves another application key, an unregistered bugpilot key, and the preferences alone', () => {
    setSessionOnly(true)
    const store = getEphemeralStorage()
    store.setItem(FOREIGN_APP_KEY, 'someone else')
    store.setItem(FOREIGN_BUGPILOT_KEY, 'almost ours')
    expect(saveTheme('dark')).toBe(true)
    expect(saveBugs([makeBug({ id: 'collateral' })]).ok).toBe(true)

    const report = eraseAllBugPilotData()

    expect(store.getItem(FOREIGN_APP_KEY)).toBe('someone else')
    expect(store.getItem(FOREIGN_BUGPILOT_KEY)).toBe('almost ours')
    expect(store.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(report.foreignKeys).toBe(1)
    expect(report.removed).not.toContain(FOREIGN_BUGPILOT_KEY)
    expect(report.removed).not.toContain(THEME_STORAGE_KEY)
    // And the erase is what the marker records, so the next load stays empty rather than re-seeding.
    expect(store.getItem(ERASE_MARKER_STORAGE_KEY)).not.toBeNull()
    expect(loadBugState().bugs).toEqual([])
  })

  it('reaches a non-Web-Storage store filed under the staging kind, which is the GAP-08 hole', () => {
    const held = new Map([
      ['staged/report.zip', 'not text'],
      ['staged/not-in-the-registry.txt', 'also not text'],
    ])
    const unregister = registerStore({
      id: 'probe-file-store',
      medium: 'file',
      list: () => [...held.keys()],
      remove: (name) => {
        held.delete(name)
      },
    })
    const staging: StorageEntry = {
      key: 'staged/report.zip',
      medium: 'file',
      kind: 'staging',
      prefix: false,
    }
    try {
      // Inventory sees it, which is what a registry that could not express a file store could not do.
      const rows = inventoryStores([...APP_STORAGE_ENTRIES, staging])
      const row = rows.find((entry) => entry.key === staging.key)
      expect(row?.reachable).toBe(true)
      expect(row?.names).toEqual(['probe-file-store:staged/report.zip'])

      const report = eraseAllBugPilotData([...APP_STORAGE_ENTRIES, staging])

      expect(held.has('staged/report.zip')).toBe(false)
      // Driven by the registry, not by what the backend volunteers: an unlisted member survives
      // because nothing claimed it, which is the correct division of authority.
      expect(held.has('staged/not-in-the-registry.txt')).toBe(true)
      expect(report.removed).toContain('probe-file-store:staged/report.zip')
      const after = report.stores.find((store) => store.key === staging.key)
      expect(after?.verdict).toBe('cleared')
      expect(report.verified).toBe(true)
      expect(report.complete).toBe(true)
    } finally {
      unregister()
    }
    // Back to the shipped state, the registry cannot name the file store and the inventory says so.
    const orphan: StorageEntry = {
      key: 'staged/report.zip',
      medium: 'file',
      kind: 'staging',
      prefix: false,
    }
    expect(inventoryStores([orphan])[0].reachable).toBe(false)
  })

  it('reports a backend that cannot enumerate as unverifiable, never as an empty store', () => {
    const held = new Map([['staged/report.zip', 'not text']])
    const unregister = registerStore({
      id: 'blind-file-store',
      medium: 'file',
      list: () => {
        throw new Error('backend handle revoked')
      },
      remove: (name) => {
        held.delete(name)
      },
    })
    const staging: StorageEntry = {
      key: 'staged/report.zip',
      medium: 'file',
      kind: 'staging',
      prefix: false,
    }
    const entries = [...APP_STORAGE_ENTRIES, staging]
    try {
      // The inventory is where the lie used to start: an exception was reported as a reachable store
      // holding nothing, which is exactly the evidence the erase verdict then reads back.
      const row = inventoryStores(entries).find((entry) => entry.key === staging.key)
      expect(row?.reachable).toBe(false)
      expect(row?.names).toEqual([])
      expect(row?.note).toContain('blind-file-store could not enumerate its members')

      const sweep = clearAllBugPilotData(entries)
      expect(sweep.unproven).toEqual([staging.key])
      expect(sweep.absent).not.toContain(staging.key)

      const report = eraseAllBugPilotData(entries)
      const after = report.stores.find((store) => store.key === staging.key)
      expect(after?.verdict).toBe('unverifiable')
      expect(after?.message).toContain('could not enumerate its members')
      expect(report.unverifiable).toEqual([staging.key])
      expect(report.absent).not.toContain(staging.key)
      expect(report.removed).not.toContain('blind-file-store:staged/report.zip')
      expect(report.verified).toBe(false)
      // An erase that never got to look cannot be described as finished, whatever the stores say.
      expect(report.complete).toBe(false)
      // And the bytes are still there, which is the fact the report now refuses to paper over.
      expect(held.has('staged/report.zip')).toBe(true)
    } finally {
      unregister()
    }
  })

  it('refuses to certify an erase whose post-erasure read could not be made', () => {
    const held = new Map([['staged/report.zip', 'not text']])
    let blind = false
    const unregister = registerStore({
      id: 'flaky-file-store',
      medium: 'file',
      list: () => {
        if (blind) throw new Error('backend disappeared mid-erase')
        return [...held.keys()]
      },
      remove: (name) => {
        blind = true
        held.delete(name)
      },
    })
    const staging: StorageEntry = {
      key: 'staged/report.zip',
      medium: 'file',
      kind: 'staging',
      prefix: false,
    }
    const entries = [...APP_STORAGE_ENTRIES, staging]
    try {
      const report = eraseAllBugPilotData(entries)
      // The removal itself succeeded, and that is precisely why the report may not claim it: without
      // the read-back there is no evidence, only an assumption that remove() meant what it said.
      expect(held.has('staged/report.zip')).toBe(false)
      const row = report.stores.find((store) => store.key === staging.key)
      expect(row?.verdict).toBe('unverifiable')
      expect(row?.observed).toEqual([])
      expect(report.unverifiable).toEqual([staging.key])
      expect(report.removed).not.toContain('flaky-file-store:staged/report.zip')
      expect(report.absent).not.toContain(staging.key)
      expect(report.verified).toBe(false)
      expect(report.complete).toBe(false)
      // The pre-erase inventory did see the name, so the report knows what it lost sight of.
      expect(report.inventory.find((entry) => entry.key === staging.key)?.reachable).toBe(false)
    } finally {
      unregister()
    }
  })

  it('will not call an entry empty beforehand when only the pre-erase read was blind', () => {
    const held = new Map<string, string>()
    // Blind for the inventory that opens the erase and for the sweep that follows it, then healthy for
    // the read-back. The after-state is provably empty, so the only honest thing left to withhold is
    // the claim about what the store held before anything was attempted.
    let calls = 0
    const unregister = registerStore({
      id: 'late-file-store',
      medium: 'file',
      list: () => {
        calls += 1
        if (calls <= 2) throw new Error('backend not mounted yet')
        return [...held.keys()]
      },
      remove: (name) => {
        held.delete(name)
      },
    })
    const staging: StorageEntry = {
      key: 'staged/report.zip',
      medium: 'file',
      kind: 'staging',
      prefix: false,
    }
    try {
      const report = eraseAllBugPilotData([...APP_STORAGE_ENTRIES, staging])
      const row = report.stores.find((store) => store.key === staging.key)
      expect(calls).toBeGreaterThan(2)
      expect(row?.verdict).toBe('unverifiable')
      expect(row?.message).toContain('what it held before the erase was never observed')
      expect(report.absent).not.toContain(staging.key)
      expect(report.unverifiable).toEqual([staging.key])
      expect(report.verified).toBe(false)
      expect(report.complete).toBe(false)
    } finally {
      unregister()
    }
  })

  it('treats a backend that answers with something other than a list as blind too', () => {
    const unregister = registerStore({
      id: 'wrong-shape-store',
      medium: 'object',
      // A port that returns undefined instead of an array is as uninformative as one that throws, and
      // reading it as `[]` would silently declare every object-medium entry empty.
      list: (() => undefined) as unknown as () => string[],
      remove: () => {},
    })
    const cache: StorageEntry = { key: 'bugpilot.cache.v1', medium: 'object', kind: 'staging', prefix: false }
    try {
      const report = eraseAllBugPilotData([...APP_STORAGE_ENTRIES, cache])
      expect(report.stores.find((store) => store.key === cache.key)?.verdict).toBe('unverifiable')
      expect(report.absent).not.toContain(cache.key)
      expect(report.verified).toBe(false)
      expect(probeStores().find((probe) => probe.id === 'wrong-shape-store')?.writable).toBe(false)
    } finally {
      unregister()
    }
  })

  it('describes Web Storage as evictable and never as durable (R-17)', () => {
    const rows = describeRetention()
    const local = rows.find((row) => row.scope === 'Web Storage (local)')
    const session = rows.find((row) => row.scope === 'Web Storage (session)')
    expect(local?.retention).toBe('until-browser-evicts')
    expect(local?.durable).toBe(false)
    expect(local?.statement).toContain('may discard it under storage pressure')
    expect(session?.retention).toBe('this-tab-only')
    expect(session?.durable).toBe(false)
    // No shipped store may claim durability, because nothing here calls persist().
    expect(rows.every((row) => row.durable === false)).toBe(true)
  })

  it('surfaces a refused write as unavailable instead of as an empty store (AC-21)', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      const rows = describeRetention()
      expect(rows.find((row) => row.scope === 'Web Storage (local)')?.retention).toBe('unavailable')
      expect(rows.find((row) => row.scope === 'Web Storage (local)')?.statement).toContain('Not writable')
      expect(probeStores().find((row) => row.id === 'web-storage:local')?.writable).toBe(false)
    } finally {
      spy.mockRestore()
    }
    expect(describeRetention().find((row) => row.scope === 'Web Storage (local)')?.retention).toBe(
      'until-browser-evicts',
    )
  })

  it('describes the local store as this-tab-only while session-only is on, and only then', () => {
    const localRow = () => describeRetention().find((row) => row.scope === 'Web Storage (local)')
    try {
      setSessionOnly(true)
      const row = localRow()
      // Under session-only the app never receives a Web Storage handle: resolvePersistentStorage()
      // hands out the in-memory store, so "survives a reload" would overstate the lifetime of bytes a
      // refresh has already destroyed.
      expect(row?.retention).toBe('this-tab-only')
      expect(row?.durable).toBe(false)
      expect(row?.statement).toContain('held in memory for this tab')
      expect(row?.statement).toContain('a reload discards it')
      expect(row?.statement).not.toContain('Survives a reload')
      // The honest nuance the short answer would lose: bytes written *before* the switch are still in
      // browser storage, and the erase is what takes them.
      expect(row?.statement).toContain('before session-only was turned on')
      expect(describeRetention().every((entry) => entry.durable === false)).toBe(true)
    } finally {
      setSessionOnly(false)
    }
    // The disclosure tracks the mode rather than being fixed prose: with the default still on, the
    // R-17 wording above is what the user gets.
    expect(localRow()?.retention).toBe('until-browser-evicts')
    expect(localRow()?.statement).toContain('Survives a reload')
  })

  it('proves each store answers a write rather than assuming it (AC-17 runtime half)', () => {
    const rows = probeStores()
    expect(rows.map((row) => row.id).sort()).toEqual(['web-storage:local', 'web-storage:session'])
    expect(rows.every((row) => row.writable)).toBe(true)
    // The sentinel is gone afterwards, and it is a registered key if a probe ever leaves one behind.
    expect(window.localStorage.getItem(PROBE_STORAGE_KEY)).toBeNull()
    expect(window.sessionStorage.getItem(PROBE_STORAGE_KEY)).toBeNull()
  })
})

// The shape of src/engineBoundary.test.ts, kept to the one direction this domain owes: privacy/
// must not import a sibling domain at runtime. `features/bugs` imports this module, so a runtime
// edge back would be a cycle that can initialise to undefined.
const privacyRoot = resolve(process.cwd(), 'src/features/privacy')
const OUT_OF_DOMAIN = ['../bugs', '../theme', '../footer', '../analyzer']

type SpecifierForm = 'import-type' | 'import-value' | 'export-from' | 'bare-import' | 'dynamic'
type Crossing = { spec: string; form: SpecifierForm; line: number }

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
}

function lineAt(code: string, index: number): number {
  return code.slice(0, index).split('\n').length
}

function specifiersIn(code: string): Crossing[] {
  const text = stripComments(code)
  const found: Crossing[] = []
  // The clause cannot span a semicolon, a quote or a second module keyword, but it does span the
  // braces of a named import and the newlines of a multi-line one. `import { type Bug } from`
  // stays a runtime import, matching src/engineBoundary.test.ts:317.
  const statements =
    /(^|\n)[ \t]*(import|export)((?:(?!['"`]|\bimport\b|\bexport\b)[^;])*?)\bfrom[ \t]*['"]([^'"]+)['"]/g
  for (const match of text.matchAll(statements)) {
    const at = (match.index ?? 0) + match[1].length
    const form: SpecifierForm =
      match[2] === 'export'
        ? 'export-from'
        : /^\s*type\b/.test(match[3])
          ? 'import-type'
          : 'import-value'
    found.push({ spec: match[4], form, line: lineAt(text, at) })
  }
  for (const match of text.matchAll(/(^|\n)[ \t]*import[ \t]+['"]([^'"]+)['"]/g)) {
    const at = (match.index ?? 0) + match[1].length
    found.push({ spec: match[2], form: 'bare-import', line: lineAt(text, at) })
  }
  for (const match of text.matchAll(/\bimport[ \t]*\([ \t]*['"]([^'"]+)['"]/g)) {
    const at = match.index ?? 0
    found.push({ spec: match[1], form: 'dynamic', line: lineAt(text, at) })
  }
  return found.sort((left, right) => left.line - right.line)
}

function isOutOfDomain(spec: string): boolean {
  return OUT_OF_DOMAIN.some((prefix) => spec.startsWith(prefix))
}

function describeCrossing(crossing: Crossing): string {
  return `${crossing.line}:${crossing.form}:${crossing.spec}`
}

function privacySourceFiles(): string[] {
  return readdirSync(privacyRoot)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .sort()
}

function crossingsIn(file: string): Crossing[] {
  return specifiersIn(readFileSync(join(privacyRoot, file), 'utf8')).filter((crossing) =>
    isOutOfDomain(crossing.spec),
  )
}

/**
 * AC-17's static half: "static registry census". A registry nobody is checked against is a list that
 * decays on the day someone adds a store, so this walks the source tree and asks, for every
 * `bugpilot.`-named key the code can write, whether the registry claims it. GAP-09 is the reason the
 * prefix is the boundary: erase spares anything unregistered on purpose, so an unregistered BugPilot
 * key is data the user cannot delete from inside the app.
 */
const SRC_ROOT = resolve(process.cwd(), 'src')

function sourceFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...sourceFiles(full))
      continue
    }
    if (!/\.tsx?$/.test(entry.name)) continue
    // A test file's fixtures name keys to prove the sweep reaches them; the harness clears both
    // storages between cases by design. Neither is a writer the shipped application has.
    if (/\.test\.tsx?$/.test(entry.name)) continue
    if (full.replace(/\\/g, '/').includes('/src/test/')) continue
    found.push(full)
  }
  return found.sort()
}

interface WriterRow {
  file: string
  keys: string[]
  direct: string[]
}

function storageWriters(): WriterRow[] {
  const rows: WriterRow[] = []
  for (const file of sourceFiles(SRC_ROOT)) {
    const code = stripComments(readFileSync(file, 'utf8'))
    const keys = new Set<string>()
    for (const match of code.matchAll(/(['"])(bugpilot\.[^'"]*)\1/g)) keys.add(match[2])
    // A template literal gives up only its static head, which is exactly what a prefix entry covers.
    for (const match of code.matchAll(/`(bugpilot\.[^`$]*)/g)) keys.add(match[1])
    const direct: string[] = []
    for (const match of code.matchAll(/\b(?:window\.)?(localStorage|sessionStorage)\.(setItem|getItem|removeItem|clear)\b/g)) {
      direct.push(`${match[1]}.${match[2]}@${lineAt(code, match.index ?? 0)}`)
    }
    if (keys.size > 0 || direct.length > 0) {
      rows.push({
        file: file.replace(/\\/g, '/').slice(SRC_ROOT.replace(/\\/g, '/').length + 1),
        keys: [...keys].sort(),
        direct: direct.sort(),
      })
    }
  }
  return rows
}

function registered(key: string): boolean {
  return APP_STORAGE_ENTRIES.some((entry) =>
    entry.prefix ? key.startsWith(entry.key) : key === entry.key,
  )
}

describe('every storage writer is visible to the registry (AC-17 static half)', () => {
  // Measured on this tree on 2026-12-06: seven shapes, and the census reports zero unregistered
  // keys because this list is complete. `bugpilot.` alone is the prefix constant in storageCore, not
  // a key, so it is named here rather than filtered out by a rule that would also hide a real one.
  const CENSUS: [string, string[]][] = [
    ['features/analyzer/ignores/store.ts', ['bugpilot.ignores.v1']],
    ['features/bugs/exportImport.ts', ['bugpilot.bugs.preimport.v1']],
    ['features/bugs/storage.ts', ['bugpilot.bugs.recovery.v1', 'bugpilot.bugs.v1']],
    ['features/footer/footerJoke.ts', ['bugpilot.footerJoke.']],
    [
      'features/privacy/storageCore.ts',
      [
        'bugpilot.',
        'bugpilot.bugs.preimport.v1',
        'bugpilot.bugs.recovery.v1',
        'bugpilot.bugs.v1',
        'bugpilot.erase.v1',
        'bugpilot.footerJoke.',
        'bugpilot.ignores.v1',
        'bugpilot.probe.v1',
        'bugpilot.sessionOnly.v1',
        'bugpilot.theme.v1',
      ],
    ],
    ['features/theme/theme.ts', ['bugpilot.theme.v1']],
  ]

  it('finds the writers it claims to find, which is what makes the rest of this file mean anything', () => {
    const rows = storageWriters()
    expect(rows.map((row) => [row.file, row.keys] as [string, string[]])).toEqual(CENSUS)
    // Positive control: the instrument is not quietly matching nothing.
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some((row) => row.keys.includes('bugpilot.bugs.v1'))).toBe(true)
    // And it can see a key that does not exist yet, so a future writer cannot slip past it.
    const probe = stripComments(
      [
        "const KEY = 'bugpilot.brandnew.v1'",
        'const composed = `bugpilot.prefixed.${id}`',
        'window.localStorage.setItem(KEY, value)',
        '// bugpilot.commented.out is not a writer',
      ].join('\n'),
    )
    const seen = new Set<string>()
    for (const match of probe.matchAll(/(['"])(bugpilot\.[^'"]*)\1/g)) seen.add(match[2])
    for (const match of probe.matchAll(/`(bugpilot\.[^`$]*)/g)) seen.add(match[1])
    expect([...seen].sort()).toEqual(['bugpilot.brandnew.v1', 'bugpilot.prefixed.'])
    expect(registered('bugpilot.brandnew.v1')).toBe(false)
    expect(registered('bugpilot.footerJoke.about')).toBe(true)
    expect(registered('bugpilot.theme.v1')).toBe(true)
    expect(registered('bugpilot.notinregistry')).toBe(false)
  })

  it('registers every key the source tree can write', () => {
    const unregistered = storageWriters()
      .flatMap((row) => row.keys.map((key) => ({ ...row, key })))
      // The prefix constant itself is not a store; everything else has to be claimed.
      .filter((entry) => entry.key !== 'bugpilot.')
      .filter((entry) => !registered(entry.key))
      .map((entry) => `${entry.file}:${entry.key}`)
    expect(unregistered).toEqual([])
  })

  it('registers no key that has no writer, so erase does not claim stores the app never made', () => {
    const written = new Set(storageWriters().flatMap((row) => row.keys))
    const orphans = APP_STORAGE_ENTRIES.map((entry) => entry.key).filter(
      (key) => !written.has(key) && !written.has(key.slice(0, -1)),
    )
    expect(orphans).toEqual([])
  })

  it('keeps direct Web Storage access to the pinned list, because a new bypass hides a writer', () => {
    // storageCore owns the ports and the session-only flag, so its three accesses are the mechanism
    // rather than a bypass of it. footerJoke.ts predates this slice: it writes the session medium
    // directly, its key is registered, so erase still reaches it. The point of pinning the list is
    // that the *next* one has to be argued for here before it can exist.
    //
    // Compared without the line coordinate on purpose: stripComments moves those numbers whenever an
    // unrelated comment is edited, and a guard that cries on prose churn gets ignored.
    const direct = storageWriters()
      .flatMap((row) => row.direct.map((site) => `${row.file}:${site.replace(/@\d+$/, '')}`))
      .sort()
    expect(direct).toEqual([
      'features/footer/footerJoke.ts:sessionStorage.getItem',
      'features/footer/footerJoke.ts:sessionStorage.setItem',
      'features/privacy/storageCore.ts:sessionStorage.getItem',
      'features/privacy/storageCore.ts:sessionStorage.removeItem',
      'features/privacy/storageCore.ts:sessionStorage.setItem',
    ])
  })

  it('never lets the shipped application reach a bulk clear', () => {
    // Issue #32 says plainly that a bulk clear is not allowed, and it is the one operation that would
    // delete another application's data on this origin. stripComments has already dropped the comment
    // in storageCore that says so, so any `.clear` the census reports is a call.
    const clears = storageWriters().flatMap((row) =>
      row.direct
        .filter((site) => site.includes('.clear'))
        .map((site) => `${row.file}:${site}`),
    )
    expect(clears).toEqual([])
  })
})

describe('module boundaries', () => {
  // The complete legal list, asserted with toEqual and never as "no violations": a matcher that
  // silently stopped matching would drop entries from this list instead of reporting a clean run
  // it never earned.
  const LEGAL_TYPE_ONLY_IMPORTS: string[] = []

  it('classifies every module specifier shape and ignores comments', () => {
    const snippet = [
      "import { saveBugs } from '../bugs/storage'",
      "import type { Bug } from '../bugs/types'",
      "import { type Bug } from '../bugs/types'",
      "import '../theme/theme'",
      "export { THEME_STORAGE_KEY } from '../theme/theme'",
      "const mod = await import('../analyzer/engine')",
      "// import { saveBugs } from '../bugs/storage'",
      "/* import type { Bug } from '../bugs/types' */",
      "const key = 'bugpilot.bugs.v1'",
    ].join('\n')
    expect(specifiersIn(snippet).map(describeCrossing)).toEqual([
      "1:import-value:../bugs/storage",
      "2:import-type:../bugs/types",
      "3:import-value:../bugs/types",
      "4:bare-import:../theme/theme",
      "5:export-from:../theme/theme",
      "6:dynamic:../analyzer/engine",
    ])
  })

  it('refuses every runtime crossing out of the privacy domain', () => {
    const files = privacySourceFiles()
    expect(files).toEqual(['storageCore.ts'])
    const crossings = files.flatMap((file) =>
      crossingsIn(file).map((crossing) => ({ file, crossing })),
    )
    const legal = crossings
      .filter((entry) => entry.crossing.form === 'import-type')
      .map((entry) => `${entry.file}:${entry.crossing.line}`)
      .sort()
    const violations = crossings
      .filter((entry) => entry.crossing.form !== 'import-type')
      .map((entry) => `${entry.file}:${describeCrossing(entry.crossing)}`)
      .sort()
    expect(legal).toEqual(LEGAL_TYPE_ONLY_IMPORTS)
    expect(violations).toEqual([])
  })
})
