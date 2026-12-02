import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import App from '../App'
import { GuardedLink, NavGuardProvider } from './NavGuard'
import { useNavGuardBlocked, useNavGuardMessage } from './useNavGuard'
import { getAxeViolations } from '../test/axe'

/**
 * #80-NAV. The app uses declarative <Routes>, so react-router's useBlocker is unavailable and the
 * guard is enforced at the link layer instead. PLAN-01 fixes the copy: "Leave this page?
 * <Named thing in progress> will be lost." with Stay/Leave, Escape = Stay, and tab-close armed
 * through beforeunload's returnValue — the two mechanisms never duplicate each other.
 */

const OTHER_HEADING = 'Other page'

function OtherPage() {
  return <h1>{OTHER_HEADING}</h1>
}

function GuardedStartPage({ message }: { message: string | null }) {
  useNavGuardMessage('test-page', message)
  return <GuardedLink to="/other">Go to other page</GuardedLink>
}

function BlockedProbe() {
  const blocked = useNavGuardBlocked()
  return (
    <p data-testid="nav-guard-blocked">{blocked === null ? 'clear' : blocked}</p>
  )
}

function renderGuarded(message: string | null) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <NavGuardProvider>
        <Routes>
          <Route path="/" element={<GuardedStartPage message={message} />} />
          <Route path="/other" element={<OtherPage />} />
        </Routes>
        <BlockedProbe />
      </NavGuardProvider>
    </MemoryRouter>,
  )
}

