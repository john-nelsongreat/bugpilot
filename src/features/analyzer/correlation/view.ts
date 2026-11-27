import type { Bug, BugStatus } from '../../bugs/types'

/**
 * AN-2: does this finding already have a ticket?
 *
 * A pure function of the current findings and the stored reports. It is a derived view — it never
 * writes to a finding, a report or storage, and deleting this module would leave the rest of the
 * app behaving exactly as before (PLAN-01's rollback note).
 *
 * What `status` means, stated rather than discovered later:
 * - `ALREADY-FILED` — the finding's fingerprint is on a report that is `Open` or `In Progress`.
 * - `REGRESSED` — the fingerprint is on a report the user marked `Resolved` or `Closed`, yet the
 *   finding is back. That is what a user means by "I closed that and it's back".
 * - `NEW` — no report carries the fingerprint.
 *
 * The limitation that follows from that definition: this function cannot see that a defect was
 * *absent* on an earlier scan, because nothing records absence. A defect removed and reintroduced
 * while its report stayed `Open` therefore reads `ALREADY-FILED`, not `REGRESSED`. v1 does not
 * invent an absence log to close that gap (that would be a storage change; this item is view-only),
 * and a test names the scenario explicitly.
 *
 * Identity is already EOL-invariant (AN-1's `norm-crlf` pin), so fingerprints are compared as
 * stored. Re-normalising before matching would double-normalise and break AN-1's contract.
 */

export const CORRELATION_STATUSES = ['NEW', 'ALREADY-FILED', 'REGRESSED'] as const
export type CorrelationStatus = (typeof CORRELATION_STATUSES)[number]

export interface FindingCorrelation {
  /** The report finding this entry describes (`AnalyzerFinding.id`). */
  findingId: string
  fingerprint: string
  status: CorrelationStatus
  /** The report the status was read from; `null` only for `NEW`. */
  bugId: string | null
}

export interface CorrelationSummary {
  new: number
  alreadyFiled: number
  regressed: number
}

export interface CorrelationView {
  /** One entry per input finding, in the findings' own order. */
  items: FindingCorrelation[]
  summary: CorrelationSummary
}

const CLOSED_STATUSES: readonly BugStatus[] = ['Resolved', 'Closed']

/**
 * Several reports may carry the same fingerprint (filed twice, or from two findings later merged).
 * The earliest is chosen, `createdAt` then `id`; a view that flickers between runs would blame the
 * wrong ticket. `Date.parse` is used rather than string comparison so offsets cannot reorder.
 */
function compareCandidates(left: Bug, right: Bug): number {
  const leftAt = Date.parse(left.createdAt)
  const rightAt = Date.parse(right.createdAt)
  if (leftAt !== rightAt) return leftAt - rightAt
  return left.id.localeCompare(right.id)
}

export function correlateFindings(
  findings: readonly { id: string; fingerprint: string }[],
  bugs: readonly Bug[],
): CorrelationView {
  const byFingerprint = new Map<string, Bug[]>()
  for (const bug of bugs) {
    for (const fingerprint of bug.originFingerprints ?? []) {
      const candidates = byFingerprint.get(fingerprint)
      if (candidates) candidates.push(bug)
      else byFingerprint.set(fingerprint, [bug])
    }
  }

  const summary: CorrelationSummary = { new: 0, alreadyFiled: 0, regressed: 0 }
  const items = findings.map((finding): FindingCorrelation => {
    const candidates = byFingerprint.get(finding.fingerprint)
    if (!candidates || candidates.length === 0) {
      summary.new += 1
      return { findingId: finding.id, fingerprint: finding.fingerprint, status: 'NEW', bugId: null }
    }
    const chosen = [...candidates].sort(compareCandidates)[0] as Bug
    const status: CorrelationStatus = CLOSED_STATUSES.includes(chosen.status)
      ? 'REGRESSED'
      : 'ALREADY-FILED'
    if (status === 'REGRESSED') summary.regressed += 1
    else summary.alreadyFiled += 1
    return { findingId: finding.id, fingerprint: finding.fingerprint, status, bugId: chosen.id }
  })

  return { items, summary }
}
