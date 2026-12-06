/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { WorkspaceProvider } from '../app/WorkspaceContext'
import { BUGS_STORAGE_KEY, loadBugState, saveBugs } from '../features/bugs/storage'
import {
  ERASE_MARKER_STORAGE_KEY,
  SESSION_ONLY_STORAGE_KEY,
  entriesClearedByErase,
  getEphemeralStorage,
  setSessionOnly,
} from '../features/privacy/storageCore'
import { THEME_STORAGE_KEY, saveTheme } from '../features/theme/theme'
import { AppLayout } from './AppLayout'
import { makeBug } from '../test/factories'

/**
 * D7's acceptance half (AC-18, plus the reachability half of GAP-07). `clearAllBugPilotData()` had
 * unit tests for a long time while nothing in the shipped application could call it, so a green
 * storage suite proved a capability no user had. These tests render the real <App/> and drive the
 * control the way a person does: find it in the sidebar, open it, back out, open it again, confirm,
 * and read the verdict the app was actually given.
 *
 * This repository has no browser-driver suite (no playwright config, no e2e directory), so
 * "rendered UI interaction" here means React Testing Library against the composed application, which
 * is the strongest UI evidence the existing infrastructure produces. Real-browser behaviour stays
 * reported as untested rather than upgraded by implication.
 */

const FOREIGN_APP_KEY = 'unrelated-app.v1'
const FOREIGN_BUGPILOT_KEY = 'bugpilot.notinregistry'
const SAMPLE_TITLE = 'Checkout total shows NaN after a promo code'

/**
 * Read the inside of every `@media (max-width: <width>)` block in App.css, brace-balanced.
 *
 * A plain `/^\.<selector>\s*\{/m` scan — which is what the theme tests use, and what they use on
 * purpose — cannot see a rule that is indented inside a media query. That blindness is exactly how
 * `.sidebar-footer { display: none }` shipped while every rest-state contrast check stayed green, so
 * the reachability assertions below go through a block-aware reader and carry a positive control that
 * only this reader can satisfy.
 */
function mediaBody(css: string, width: number): string {
  const header = new RegExp(`@media[^{]*max-width:\\s*${width}px[^{]*\\{`, 'g')
  let body = ''
  for (const open of [...css.matchAll(header)]) {
    let depth = 0
    const start = (open.index ?? 0) + open[0].length
    for (let i = start - 1; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1
      else if (css[i] === '}') {
        depth -= 1
        if (depth === 0) {
          body += css.slice(start, i)
          break
        }
      }
    }
  }
  if (!body) throw new Error(`App.css carries no @media (max-width: ${width}px) rules`)
  return body
}

