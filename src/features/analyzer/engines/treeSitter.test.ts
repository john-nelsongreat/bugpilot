import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GRAMMAR_IDS, type GrammarId } from './engineSources'
import { MINIMAL_WASM } from './featureProbe'
import { DownloadError, fetchWasmCapped } from './treeSitter'

/**
 * `fetchWasmCapped` is the last line of defence between a `200` response and the WebAssembly
 * loader. The deploy-skew case is measured, not hypothetical: a client naming a grammar that
 * no longer exists gets the application shell back (`200`, `text/html`), and without this
 * guard those bytes reach `Language.load` as if they were a grammar. Both delivery paths of
 * the capped fetch (streamed reader and the no-body arrayBuffer fallback) are tested, because
 * the guard must hold on both.
 */

const GRAMMAR_URL = 'https://bugpilot.example/assets/engines/tree-sitter-bash-DzPB90LK.wasm'

// First bytes of the measured application-shell response, padded to a realistic length.
const SHELL_HTML = new TextEncoder().encode(
  '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>BugPilot</title></head>' +
    '<body><div id="root"></div><script type="module" src="/assets/index-abc123.js"></script></body></html>',
)

interface StubChunk {
  done: boolean
  value?: Uint8Array
}

function stubFetchReturning(response: unknown): void {
  vi.stubGlobal('fetch', vi.fn(async () => response))
}

function streamedResponse(chunks: Uint8Array[], ok = true, contentLength: string | null = null) {
  let index = 0
  return {
    ok,
    status: ok ? 200 : 500,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-length' ? contentLength : null) },
    body: {
      getReader: () => ({
        read: async (): Promise<StubChunk> =>
          index < chunks.length
            ? { done: false, value: chunks[index++] }
            : { done: true, value: undefined },
      }),
    },
  }
}

