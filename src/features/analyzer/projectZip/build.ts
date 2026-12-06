import { strToU8, zipSync } from 'fflate'
import { crc32, crc32Finish } from '../archive/crc32'
import { DEFAULT_ARCHIVE_LIMITS, type ArchiveLimits } from '../archive/limits'
import { normalizeEntryName, relativePathRefusal } from '../archive/paths'
import { reservedDeviceStem, verifyZipArchive, type ZipExpectedEntry, type ZipVerificationReport } from '../archive/verify'
import { escapeMarkdown, sanitizeForDisplay } from '../sanitize/display'

/**
 * The complete-project archive.
 *
 * `cleanExport/` writes the files the analysis kept as *text*, re-encoded from that text. That is the
 * right shape for a patch-style handoff and the wrong shape for "here is your project back": the app
 * never holds the bytes of a binary, an ignored folder, an oversized file or `.git`, and re-encoding
 * decoded text is only byte-identical to the original by luck of the encoding. This module takes the
 * opposite contract — **every byte comes from the file itself, and a member is only rewritten when the
 * bytes on disk still match the text the fix was proposed against** — and it refuses to hand the
 * archive to a caller until the independent verifier in `archive/verify.ts` has inflated every member
 * and agreed with its checksum.
 */

/** The honesty statement travels inside the archive, in the house style of `MANIFEST.md`. */
export const PROJECT_ZIP_MANIFEST_NAME = 'BUGPILOT-EXPORT.md'

/** How many fallback names are probed when the project already owns the manifest name. */
const MANIFEST_NAME_PROBES = 20

/** Rows per exception list inside the manifest. Beyond it the count is stated, never guessed. */
const MANIFEST_LIST_ROWS = 200

export interface ProjectZipSourceFile {
  /** Project-relative path, "/" separated. Written as the archive entry name, verbatim. */
  path: string
  /** The size the browser announced. Compared with the bytes actually read, never trusted. */
  size?: number
  /** Reads the file's exact bytes. Called once per carried file. */
  read: () => Promise<Uint8Array>
}

/**
 * One requested correction. `expectedText` is the text the edit was built from, so the writer can
 * prove the file on disk still says that before it replaces anything: a project edited since the
 * upload, or stored in an encoding that does not round-trip through UTF-8, gets its original bytes
 * back instead of an edit applied to the wrong content.
 */
export interface ProjectZipCorrection {
  path: string
  expectedText: string
  correctedText: string
  ruleId?: string
  startLine?: number
  endLine?: number
  description?: string
}

/** A proposal the user did not select. Recorded so the archive states what it does not contain. */
export interface ProjectZipUnappliedProposal {
  file: string
  ruleId: string
  startLine: number
}

export interface ProjectZipInput {
  files: readonly ProjectZipSourceFile[]
  corrections?: readonly ProjectZipCorrection[]
  unappliedProposals?: readonly ProjectZipUnappliedProposal[]
  /** Set when the analysis itself stopped early; kept separate from archive completeness on purpose. */
  partial?: { message: string; analysedFiles: number; plannedFiles: number } | null
  generatedAt?: string
  limits?: ArchiveLimits
  signal?: AbortSignal
  /** Written into the manifest so a user can tell two downloads apart. */
  projectLabel?: string
}

export type ProjectZipMemberStatus = 'carried' | 'corrected' | 'unreadable' | 'over-budget' | 'withheld-name'

export interface ProjectZipException {
  path: string
  status: Exclude<ProjectZipMemberStatus, 'carried' | 'corrected'>
  reason: string
}

export interface ProjectZipSummary {
  /** The name the archive is offered under. */
  name: string
  /** The name the statement inside the archive actually got. Differs when the project owns the default. */
  manifestName: string
  archiveBytes: number
  inventoryFiles: number
  carried: number
  corrected: number
  /** True when every inventory file reached the archive. Says nothing about corrections. */
  everyFileCarried: boolean
  /** True when every requested correction was applied. False also for a zero-correction archive. */
  allCorrectionsApplied: boolean
  exceptions: readonly ProjectZipException[]
  correctionsWithheld: readonly { path: string; reason: string }[]
  /** Files whose bytes no longer match the size the browser announced at intake. */
  changedSinceIntake: number
  /** Proposals that exist but are not applied inside this archive. */
  unappliedProposals: number
  partialAnalysis: boolean
}

