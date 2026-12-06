import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The boundaries that make this module's promise mean anything. They are pinned here because the
 * promise is not "the archive is built", it is "the archive is built and then judged by something that
 * did not build it" — which stops being true the moment someone routes the gate through the reader, or
 * lets this layer start touching React or the page components.
 */

const here = dirname(fileURLToPath(import.meta.url))
const sources = readdirSync(here).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))

function body(file: string): string {
  return readFileSync(join(here, file), 'utf8')
}

function importLines(file: string): string[] {
  return body(file)
    .split('\n')
    .filter((line) => /^\s*(import|export)[^\n]*\bfrom\s+['"]/.test(line))
}

describe('projectZip module boundaries', () => {
  it('has the files this test believes it is reading', () => {
    expect(sources.sort()).toEqual(['build.ts'])
  })

  it('imports no react, no ui and no page module', () => {
    for (const file of sources) {
      for (const line of importLines(file)) {
        expect(line, `${file}: ${line}`).not.toMatch(/['"](react|react-dom)/)
        expect(line, `${file}: ${line}`).not.toMatch(/\/(ui|pages)\//)
      }
    }
  })

  it('judges the archive with the independent verifier, never with the reader that would unpack an upload', () => {
    const lines = importLines('build.ts')
    const fromArchive = lines.filter((line) => /['"]\.\.\/archive\//.test(line))
    expect(fromArchive.length).toBeGreaterThan(0)
    // `guard.ts` is the live reader and `container.ts`/`workerClient.ts` are its dispatch and transport.
    // If the gate ever shares code with them, a bug in the writer stops being detectable by the gate.
    expect(fromArchive.some((line) => /archive\/(guard|container|workerClient|readLooseFiles|zipReader)/.test(line))).toBe(false)
    expect(lines.some((line) => /archive\/verify/.test(line))).toBe(true)
    expect(lines.some((line) => /archive\/crc32/.test(line))).toBe(true)
  })

  it('exposes exactly the surface its consumer needs', async () => {
    const module = await import('./build')
    expect(Object.keys(module).sort()).toEqual(['PROJECT_ZIP_MANIFEST_NAME', 'buildProjectZip', 'buildProjectZipManifest'])
  })
})
