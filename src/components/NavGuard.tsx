import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import type { LinkProps, NavLinkProps } from 'react-router-dom'
import { AlertTriangle, X } from 'lucide-react'
import { NavGuardContext, type NavGuardValue } from './useNavGuard'

/**
 * #80-NAV. The app declares <Routes>, so react-router's data-router blocker APIs are unavailable
 * and the guard is enforced at the link layer: pages register "what is in progress" messages, the
 * guarded links consult the registry on click, and a beforeunload listener arms tab-close with the
 * same sentence. The two mechanisms never fire together — a link click is handled in-app only.
 */

export function NavGuardProvider({ children }: { children: ReactNode }) {
  const messagesRef = useRef<Map<string, string>>(new Map())
  const [version, setVersion] = useState(0)
  const [pending, setPending] = useState<{ to: string; message: string } | null>(null)
  const navigate = useNavigate()

  const firstMessage = useCallback((): string | null => {
    const first = messagesRef.current.values().next()
    return first.done ? null : first.value
  }, [])

  const register = useCallback(
    (key: string, message: string | null) => {
      if (message === null) {
        if (!messagesRef.current.delete(key)) return
      } else {
        if (messagesRef.current.get(key) === message) return
        messagesRef.current.set(key, message)
      }
      setVersion((current) => current + 1)
    },
    [],
  )

  const intercept = useCallback(
    (to: string) => {
      const message = firstMessage()
      if (message === null) return false
      setPending({ to, message })
      return true
    },
    [firstMessage],
  )

  useEffect(() => {
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      const message = firstMessage()
      if (message === null) return
      event.preventDefault()
      event.returnValue = `Leave this page? ${message} will be lost.`
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [firstMessage])

  const value = useMemo(
    () => ({ register, intercept, firstMessage, version }),
    [register, intercept, firstMessage, version],
  )

  function stay() {
    setPending(null)
  }

  function leave() {
    const to = pending?.to
    setPending(null)
    if (to) navigate(to)
  }

  return (
    <NavGuardContext.Provider value={value}>
      {children}
      <LeavePageDialog pending={pending} onStay={stay} onLeave={leave} />
    </NavGuardContext.Provider>
  )
}

function interceptClick(
  guard: NavGuardValue,
  to: string,
  event: MouseEvent<HTMLAnchorElement>,
  userOnClick?: (event: MouseEvent<HTMLAnchorElement>) => void,
): void {
  userOnClick?.(event)
  if (event.defaultPrevented) return
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  if (guard.intercept(to)) event.preventDefault()
}

export function GuardedLink({ to, onClick, ...rest }: LinkProps) {
  const guard = useContext(NavGuardContext)
  if (!guard) return <Link to={to} onClick={onClick} {...rest} />
  return (
    <Link
      to={to}
      {...rest}
      onClick={(event) => interceptClick(guard, String(to), event, onClick)}
    />
  )
}

export function GuardedNavLink({ to, onClick, ...rest }: NavLinkProps) {
  const guard = useContext(NavGuardContext)
  if (!guard) return <NavLink to={to} onClick={onClick} {...rest} />
  return (
    <NavLink
      to={to}
      {...rest}
      onClick={(event) => interceptClick(guard, String(to), event, onClick)}
    />
  )
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function LeavePageDialog({
  pending,
  onStay,
  onLeave,
}: {
  pending: { to: string; message: string } | null
  onStay: () => void
  onLeave: () => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const stayRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!pending) return

    stayRef.current?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onStay()
        return
      }

      if (event.key !== 'Tab' || !dialogRef.current) return

      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (focusable.length === 0) return

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement

      if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [pending, onStay])

  if (!pending) return null

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onStay()
      }}
    >
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="nav-guard-dialog-title"
        aria-describedby="nav-guard-dialog-description"
        ref={dialogRef}
      >
        <button
          type="button"
          className="icon-button dialog-close"
          aria-label="Close dialog"
          onClick={onStay}
        >
          <X size={18} aria-hidden="true" />
        </button>

        <span className="dialog-icon" aria-hidden="true">
          <AlertTriangle size={22} />
        </span>
        <h2 id="nav-guard-dialog-title">Leave this page?</h2>
        <p id="nav-guard-dialog-description" className="dialog-copy">
          {pending.message} will be lost.
        </p>

        <div className="dialog-actions">
          <button
            type="button"
            className="button button--secondary"
            onClick={onStay}
            ref={stayRef}
          >
            Stay
          </button>
          <button type="button" className="button button--danger" onClick={onLeave}>
            Leave
          </button>
        </div>
      </div>
    </div>
  )
}
