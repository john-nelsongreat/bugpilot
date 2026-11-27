import { describe, expect, it } from 'vitest'
import { makeBug } from '../../../test/factories'
import { correlateFindings } from './view'

const FP_A = 'a'.repeat(64)
const FP_B = 'b'.repeat(64)
const FP_C = 'c'.repeat(64)

function finding(id: string, fingerprint: string) {
  return { id, fingerprint }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

describe('the four seeded scenarios from PLAN-01', () => {
  it('files a finding then rescans: ALREADY-FILED with the report id', () => {
    const bugs = [
      makeBug({ id: 'ticket-1', status: 'Open', originFingerprints: [FP_A] }),
    ]

    const view = correlateFindings([finding('f-1', FP_A), finding('f-2', FP_B)], bugs)

    expect(view.items).toEqual([
      { findingId: 'f-1', fingerprint: FP_A, status: 'ALREADY-FILED', bugId: 'ticket-1' },
      { findingId: 'f-2', fingerprint: FP_B, status: 'NEW', bugId: null },
    ])
    expect(view.summary).toEqual({ new: 1, alreadyFiled: 1, regressed: 0 })
  })

  it('removes the defect: the view makes no claim about the absent finding', () => {
    const bugs = [
      makeBug({ id: 'ticket-1', status: 'Open', originFingerprints: [FP_A] }),
    ]

    const view = correlateFindings([finding('f-2', FP_B)], bugs)

    expect(view.items).toEqual([
      { findingId: 'f-2', fingerprint: FP_B, status: 'NEW', bugId: null },
    ])
    expect(view.items.some((item) => item.bugId === 'ticket-1')).toBe(false)
    expect(view.summary).toEqual({ new: 1, alreadyFiled: 0, regressed: 0 })
  })

  it('brings the defect back after the report was Resolved: REGRESSED with the report id', () => {
    const bugs = [
      makeBug({ id: 'ticket-1', status: 'Resolved', originFingerprints: [FP_A] }),
      makeBug({ id: 'ticket-2', status: 'Closed', originFingerprints: [FP_B] }),
    ]

    const view = correlateFindings([finding('f-1', FP_A), finding('f-2', FP_B)], bugs)

    expect(view.items.map((item) => `${item.status} ${item.bugId}`)).toEqual([
      'REGRESSED ticket-1',
      'REGRESSED ticket-2',
    ])
    expect(view.summary).toEqual({ new: 0, alreadyFiled: 0, regressed: 2 })
  })

  it('a report whose finding never reappears makes no claim', () => {
    const bugs = [
      makeBug({ id: 'ticket-3', status: 'Resolved', originFingerprints: [FP_C] }),
    ]

    const view = correlateFindings([finding('f-1', FP_A), finding('f-2', FP_B)], bugs)

    expect(view.items.map((item) => item.status)).toEqual(['NEW', 'NEW'])
    expect(view.items.map((item) => item.bugId)).toEqual([null, null])
    expect(view.summary).toEqual({ new: 2, alreadyFiled: 0, regressed: 0 })
  })
})

describe('the stated limitation', () => {
  /**
   * The view cannot see absence: nothing records that a finding was missing on an earlier scan.
   * So a defect removed and reintroduced while its report stayed Open is ALREADY-FILED, not
   * REGRESSED. This is the honest v1 reading; the other scenario (report marked Resolved) is the
   * one above that reads REGRESSED. Both names are pinned so neither is lost.
   */
  it('reads ALREADY-FILED, not REGRESSED, when the report stayed Open through the absence', () => {
    const bugs = [
      makeBug({ id: 'still-open', status: 'Open', originFingerprints: [FP_A] }),
    ]

    const view = correlateFindings([finding('f-1', FP_A)], bugs)

    expect(view.items[0]?.status).toBe('ALREADY-FILED')
    expect(view.summary.regressed).toBe(0)
  })
})

describe('determinism with several reports on one fingerprint', () => {
  it('picks the earliest createdAt, then the smaller id, whatever the array order', () => {
    const older = makeBug({
      id: 'bug-z',
      status: 'Open',
      createdAt: '2026-01-01T00:00:00.000Z',
      originFingerprints: [FP_A],
    })
    const newer = makeBug({
      id: 'bug-a',
      status: 'Resolved',
      createdAt: '2026-02-01T00:00:00.000Z',
      originFingerprints: [FP_A],
    })

    const first = correlateFindings([finding('f-1', FP_A)], [newer, older])
    const second = correlateFindings([finding('f-1', FP_A)], [older, newer])

    expect(first).toEqual(second)
    expect(first.items[0]?.bugId).toBe('bug-z')
    expect(first.items[0]?.status).toBe('ALREADY-FILED')
  })

  it('breaks a createdAt tie by id', () => {
    const sameTime = '2026-03-01T00:00:00.000Z'
    const bugB = makeBug({
      id: 'bug-b',
      status: 'Open',
      createdAt: sameTime,
      originFingerprints: [FP_A],
    })
    const bugA = makeBug({
      id: 'bug-a',
      status: 'Resolved',
      createdAt: sameTime,
      originFingerprints: [FP_A],
    })

    const view = correlateFindings([finding('f-1', FP_A)], [bugB, bugA])

    expect(view.items[0]?.bugId).toBe('bug-a')
    expect(view.items[0]?.status).toBe('REGRESSED')
  })
})

describe('purity', () => {
  it('leaves frozen findings and reports byte-identical', () => {
    const findings = deepFreeze([finding('f-1', FP_A), finding('f-2', FP_B)])
    const bugs = deepFreeze([
      makeBug({ id: 'ticket-1', status: 'Resolved', originFingerprints: [FP_A, FP_B] }),
      makeBug({ id: 'ticket-2', status: 'Open', originFingerprints: [FP_A] }),
    ])
    const findingsBefore = JSON.stringify(findings)
    const bugsBefore = JSON.stringify(bugs)

    const view = correlateFindings(findings, bugs)

    expect(JSON.stringify(findings)).toBe(findingsBefore)
    expect(JSON.stringify(bugs)).toBe(bugsBefore)
    expect(view.items).toHaveLength(findings.length)
    const { new: fresh, alreadyFiled, regressed } = view.summary
    expect(fresh + alreadyFiled + regressed).toBe(findings.length)
  })

  it('reads a report with no recorded links as carrying none', () => {
    const view = correlateFindings([finding('f-1', FP_A)], [makeBug({ id: 'plain' })])

    expect(view.items[0]).toEqual({
      findingId: 'f-1',
      fingerprint: FP_A,
      status: 'NEW',
      bugId: null,
    })
  })
})