function bufferedResponse(bytes: Uint8Array, ok = true, contentLength: string | null = null) {
  return {
    ok,
    status: ok ? 200 : 404,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-length' ? contentLength : null) },
    body: undefined,
    arrayBuffer: async () => bytes.slice().buffer,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('fetchWasmCapped', () => {
  it('passes through a real module delivered in network chunks', async () => {
    const whole = new Uint8Array([...MINIMAL_WASM, 0x01, 0x04, 0x00, 0x9a])
    stubFetchReturning(streamedResponse([whole.slice(0, 6), whole.slice(6)]))

    await expect(fetchWasmCapped(GRAMMAR_URL, 10_000)).resolves.toEqual(whole)
  })

  it('passes through a real module delivered without a streaming body', async () => {
    const whole = new Uint8Array([...MINIMAL_WASM, 0x01, 0x04])
    stubFetchReturning(bufferedResponse(whole))

    await expect(fetchWasmCapped(GRAMMAR_URL, 10_000)).resolves.toEqual(whole)
  })

  it('refuses the application-shell bytes with the observed prefix in the message', async () => {
    stubFetchReturning(streamedResponse([SHELL_HTML]))

    const error = await fetchWasmCapped(GRAMMAR_URL, 10_000).then(
      () => null,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(DownloadError)
    const downloadError = error as DownloadError
    expect(downloadError.code).toBe('failed')
    expect(downloadError.message).toContain(GRAMMAR_URL)
    expect(downloadError.message).toContain('not a WebAssembly module')
    expect(downloadError.message).toContain('3c 21 64 6f')
  })

  it('refuses the shell bytes on the arrayBuffer path too', async () => {
    stubFetchReturning(bufferedResponse(SHELL_HTML))

    await expect(fetchWasmCapped(GRAMMAR_URL, 10_000)).rejects.toThrow('not a WebAssembly module')
  })

  it('names the bytes it saw when the body is a truncated header', async () => {
    stubFetchReturning(streamedResponse([new Uint8Array([0x00, 0x61, 0x73, 0x6d])]))

    await expect(fetchWasmCapped(GRAMMAR_URL, 10_000)).rejects.toThrow('00 61 73 6d')
  })

  it('describes an empty body instead of printing nothing', async () => {
    stubFetchReturning(streamedResponse([]))

    await expect(fetchWasmCapped(GRAMMAR_URL, 10_000)).rejects.toThrow('starts (empty)')
  })

  it('keeps the byte ceiling ahead of the header check', async () => {
    stubFetchReturning(
      streamedResponse([new Uint8Array([...MINIMAL_WASM, 0x01])], true, String(MINIMAL_WASM.length + 1)),
    )

    const error = await fetchWasmCapped(GRAMMAR_URL, MINIMAL_WASM.length).then(
      () => null,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(DownloadError)
    expect((error as DownloadError).code).toBe('too-large')
  })

  it('reports a failed HTTP status with its code', async () => {
    stubFetchReturning(bufferedResponse(SHELL_HTML, false))

    await expect(fetchWasmCapped(GRAMMAR_URL, 10_000)).rejects.toThrow('HTTP 404')
  })
})

/**
 * AN-7's ceiling (`loadGrammar`'s `Promise.race`) is untested by `runFile.test.ts`, which mocks
 * `./treeSitter` and supplies a fake `GrammarLoadCeilingError`, so it never executes this code.
 * These cases drive the real module through the real WebAssembly loader. Sources are registered
 * again on a fresh module instance with filesystem paths — the Node CLI route documented in
 * `engineSources.ts` — because the Vite `?url` registration from `setup.ts` names paths only a
 * browser can fetch, while `Parser.init` reads the core with `fs` in this process. Every case
 * uses its own grammar id so a cache entry left by another case cannot satisfy it.
 */

const MAX_GRAMMAR_BYTES = 8_000_000
const CEILING_MS = 25

type TreeSitterModule = typeof import('./treeSitter')

interface LoaderSystem {
  module: TreeSitterModule
  coreUrl: string
  grammarUrl: (grammar: GrammarId) => string
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let systemPromise: Promise<LoaderSystem> | null = null

function loaderSystem(): Promise<LoaderSystem> {
  systemPromise ??= (async () => {
    vi.resetModules()
    const engines = await import('./engineSources')
    const coreUrl = resolve(process.cwd(), 'node_modules/web-tree-sitter/web-tree-sitter.wasm')
    const grammarUrl = (grammar: GrammarId): string =>
      resolve(process.cwd(), `node_modules/tree-sitter-wasm/out/${grammar}/tree-sitter-${grammar}.wasm`)
    engines.configureEngineSources({
      grammarUrls: Object.fromEntries(GRAMMAR_IDS.map((id) => [id, grammarUrl(id)])) as Record<GrammarId, string>,
      treeSitterCoreUrl: coreUrl,
      ruffWasmUrl: resolve(process.cwd(), 'node_modules/@astral-sh/ruff-wasm-web/ruff_wasm_bg.wasm'),
    })
    return { module: await import('./treeSitter'), coreUrl, grammarUrl }
  })()
  return systemPromise
}

/**
 * Routes the stubbed `fetch`: the tree-sitter core is answered with its real bytes in case this
 * process takes the loader's fetch path, and every grammar request goes to `onGrammarFetch`,
 * which each test keeps pending until it decides the load may move.
 */
function stubRoutedFetch(system: LoaderSystem, onGrammarFetch: () => Promise<unknown>): void {
  const coreBytes = new Uint8Array(readFileSync(system.coreUrl))
  const fetchMock = vi.fn((input: unknown) => {
    if (String(input) === system.coreUrl) {
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: undefined,
        arrayBuffer: async () => coreBytes.slice().buffer,
      })
    }
    return onGrammarFetch()
  })
  vi.stubGlobal('fetch', fetchMock)
}

function grammarResponse(system: LoaderSystem, grammar: GrammarId) {
  return streamedResponse([new Uint8Array(readFileSync(system.grammarUrl(grammar)))])
}

async function until(predicate: () => boolean, attempts = 400): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate()) return
    await new Promise((done) => setTimeout(done, 5))
  }
  throw new Error('the awaited condition never became true')
}

