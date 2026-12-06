/** The two Web Storage media, which are the only places this app puts a plain string today. */
export type KeyValueMedium = 'local' | 'session'

/**
 * What holds the bytes. `file` and `object` exist so the registry can *name* a non-Web-Storage
 * store at all: before this, `medium` could only ever be `local` or `session`, so an archive staged
 * into OPFS or IndexedDB was not expressible in the inventory, and an erase that walks the inventory
 * would have missed it while still reporting success. No entry below uses them yet, and this module
 * deliberately does not choose a technology — it only keeps a real one from being invisible.
 */
export type StorageMedium = KeyValueMedium | 'file' | 'object'

/**
 * `staging` is the kind a preservation archive would be filed under, and R-15 lists it beside
 * report-data and app-noise as something erase must remove. A `probe` write is never a kind of its
 * own: it is registered as app-noise so the ordinary sweep takes it if a probe ever leaves a byte.
 */
export type StorageEntryKind = 'report-data' | 'preference' | 'app-noise' | 'mode' | 'staging'

export interface StorageEntry {
  readonly key: string
  readonly medium: StorageMedium
  readonly kind: StorageEntryKind
  readonly prefix: boolean
}

export const SESSION_ONLY_STORAGE_KEY = 'bugpilot.sessionOnly.v1'

/**
 * Records that the user asked for everything to be erased. It is a preference, not report data, so
 * the sweep leaves it behind — and that is the whole point: `loadBugState` treats an absent data key
 * as "brand-new visitor" and writes five sample bugs, which is indistinguishable from "just erased"
 * unless something survives the erase to say so. See `src/features/bugs/storage.ts`.
 */
export const ERASE_MARKER_STORAGE_KEY = 'bugpilot.erase.v1'

/** Throwaway key used by the write probe. Registered so it is never mistaken for an unregistered writer. */
export const PROBE_STORAGE_KEY = 'bugpilot.probe.v1'

const APP_KEY_PREFIX = 'bugpilot.'

// The key names are written literally here on purpose. Importing them from the domains that own
// them would make this module import `features/bugs`, which imports this module back: a cycle
// whose constants can still be uninitialised when this array is built. `storageCore.test.ts` pins
// every literal against the constant its writer actually uses, so the copy cannot drift silently.
export const APP_STORAGE_ENTRIES: readonly StorageEntry[] = [
  { key: 'bugpilot.bugs.v1', medium: 'local', kind: 'report-data', prefix: false },
  { key: 'bugpilot.bugs.recovery.v1', medium: 'local', kind: 'report-data', prefix: false },
  { key: 'bugpilot.bugs.preimport.v1', medium: 'local', kind: 'report-data', prefix: false },
  { key: 'bugpilot.ignores.v1', medium: 'local', kind: 'report-data', prefix: false },
  { key: 'bugpilot.theme.v1', medium: 'local', kind: 'preference', prefix: false },
  { key: 'bugpilot.footerJoke.', medium: 'session', kind: 'app-noise', prefix: true },
  { key: SESSION_ONLY_STORAGE_KEY, medium: 'session', kind: 'mode', prefix: false },
  { key: ERASE_MARKER_STORAGE_KEY, medium: 'local', kind: 'preference', prefix: false },
  { key: PROBE_STORAGE_KEY, medium: 'local', kind: 'app-noise', prefix: false },
]

export interface StoragePort {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  keys(): string[]
}

export interface ClearAllResult {
  readonly removed: readonly string[]
  readonly absent: readonly string[]
  /**
   * In-scope entries the sweep could not even look at. A registered backend whose `list()` throws is
   * blind, not empty, so its entry belongs here rather than in `absent`: claiming "held nothing" on the
   * strength of an exception is how a failed enumeration becomes a successful-looking erase.
   */
  readonly unproven: readonly string[]
  readonly foreignKeys: number
}

type KeyStore = Map<string, string>

const ephemeralLocalStore: KeyStore = new Map()
const ephemeralSessionStore: KeyStore = new Map()

