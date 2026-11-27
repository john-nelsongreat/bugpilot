import { describe, expect, it } from 'vitest'
import { makeBug } from '../../test/factories'
import { parseOriginFingerprints, withOriginFingerprints } from './originFingerprints'
import { updateBug } from './validation'

const FP_A = 'a'.repeat(64)
const FP_B = 'b'.repeat(64)

describe('parseOriginFingerprints', () => {
  it('reads a valid list, collapsing duplicates and keeping the first position', () => {
    expect(parseOriginFingerprints([FP_B, FP_A, FP_B])).toEqual([FP_B, FP_A])
    expect(parseOriginFingerprints([])).toEqual([])
  })

  it.each([
    ['a string', 'not-a-list'],
    ['a list with a non-string', [FP_A, 3]],
    ['a list with an empty string', ['']],
    ['a list with null', [null]],
  ])('reads %s as absent', (_label, value) => {
    expect(parseOriginFingerprints(value)).toBeNull()
  })
})

describe('withOriginFingerprints', () => {
  it('records the findings a report is filed from without mutating it', () => {
    const bug = makeBug({ id: 'file-from', originFingerprints: [FP_A] })

    const filed = withOriginFingerprints(bug, [{ fingerprint: FP_B }, { fingerprint: FP_A }])

    expect(filed.originFingerprints).toEqual([FP_A, FP_B])
    expect(bug.originFingerprints).toEqual([FP_A])
  })

  it('returns the same report when there is nothing new to record', () => {
    const bug = makeBug({ id: 'unchanged' })
    expect(withOriginFingerprints(bug, [])).toBe(bug)

    const filed = makeBug({ id: 'already-filed', originFingerprints: [FP_A] })
    expect(withOriginFingerprints(filed, [{ fingerprint: FP_A }])).toBe(filed)
  })
})

describe('editing a report keeps its origin links', () => {
  it('preserves origin fingerprints through the real update path', () => {
    const existing = makeBug({ id: 'kept-through-edit', originFingerprints: [FP_A, FP_B] })

    const updated = updateBug(existing, existing, '2026-11-27T12:00:00.000Z')

    expect(updated.originFingerprints).toEqual([FP_A, FP_B])
    expect(updated.updatedAt).toBe('2026-11-27T12:00:00.000Z')
    // The saved report owns its array: a later edit of one must not reach the other.
    expect(updated.originFingerprints).not.toBe(existing.originFingerprints)
  })

  it('does not add the key to a report that has none', () => {
    const existing = makeBug({ id: 'no-links' })
    expect('originFingerprints' in updateBug(existing, existing)).toBe(false)
  })
})
