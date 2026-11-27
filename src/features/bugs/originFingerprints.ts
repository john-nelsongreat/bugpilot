import type { Bug } from './types'

/**
 * AN-2: the report's link back to the analyzer findings it was filed from.
 *
 * `originFingerprints` is derived data, not user input: it never goes through `BugDraft` or
 * `FIELD_LIMITS`, and it is absent on every report filed before the field existed. These two
 * helpers are the only places that read or write it, so the whitelist in `storage.ts` and the
 * normaliser in `exportImport.ts` cannot drift apart on what counts as valid.
 */

/**
 * Reads a stored or imported `originFingerprints` value. Absent, non-array, or any non-string or
 * empty entry reads as `null`, which callers treat exactly like a missing field (no recorded
 * links) rather than rejecting the report: the links are derived, so losing them loses nothing the
 * user typed. Duplicates are collapsed; a fingerprint's position carries no meaning.
 */
export function parseOriginFingerprints(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const fingerprints: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry === '') return null
    if (!fingerprints.includes(entry)) fingerprints.push(entry)
  }
  return fingerprints
}

/**
 * Returns the report with the given findings' fingerprints recorded on it, without mutating the
 * report. The deferred filing UI (#80-CORR) calls this when a bug is filed from findings; a report
 * with nothing new to record is returned as the same object, so callers can compare by identity.
 */
export function withOriginFingerprints(
  bug: Bug,
  findings: readonly { fingerprint: string }[],
): Bug {
  const merged = [...(bug.originFingerprints ?? [])]
  let changed = false
  for (const finding of findings) {
    if (!merged.includes(finding.fingerprint)) {
      merged.push(finding.fingerprint)
      changed = true
    }
  }
  if (!changed) return bug
  return { ...bug, originFingerprints: merged }
}