function asMemoryPort(store: KeyStore): StoragePort {
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value)
    },
    removeItem: (key) => {
      store.delete(key)
    },
    keys: () => [...store.keys()],
  }
}

const ephemeralLocal = asMemoryPort(ephemeralLocalStore)
const ephemeralSession = asMemoryPort(ephemeralSessionStore)

// `Array.from({ length, … })` cannot yield a partial result: the first throw discards the whole
// list. The loop keeps the keys gathered before it, which is what a bulk clear needs.
function asRealPort(real: Storage): StoragePort {
  return {
    getItem: (key) => real.getItem(key),
    setItem: (key, value) => {
      real.setItem(key, value)
    },
    removeItem: (key) => {
      real.removeItem(key)
    },
    keys: () => {
      const gathered: string[] = []
      try {
        for (let index = 0; index < real.length; index += 1) {
          const key = real.key(index)
          if (key !== null) gathered.push(key)
        }
      } catch {
        // Keep the keys read before the store refused to enumerate.
      }
      return gathered
    },
  }
}

function realStore(medium: KeyValueMedium): StoragePort | null {
  try {
    if (typeof window === 'undefined') return null
    return asRealPort(medium === 'local' ? window.localStorage : window.sessionStorage)
  } catch {
    return null
  }
}

/**
 * Web Storage handles only. A `file` or `object` entry has no Web Storage counterpart by
 * definition, so the signature refuses the question rather than answering it with sessionStorage.
 */
function storesFor(medium: KeyValueMedium): StoragePort[] {
  const ephemeral = medium === 'local' ? ephemeralLocal : ephemeralSession
  const real = realStore(medium)
  return real === null ? [ephemeral] : [ephemeral, real]
}

export function getEphemeralStorage(): StoragePort {
  return ephemeralLocal
}