describe('loadGrammar grammar-load ceiling', () => {
  it(
    'rejects with GrammarLoadCeilingError once the raw load outlives its ceiling',
    async () => {
      // Detects: deleting the `if (ceilingMs !== undefined && ceilingMs > 0)` block, or a ceiling
      // that rejects with any other error. `instanceof` also rules out a green for the wrong
      // reason: a DownloadError from a failed init or fetch is a different class.
      const system = await loaderSystem()
      const grammar: GrammarId = 'bash'
      const pending = defer<unknown>()
      stubRoutedFetch(system, () => pending.promise)

      const error = await system.module
        .loadGrammar(grammar, MAX_GRAMMAR_BYTES, null, undefined, undefined, CEILING_MS)
        .then(
          () => null,
          (caught: unknown) => caught,
        )
      expect(error).toBeInstanceOf(system.module.GrammarLoadCeilingError)
      const ceiling = error as { name: string; ceilingMs: number; grammar: string }
      expect(ceiling.name).toBe('GrammarLoadCeilingError')
      expect(ceiling.ceilingMs).toBe(CEILING_MS)
      expect(ceiling.grammar).toBe(grammar)
    },
    15_000,
  )

  it(
    'does not arm the ceiling when ceilingMs is omitted or zero',
    async () => {
      // Detects: `ceilingMs > 0` becoming `>= 0`, or the race being added unconditionally. The
      // deferred response only arrives after a macrotask, so a load that armed a 0 ms ceiling
      // would reject before the language could ever be built.
      const system = await loaderSystem()
      for (const [grammar, ceilingMs] of [
        ['go', undefined],
        ['ruby', 0],
      ] as const) {
        const pending = defer<unknown>()
        stubRoutedFetch(system, () => pending.promise)
        const load = system.module.loadGrammar(grammar, MAX_GRAMMAR_BYTES, null, undefined, undefined, ceilingMs)
        await new Promise((done) => setTimeout(done, 10))
        pending.resolve(grammarResponse(system, grammar))
        await expect(load).resolves.toBeInstanceOf(system.module.Language)
      }
    },
    30_000,
  )

  it(
    'leaves an outlived load running and cached for the next file',
    async () => {
      // Detects: a `.finally`/`.catch` that evicts the cache when the ceiling rejects. The later
      // loads must reuse the original running load — one fetch, one Language instance — not start
      // a second one.
      const system = await loaderSystem()
      const grammar: GrammarId = 'c'
      const pending = defer<unknown>()
      let grammarFetches = 0
      stubRoutedFetch(system, () => {
        grammarFetches += 1
        return pending.promise
      })

      await expect(
        system.module.loadGrammar(grammar, MAX_GRAMMAR_BYTES, null, undefined, undefined, CEILING_MS),
      ).rejects.toBeInstanceOf(system.module.GrammarLoadCeilingError)
      pending.resolve(grammarResponse(system, grammar))
      const first = await system.module.loadGrammar(grammar, MAX_GRAMMAR_BYTES)
      const second = await system.module.loadGrammar(grammar, MAX_GRAMMAR_BYTES)
      expect(first).toBe(second)
      expect(first).toBeInstanceOf(system.module.Language)
      expect(grammarFetches).toBe(1)
    },
    15_000,
  )

  it(
    'evicts a load that genuinely fails after its ceiling',
    async () => {
      // Detects: the `:186-192` `.catch` eviction regressing — a load that fails on its own must
      // be retried — and proves the previous case is not just "the cache never lets go".
      const system = await loaderSystem()
      const grammar: GrammarId = 'yaml'
      const first = defer<unknown>()
      const second = defer<unknown>()
      const queue = [first, second]
      let grammarFetches = 0
      stubRoutedFetch(system, () => {
        grammarFetches += 1
        const next = queue.shift()
        return next ? next.promise : Promise.reject(new Error('unexpected third grammar fetch'))
      })

      await expect(
        system.module.loadGrammar(grammar, MAX_GRAMMAR_BYTES, null, undefined, undefined, CEILING_MS),
      ).rejects.toBeInstanceOf(system.module.GrammarLoadCeilingError)
      // The ceiling can beat the core init, so wait until the grammar fetch is really in flight
      // before failing it; after that the eviction is a pure microtask chain.
      await until(() => grammarFetches === 1)
      first.reject(new Error('the network dropped the grammar'))
      await new Promise((done) => setTimeout(done, 0))
      second.resolve(grammarResponse(system, grammar))
      const language = await system.module.loadGrammar(grammar, MAX_GRAMMAR_BYTES)
      expect(language).toBeInstanceOf(system.module.Language)
      expect(grammarFetches).toBe(2)
    },
    15_000,
  )
})


