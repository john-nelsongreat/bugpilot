import { useEffect, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { GuardedLink, GuardedNavLink } from './NavGuard'
import {
  AlertTriangle,
  Bug,
  ClipboardList,
  Eraser,
  FileSearch,
  FolderTree,
  Info,
  LayoutDashboard,
  Moon,
  Plus,
  Stethoscope,
  Sun,
} from 'lucide-react'
import { getRouteTitle } from '../app/routeTitle'
import { useWorkspace } from '../app/useWorkspace'
import { eraseAllBugPilotData, type EraseReport } from '../features/privacy/storageCore'
import { getFooterPageKey } from '../features/footer/footerJoke'
import { useTheme } from '../features/theme/useTheme'
import { EraseDataDialog } from './EraseDataDialog'
import { FooterJoke } from './FooterJoke'
import { Toast } from './Toast'

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/workspace', label: 'Workspace', icon: FolderTree, end: false },
  { to: '/bugs', label: 'Bug log', icon: ClipboardList, end: false },
  { to: '/assistant', label: 'Assistant', icon: Stethoscope, end: false },
  { to: '/analyze', label: 'Analyze code', icon: FileSearch, end: false },
] as const

type AppLayoutProps = {
  footerJokeRandom?: () => number
  footerJokeIntervalMs?: number
  /** Injected so a test can prove the verified path reaches a reload instead of trusting it. */
  reload?: () => void
}

export function AppLayout({
  footerJokeRandom,
  footerJokeIntervalMs,
  reload,
}: AppLayoutProps = {}) {
  const { bugs, seeded, issue, toast, dismissToast } = useWorkspace()
  const { theme, toggleTheme } = useTheme()
  const location = useLocation()
  const footerPageKey = getFooterPageKey(location.pathname)
  const routeTitle = getRouteTitle(location.pathname, bugs)
  const nextTheme = theme === 'dark' ? 'light' : 'dark'
  const themeLabel = `Switch to ${nextTheme} theme`
  const [announcement, setAnnouncement] = useState('')
  const [eraseOpen, setEraseOpen] = useState(false)
  const [eraseReport, setEraseReport] = useState<EraseReport | null>(null)
  const [eraseError, setEraseError] = useState<string | null>(null)
  const announcedPath = useRef<string | null>(null)

  function confirmErase() {
    setEraseError(null)
    try {
      // The result is whatever the storage core measured, never an assumption that removal worked.
      setEraseReport(eraseAllBugPilotData())
    } catch (error) {
      setEraseReport(null)
      setEraseError(
        `The browser refused to erase (${error instanceof Error ? error.message : 'unknown error'}). Nothing was claimed as deleted.`,
      )
    }
  }

  function closeErase() {
    setEraseOpen(false)
    setEraseReport(null)
    setEraseError(null)
  }

  useEffect(() => {
    document.title = routeTitle
  }, [routeTitle])

  useEffect(() => {
    const previousPath = announcedPath.current
    announcedPath.current = location.pathname

    if (previousPath === null || previousPath === location.pathname) return
    setAnnouncement(routeTitle)
  }, [location.pathname, routeTitle])

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <p
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-label="Current page"
      >
        {announcement}
      </p>

      <aside className="sidebar">
        <div className="sidebar-header">
          <GuardedLink to="/" className="brand" aria-label="BugPilot home">
            <span className="brand-mark" aria-hidden="true">
              <Bug size={21} strokeWidth={2.1} />
            </span>
            <span className="brand-word">BugPilot</span>
          </GuardedLink>

          <button
            type="button"
            className="theme-toggle"
            onClick={toggleTheme}
            aria-label={themeLabel}
            title={themeLabel}
          >
            {theme === 'dark' ? (
              <Sun size={18} aria-hidden="true" />
            ) : (
              <Moon size={18} aria-hidden="true" />
            )}
          </button>
        </div>

        <nav className="primary-nav" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            return (
              <GuardedNavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  isActive ? 'nav-link is-active' : 'nav-link'
                }
              >
                <Icon size={18} aria-hidden="true" />
                <span>{item.label}</span>
              </GuardedNavLink>
            )
          })}
        </nav>

        <GuardedLink to="/bugs/new" className="button button--primary sidebar-action">
          <Plus size={17} aria-hidden="true" />
          Report a bug
        </GuardedLink>

        <div className="sidebar-footer">
          <p className="local-note">
            <span className="local-dot" aria-hidden="true" />
            Local-only workspace
          </p>
          <p className="local-copy">
            Reports stay in this browser. Nothing is uploaded.
          </p>
          <button
            type="button"
            className="button button--danger-ghost sidebar-erase"
            onClick={() => {
              setEraseReport(null)
              setEraseError(null)
              setEraseOpen(true)
            }}
          >
            <Eraser size={15} aria-hidden="true" />
            Erase all BugPilot data
          </button>
        </div>
      </aside>

      <div className="content-column">
        <main id="main-content" className="main-content" tabIndex={-1}>
          {issue ? (
            <div className="notice notice--alert" role="alert">
              <AlertTriangle size={20} aria-hidden="true" />
              <div>
                <strong>Saved data needs attention</strong>
                <p>{issue.message}</p>
              </div>
            </div>
          ) : null}

          {seeded ? (
            <div className="notice notice--sample" role="status">
              <Info size={20} aria-hidden="true" />
              <div>
                <strong>Sample workspace loaded.</strong>
                <p>
                  These fictional reports are here so you can try the workflow.
                  Edit or delete them whenever you like.
                </p>
              </div>
            </div>
          ) : null}

          <Outlet />
        </main>

        <footer className="content-footer">
          <span>BugPilot</span>
          <span className="footer-rule" aria-hidden="true" />
          <span>Local bug log · no account, no network</span>
          <FooterJoke
            key={`${footerPageKey}:${location.key}`}
            pageKey={footerPageKey}
            random={footerJokeRandom}
            intervalMs={footerJokeIntervalMs}
          />
        </footer>
      </div>

      {toast ? <Toast toast={toast} onDismiss={dismissToast} /> : null}

      <EraseDataDialog
        open={eraseOpen}
        report={eraseReport}
        error={eraseError}
        onCancel={closeErase}
        onConfirm={confirmErase}
        onReload={reload}
      />
    </div>
  )
}