function declsAt(css: string, width: number, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const found = mediaBody(css, width).match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  return found ? found[1].replace(/\s+/g, ' ') : null
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

function plant() {
  expect(saveBugs([makeBug({ id: 'erase-me' })]).ok).toBe(true)
  window.localStorage.setItem(FOREIGN_APP_KEY, 'another app')
  window.localStorage.setItem(FOREIGN_BUGPILOT_KEY, 'not registered')
  expect(saveTheme('dark')).toBe(true)
  expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
}

type User = ReturnType<typeof userEvent.setup>

async function openDialog(user: User) {
  await user.click(screen.getByRole('button', { name: 'Erase all BugPilot data' }))
  return screen.getByRole('dialog', { name: 'Erase all BugPilot data?' })
}

beforeEach(() => {
  // Module state outlives a file's tests under `isolate: false`, and the in-memory store is module
  // state. Start every case as a visitor who has never erased.
  for (const key of [ERASE_MARKER_STORAGE_KEY, SESSION_ONLY_STORAGE_KEY]) {
    getEphemeralStorage().removeItem(key)
    window.localStorage.removeItem(key)
    window.sessionStorage.removeItem(key)
  }
})

describe('the erase control is reachable and asks before it acts', () => {
  it('sits in the sidebar of the shipped application, not behind a route or a flag', () => {
    plant()
    renderAt('/')

    expect(screen.getByRole('button', { name: 'Erase all BugPilot data' })).toBeVisible()
  })

  it('opens a modal that states its scope and erases nothing on the way in', async () => {
    const user = userEvent.setup()
    plant()
    renderAt('/')
    const dialog = await openDialog(user)

    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByText(/cannot be undone/)).toBeInTheDocument()
    // The claim under test is that opening is not doing.
    expect(window.localStorage.getItem(BUGS_STORAGE_KEY)).not.toBeNull()
    expect(window.localStorage.getItem(ERASE_MARKER_STORAGE_KEY)).toBeNull()
  })

  it('lists exactly the registry entries an erase will remove, and no others', async () => {
    const user = userEvent.setup()
    plant()
    renderAt('/')
    const dialog = await openDialog(user)

    const scope = within(dialog).getByRole('list', { name: 'What this erases' })
    // Written out rather than derived from the registry, so the day a store joins or leaves the list
    // this goes red and someone has to look at what the dialog now promises the user. A list built by
    // the same mapping it checks would pass while proving nothing.
    expect(within(scope).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'bugpilot.bugs.v1saved report data',
      'bugpilot.bugs.recovery.v1saved report data',
      'bugpilot.bugs.preimport.v1saved report data',
      'bugpilot.ignores.v1saved report data',
      'bugpilot.footerJoke.*throwaway app state',
      'bugpilot.probe.v1throwaway app state',
    ])
    // The literal list above and the live registry still have to agree, which is the drift the
    // generated list exists to prevent.
    expect(entriesClearedByErase().map((entry) => (entry.prefix ? `${entry.key}*` : entry.key))).toEqual(
      [
        'bugpilot.bugs.v1',
        'bugpilot.bugs.recovery.v1',
        'bugpilot.bugs.preimport.v1',
        'bugpilot.ignores.v1',
        'bugpilot.footerJoke.*',
        'bugpilot.probe.v1',
      ],
    )
  })

  it('describes the lifetime of the store the app is actually using', async () => {
    const user = userEvent.setup()
    plant()
    renderAt('/')
    const dialog = await openDialog(user)
    const rowsOf = (surface: HTMLElement) =>
      Array.from(surface.querySelectorAll('.erase-retention li')).map((row) => row.textContent ?? '')
    const localOf = (surface: HTMLElement) => rowsOf(surface).find((row) => row.startsWith('Web Storage (local)'))

    try {
      // Default is session-only off, and then the bytes really are in localStorage: the reload promise
      // is true and has to stay.
      expect(localOf(dialog)).toContain('Survives a reload')

      setSessionOnly(true)
      // Closing and reopening is how a user finds out: the dialog re-reads the registry on every
      // render, so the disclosure cannot be a snapshot taken when the page first loaded.
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      const reopened = await openDialog(user)

      const row = localOf(reopened)
      expect(row).toBeDefined()
      expect(row).toContain('Session-only is on')
      expect(row).toContain('held in memory for this tab')
      expect(row).toContain('a reload discards it')
      // The claim the finding is about: no durable-storage wording may survive into a session-only
      // disclosure, because the data it describes is already gone on refresh.
      expect(row).not.toContain('Survives a reload')
      expect(row).toContain('before session-only was turned on')
      // The session row never promised more than a tab, and nothing in the block claims durability.
      expect(rowsOf(reopened).find((entry) => entry.startsWith('Web Storage (session)'))).toContain(
        'Gone when this tab closes',
      )
      expect(rowsOf(reopened).join('\n')).not.toContain('Durable')
    } finally {
      setSessionOnly(false)
    }
  })

  it('keeps everything when the user cancels', async () => {
    const user = userEvent.setup()
    plant()
    renderAt('/')
    await openDialog(user)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(window.localStorage.getItem(BUGS_STORAGE_KEY)).not.toBeNull()
    expect(window.localStorage.getItem(ERASE_MARKER_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(window.localStorage.getItem(FOREIGN_APP_KEY)).toBe('another app')
    expect(window.localStorage.getItem(FOREIGN_BUGPILOT_KEY)).toBe('not registered')
  })

  it('traps focus inside itself and closes on Escape without erasing', async () => {
    const user = userEvent.setup()
    plant()
    renderAt('/')
    const dialog = await openDialog(user)

    const cancel = screen.getByRole('button', { name: 'Cancel' })
    const close = within(dialog).getByRole('button', { name: 'Close dialog' })
    const confirm = within(dialog).getByRole('button', { name: 'Erase everything' })
    expect(document.activeElement).toBe(cancel)

    // Forward off the last element wraps back into the dialog instead of escaping to the page.
    confirm.focus()
    await user.tab()
    expect(close).toHaveFocus()

    // And backward off the first wraps to the last.
    close.focus()
    await user.tab({ shift: true })
    expect(confirm).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(window.localStorage.getItem(BUGS_STORAGE_KEY)).not.toBeNull()
  })
})

describe('confirming the erase', () => {
  it('removes BugPilot entries, spares everything else, and shows the read-back verdict', async () => {
    const user = userEvent.setup()
    plant()
    renderAt('/')
    await openDialog(user)

    await user.click(screen.getByRole('button', { name: 'Erase everything' }))

    const dialog = screen.getByRole('dialog', { name: 'Erased and verified' })
    expect(within(dialog).getByText(/read back after removal and found empty/)).toBeInTheDocument()
    // One foreign bugpilot-named key existed, and the report states that instead of claiming it was
    // BugPilot's to delete.
    expect(within(dialog).getByText(/1 unregistered bugpilot-named key was/)).toBeInTheDocument()

    const results = within(dialog).getByRole('list', { name: 'Post-erasure verification' })
    expect(within(results).getAllByRole('listitem').map((row) => row.querySelector('code')?.textContent)).toEqual(
      entriesClearedByErase().map((entry) => entry.key),
    )
    for (const row of within(results).getAllByRole('listitem')) {
      expect(row.textContent).toMatch(/reads empty|held nothing before the erase/)
    }
    expect(within(dialog).getByRole('status')).toBeInTheDocument()

    expect(window.localStorage.getItem(BUGS_STORAGE_KEY)).toBeNull()
    expect(getEphemeralStorage().getItem(BUGS_STORAGE_KEY)).toBeNull()
    // AC-19: the boundary is registration, not the prefix.
    expect(window.localStorage.getItem(FOREIGN_APP_KEY)).toBe('another app')
    expect(window.localStorage.getItem(FOREIGN_BUGPILOT_KEY)).toBe('not registered')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    // And the erase recorded itself, which is what stops the samples returning.
    expect(window.localStorage.getItem(ERASE_MARKER_STORAGE_KEY)).not.toBeNull()
  })

  it('shows an honest failure instead of a success when a store ignores the removal', async () => {
    const originals = { remove: Storage.prototype.removeItem }
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === BUGS_STORAGE_KEY) return
      originals.remove.call(this, key)
    })
    const user = userEvent.setup()
    plant()
    renderAt('/')
    await openDialog(user)

    await user.click(screen.getByRole('button', { name: 'Erase everything' }))

    const dialog = screen.getByRole('dialog', { name: 'Erase was not completed' })
    expect(within(dialog).getByText(/treat the data as still present/)).toBeInTheDocument()
    const failedRow = within(dialog)
      .getByRole('list', { name: 'Post-erasure verification' })
      .querySelector('.erase-result--failed')
    expect(failedRow?.textContent).toContain(BUGS_STORAGE_KEY)
    expect(failedRow?.textContent).toMatch(/still holds/)
    expect(within(dialog).getByRole('alert')).toHaveTextContent(BUGS_STORAGE_KEY)
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    // No reload affordance on an erase that was not verified.
    expect(within(dialog).queryByText(/Reload to see the empty workspace/)).toBeNull()
    expect(window.localStorage.getItem(BUGS_STORAGE_KEY)).not.toBeNull()
  })

  it('refuses to title a half-recorded erase "Erased and verified"', async () => {
    // One variable, not a scenario: every store is emptied and read back honestly, and only the
    // durable copy of the erase marker is refused. That is F-S1-B — the report used to score
    // `complete` off `verified` alone, so the dialog congratulated the user on an erasure whose
    // record never landed, and the sample workspace was free to return on reload.
    const original = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === ERASE_MARKER_STORAGE_KEY && this === window.localStorage) {
        throw new DOMException('The operation is refused.', 'QuotaExceededError')
      }
      return original.call(this, key, value)
    })
    const user = userEvent.setup()
    plant()
    renderAt('/')
    await openDialog(user)

    await user.click(screen.getByRole('button', { name: 'Erase everything' }))

    expect(screen.queryByRole('dialog', { name: 'Erased and verified' })).toBeNull()
    const dialog = screen.getByRole('dialog', {
      name: 'Data erased, but the erase was not recorded',
    })
    // It still says what did happen, and says it in the live region.
    expect(within(dialog).getByText(/read back after removal and found empty/)).toBeInTheDocument()
    expect(within(dialog).getByText(/may come back the next time this page loads/)).toBeInTheDocument()
    expect(within(dialog).getByRole('status')).toBeInTheDocument()
    // The marker problem is surfaced as a warning in its own right, with no store failure to hide behind.
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'The erase marker could not be fully confirmed',
    )
    // No success icon, no reload affordance, and the primary action invites a retry instead.
    expect(within(dialog).queryByRole('button', { name: /Reload to see the empty workspace/ })).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    // The data is genuinely gone; only its record is missing.
    for (const row of within(dialog)
      .getByRole('list', { name: 'Post-erasure verification' })
      .querySelectorAll('.erase-result')) {
      expect(row.textContent).toMatch(/reads empty|held nothing before the erase/)
    }
    expect(window.localStorage.getItem(BUGS_STORAGE_KEY)).toBeNull()
    expect(getEphemeralStorage().getItem(BUGS_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(ERASE_MARKER_STORAGE_KEY)).toBeNull()
    expect(getEphemeralStorage().getItem(ERASE_MARKER_STORAGE_KEY)).not.toBeNull()
  })

  it('tells a refused marker from a partial one when nothing verified', async () => {
    // Both ports have to refuse for the outcome to be `refused` rather than `partial`, and the
    // in-memory port is a Map-backed object that no `Storage.prototype` spy can reach, so it is
    // spied on directly. A store that swallows the removal then makes `verified` false, which is the
    // outright failure case rather than the half-recorded one above.
    const originals = { setItem: Storage.prototype.setItem, remove: Storage.prototype.removeItem }
    const ephemeral = getEphemeralStorage()
    const ephemeralSet = ephemeral.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === ERASE_MARKER_STORAGE_KEY) throw new DOMException('refused', 'QuotaExceededError')
      return originals.setItem.call(this, key, value)
    })
    vi.spyOn(ephemeral, 'setItem').mockImplementation((key: string, value: string) => {
      if (key === ERASE_MARKER_STORAGE_KEY) throw new DOMException('refused', 'QuotaExceededError')
      ephemeralSet(key, value)
    })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) {
      if (key === BUGS_STORAGE_KEY) return
      originals.remove.call(this, key)
    })
    const user = userEvent.setup()
    plant()
    renderAt('/')
    await openDialog(user)

    await user.click(screen.getByRole('button', { name: 'Erase everything' }))

    const dialog = screen.getByRole('dialog', { name: 'Erase was not completed' })
    expect(within(dialog).getByText(/treat the data as still present/)).toBeInTheDocument()
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'This browser also refused to record the erasure',
    )
    expect(within(dialog).queryByText(/in one storage area and not in the other/)).toBeNull()
  })

  it('offers a reload only after a verified erase, and the button is wired', async () => {
    const user = userEvent.setup()
    const reload = vi.fn()
    plant()
    render(
      <MemoryRouter>
        <WorkspaceProvider>
          <AppLayout reload={reload} />
        </WorkspaceProvider>
      </MemoryRouter>,
    )

    await user.click(screen.getByRole('button', { name: 'Erase all BugPilot data' }))
    await user.click(screen.getByRole('button', { name: 'Erase everything' }))

    const dialog = screen.getByRole('dialog', { name: 'Erased and verified' })
    await user.click(within(dialog).getByRole('button', { name: /Reload to see the empty workspace/ }))
    expect(reload).toHaveBeenCalledTimes(1)
    // The unverified case above has no such button, so the affordance is earned, not always there.
  })

  it('does not silently reseed the sample reports on the next load (AC-20)', async () => {
    const user = userEvent.setup()
    // No planted bugs here on purpose: an untouched store is what makes the app seed the five
    // samples, which is the behaviour being taken away by the erase.
    window.localStorage.setItem(FOREIGN_APP_KEY, 'another app')
    const first = renderAt('/bugs')
    expect(await screen.findByText(SAMPLE_TITLE)).toBeInTheDocument()

    await openDialog(user)
    await user.click(screen.getByRole('button', { name: 'Erase everything' }))
    expect(screen.getByRole('dialog', { name: 'Erased and verified' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close' }))
    first.unmount()

    // A fresh mount is the reload: the workspace hook reads the stores again with nothing but the
    // tree to go on. Before this slice the absent data key here was indistinguishable from a
    // first-ever visit, and the five samples came back.
    renderAt('/bugs')

    expect(screen.getByText(/Your log is empty/)).toBeInTheDocument()
    expect(screen.queryByText(SAMPLE_TITLE)).toBeNull()
    const state = loadBugState()
    expect(state.bugs).toEqual([])
    expect(state.seeded).toBe(false)
  })

  it('honours the erase across a reload while session-only is on (slice 1 defect C)', async () => {
    const user = userEvent.setup()
    // The mode the defect was reported against: reports live only in this tab's memory, so the
    // reload wipes them — and it wiped the in-memory copy of the marker with them, which left the
    // app unable to tell "you erased" from "you never arrived" and free to reseed the samples.
    setSessionOnly(true)
    window.localStorage.setItem(FOREIGN_APP_KEY, 'another app')
    const first = renderAt('/bugs')
    expect(await screen.findByText(SAMPLE_TITLE)).toBeInTheDocument()
    expect(getEphemeralStorage().getItem(BUGS_STORAGE_KEY)).not.toBeNull()
    expect(window.localStorage.getItem(BUGS_STORAGE_KEY)).toBeNull()

    await openDialog(user)
    await user.click(screen.getByRole('button', { name: 'Erase everything' }))
    expect(screen.getByRole('dialog', { name: 'Erased and verified' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close' }))
    first.unmount()

    // The reload half, modelled the way a page load behaves: this tab's memory is dropped, Web
    // Storage is not.
    const ephemeral = getEphemeralStorage()
    for (const key of ephemeral.keys()) ephemeral.removeItem(key)
    renderAt('/bugs')

    expect(screen.getByText(/Your log is empty/)).toBeInTheDocument()
    expect(screen.queryByText(SAMPLE_TITLE)).toBeNull()
    const state = loadBugState()
    expect(state.bugs).toEqual([])
    expect(state.seeded).toBe(false)
    // Report data stayed out of durable storage; only the marker — a flag, not content — was read
    // from there, which is the whole of the fix.
    expect(window.localStorage.getItem(BUGS_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(ERASE_MARKER_STORAGE_KEY)).not.toBeNull()
    expect(window.localStorage.getItem(FOREIGN_APP_KEY)).toBe('another app')
  })
})

describe('the erase control on a compact layout (slice 1 defect A)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')

  it('is a single control node, so no viewport can render two buttons with the same name', () => {
    plant()
    renderAt('/')
    expect(screen.getAllByRole('button', { name: 'Erase all BugPilot data' })).toHaveLength(1)
  })

  it('gives the footer that holds the control a place in the 980px grid', () => {
    const footer = declsAt(css, 980, '.sidebar-footer')
    expect(footer, '.sidebar-footer is unstyled at 980px, so the hide still applies').not.toBeNull()
    expect(footer, 'hiding the footer is the defect').not.toMatch(/display:\s*none/)
    expect(footer).toMatch(/grid-area:\s*erase/)
    expect(footer).toMatch(/display:\s*flex/)

    const sidebar = declsAt(css, 980, '.sidebar')
    expect(sidebar, 'the compact sidebar has no erase row').toMatch(/grid-template-areas:[^;]*'erase/)

    // Positive controls for the reader itself. This block does hide something, a line-anchored scan
    // — the kind that graded this file for the whole of slice 1 — cannot see an indented rule at all,
    // so without these two lines the assertions above could pass while the extractor was blind.
    expect(declsAt(css, 980, '.local-copy')).toContain('display: none')
    expect(/^\.[\w-]/m.test(mediaBody(css, 980)), 'rules inside a media block are indented').toBe(false)
  })

  it('carries the erase row to phone widths and collapses the two-column erase lists', () => {
    expect(declsAt(css, 620, '.sidebar')).toMatch(/grid-template-areas:[^;]*'erase/)
    const rows = declsAt(css, 620, '.erase-result')
    expect(rows, 'the erase lists still reserve a code column at 620px').not.toBeNull()
    expect(rows).toContain('minmax(0, 1fr)')
    expect(rows).not.toMatch(/13rem/)
  })

  it('leaves the desktop footer alone', () => {
    const base = css.match(/^\.sidebar-footer\s*\{([^}]*)\}/m)
    expect(base, 'the desktop rule must stay a plain footer').not.toBeNull()
    expect(base?.[1]).not.toMatch(/display:\s*none/)
    expect(base?.[1]).toContain('margin-top: auto')
  })
})