export interface ProjectZipReady {
  status: 'ready'
  file: { name: string; bytes: Uint8Array; mime: string }
  summary: ProjectZipSummary
  /** The text written into the archive as `summary.manifestName`. */
  manifest: string
  verification: ZipVerificationReport
}

export interface ProjectZipBlocked {
  status: 'blocked'
  message: string
  codes: readonly string[]
}

export type ProjectZipResult = ProjectZipReady | ProjectZipBlocked

export interface ProjectZipDeps {
  /**
   * Injectable for two reasons, not convenience: the mutation controls in the test file have to be
   * able to corrupt bytes *after* the manifest was assembled, which is the only way to prove the
   * verifier gate is load-bearing rather than decorative. Production leaves both unset.
   */
  write?: (entries: Record<string, Uint8Array>) => Uint8Array
  verify?: (bytes: Uint8Array, expected: readonly ZipExpectedEntry[], limits: ArchiveLimits, signal?: AbortSignal) => ZipVerificationReport
}

function blocked(message: string, codes: readonly string[] = []): ProjectZipBlocked {
  return { status: 'blocked', message, codes }
}

function digest(bytes: Uint8Array): number {
  return crc32Finish(crc32(bytes))
}

/**
 * A path that claims to sit outside the project means the inventory is not the inventory, so the
 * whole archive is refused rather than quietly dropping a member. A backslash or a reserved device
 * name is different: the file is real, and the *platform* is hostile to it, so it is withheld and
 * named. A NUL cannot survive any consumer's path handling and is not something a picker produces.
 */
function classifyName(rawPath: string, limits: ArchiveLimits): { ok: true; entry: string } | { ok: false; fatal: boolean; reason: string } {
  const nul = String.fromCharCode(0)
  if (rawPath.includes(nul)) {
    return { ok: false, fatal: true, reason: 'contains a NUL byte, which no consumer of the archive can represent as a file name' }
  }
  const refusal = relativePathRefusal(rawPath)
  if (refusal === 'path_traversal' || refusal === 'absolute_path' || refusal === 'drive_letter_path') {
    return { ok: false, fatal: true, reason: 'points outside the project' }
  }
  const entry = normalizeEntryName(rawPath)
  if (refusal === 'backslash_in_path') {
    return { ok: false, fatal: false, reason: 'the name contains a backslash, so an unpacking tool on Windows may write it somewhere other than where it names' }
  }
  if (strToU8(entry).length > limits.maxEntryNameBytes) {
    return { ok: false, fatal: false, reason: `the name is longer than the ${limits.maxEntryNameBytes}-byte ceiling the reader itself enforces` }
  }
  const device = reservedDeviceStem(entry)
  if (device !== null) {
    return { ok: false, fatal: false, reason: `the name "${device}" is a reserved Windows device name, so unpacking this archive would write a different file than the entry names` }
  }
  if (entry === '') {
    return { ok: false, fatal: true, reason: 'folds away to nothing as an entry name' }
  }
  return { ok: true, entry }
}

function listSection(title: string, rows: readonly string[], total: number): string[] {
  if (rows.length === 0) return []
  const lines = ['', `### ${title}`, '']
  for (const row of rows) lines.push(`- ${row}`)
  if (total > rows.length) lines.push(`- and ${total - rows.length} more (counted in the totals above, not listed here)`)
  return lines
}

/**
 * The statement the archive carries about itself. Written from the summary, so it cannot claim a
 * member that the build did not produce: the same principle as `types.ts` putting partial coverage in
 * the report's data rather than its prose.
 */
