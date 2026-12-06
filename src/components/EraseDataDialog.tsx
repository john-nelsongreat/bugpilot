import { useEffect, useRef } from 'react'
import { AlertTriangle, CheckCircle2, Eraser, ShieldCheck, X } from 'lucide-react'
import {
  describeRetention,
  entriesClearedByErase,
  type EraseReport,
} from '../features/privacy/storageCore'

/**
 * The user-facing half of D7 (GAP-07). `clearAllBugPilotData()` was already correct and already
 * tested; nothing in the app could reach it.
 *
 * Two things this dialog is required to get right, and the reason the copy is generated from the
 * registry rather than written by hand: it must *state its scope* (R-15) and it must show the
 * post-erasure verification (R-16). Handwritten prose about which keys go would drift the moment a
 * store is added, and a scope claim that has drifted is worse than no claim — the user would erase
 * believing something else happened. So the list of removed entries is `entriesClearedByErase()`,
 * and the list of what stays is every other registered entry.
 */

interface EraseDataDialogProps {
  open: boolean
  /** Null until the user has confirmed. After that, whatever the storage core actually reported. */
  report: EraseReport | null
  error: string | null
  onCancel: () => void
  onConfirm: () => void
  /** Called only when the erase was verified. Defaults to a real reload; tests pass a spy. */
  onReload?: () => void
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function scopeLabel(key: string, prefix: boolean): string {
  return prefix ? `${key}*` : key
}

export function EraseDataDialog({
  open,
  report,
  error,
  onCancel,
  onConfirm,
  onReload,
}: EraseDataDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    primaryRef.current?.focus()
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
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
  }, [open, onCancel, report])

  if (!open) return null

  const cleared = entriesClearedByErase()
  const retained = describeRetention()
  const complete = report?.complete === true
  // `complete` already requires a fully recorded marker, so a report that proved every store empty
  // without being complete is the one state where the erase happened and its record did not. Calling
  // that "Erased and verified" is the dishonesty this round exists to remove: the data is genuinely
  // gone, but nothing guarantees the demo workspace stays gone, and the user has to be told which of
  // the two they are looking at.
  const markerUnconfirmed = report !== null && report.marker !== 'written'
  const recordedNotConfirmed = report !== null && report.verified && !complete

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel()
      }}
    >
      <div
        className="dialog dialog--erase"
        role="dialog"
        aria-modal="true"
        aria-labelledby="erase-dialog-title"
        aria-describedby="erase-dialog-description"
        ref={dialogRef}
      >
        <button
          type="button"
          className="icon-button dialog-close"
          aria-label="Close dialog"
          onClick={onCancel}
        >
          <X size={18} aria-hidden="true" />
        </button>

        <span className="dialog-icon" aria-hidden="true">
          {complete ? (
            <CheckCircle2 size={22} />
          ) : markerUnconfirmed ? (
            <AlertTriangle size={22} />
          ) : (
            <Eraser size={22} />
          )}
        </span>

        {report ? (
          <>
            <h2 id="erase-dialog-title">
              {complete
                ? 'Erased and verified'
                : recordedNotConfirmed
                  ? 'Data erased, but the erase was not recorded'
                  : 'Erase was not completed'}
            </h2>
            {/* role=status on the summary, not on the list: an explicit role would replace the list
                semantics, and the per-store rows are the part that benefits from being a list. */}
            <p
              id="erase-dialog-description"
              className="dialog-copy"
              role="status"
            >
              {complete
                ? `Every one of the ${report.stores.length} storage entries BugPilot owns was read back after removal and found empty. ${report.foreignKeys === 0 ? 'Nothing belonging to another app was touched.' : `${report.foreignKeys} unregistered bugpilot-named ${report.foreignKeys === 1 ? 'key was' : 'keys were'} left exactly where they are, because they are not BugPilot's to delete.`}`
                : recordedNotConfirmed
                  ? `All ${report.stores.length} storage entries BugPilot owns were read back after removal and found empty, so your reports are gone from this browser. What did not finish is the record that says so: ${report.marker === 'partial' ? 'this browser confirmed the erase marker in one storage area and not in the other' : 'this browser refused the erase marker outright'}. That marker is the only thing that tells BugPilot you erased rather than never arrived, so the sample workspace may come back the next time this page loads. None of your own data returns with it.`
                  : 'BugPilot only says "erased" when it has read the stores back. It could not do that here, so treat the data as still present.'}
            </p>

            <ul className="erase-results" aria-label="Post-erasure verification">
              {report.stores.map((store) => (
                <li className={`erase-result erase-result--${store.verdict}`} key={`${store.medium}:${store.key}`}>
                  <code>{store.key}</code>
                  <span>{store.message}</span>
                </li>
              ))}
            </ul>

            {report.failures.length > 0 ||
            report.unverifiable.length > 0 ||
            markerUnconfirmed ? (
              <p className="field-error dialog-error" role="alert">
                {report.failures.length > 0
                  ? `Still holding data: ${report.failures.join(', ')}. `
                  : ''}
                {report.unverifiable.length > 0
                  ? `Could not be confirmed: ${report.unverifiable.join(', ')}. `
                  : ''}
                {/* The marker is a separate failure from the stores: an erase can empty every entry and
                    still leave nothing behind that keeps the samples from returning. It used to be
                    reported only alongside a store failure, so the half-written case had no alert at all. */}
                {markerUnconfirmed
                  ? report.verified
                    ? 'The erase marker could not be fully confirmed, so the guard that keeps the demo workspace from returning may not survive a reload.'
                    : report.marker === 'partial'
                      ? 'Part of this browser also refused to record the erasure, so sample reports may come back on the next visit.'
                      : 'This browser also refused to record the erasure, so sample reports may come back on the next visit.'
                  : ''}
              </p>
            ) : null}

            <div className="dialog-actions">
              <button type="button" className="button button--secondary" onClick={onCancel}>
                Close
              </button>
              {complete ? (
                <button
                  type="button"
                  className="button button--primary"
                  ref={primaryRef}
                  onClick={() => (onReload ? onReload() : window.location.reload())}
                >
                  Reload to see the empty workspace
                </button>
              ) : (
                <button type="button" className="button button--danger" ref={primaryRef} onClick={onConfirm}>
                  <AlertTriangle size={16} aria-hidden="true" />
                  Try again
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <h2 id="erase-dialog-title">Erase all BugPilot data?</h2>
            <p id="erase-dialog-description" className="dialog-copy">
              This deletes the following browser entries belonging to BugPilot. Nothing is sent
              anywhere, because there is nowhere to send it to — and deleting these entries cannot be
              undone.
            </p>

            <ul className="erase-scope-list" aria-label="What this erases">
              {cleared.map((entry) => (
                <li key={`${entry.medium}:${entry.key}`}>
                  <code>{scopeLabel(entry.key, entry.prefix)}</code>
                  <span>
                    {entry.kind === 'staging'
                      ? 'staged export bytes'
                      : entry.kind === 'app-noise'
                        ? 'throwaway app state'
                        : 'saved report data'}
                  </span>
                </li>
              ))}
            </ul>

            <p className="dialog-copy">
              Kept: your theme, the session-only setting, and every entry that is not registered as
              BugPilot's own. This control never calls a bulk clear, so other apps sharing this
              browser origin keep their data.
            </p>

            <div className="erase-retention">
              <h3>
                <ShieldCheck size={15} aria-hidden="true" />
                How long the data you are about to erase has lived
              </h3>
              <ul>
                {retained.map((row) => (
                  <li key={row.scope}>
                    <span>{row.scope}</span> — {row.statement}
                  </li>
                ))}
              </ul>
            </div>

            {error ? (
              <p className="field-error dialog-error" role="alert">
                {error}
              </p>
            ) : null}

            <div className="dialog-actions">
              <button type="button" className="button button--secondary" onClick={onCancel} ref={primaryRef}>
                Cancel
              </button>
              <button type="button" className="button button--danger" onClick={onConfirm}>
                <Eraser size={16} aria-hidden="true" />
                Erase everything
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