export function isSessionOnly(): boolean {
  try {
    if (typeof window === 'undefined') return false
    return window.sessionStorage.getItem(SESSION_ONLY_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function setSessionOnly(enabled: boolean): void {
  try {
    if (typeof window === 'undefined') return
    if (enabled) {
      window.sessionStorage.setItem(SESSION_ONLY_STORAGE_KEY, '1')
    } else {
      window.sessionStorage.removeItem(SESSION_ONLY_STORAGE_KEY)
    }
  } catch {
    // Without sessionStorage the app keeps writing where it always did.
  }
}

// The single place that decides which store the app writes to. Every default path in the feature
// domains resolves through here, so session-only cannot be bypassed by one store's helper.
export function resolvePersistentStorage(): StoragePort | null {
  if (isSessionOnly()) return ephemeralLocal
  return realStore('local')
}

function isOwnedKey(key: string): boolean {
  return APP_STORAGE_ENTRIES.some((entry) =>
    entry.prefix ? key.startsWith(entry.key) : key === entry.key,
  )
}

/** True for the kinds erase must remove. One predicate, so the sweep and the census cannot diverge. */
function inEraseScope(entry: StorageEntry): boolean {
  return entry.kind === 'report-data' || entry.kind === 'app-noise' || entry.kind === 'staging'
}

// A registry walk, never `localStorage.clear()`: other applications can share this origin, and a
// bulk clear would delete their data too.
export function clearAllBugPilotData(
  entries: readonly StorageEntry[] = APP_STORAGE_ENTRIES,
): ClearAllResult {
  const removed: string[] = []
  const absent: string[] = []
  const unproven: string[] = []
  const foreign = new Set<string>()
  const cleared = entries.filter(inEraseScope)

  for (const medium of ['local', 'session'] as const) {
    const stores = storesFor(medium)
    const seen = new Set<string>()
    for (const store of stores) {
      for (const key of store.keys()) {
        seen.add(key)
      }
    }
    for (const key of seen) {
      if (key.startsWith(APP_KEY_PREFIX) && !isOwnedKey(key)) foreign.add(key)
    }

    for (const entry of cleared) {
      if (entry.medium !== medium) continue
      if (entry.prefix) {
        const matching = [...seen].filter((key) => key.startsWith(entry.key)).sort()
        if (matching.length === 0) continue
        for (const key of matching) {
          for (const store of stores) store.removeItem(key)
          removed.push(key)
        }
        continue
      }
      const present = stores.some((store) => store.getItem(entry.key) !== null)
      if (present) {
        for (const store of stores) store.removeItem(entry.key)
        removed.push(entry.key)
      } else {
        absent.push(entry.key)
      }
    }
  }

  sweepRegisteredStores(cleared, removed, absent, unproven)

  return { removed, absent, unproven, foreignKeys: foreign.size }
}

/**
 * A store that is not Web Storage. `list` must name only BugPilot-owned members, and `remove` is
 * called once per name the registry claims. `durable` answers R-17: a backend whose bytes the
 * browser may evict, because `persist()` was refused, must not be described as durable. It is
 * optional because a store that cannot answer is treated as *not* durable, which is the honest
 * default rather than the flattering one.
 */
export interface RegisteredStore {
  readonly id: string
  readonly medium: 'file' | 'object'
  list(): string[]
  remove(name: string): void
  durable?(): boolean
}

const registeredStores: RegisteredStore[] = []

/**
 * Registers a non-Web-Storage backend with the single authority. Returns the unregister function so
 * a test can install a probe store and take it back out. Registration is the only way such a store
 * becomes visible to erase, which is what closes GAP-08: an adopted staging store that forgot to
 * register is detectable by the census rather than silently outside the sweep.
 */
export function registerStore(store: RegisteredStore): () => void {
  if (!registeredStores.some((existing) => existing.id === store.id)) registeredStores.push(store)
  return () => {
    const at = registeredStores.findIndex((existing) => existing.id === store.id)
    if (at !== -1) registeredStores.splice(at, 1)
  }
}

export function registeredStoreList(): readonly RegisteredStore[] {
  return [...registeredStores]
}

/** The registry entries a sweep takes, in one place so the sweep and the census cannot disagree. */
export function entriesClearedByErase(): readonly StorageEntry[] {
  return APP_STORAGE_ENTRIES.filter(inEraseScope)
}

/**
 * Removes what the registered backends hold for every cleared entry whose medium is not Web
 * Storage. The loop is driven by the registry, not by the store's own list, so a backend cannot
 * widen or narrow the erase scope by what it chooses to report; its list is only evidence of what is
 * left afterwards.
 *
 * A backend that cannot answer that list is a different case from a backend that answers it with
 * nothing. Removal needs names, so a throw leaves the entry untouched and unknowable: it goes to
 * `unproven`, and never to `absent`, because "I could not look" must not be reported as "it held
 * nothing" — that substitution is what would let a blind sweep certify a successful erase.
 */
function sweepRegisteredStores(
  cleared: readonly StorageEntry[],
  removed: string[],
  absent: string[],
  unproven: string[],
): void {
  for (const entry of cleared) {
    if (entry.medium !== 'file' && entry.medium !== 'object') continue
    const stores = registeredStores.filter((store) => store.medium === entry.medium)
    if (stores.length === 0) {
      absent.push(entry.key)
      continue
    }
    let took = false
    let blind = false
    for (const store of stores) {
      const names = matchingNames(store, entry)
      if (names === null) {
        blind = true
        continue
      }
      for (const name of names) {
        store.remove(name)
        removed.push(`${store.id}:${name}`)
        took = true
      }
    }
    if (blind) unproven.push(entry.key)
    else if (!took) absent.push(entry.key)
  }
}

/**
 * The names a backend admits to for this entry, or null when the backend could not be asked. Callers
 * must treat null as "unknown": an empty array means it was asked and it said nothing.
 */
function matchingNames(store: RegisteredStore, entry: StorageEntry): string[] | null {
  let names: string[]
  try {
    names = store.list()
  } catch {
    return null
  }
  if (!Array.isArray(names)) return null
  const hits = entry.prefix ? names.filter((name) => name.startsWith(entry.key)) : names.filter((name) => name === entry.key)
  return hits.sort()
}

/** One registry row, resolved against the stores that actually exist right now. */
export interface StoreInventoryRow {
  readonly key: string
  readonly medium: StorageMedium
  readonly kind: StorageEntryKind
  /** False when nothing reachable could be asked — the difference between "empty" and "unknown". */
  readonly reachable: boolean
  /** Owned names currently holding bytes, for a prefix entry as many rows as it matches. */
  readonly names: readonly string[]
  readonly note: string
}

function ownedNames(entry: StorageEntry): { reachable: boolean; names: string[]; note: string } {
  const medium = entry.medium
  if (medium === 'file' || medium === 'object') {
    const stores = registeredStores.filter((store) => store.medium === medium)
    if (stores.length === 0) {
      return { reachable: false, names: [], note: 'no backend is registered for this medium' }
    }
    const names: string[] = []
    const blind: string[] = []
    for (const store of stores) {
      const found = matchingNames(store, entry)
      if (found === null) {
        blind.push(store.id)
        continue
      }
      for (const name of found) names.push(store.id + ':' + name)
    }
    if (blind.length > 0) {
      // An exception is not an empty listing. Answering `reachable: true` with no names would hand the
      // read-back its own proof, so the unknown has to survive into the verdict instead.
      return {
        reachable: false,
        names: names.sort(),
        note: blind.join(', ') + ' could not enumerate its members',
      }
    }
    return {
      reachable: true,
      names: names.sort(),
      note: stores.length + ' registered backend(s) for ' + entry.medium,
    }
  }
  const stores = storesFor(medium)
  const reachable = realStore(medium) !== null
  const names: string[] = []
  for (const store of stores) {
    for (const key of store.keys()) {
      if (entry.prefix ? key.startsWith(entry.key) : key === entry.key) names.push(key)
    }
  }
  return {
    reachable,
    names: [...new Set(names)].sort(),
    note: reachable ? 'browser store reachable' : 'browser store unreachable from this context',
  }
}

/**
 * The inventory R-14 asks for: every registry entry, resolved against live stores. It reports what
 * is there and says so when it cannot look, which is the only way an erase can later be proved
 * rather than assumed.
 */
export function inventoryStores(entries: readonly StorageEntry[] = APP_STORAGE_ENTRIES): StoreInventoryRow[] {
  return entries.map((entry) => {
    const seen = ownedNames(entry)
    return {
      key: entry.key,
      medium: entry.medium,
      kind: entry.kind,
      reachable: seen.reachable,
      names: seen.names,
      note: seen.note,
    }
  })
}

export type StoreVerdict = 'cleared' | 'absent-before-erase' | 'failed' | 'unverifiable'

export interface EraseStoreResult {
  readonly key: string
  readonly medium: StorageMedium
  readonly kind: StorageEntryKind
  readonly verdict: StoreVerdict
  /** Names still holding bytes for this entry after the sweep. Empty unless the verdict is failed. */
  readonly observed: readonly string[]
  readonly message: string
}

export interface ProbeRow {
  readonly medium: string
  readonly id: string
  readonly writable: boolean
  /** A store that refuses a write is not silently reported as an empty one. */
  readonly message: string
}

function writable(store: StoragePort, sentinel: string): boolean {
  try {
    store.setItem(PROBE_STORAGE_KEY, sentinel)
    const back = store.getItem(PROBE_STORAGE_KEY)
    store.removeItem(PROBE_STORAGE_KEY)
    if (back !== sentinel) return false
    return store.getItem(PROBE_STORAGE_KEY) === null
  } catch {
    // Quota exceeded, private mode refusing access, a disabled store. All mean the same thing here.
    return false
  }
}

/**
 * AC-17 runtime half: prove each store answers a write before any claim about it is made. The
 * sentinel is a registered key, so a probe that ever leaves a byte behind is itself inside the sweep.
 */
export function probeStores(): ProbeRow[] {
  const rows: ProbeRow[] = []
  const sentinel = 'probe-' + Date.now().toString(36)
  for (const medium of ['local', 'session'] as const) {
    const real = realStore(medium)
    rows.push({
      medium,
      id: 'web-storage:' + medium,
      writable: real !== null && writable(real, sentinel),
      message: real === null ? 'unreachable from this context' : 'reachable',
    })
  }
  for (const store of registeredStores) {
    let answers = false
    let message = 'registered'
    try {
      answers = Array.isArray(store.list())
    } catch (error) {
      message = error instanceof Error ? error.message : 'list threw'
    }
    rows.push({ medium: store.medium, id: store.id, writable: answers, message })
  }
  return rows
}

export interface RetentionRow {
  readonly scope: string
  readonly medium: StorageMedium
  /** What may honestly be said about how long these bytes live. Never stronger than the evidence. */
  readonly retention:
    | 'this-tab-only'
    | 'until-browser-evicts'
    | 'durable-until-eviction'
    | 'eviction-eligible'
    | 'unavailable'
  readonly durable: boolean
  readonly statement: string
}

/**
 * R-17. Web Storage is not durable storage: a browser may evict it under pressure, and a store that
 * will not take a write is not storage at all. A registered backend may claim durability only by
 * answering durable() with true, which is the shape a refused persist() surfaces into.
 */
export function describeRetention(): RetentionRow[] {
  const probes = new Map(probeStores().map((row) => [row.id, row]))
  const sessionOnly = isSessionOnly()
  const rows: RetentionRow[] = []
  for (const medium of ['local', 'session'] as const) {
    const probe = probes.get('web-storage:' + medium)
    if (medium === 'local' && sessionOnly) {
      // The row has to describe where the app is actually keeping the bytes, and under session-only
      // that is the in-memory store: `resolvePersistentStorage()` never hands the feature domains a
      // Web Storage handle. Saying "survives a reload" here would overstate retention for data that a
      // refresh already destroyed, which is the same class of dishonesty as an unverified erase.
      rows.push({
        scope: 'Web Storage (local)',
        medium,
        retention: 'this-tab-only',
        durable: false,
        statement:
          'Session-only is on, so this data is held in memory for this tab and a reload discards it. ' +
          'Anything written to browser storage before session-only was turned on stays there until the erase removes it or the browser evicts it.',
      })
      continue
    }
    if (probe?.writable !== true) {
      rows.push({
        scope: 'Web Storage (' + medium + ')',
        medium,
        retention: 'unavailable',
        durable: false,
        statement: 'Not writable: ' + (probe?.message ?? 'unreachable') + '. Nothing saved here can be relied on.',
      })
      continue
    }
    rows.push(
      medium === 'session'
        ? {
            scope: 'Web Storage (session)',
            medium,
            retention: 'this-tab-only',
            durable: false,
            statement: 'Gone when this tab closes.',
          }
        : {
            scope: 'Web Storage (local)',
            medium,
            retention: 'until-browser-evicts',
            durable: false,
            statement: 'Survives a reload, but the browser may discard it under storage pressure.',
          },
    )
  }
  for (const store of registeredStores) {
    const durable = store.durable?.() === true
    rows.push({
      scope: store.id,
      medium: store.medium,
      retention: durable ? 'durable-until-eviction' : 'eviction-eligible',
      durable,
      statement: durable
        ? 'Marked durable by its backend; the browser can still evict it.'
        : 'The backend did not confirm durability, so these bytes may be evicted at any time.',
    })
  }
  return rows
}

/**
 * Whether a swept name belongs to a registry entry the read-back could not confirm. A name is
 * either the key itself, a member under a prefix entry, or a registered-store name carrying the
 * `<store id>:<key>` shape that sweepRegisteredStores writes.
 */
function claimedByUnproven(name: string, unproven: readonly string[]): boolean {
  return unproven.some((key) => name === key || name.startsWith(key) || name.endsWith(':' + key))
}

export interface EraseReport {
  /**
   * Names the sweep removed AND the read-back confirmed absent. A store that swallowed the call
   * appears in `failures` instead, never here.
   */
  readonly removed: readonly string[]
  readonly absent: readonly string[]
  readonly foreignKeys: number
  /** Per-store post-erasure verification, one row per registry entry in erase scope. */
  readonly stores: readonly EraseStoreResult[]
  /** Every in-scope store proven empty by a read that could actually be made. */
  readonly verified: boolean
  /**
   * verified plus a fully confirmed erase marker. The only state the UI may call "erased", and
   * `partial` is deliberately not a synonym for it: one reachable store refused or lost the write, so
   * the guard that stops the demo workspace coming back may not survive a reload. An erase whose
   * stores read empty but whose marker only half landed is a real erase with an incomplete record, and
   * it has to be surfaced as that rather than as success.
   */
  readonly complete: boolean
  readonly failures: readonly string[]
  readonly unverifiable: readonly string[]
  readonly marker: 'written' | 'partial' | 'refused'
  readonly retention: readonly RetentionRow[]
  readonly inventory: readonly StoreInventoryRow[]
}

/**
 * The single authority R-14 asks for, end to end: inventory, remove, then re-read every store and
 * prove it empty. clearAllBugPilotData() alone cannot make that claim — it reports what it attempted,
 * and an attempt against a store that ignored the call looks identical to success.
 *
 * The marker is written after verification and checked by read-back, because the reseed fix depends on
 * it: an erase that could not record itself must not later be indistinguishable from a fresh install.
 */
export function eraseAllBugPilotData(
  entries: readonly StorageEntry[] = APP_STORAGE_ENTRIES,
): EraseReport {
  const cleared = entries.filter(inEraseScope)
  const before = inventoryStores(entries)
  const sweep = clearAllBugPilotData(entries)
  const after = inventoryStores(entries)
  const beforeByKey = new Map(before.map((row) => [row.medium + ':' + row.key, row]))

  const stores: EraseStoreResult[] = cleared.map((entry) => {
    const id = entry.medium + ':' + entry.key
    const was = beforeByKey.get(id)
    const now = after.find((row) => row.medium + ':' + row.key === id)
    const observed = now?.names ?? []
    if (now === undefined || !now.reachable) {
      return {
        key: entry.key,
        medium: entry.medium,
        kind: entry.kind,
        verdict: 'unverifiable',
        observed,
        message: entry.key + ': ' + (now?.note ?? 'no reachable store') + ' — emptiness could not be confirmed.',
      }
    }
    if (observed.length > 0) {
      return {
        key: entry.key,
        medium: entry.medium,
        kind: entry.kind,
        verdict: 'failed',
        observed,
        message: entry.key + ' still holds ' + observed.length + ' name(s) after the sweep.',
      }
    }
    if ((was?.names.length ?? 0) === 0) {
      // Both remaining verdicts say something about what the store held *before* the sweep, so the
      // pre-erase read has to have actually happened. A backend that threw during the sweep was blind
      // then too, and "it held nothing" built on a read that never took place is the same lie as a
      // clean erase built on an empty inventory nobody could take.
      if (was === undefined || !was.reachable) {
        return {
          key: entry.key,
          medium: entry.medium,
          kind: entry.kind,
          verdict: 'unverifiable',
          observed,
          message:
            entry.key + ': ' +
            (was?.note ?? 'no reachable store') +
            ', so what it held before the erase was never observed.',
        }
      }
      return {
        key: entry.key,
        medium: entry.medium,
        kind: entry.kind,
        verdict: 'absent-before-erase',
        observed,
        message: entry.key + ' held nothing before the erase.',
      }
    }
    return {
      key: entry.key,
      medium: entry.medium,
      kind: entry.kind,
      verdict: 'cleared',
      observed,
      message: entry.key + ' cleared ' + (was?.names.length ?? 0) + ' name(s) and reads empty.',
    }
  })

  const marker = writeEraseMarker()
  const failures = stores.filter((row) => row.verdict === 'failed').map((row) => row.key)
  const unverifiable = stores.filter((row) => row.verdict === 'unverifiable').map((row) => row.key)
  const verified = stores.every((row) => row.verdict === 'cleared' || row.verdict === 'absent-before-erase')

  // The sweep's own list only proves that `removeItem` did not throw. Anything the read-back could
  // not confirm is dropped from the claim, so no consumer can render a name as gone while another
  // field of the same report says it is still there.
  // The sweep's own blind list joins the verdict-derived one: an entry the backend refused to
  // enumerate must not be able to appear as "held nothing" in one field while another says its
  // emptiness was never confirmed.
  const unproven = [
    ...new Set([
      ...stores
        .filter((row) => row.verdict === 'failed' || row.verdict === 'unverifiable')
        .map((row) => row.key),
      ...sweep.unproven,
    ]),
  ]
  const removed = sweep.removed.filter((name) => !claimedByUnproven(name, unproven))

  return {
    removed,
    absent: sweep.absent.filter((key) => !unproven.includes(key)),
    foreignKeys: sweep.foreignKeys,
    stores,
    verified,
    // A `partial` marker is not a confirmation. Treating anything short of an outright refusal as good
    // enough let the dialog title a half-recorded erase "Erased and verified", which is the one state
    // issue #32's "incomplete erasure surfaced honestly" clause is about.
    complete: verified && marker === 'written',
    failures,
    unverifiable,
    marker,
    retention: describeRetention(),
    inventory: after,
  }
}

/**
 * Records the erase in every reachable local store, then reads it back where it was written. The three
 * outcomes are not interchangeable: `written` means each store handed the value back, `partial` means
 * one of them did and another threw, and `refused` means none of them confirmed it. Only the first may
 * be described as a recorded erasure.
 */
function writeEraseMarker(): 'written' | 'partial' | 'refused' {
  const value = new Date().toISOString()
  let attempted = 0
  let confirmed = 0
  for (const store of storesFor('local')) {
    attempted += 1
    try {
      store.setItem(ERASE_MARKER_STORAGE_KEY, value)
      if (store.getItem(ERASE_MARKER_STORAGE_KEY) === value) confirmed += 1
    } catch {
      // Counted as unconfirmed; the report says partial rather than claiming the marker exists.
    }
  }
  if (confirmed === 0) return 'refused'
  return confirmed === attempted ? 'written' : 'partial'
}

/**
 * True once the user has erased in this browser. A caller that reads the key from one port gets that
 * port's answer, because the erase marker lives wherever the data it protects would have lived.
 */
export function hasErasedBefore(storage?: StoragePort): boolean {
  const stores = storage === undefined ? storesFor('local') : [storage]
  return stores.some((store) => {
    try {
      return store.getItem(ERASE_MARKER_STORAGE_KEY) !== null
    } catch {
      return false
    }
  })
}

/**
 * Whether the browser's durable local store — never this tab's in-memory one — holds a recorded erase.
 *
 * This is the half `hasErasedBefore` cannot answer in session-only mode: the app's active handle there
 * is `getEphemeralStorage()`, which dies with the tab, while `writeEraseMarker()` records the erasure
 * in `localStorage` precisely so it outlives one. A lookup limited to the active handle therefore reads
 * "never erased" in a brand-new tab and `loadBugState` mistakes the erase for a first visit, writing the
 * sample reports back over a user's deliberate deletion. Reading it through `realStore` rather than the
 * global keeps this module's Web Storage access inside the ports the census pins.
 */
export function hasPersistedEraseMarker(): boolean {
  const real = realStore('local')
  if (real === null) return false
  try {
    return real.getItem(ERASE_MARKER_STORAGE_KEY) !== null
  } catch {
    // A durable store that will not answer is not evidence of an erase. Un-erased keeps first-run
    // behaviour, which is the answer that cannot delete anything or claim anything it did not see.
    return false
  }
}