export function buildProjectZipManifest(
  summary: ProjectZipSummary,
  input: ProjectZipInput,
  applied: readonly ProjectZipCorrection[],
): string {
  const exceptions = summary.exceptions
  const grouped = (status: ProjectZipException['status']) =>
    exceptions.filter((row) => row.status === status)
  const rowsFor = (status: ProjectZipException['status']) =>
    grouped(status).slice(0, MANIFEST_LIST_ROWS).map((row) => `\`${escapeMarkdown(row.path)}\` — ${escapeMarkdown(row.reason)}`)

  const lines = [
    '# BugPilot project archive',
    '',
    input.projectLabel ? `Project: \`${escapeMarkdown(input.projectLabel)}\`` : 'Project: the folder you gave BugPilot.',
    input.generatedAt ? `Generated: ${escapeMarkdown(input.generatedAt)}` : 'Generated: in this browser tab.',
    '',
    'Built in this browser tab from the bytes of your own files. BugPilot did not write to your disk, ' +
      'did not re-encode the files it did not correct, and did not store this archive anywhere.',
    '',
    '## Corrections',
    '',
  ]

  if (summary.corrected === 0) {
    lines.push(
      '**NO CORRECTIONS ARE CONTAINED IN THIS ARCHIVE.** Every file inside it is the byte-for-byte original, ' +
        `including the ${summary.carried} file${summary.carried === 1 ? '' : 's'} BugPilot analysed. ` +
        'It is a copy of your project, not a fixed version of it.',
      '',
      'The file name says the same thing: `project-unchanged.zip`.',
    )
  } else {
    lines.push(
      `Corrections applied: **${summary.corrected}** file${summary.corrected === 1 ? '' : 's'}, ` +
        `${applied.length} proposed change${applied.length === 1 ? '' : 's'} inside them.`,
      '',
      'Every applied correction is listed below with its rule and line. Everything else in the archive is ' +
        'the byte-for-byte original, including files BugPilot never read.',
    )
  }

  // Outside both branches on purpose: a withheld edit is news even when nothing else was applied, and
  // a reader of the NO-CORRECTIONS text above would otherwise never learn an edit was refused.
  if (summary.correctionsWithheld.length > 0) {
    lines.push(
      '',
      `**Corrections withheld: ${summary.correctionsWithheld.length}.** Those files were left exactly as they are on disk, ` +
        'because their bytes no longer match the text the edit was built from, or because the edit changed nothing.',
      ...listSection(
        'Corrections not applied',
        summary.correctionsWithheld.slice(0, MANIFEST_LIST_ROWS).map((row) => `\`${escapeMarkdown(row.path)}\` — ${escapeMarkdown(row.reason)}`),
        summary.correctionsWithheld.length,
      ),
    )
  }

  if (summary.unappliedProposals > 0) {
    lines.push(
      '',
      '## Proposals BugPilot made that are NOT in this archive',
      '',
      `${summary.unappliedProposals} proposed change${summary.unappliedProposals === 1 ? '' : 's'} was not selected, ` +
        'so it is not applied here. BugPilot never applies a proposal by itself.',
    )
  }

  lines.push('', '## What is inside', '', '| | Count |', '| --- | ---: |',
    `| Files in the inventory | ${summary.inventoryFiles} |`,
    `| Files carried unchanged | ${summary.carried} |`,
    `| Files carried with a correction | ${summary.corrected} |`,
    `| Files that could not be read | ${grouped('unreadable').length} |`,
    `| Files over the size ceiling | ${grouped('over-budget').length} |`,
    `| Files withheld for an unsafe name | ${grouped('withheld-name').length} |`,
    // No "archive size" row: this text is a member of the archive it would describe, so any size it
    // printed would be the size before itself. The real byte count is in `summary.archiveBytes`.
  )

  lines.push(
    '',
    summary.everyFileCarried
      ? `**Every file in the inventory is in this archive.** ${summary.inventoryFiles} of ${summary.inventoryFiles}.`
      : `**THIS ARCHIVE IS NOT THE WHOLE PROJECT.** ${exceptions.length} file${exceptions.length === 1 ? '' : 's'} in the inventory could not be put inside it; each one is named below.`,
  )

  if (input.partial) {
    lines.push(
      '',
      `**PARTIAL ANALYSIS.** ${escapeMarkdown(input.partial.message)} ${input.partial.analysedFiles} of ${input.partial.plannedFiles} planned file(s) were analysed, ` +
        'so the corrections above are the ones BugPilot could propose from the part it read. The archive still holds your files as they are.',
    )
  }

  if (summary.changedSinceIntake > 0) {
    lines.push(
      '',
      `${summary.changedSinceIntake} file${summary.changedSinceIntake === 1 ? '' : 's'} reported a different size when read than at upload, ` +
        'so the project changed while this tab held it. Those files are carried as they are on disk now.',
    )
  }

  lines.push(
    ...listSection('Files that could not be read', rowsFor('unreadable'), grouped('unreadable').length),
    ...listSection('Files over the size ceiling', rowsFor('over-budget'), grouped('over-budget').length),
    ...listSection('Files withheld for an unsafe name', rowsFor('withheld-name'), grouped('withheld-name').length),
  )

  if (applied.length > 0) {
    lines.push(
      '',
      '## Corrections in this archive',
      '',
      '| File | Line | Rule |',
      '| --- | --- | --- |',
    )
    for (const correction of applied) {
      const line = correction.startLine === undefined ? '' : String(correction.startLine)
      lines.push(`| \`${escapeMarkdown(correction.path)}\` | ${line} | \`${escapeMarkdown(correction.ruleId ?? '')}\` |`)
    }
  }

  lines.push(
    '',
    '## How this archive was checked',
    '',
    'Before it was offered, BugPilot ran its independent ZIP verifier over these bytes: the central ' +
      'directory was parsed, every member was inflated, and each checksum was compared with the one taken ' +
      'from your original file *before* it was written. An archive that did not come through that check was ' +
      'not given to you.',
    '',
    '## Before you use it',
    '',
    '- This is a copy. It does not replace your folder, and BugPilot never wrote to your folder.',
    '- Original files are preserved untouched, which includes the folders a normal patch would never carry: ' +
      '`node_modules`, build output, generated files, binaries and `.git`. If your project or its history ' +
      'contains a secret, **this archive contains that secret too**, and so does anything you send it to.',
    '- `changes.patch` from the clean export is still the smallest thing to review, and the only one that ' +
      'shows every changed line.',
    '- Credential values are never reproduced in this file. Rotating a leaked credential is still required; ' +
      'removing it from the code does not revoke it.',
    '',
  )

  return lines.join('\n')
}