describe('nav guard: in-app links', () => {
  it('opens the dialog with the fixed copy and does not navigate', async () => {
    const user = userEvent.setup()
    renderGuarded('The unsaved bug report')

    await user.click(screen.getByRole('link', { name: 'Go to other page' }))

    const dialog = screen.getByRole('dialog', { name: 'Leave this page?' })
    expect(within(dialog).getByText('The unsaved bug report will be lost.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Stay' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Leave' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: OTHER_HEADING })).toBeNull()
  })

  it('Stay keeps the page and closes the dialog', async () => {
    const user = userEvent.setup()
    renderGuarded('The unsaved bug report')

    await user.click(screen.getByRole('link', { name: 'Go to other page' }))
    await user.click(
      within(screen.getByRole('dialog', { name: 'Leave this page?' })).getByRole('button', {
        name: 'Stay',
      }),
    )

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('heading', { name: OTHER_HEADING })).toBeNull()
  })

  it('Leave navigates to the requested page', async () => {
    const user = userEvent.setup()
    renderGuarded('The unsaved bug report')

    await user.click(screen.getByRole('link', { name: 'Go to other page' }))
    await user.click(
      within(screen.getByRole('dialog', { name: 'Leave this page?' })).getByRole('button', {
        name: 'Leave',
      }),
    )

    expect(screen.getByRole('heading', { name: OTHER_HEADING })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Escape keeps the page', async () => {
    const user = userEvent.setup()
    renderGuarded('The analysis in progress')

    await user.click(screen.getByRole('link', { name: 'Go to other page' }))
    expect(screen.getByRole('dialog', { name: 'Leave this page?' })).toBeInTheDocument()

    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('heading', { name: OTHER_HEADING })).toBeNull()
  })

  it('never prompts when nothing is in progress', async () => {
    const user = userEvent.setup()
    renderGuarded(null)

    await user.click(screen.getByRole('link', { name: 'Go to other page' }))

    expect(screen.getByRole('heading', { name: OTHER_HEADING })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('stays axe-clean with the dialog open and lands focus on Stay', async () => {
    const user = userEvent.setup()
    const view = renderGuarded('The unsaved bug report')

    await user.click(screen.getByRole('link', { name: 'Go to other page' }))

    const dialog = screen.getByRole('dialog', { name: 'Leave this page?' })
    expect(await getAxeViolations(view.container)).toEqual([])
    expect(within(dialog).getByRole('button', { name: 'Stay' })).toHaveFocus()
  })

  it('reports the current block through the probe', async () => {
    const view = renderGuarded(null)
    expect(screen.getByTestId('nav-guard-blocked')).toHaveTextContent('clear')

    view.rerender(
      <MemoryRouter initialEntries={['/']}>
        <NavGuardProvider>
          <Routes>
            <Route path="/" element={<GuardedStartPage message="The analysis in progress" />} />
            <Route path="/other" element={<OtherPage />} />
          </Routes>
          <BlockedProbe />
        </NavGuardProvider>
      </MemoryRouter>,
    )

    expect(screen.getByTestId('nav-guard-blocked')).toHaveTextContent('The analysis in progress')
  })
})

describe('nav guard: tab close', () => {
  function fireBeforeUnload(): BeforeUnloadEvent {
    // jsdom makes BeforeUnloadEvent an illegal constructor, so a plain cancelable Event is
    // dispatched and the cast only says: this carries the string returnValue a real browser has.
    const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent
    // jsdom's legacy slot is a boolean; a real beforeunload event's is a writable string.
    Object.defineProperty(event, 'returnValue', {
      value: '',
      writable: true,
      configurable: true,
    })
    window.dispatchEvent(event)
    return event
  }

  it('arms beforeunload with the same sentence while work is pending', () => {
    renderGuarded('The unsaved bug report')

    const event = fireBeforeUnload()

    expect(event.defaultPrevented).toBe(true)
    expect(event.returnValue).toBe('Leave this page? The unsaved bug report will be lost.')
  })

  it('never arms beforeunload when nothing is pending', () => {
    renderGuarded(null)

    const event = fireBeforeUnload()

    expect(event.defaultPrevented).toBe(false)
    expect(event.returnValue).toBe('')
  })

  it('disarms beforeunload after the pending work is registered away', () => {
    const view = renderGuarded('The unsaved bug report')
    expect(fireBeforeUnload().defaultPrevented).toBe(true)

    view.rerender(
      <MemoryRouter initialEntries={['/']}>
        <NavGuardProvider>
          <Routes>
            <Route path="/" element={<GuardedStartPage message={null} />} />
            <Route path="/other" element={<OtherPage />} />
          </Routes>
          <BlockedProbe />
        </NavGuardProvider>
      </MemoryRouter>,
    )

    expect(fireBeforeUnload().defaultPrevented).toBe(false)
  })
})

describe('nav guard: bug form', () => {
  function renderAt(path: string) {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    )
  }

  it('prompts before the sidebar leaves a dirty bug form and Stay preserves the draft', async () => {
    const user = userEvent.setup()
    renderAt('/bugs/new')

    await user.type(screen.getByLabelText('Title'), 'Export writes an empty file')
    await user.click(screen.getByRole('link', { name: 'Bug log' }))

    const dialog = screen.getByRole('dialog', { name: 'Leave this page?' })
    expect(within(dialog).getByText('The unsaved bug report will be lost.')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Stay' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByLabelText('Title')).toHaveValue('Export writes an empty file')
    expect(screen.queryByRole('heading', { name: 'Bug log', level: 1 })).toBeNull()
  })

  it('leaves through the dialog when confirmed', async () => {
    const user = userEvent.setup()
    renderAt('/bugs/new')

    await user.type(screen.getByLabelText('Title'), 'Export writes an empty file')
    await user.click(screen.getByRole('link', { name: 'Bug log' }))
    await user.click(
      within(screen.getByRole('dialog', { name: 'Leave this page?' })).getByRole('button', {
        name: 'Leave',
      }),
    )

    expect(screen.getByRole('heading', { name: 'Bug log', level: 1 })).toBeInTheDocument()
  })

  it('never prompts on a clean form', async () => {
    const user = userEvent.setup()
    renderAt('/bugs/new')

    await user.click(screen.getByRole('link', { name: 'Bug log' }))

    expect(screen.getByRole('heading', { name: 'Bug log', level: 1 })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('prompts on the form cancel link while the draft is dirty', async () => {
    const user = userEvent.setup()
    renderAt('/bugs/new')

    await user.type(screen.getByLabelText('Title'), 'Draft being written')
    // The form renders a header and a footer Cancel link; both are guarded equally.
    const [cancelLink] = screen.getAllByRole('link', { name: 'Cancel' })
    await user.click(cancelLink)

    const dialog = screen.getByRole('dialog', { name: 'Leave this page?' })
    expect(within(dialog).getByText('The unsaved bug report will be lost.')).toBeInTheDocument()
  })
})