/**
 * The registration route the browser bundle takes is the one above: `assets.ts` evaluates 19
 * static `?url` imports, and `engineWorker.ts:2` imports it before the first file, so a browser
 * worker registers the emitted asset paths. The cases above register filesystem paths instead
 * (the Node CLI route) because `Parser.init` reads the core with `fs` in this process, while the
 * Vite paths name assets only a browser can fetch — which left AN-7's ceiling timer untested on
 * the route the browser actually uses.
 *
 * These cases re-import the real `./assets` registration on a fresh module instance, so the URL
 * under test is the one Vite emits, and replace only the WebAssembly loader (`Parser` and
 * `Language` from `web-tree-sitter`) with an in-process fake — the module seam, no network and no
 * real download. The grammar fetch above it stays the production `fetchWasmCapped` call, answered
 * only by a stubbed `fetch`.
 */
describe('loadGrammar grammar-load ceiling on the Vite ?url registration route', () => {
  it(
    'arms the ceiling for the URL the browser registration supplies',
    async () => {
      // Detects: (a) the ceiling block (treeSitter.ts:195-198) removed or made to reject with
      // another error — the load would then resolve with the fake language when the fetch is
      // released; (b) a load path that stops consuming the one-shot registration and rebuilds a
      // local path — `loadedUrls`/`fetchedUrls` would no longer equal the registered URL.
      vi.resetModules()
      vi.doMock('web-tree-sitter', () => ({
        Parser: { init: async () => undefined },
        Language: { load: async () => ({ fake: 'language' }) },
        Query: class {},
      }))
      try {
        const assets = await import('./assets')
        const treeSitter = await import('./treeSitter')
        const registered = assets.GRAMMAR_URLS.bash
        // Provenance: the browser registration is served from the app root and names the emitted
        // asset, and it is not the filesystem path the Node route registers.
        expect(registered.startsWith('/')).toBe(true)
        expect(registered.endsWith('.wasm')).toBe(true)
        expect(registered).not.toBe(
          resolve(process.cwd(), 'node_modules/tree-sitter-wasm/out/bash/tree-sitter-bash.wasm'),
        )

        const gate = defer<unknown>()
        const fetchedUrls: string[] = []
        vi.stubGlobal(
          'fetch',
          vi.fn((url: unknown) => {
            fetchedUrls.push(String(url))
            return gate.promise
          }),
        )
        // Released well after the ceiling, so an arm without the timer resolves instead of
        // rejecting — a mechanism red at ~250 ms, not a harness timeout.
        const release = setTimeout(() => gate.resolve(bufferedResponse(MINIMAL_WASM)), 250)
        const loadedUrls: string[] = []
        const outcome = await treeSitter
          .loadGrammar('bash', MAX_GRAMMAR_BYTES, null, (url) => loadedUrls.push(url), undefined, CEILING_MS)
          .then(
            () => null,
            (error: unknown) => error,
          )
        clearTimeout(release)
        expect(outcome).toBeInstanceOf(treeSitter.GrammarLoadCeilingError)
        expect((outcome as { grammar: string }).grammar).toBe('bash')
        expect(loadedUrls).toEqual([registered])
        expect(fetchedUrls).toEqual([registered])
        gate.resolve(bufferedResponse(MINIMAL_WASM))
        await new Promise((done) => setTimeout(done, 10))
      } finally {
        vi.doUnmock('web-tree-sitter')
        vi.resetModules()
      }
    },
    15_000,
  )
})