/**
 * Assembles the archive, then refuses it unless the verifier agrees with it. A caller cannot obtain
 * unverified bytes from this function: the only success shape carries the verified archive.
 */
export async function buildProjectZip(input: ProjectZipInput, deps: ProjectZipDeps = {}): Promise<ProjectZipResult> {
  const limits = input.limits ?? DEFAULT_ARCHIVE_LIMITS
  const signal = input.signal
  const write = deps.write ?? ((entries: Record<string, Uint8Array>) => zipSync(entries, { level: 6 }))
  const verify = deps.verify ?? ((bytes: Uint8Array, expected: readonly ZipExpectedEntry[]) => verifyZipArchive(bytes, expected, { limits, signal }))

  if (input.files.length === 0) {
    return blocked('The project inventory is empty, so there is nothing honest to put in an archive. Nothing was built.')
  }

  const corrections = new Map<string, ProjectZipCorrection>()
  for (const correction of input.corrections ?? []) {
    corrections.set(correction.path, correction)
  }
  const requestedCorrections = corrections.size
  const missingTarget = [...corrections.keys()].find((path) => !input.files.some((file) => file.path === path))
  if (missingTarget !== undefined) {
    return blocked(`A correction targets "${sanitizeForDisplay(missingTarget)}", which is not in the project inventory, so the archive could not describe itself truthfully. Nothing was built.`)
  }

  const entries: Record<string, Uint8Array> = {}
  const expected: ZipExpectedEntry[] = []
  const exceptions: ProjectZipException[] = []
  const correctionsWithheld: { path: string; reason: string }[] = []
  const applied: ProjectZipCorrection[] = []
  const seen = new Map<string, string>()
  let carried = 0
  let corrected = 0
  let total = 0
  let changedSinceIntake = 0
  let stoppedByBudget = false

  for (const file of input.files) {
    if (signal?.aborted) return blocked('The archive build was cancelled. Nothing was kept.')

    const name = classifyName(file.path, limits)
    if (!name.ok) {
      if (name.fatal) {
        return blocked(`The inventory name "${sanitizeForDisplay(file.path)}" ${name.reason}. The archive was blocked rather than offered without that file.`)
      }
      exceptions.push({ path: file.path, status: 'withheld-name', reason: name.reason })
      continue
    }
    const clash = seen.get(name.entry)
    if (clash !== undefined) {
      return blocked(`Two inventory files both arrive as "${name.entry}" (from "${sanitizeForDisplay(clash)}" and "${sanitizeForDisplay(file.path)}"). BugPilot will not guess which bytes you meant, so nothing was built.`)
    }

    seen.set(name.entry, file.path)

    let bytes: Uint8Array
    try {
      bytes = await file.read()
    } catch (error) {
      exceptions.push({
        path: file.path,
        status: 'unreadable',
        reason: `the file could not be read (${error instanceof Error ? sanitizeForDisplay(error.message) : 'unknown error'})`,
      })
      continue
    }
    if (signal?.aborted) return blocked('The archive build was cancelled. Nothing was kept.')

    if (typeof file.size === 'number' && file.size !== bytes.length) changedSinceIntake += 1

    if (bytes.length > limits.maxSingleFileUncompressedBytes) {
      exceptions.push({
        path: file.path,
        status: 'over-budget',
        reason: `it holds ${bytes.length} bytes, over the ${limits.maxSingleFileUncompressedBytes}-byte single-file ceiling BugPilot refuses to unpack`,
      })
      continue
    }
    if (!stoppedByBudget && (total + bytes.length > limits.maxTotalUncompressedBytes || Object.keys(entries).length >= limits.maxEntryCount)) {
      stoppedByBudget = true
    }
    if (stoppedByBudget) {
      exceptions.push({
        path: file.path,
        status: 'over-budget',
        reason: `the archive had already reached ${limits.maxTotalUncompressedBytes} uncompressed bytes, the same work ceiling BugPilot enforces on an upload`,
      })
      continue
    }

    const correction = corrections.get(file.path)
    let payload = bytes
    let appliedHere = false
    if (correction) {
      if (digest(bytes) !== digest(strToU8(correction.expectedText))) {
        correctionsWithheld.push({
          path: file.path,
          reason: 'the bytes on disk are not the text this change was built from, so the edit was withheld and the original file was kept',
        })
      } else if (correction.correctedText === correction.expectedText) {
        correctionsWithheld.push({ path: file.path, reason: 'the proposed text is identical to the text already in the file, so there was nothing to change' })
      } else {
        payload = strToU8(correction.correctedText)
        appliedHere = true
        corrected += 1
        applied.push(correction)
      }
    }
    if (!appliedHere) carried += 1

    entries[name.entry] = payload
    expected.push({ path: name.entry, crc32: digest(payload), uncompressedSize: payload.length })
    total += payload.length
  }

  const everyFileCarried = exceptions.length === 0
  const allCorrectionsApplied = requestedCorrections > 0 && correctionsWithheld.length === 0

  let manifestName = PROJECT_ZIP_MANIFEST_NAME
  if (entries[manifestName] !== undefined) {
    const stem = PROJECT_ZIP_MANIFEST_NAME.slice(0, -3)
    let probe = ''
    for (let index = 1; index <= MANIFEST_NAME_PROBES; index += 1) {
      probe = `${stem}~${index}.md`
      if (entries[probe] === undefined) break
      probe = ''
    }
    if (probe === '') {
      return blocked(`Your project already contains ${MANIFEST_NAME_PROBES} files named like the BugPilot export statement, so there was no name left to put the statement under without overwriting one of them.`)
    }
    manifestName = probe
  }

  const provisional: ProjectZipSummary = {
    name: corrected > 0 ? 'corrected-project.zip' : 'project-unchanged.zip',
    manifestName,
    archiveBytes: 0,
    inventoryFiles: input.files.length,
    carried,
    corrected,
    everyFileCarried,
    allCorrectionsApplied,
    exceptions,
    correctionsWithheld,
    changedSinceIntake,
    unappliedProposals: (input.unappliedProposals ?? []).length,
    partialAnalysis: Boolean(input.partial),
  }
  const manifest = buildProjectZipManifest(provisional, input, applied)
  const manifestBytes = strToU8(manifest)
  entries[manifestName] = manifestBytes
  expected.push({ path: manifestName, crc32: digest(manifestBytes), uncompressedSize: manifestBytes.length })

  const bytes = write(entries)

  const report = verify(bytes, expected, limits, signal)
  if (report.verdict !== 'verified' || !report.ok) {
    // The verifier's summary sentence counts the defects; the names are in the per-entry rows, and a
    // user deciding what to do needs the name, not the tally.
    const named = report.entries
      .filter((entry) => entry.verdict !== 'verified')
      .slice(0, 5)
      .map((entry) => `\`${sanitizeForDisplay(entry.path)}\` (${entry.verdict}: ${entry.codes.join(', ') || entry.message})`)
    return blocked(
      `The archive BugPilot built did not pass its own verifier (${report.codes.join(', ') || report.verdict}): ${report.message}` +
        `${named.length > 0 ? ` Affected entries: ${named.join('; ')}.` : ''} Nothing was offered for download.`,
      report.codes,
    )
  }

  return {
    status: 'ready',
    file: { name: provisional.name, bytes, mime: 'application/zip' },
    summary: { ...provisional, archiveBytes: bytes.length },
    manifest,
    verification: report,
  }
}
