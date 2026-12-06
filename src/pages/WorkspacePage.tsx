import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react'
import { FileArchive, FolderOpen, Play, Square, X } from 'lucide-react'
import { SeverityBadge } from '../components/Badges'
import {
  analyzeUpload,
  type AnalysisSessionResult,
  type AnalyzeUploadOptions,
  type SessionProgress,
  type UploadInput,
} from '../features/analyzer/analysis/session'
import { isContainerName } from '../features/analyzer/archive/format'
import {
  archiveCeilingFor,
  limitsForDevice,
  MAX_RETAINED_TEXT_BYTES,
} from '../features/analyzer/archive/limits'
import type { IntakeSource } from '../features/analyzer/archive/readLooseFiles'
import { prepareFixPlan, type FixPlan } from '../features/analyzer/fixes/plan'
import { applyEdits } from '../features/analyzer/fixes/text'
import { buildReviewDiff } from '../features/analyzer/review/reviewDiff'
import { isIgnoredPath } from '../features/analyzer/archive/paths'
import {
  isZipFile,
  sourcesFromDirectoryPicker,
  sourcesFromDrop,
  sourcesFromFiles,
  supportsDirectoryPicker,
} from '../features/analyzer/upload/sources'
import {
  buildInspectorView,
  coverageCounts,
  DEFAULT_FILTERS,
  fileListOptions,
  filterFindings,
  filtersActive,
  firstEvidenceQuote,
  formatBytes,
  formatPercent,
  groupFindingsByFile,
  indexSources,
  lineLabel,
  proposalStateFor,
  progressCaption,
  progressRatio,
  projectLabel,
  severityCounts,
  STATUS_LABELS,
  windowCoversRange,
  type InspectorView,
  type WorkspaceFilters,
} from '../features/analyzer/workspace/model'
import type { AnalyzerFinding, AnalyzerReport } from '../features/analyzer/types'
import type { ArchiveEntry } from '../features/analyzer/archive/guard'
import { sanitizeForDisplay, truncateForDisplay } from '../features/analyzer/sanitize/display'
import { isAbortError } from '../features/analyzer/archive/bounds'
import type { Severity } from '../features/bugs/types'

type AnalyzeFunction = (
  input: UploadInput,
  options: AnalyzeUploadOptions,
) => Promise<AnalysisSessionResult>

type PrepareFixPlan = (
  findings: readonly AnalyzerFinding[],
  sources: readonly ArchiveEntry[],
  signal?: AbortSignal,
) => Promise<FixPlan>

export interface WorkspacePageProps {
  analyze?: AnalyzeFunction
  preparePlan?: PrepareFixPlan
}

/** The project set this tab holds. It is memory only: nothing here is written to storage. */
interface Project {
  kind: 'archive' | 'files'
  archiveFile?: File
  sources: readonly IntakeSource[]
  bytes: number
  /** Path count, so the panel can say what was accepted before any scan runs. */
  fileCount: number
  name: string
}

type RunState = 'idle' | 'running' | 'done'
type PlanState = 'idle' | 'running' | 'ready' | 'failed'

/**
 * The same ceilings the Analyze code screen plans with (AnalyzeResults.tsx:52-53). Two numbers, so a
 * workspace on a big project cannot spend longer preparing proposals than the existing screen does.
 */
const PLAN_MAX_CANDIDATES = 200
const PLAN_MAX_SOURCE_BYTES = 8 * 1024 * 1024

/** Rows of one diff painted before the rest is counted rather than shown. */
const DIFF_ROWS_SHOWN = 60

const DEFAULT_PREPARE_PLAN: PrepareFixPlan = (findings, sources, signal) =>
  prepareFixPlan(findings, sources, {}, signal, {
    maxCandidates: PLAN_MAX_CANDIDATES,
    maxCandidateSourceBytes: PLAN_MAX_SOURCE_BYTES,
  })

function deviceMemoryGiB(): number | undefined {
  const reported = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  return typeof reported === 'number' ? reported : undefined
}

function totalBytes(sources: readonly IntakeSource[]): number {
  let bytes = 0
  for (const source of sources) bytes += source.size
  return bytes
}

function pathsOf(sources: readonly IntakeSource[]): string[] {
  return sources.map((source) => source.path)
}

function inputFor(project: Project): UploadInput {
  if (project.kind === 'archive') {
    return { kind: 'archive', file: project.archiveFile, name: project.name }
  }
  return { kind: 'files', sources: project.sources }
}

/**
 * Files the intake layer left out before anything was read. A folder picker or a drop walks the tree
 * under the ignore rules, so the workspace states that the accepted set is smaller than the folder
 * rather than implying it counted what it never collected.
 */
function intakeOmissionNote(kind: Project['kind']): string {
  if (kind === 'archive') {
    return 'An archive is accepted whole. The reader decides file by file during the scan and reports every decision under Coverage.'
  }
  return 'Folders such as node_modules, dist and .git, and very large files, are left out while the selection is walked, so the accepted count below is what this tab collected, not the whole folder. .git is never read at any setting.'
}

function proposalChip(
  plan: FixPlan | null,
  finding: AnalyzerFinding,
): { label: string; tone: 'ready' | 'none' | 'dropped' | 'pending' } {
  const state = proposalStateFor(finding.id, plan)
  if (state.kind === 'verified') return { label: 'Correction ready', tone: 'ready' }
  if (state.kind === 'dropped') return { label: 'Set aside', tone: 'dropped' }
  if (state.kind === 'unavailable') return { label: 'No correction', tone: 'none' }
  if (state.kind === 'none') return { label: 'No correction', tone: 'none' }
  return { label: 'Checking', tone: 'pending' }
}

export function WorkspacePage({ analyze = analyzeUpload, preparePlan = DEFAULT_PREPARE_PLAN }: WorkspacePageProps) {
  const [project, setProject] = useState<Project | null>(null)
  const [runState, setRunState] = useState<RunState>('idle')
  const [progress, setProgress] = useState<SessionProgress | null>(null)
  const [result, setResult] = useState<AnalysisSessionResult | null>(null)
  const [includeGenerated, setIncludeGenerated] = useState(false)
  const [intakeError, setIntakeError] = useState<string | null>(null)
  const [filters, setFilters] = useState<WorkspaceFilters>(DEFAULT_FILTERS)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [planState, setPlanState] = useState<PlanState>('idle')
  const [plan, setPlan] = useState<FixPlan | null>(null)
  const [planError, setPlanError] = useState<string | null>(null)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set())
  const [dragActive, setDragActive] = useState(false)

  const runTokenRef = useRef(0)
  const busyRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  const findingsListRef = useRef<HTMLUListElement>(null)
  const resultsHeadingRef = useRef<HTMLHeadingElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const archiveInputRef = useRef<HTMLInputElement>(null)
  const filesInputRef = useRef<HTMLInputElement>(null)

  const limits = useMemo(() => limitsForDevice(deviceMemoryGiB(), false), [])

  useEffect(() => {
    folderInputRef.current?.setAttribute('webkitdirectory', '')
    folderInputRef.current?.setAttribute('directory', '')
  }, [])

  useEffect(() => {
    const token = runTokenRef.current
    return () => {
      runTokenRef.current = token + 1
      abortRef.current?.abort()
    }
  }, [])

  const report: AnalyzerReport | null =
    (result?.status === 'completed' || result?.status === 'partial') && result.report
      ? result.report
      : null

  const sources = useMemo(() => indexSources(result?.sources ?? []), [result])
  // Memoised on `report`, whose identity is the session result's own object, so the findings memos
  // below take a real dependency instead of a fresh `?? []` literal every render.
  const findings = useMemo(() => report?.findings ?? [], [report])
  const visible = useMemo(
    () => groupFindingsByFile(filterFindings(findings, filters)),
    [findings, filters],
  )
  const fileChoices = useMemo(() => fileListOptions(findings), [findings])
  const counts = useMemo(() => severityCounts(findings), [findings])
  const coverage = useMemo(() => coverageCounts(report?.coverage ?? []), [report])
  const selectedFinding = useMemo(
    () => findings.find((finding) => finding.id === selectedId) ?? null,
    [findings, selectedId],
  )
  const inspectorView = useMemo(
    () =>
      buildInspectorView({
        finding: selectedFinding,
        sources: result?.sources ? sources : null,
        coverage: report?.coverage ?? [],
      }),
    [selectedFinding, sources, result, report],
  )

  function resetForNewRun(): void {
    setResult(null)
    setPlan(null)
    setPlanError(null)
    setPlanState('idle')
    setSelectedId(null)
    setChosen(() => new Set())
    setFilters(DEFAULT_FILTERS)
  }

  async function run(loaded: Project): Promise<void> {
    if (busyRef.current) return
    const token = runTokenRef.current + 1
    runTokenRef.current = token
    busyRef.current = true
    const controller = new AbortController()
    abortRef.current = controller
    setRunState('running')
    setProgress(null)
    resetForNewRun()

    try {
      const outcome = await analyze(inputFor(loaded), {
        archiveBytes: loaded.bytes,
        signal: controller.signal,
        limits,
        includeGenerated,
        maxRetainedBytes: MAX_RETAINED_TEXT_BYTES,
        onProgress: (next) => {
          if (runTokenRef.current === token) setProgress(next)
        },
      })
      if (runTokenRef.current !== token) return
      setResult(outcome)
      setRunState('done')
      const nextReport = outcome.report
      if (nextReport && nextReport.findings.length > 0) {
        setSelectedId(nextReport.findings[0].id)
        // Focusing the report heading tells a keyboard and screen-reader user that the run ended and
        // where the results are, instead of leaving the caret on a button that has just disappeared.
        resultsHeadingRef.current?.focus()
        void prepareOutcomePlan(outcome, token)
      }
    } catch (error) {
      if (runTokenRef.current !== token) return
      setResult({
        status: 'error',
        message: isAbortError(error)
          ? 'The scan was cancelled.'
          : error instanceof Error
            ? error.message
            : 'The upload could not be read.',
        report: null,
        stats: null,
      })
      setRunState('done')
    } finally {
      if (runTokenRef.current === token) {
        busyRef.current = false
        abortRef.current = null
        setProgress(null)
      }
    }
  }

  async function prepareOutcomePlan(outcome: AnalysisSessionResult, token: number): Promise<void> {
    const held = outcome.report
    if (!held) return
    setPlanState('running')
    try {
      const next = await preparePlan(held.findings, outcome.sources ?? [])
      if (runTokenRef.current !== token) return
      setPlan(next)
      setPlanState('ready')
    } catch (error) {
      if (runTokenRef.current !== token) return
      setPlanError(error instanceof Error ? error.message : 'The corrections plan failed.')
      setPlanState('failed')
    }
  }

  function cancelRun(): void {
    abortRef.current?.abort()
    if (runTokenRef.current === 0) return
    runTokenRef.current += 1
    busyRef.current = false
    setRunState('done')
    setProgress(null)
    setResult({ status: 'cancelled', message: null, report: null, stats: null })
  }

  function clearWorkspace(): void {
    runTokenRef.current += 1
    abortRef.current?.abort()
    busyRef.current = false
    setProject(null)
    setRunState('idle')
    setProgress(null)
    resetForNewRun()
    setIntakeError(null)
    if (archiveInputRef.current) archiveInputRef.current.value = ''
    if (filesInputRef.current) filesInputRef.current.value = ''
  }

  function acceptArchive(file: File): void {
    if (!isContainerName(file.name)) {
      setIntakeError(
        `${sanitizeForDisplay(truncateForDisplay(file.name, 80))} is not a supported archive. BugPilot reads .zip, .tar, .tar.gz, .tgz and .gz containers; use the folder or file picker for a loose selection.`,
      )
      return
    }
    setIntakeError(null)
    const loaded: Project = {
      kind: 'archive',
      archiveFile: file,
      sources: [],
      bytes: file.size,
      fileCount: 1,
      name: projectLabel({ archiveName: file.name, sourcePaths: [] }),
    }
    setProject(loaded)
    void run(loaded)
  }

  function acceptSources(list: readonly IntakeSource[]): void {
    if (list.length === 0) {
      setIntakeError('No readable files were collected from that selection.')
      return
    }
    setIntakeError(null)
    const loaded = {
      kind: 'files' as const,
      sources: list,
      bytes: totalBytes(list),
      fileCount: list.length,
      name: projectLabel({ archiveName: null, sourcePaths: pathsOf(list) }),
    }
    setProject(loaded)
    void run(loaded)
  }

  function handleArchiveInput(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) acceptArchive(file)
  }

  function handleFilesInput(event: ChangeEvent<HTMLInputElement>): void {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length > 0) acceptSources(sourcesFromFiles(files))
  }

  async function handleChooseFolder(): Promise<void> {
    if (busyRef.current) return
    if (!supportsDirectoryPicker()) {
      folderInputRef.current?.click()
      return
    }
    try {
      const collected = await sourcesFromDirectoryPicker(includeGenerated)
      if (collected === null) return
      acceptSources(collected)
    } catch (error) {
      if (isAbortError(error)) return
      setIntakeError(error instanceof Error ? error.message : 'The folder could not be read.')
    }
  }

  async function handleFolderInput(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) return
    // The fallback input reports the whole tree, including the folders the ignore rules set aside,
    // so the same screening the picker applies here is applied to the same list.
    const kept = files.filter((file) => !isIgnoredPath(file.webkitRelativePath || file.name, includeGenerated))
    if (kept.length === 0) {
      setIntakeError('Every file in that folder is on the ignore list, so nothing was collected.')
      return
    }
    acceptSources(sourcesFromFiles(kept))
  }

  async function handleDrop(event: DragEvent<HTMLDivElement>): Promise<void> {
    event.preventDefault()
    setDragActive(false)
    if (busyRef.current) return
    const transfer = event.dataTransfer
    const single = transfer.files.length === 1 ? transfer.files[0] : null
    if (single && isZipFile(single)) {
      acceptArchive(single)
      return
    }
    try {
      const collected =
        (await sourcesFromDrop(transfer, { includeGenerated })) ??
        sourcesFromFiles(Array.from(transfer.files))
      acceptSources(collected)
    } catch (error) {
      setIntakeError(error instanceof Error ? error.message : 'The drop could not be read.')
    }
  }

  function handleListKeys(event: KeyboardEvent<HTMLUListElement>): void {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
    if (!keys.includes(event.key)) return
    const rows = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-finding-row]'),
    )
    if (rows.length === 0) return
    const current = rows.findIndex((row) => row === document.activeElement)
    let next = current
    if (event.key === 'ArrowDown') next = Math.min(rows.length - 1, current + 1)
    else if (event.key === 'ArrowUp') next = Math.max(0, current - 1)
    else if (event.key === 'Home') next = 0
    else next = rows.length - 1
    if (next === -1) next = 0
    event.preventDefault()
    rows[next].focus()
    rows[next].click()
  }

  function toggleChosen(findingId: string, checked: boolean): void {
    setChosen((previous) => {
      const next = new Set(previous)
      if (checked) next.add(findingId)
      else next.delete(findingId)
      return next
    })
  }

  const running = runState === 'running'
  const statusLine = report
    ? STATUS_LABELS[result?.status ?? 'completed']
    : running
      ? 'Scanning'
      : result
        ? STATUS_LABELS[result.status]
        : 'Ready — no scan run yet'
  const ratio = progressRatio(progress)
  const announcement = report
    ? `${report.findings.length} finding(s) from ${report.session.analysedCount} analysed file(s).`
    : result && result.status !== 'completed' && result.status !== 'partial'
      ? STATUS_LABELS[result.status]
      : ''

  return (
    <div className="workspace">
      <div className="page-head">
        <div>
          <p className="eyebrow">Version 2 workspace</p>
          <h1>Project workspace</h1>
          <p className="page-lede">
            Load a project, run the analysis BugPilot already performs, and read each finding against
            the source it points at. Nothing leaves this browser tab and no file is changed.
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="button button--primary"
            onClick={() => project && void run(project)}
            disabled={!project || running}
          >
            <Play size={16} aria-hidden="true" />
            {running ? 'Scanning' : 'Run scan'}
          </button>
          {running ? (
            <button type="button" className="button button--secondary" onClick={cancelRun}>
              <Square size={16} aria-hidden="true" />
              Cancel scan
            </button>
          ) : null}
          {project ? (
            <button type="button" className="button button--quiet" onClick={clearWorkspace}>
              <X size={16} aria-hidden="true" />
              Clear workspace
            </button>
          ) : null}
        </div>
      </div>

      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      <div className="ws-grid">
        <section className="panel ws-panel ws-upload" aria-labelledby="ws-upload-heading">
          <div className="panel-head">
            <div>
              <p className="eyebrow">Project</p>
              <h2 id="ws-upload-heading">Workspace</h2>
            </div>
          </div>
          <div className="ws-panel-body">
            <p className="ws-project-name">
              {project ? sanitizeForDisplay(truncateForDisplay(project.name, 120)) : 'No project loaded'}
            </p>
            <div
              className={dragActive ? 'analyze-drop is-dragging' : 'analyze-drop'}
              onDragEnter={(event) => {
                event.preventDefault()
                if (!busyRef.current) setDragActive(true)
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={() => setDragActive(false)}
              onDrop={(event) => void handleDrop(event)}
            >
              <FolderOpen size={22} aria-hidden="true" />
              <p className="analyze-drop-title">Drop a project folder or an archive here</p>
              <p className="analyze-drop-hint">
                Zip up to {formatBytes(archiveCeilingFor('zip', limits))}; tar and tar.gz up to{' '}
                {formatBytes(archiveCeilingFor('tar', limits))}. A folder or loose selection is capped at{' '}
                {formatBytes(archiveCeilingFor('folder', limits))} of declared files.
              </p>
              <div className="analyze-pick-actions">
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => archiveInputRef.current?.click()}
                  disabled={running}
                >
                  <FileArchive size={16} aria-hidden="true" />
                  Choose archive
                </button>
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => void handleChooseFolder()}
                  disabled={running}
                >
                  <FolderOpen size={16} aria-hidden="true" />
                  Choose folder
                </button>
                <button
                  type="button"
                  className="button button--quiet"
                  onClick={() => filesInputRef.current?.click()}
                  disabled={running}
                >
                  Select files
                </button>
              </div>
            </div>

            <input
              ref={archiveInputRef}
              id="ws-archive-input"
              className="sr-only"
              type="file"
              accept=".zip,.tar,.tar.gz,.tgz,.gz,.whl,.jar,.apk,.gem,.nupkg,.vsix,.epub,.ods,.odt,.xlsx,.docx,.pptx"
              onChange={handleArchiveInput}
            />
            <input
              ref={folderInputRef}
              id="ws-folder-input"
              className="sr-only"
              type="file"
              multiple
              onChange={(event) => void handleFolderInput(event)}
            />
            <input
              ref={filesInputRef}
              id="ws-files-input"
              className="sr-only"
              type="file"
              multiple
              onChange={handleFilesInput}
            />
            <label className="sr-only" htmlFor="ws-archive-input">
              Project archive
            </label>
            <label className="sr-only" htmlFor="ws-folder-input">
              Project folder
            </label>
            <label className="sr-only" htmlFor="ws-files-input">
              Project files
            </label>

            <label className="analyze-option" htmlFor="ws-include-generated">
              <input
                id="ws-include-generated"
                type="checkbox"
                checked={includeGenerated}
                disabled={running}
                onChange={(event) => setIncludeGenerated(event.target.checked)}
              />
              <span>
                <strong>Include generated and vendored files</strong>
                <span className="analyze-option-hint">
                  Off by default. Generated files, lockfiles, minified bundles and dependency folders
                  are skipped with a reason; ticking this reads them too under the same limits.
                </span>
              </span>
            </label>

            {project ? (
              <dl className="ws-facts">
                <div>
                  <dt>Accepted for this workspace</dt>
                  <dd>
                    {project.kind === 'archive'
                      ? `1 archive · ${formatBytes(project.bytes)}`
                      : `${project.fileCount} file(s) · ${formatBytes(project.bytes)}`}
                  </dd>
                </div>
                <div>
                  <dt>Eligible for analysis</dt>
                  <dd>
                    {report
                      ? `${coverage.analysed} analysed, ${coverage.skipped} skipped with a reason`
                      : 'Reported by the scan under Coverage'}
                  </dd>
                </div>
                {coverage.reasons.length > 0 ? (
                  <div>
                    <dt>Why files were skipped</dt>
                    <dd>
                      {coverage.reasons
                        .slice(0, 4)
                        .map((entry) => `${entry.reason} (${entry.count})`)
                        .join('; ')}
                    </dd>
                  </div>
                ) : null}
              </dl>
            ) : (
              <p className="ws-muted">
                Accepted files and analysis-eligible files are counted separately: the picker collects
                the project set, then the scan reports what it could analyse.
              </p>
            )}
            {project ? <p className="ws-muted">{intakeOmissionNote(project.kind)}</p> : null}
            {intakeError ? (
              <div className="notice notice--alert" role="alert">
                <p>{sanitizeForDisplay(intakeError)}</p>
              </div>
            ) : null}
          </div>
        </section>

        <section className="panel ws-panel ws-status" aria-labelledby="ws-status-heading">
          <div className="panel-head">
            <div>
              <p className="eyebrow">Analysis</p>
              <h2 id="ws-status-heading">Scan status</h2>
            </div>
          </div>
          <div className="ws-panel-body">
            <p className="ws-status-line">
              <span className={`ws-state ws-state--${stateTone(result, running)}`} aria-hidden="true" />
              {statusLine}
            </p>
            {running ? (
              <div className="analyze-progress">
                <div className="analyze-progress-text">
                  <p>{progressCaption(progress)}</p>
                  {ratio === null ? (
                    <p className="ws-muted">
                      The analyzer has not reported a file total for this stage yet, so no share of the
                      work is shown.
                    </p>
                  ) : (
                    <>
                      <progress
                        className="analyze-progress-bar"
                        value={ratio}
                        max={1}
                        aria-label="Files read so far"
                      />
                      <p className="ws-muted">
                        {formatPercent(ratio)} of the files this pass plans to read
                      </p>
                    </>
                  )}
                </div>
              </div>
            ) : null}
            {result && result.status !== 'completed' && result.status !== 'partial' ? (
              <div className="notice notice--alert" role="alert">
                <p>
                  <strong>{STATUS_LABELS[result.status]}</strong>
                </p>
                <p>{result.message ? sanitizeForDisplay(result.message) : 'No reason was reported.'}</p>
              </div>
            ) : null}
            {result?.status === 'partial' && !result.report && result.message ? (
              <div className="notice notice--sample" role="status">
                <p>
                  <strong>Scan stopped early</strong>
                </p>
                <p>{sanitizeForDisplay(result.message)}</p>
              </div>
            ) : null}
            {report?.session.partial ? (
              <div className="notice notice--sample" role="status">
                <p>
                  <strong>Partial read</strong>
                </p>
                <p>
                  {report.session.partial.message} Read {report.session.partial.analysedFiles} of{' '}
                  {report.session.partial.plannedFiles} planned file(s);{' '}
                  {report.session.partial.unreachedFiles} not reached. What was read is kept.
                </p>
              </div>
            ) : null}
            {report?.truncated ? (
              <div className="notice notice--sample" role="status">
                <p>
                  <strong>Finding limit reached</strong>
                </p>
                <p>
                  {report.truncated.stored} findings are stored and {report.truncated.suppressed} were
                  suppressed. Suppressed by rule:{' '}
                  {Object.entries(report.truncated.perRule)
                    .slice(0, 5)
                    .map(([rule, count]) => `${rule} (${count})`)
                    .join(', ')}
                  .
                </p>
              </div>
            ) : null}
            {report ? (
              <p className="ws-muted">
                Deep analysis engines are not run in this view; the Analyze code screen runs them after
                showing what they would download. Findings here come from the BugPilot rules and the
                TypeScript syntax pass.
              </p>
            ) : null}
          </div>
        </section>

        <section className="panel ws-panel ws-findings" aria-labelledby="ws-findings-heading">
          <div className="panel-head">
            <div>
              <p className="eyebrow">Report</p>
              <h2 id="ws-findings-heading" ref={resultsHeadingRef} tabIndex={-1}>
                Findings
              </h2>
            </div>
            {report ? (
              <p className="ws-count">
                Showing {visible.reduce((total, group) => total + group.findings.length, 0)} of{' '}
                {findings.length}
              </p>
            ) : null}
          </div>
          <div className="ws-panel-body">
            {report === null ? (
              <div className="empty-state empty-state--compact">
                <p>
                  {running
                    ? 'Findings appear as soon as the pass finishes.'
                    : 'No scan has produced a report yet.'}
                </p>
              </div>
            ) : findings.length === 0 ? (
              <div className="empty-state empty-state--compact">
                <p>
                  The scan found nothing in {coverage.analysed} analysed file(s).{' '}
                  {coverage.skipped > 0
                    ? `${coverage.skipped} file(s) were skipped with a reason, so they were not checked.`
                    : 'Every accepted file was checked.'}
                </p>
              </div>
            ) : (
              <>
                <div className="filter-bar">
                  <div className="ws-severity-row">
                    {(['Critical', 'High', 'Medium', 'Low'] as Severity[]).map((severity) => (
                      <button
                        key={severity}
                        type="button"
                        className={
                          filters.severity === severity ? 'ws-filter is-active' : 'ws-filter'
                        }
                        aria-pressed={filters.severity === severity}
                        onClick={() =>
                          setFilters((previous) => ({
                            ...previous,
                            severity: previous.severity === severity ? 'all' : severity,
                          }))
                        }
                      >
                        <SeverityBadge severity={severity} />
                        <span>{counts[severity]}</span>
                      </button>
                    ))}
                  </div>
                  <div className="field">
                    <label htmlFor="ws-filter-file">File</label>
                    <select
                      id="ws-filter-file"
                      value={filters.file}
                      onChange={(event) =>
                        setFilters((previous) => ({ ...previous, file: event.target.value }))
                      }
                    >
                      <option value="all">All files ({findings.length})</option>
                      {fileChoices.map((option) => (
                        <option key={option.file} value={option.file}>
                          {option.file} ({option.count})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="ws-filter-search">Search</label>
                    <input
                      id="ws-filter-search"
                      type="search"
                      value={filters.query}
                      placeholder="message, rule or path"
                      onChange={(event) =>
                        setFilters((previous) => ({ ...previous, query: event.target.value }))
                      }
                    />
                  </div>
                  {filtersActive(filters) ? (
                    <button
                      type="button"
                      className="button button--quiet clear-filters"
                      onClick={() => setFilters(DEFAULT_FILTERS)}
                    >
                      Clear filters
                    </button>
                  ) : null}
                </div>

                {visible.length === 0 ? (
                  <div className="empty-state empty-state--compact">
                    <p>
                      No finding matches these filters. {findings.length} finding(s) are still in the
                      report.
                    </p>
                  </div>
                ) : (
                  <ul
                    className="ws-list"
                    ref={findingsListRef}
                    onKeyDown={handleListKeys}
                    aria-label="Findings, grouped by file"
                  >
                    {visible.map((group) => (
                      <li key={group.file} className="ws-group">
                        <h3 className="ws-group-head">
                          <code>{sanitizeForDisplay(group.file)}</code>
                          <span className="ws-group-count">{group.findings.length}</span>
                        </h3>
                        <ul className="ws-group-list">
                          {group.findings.map((finding) => {
                            const selected = finding.id === selectedId
                            const chip = proposalChip(plan, finding)
                            const location = lineLabel(finding.range)
                            return (
                              <li key={finding.id}>
                                <button
                                  type="button"
                                  data-finding-row=""
                                  className={selected ? 'ws-finding is-selected' : 'ws-finding'}
                                  aria-current={selected ? 'true' : undefined}
                                  onClick={() => setSelectedId(finding.id)}
                                >
                                  <span className="ws-finding-head">
                                    <SeverityBadge severity={finding.severity} />
                                    <span className="ws-finding-title">
                                      {sanitizeForDisplay(truncateForDisplay(finding.message, 160))}
                                    </span>
                                  </span>
                                  <span className="ws-finding-meta">
                                    <code>{sanitizeForDisplay(finding.ruleId)}</code>
                                    <span className="meta-divider" aria-hidden="true">
                                      |
                                    </span>
                                    <code>{location}</code>
                                    <span
                                      className={`ws-chip ws-chip--${chip.tone}`}
                                    >
                                      {chip.label}
                                    </span>
                                  </span>
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        </section>

        <section
          className="panel ws-panel ws-inspector"
          aria-labelledby="ws-inspector-heading"
        >
          <div className="panel-head">
            <div>
              <p className="eyebrow">Source</p>
              <h2 id="ws-inspector-heading">Code inspector</h2>
            </div>
            {selectedFinding ? (
              <p className="ws-count">{selectedFinding.file}</p>
            ) : null}
          </div>
          <div className="ws-panel-body ws-inspector-body">
            {inspectorView.kind === 'idle' ? (
              <div className="empty-state empty-state--compact">
                <p>Choose a finding to see the source it points at.</p>
              </div>
            ) : inspectorView.kind === 'no-source' ? (
              <div className="notice notice--sample" role="status">
                <p>
                  <strong>Source text not held</strong>
                </p>
                <p>
                  BugPilot no longer holds the text of{' '}
                  <code>{sanitizeForDisplay(inspectorView.file)}</code> in this tab, so nothing can be
                  highlighted. The finding and its reported location stay in the report.
                </p>
              </div>
            ) : (
              <>
                <p className="ws-inspector-file">
                  <code>{sanitizeForDisplay(inspectorView.file)}</code>
                  {inspectorView.languageLabel ? (
                    <span className="ws-muted">{inspectorView.languageLabel}</span>
                  ) : null}
                </p>
                {inspectorView.kind === 'unanchored' ? (
                  <div className="notice notice--sample" role="status">
                    <p>
                      <strong>No reliable location</strong>
                    </p>
                    <p>{inspectorView.note}</p>
                    <p className="ws-muted">
                      The start of the held file is shown for orientation only. No line is highlighted.
                    </p>
                  </div>
                ) : (
                  <p className="ws-inspector-at">
                    {lineLabel(inspectorView.range)}
                    {inspectorView.columns ? `, ${inspectorView.columns}` : ''}
                  </p>
                )}
                {selectedFinding && firstEvidenceQuote(selectedFinding) ? (
                  <p className="ws-inspector-quote">
                    <span className="ws-muted">Matched</span>{' '}
                    <code>
                      {sanitizeForDisplay(truncateForDisplay(firstEvidenceQuote(selectedFinding) ?? '', 220))}
                    </code>
                  </p>
                ) : null}
                <div
                  className="ws-code-scroll"
                  role="region"
                  aria-label={`Source for ${inspectorView.file}`}
                  tabIndex={0}
                >
                  <pre className="code-block ws-code">
                    {inspectorView.window.lines.map((line) => (
                      <span
                        key={line.number}
                        className={line.marked ? 'ws-line is-marked' : 'ws-line'}
                      >
                        <span className="ws-line-num" aria-hidden="true">
                          {line.number}
                        </span>
                        <span className="ws-line-text">
                          {sanitizeForDisplay(line.text) === '' ? ' ' : sanitizeForDisplay(line.text)}
                        </span>
                      </span>
                    ))}
                  </pre>
                </div>
                <p className="ws-hidden-note">
                  {hiddenLinesCaption(inspectorView)}
                </p>
              </>
            )}
          </div>
        </section>

        <section
          className="panel ws-panel ws-corrections"
          aria-labelledby="ws-corrections-heading"
        >
          <div className="panel-head">
            <div>
              <p className="eyebrow">Proposals</p>
              <h2 id="ws-corrections-heading">Proposed corrections</h2>
            </div>
            {plan ? (
              <p className="ws-count">
                {plan.available.length} ready · {chosen.size} selected
              </p>
            ) : null}
          </div>
          <div className="ws-panel-body">
            {!report || report.findings.length === 0 ? (
              <div className="empty-state empty-state--compact">
                <p>Corrections are prepared from the findings of a completed scan.</p>
              </div>
            ) : planState === 'running' ? (
              <p className="ws-muted" role="status">
                Preparing corrections…
              </p>
            ) : planState === 'failed' ? (
              <div className="notice notice--alert" role="alert">
                <p>
                  <strong>The corrections plan failed</strong>
                </p>
                <p>{planError ? sanitizeForDisplay(planError) : 'No reason was reported.'}</p>
              </div>
            ) : !selectedFinding ? (
              <div className="empty-state empty-state--compact">
                <p>Select a finding to see whether a correction is available for it.</p>
              </div>
            ) : (
              <CorrectionDetail
                finding={selectedFinding}
                plan={plan}
                source={sources.get(selectedFinding.file)}
                checked={chosen.has(selectedFinding.id)}
                onToggle={toggleChosen}
              />
            )}
            {plan ? (
              <p className="ws-note">
                {plan.available.length} verified correction(s), {plan.unavailable.size} finding(s) with
                no correction, {plan.dropped.length} proposal(s) set aside. Selecting a correction does
                not change any file: this workspace does not write or export yet.
              </p>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  )
}

function stateTone(result: AnalysisSessionResult | null, running: boolean): string {
  if (running) return 'progress'
  if (!result) return 'idle'
  if (result.status === 'completed') return 'resolved'
  if (result.status === 'partial' || result.status === 'cancelled') return 'progress'
  return 'open'
}

function hiddenLinesCaption(
  view: Extract<InspectorView, { kind: 'anchored' | 'unanchored' }>,
): string {
  const shown = view.window
  const parts: string[] = []
  if (shown.hiddenBefore > 0) parts.push(`${shown.hiddenBefore} line(s) above not shown`)
  if (shown.hiddenAfter > 0) parts.push(`${shown.hiddenAfter} line(s) below not shown`)
  if (view.kind === 'anchored' && !windowCoversRange(shown, view.range)) {
    parts.push('part of the reported range falls outside the shown window')
  }
  if (parts.length === 0) return `This file has ${shown.totalLines} line(s); all of them are shown.`
  return `${parts.join('; ')} — this file has ${shown.totalLines} line(s).`
}

function CorrectionDetail({
  finding,
  plan,
  source,
  checked,
  onToggle,
}: {
  finding: AnalyzerFinding
  plan: FixPlan | null
  source: ArchiveEntry | undefined
  checked: boolean
  onToggle: (findingId: string, checked: boolean) => void
}) {
  const state = proposalStateFor(finding.id, plan)

  if (state.kind !== 'verified') {
    const reason =
      state.kind === 'dropped' || state.kind === 'unavailable'
        ? state.reason
        : state.kind === 'pending'
          ? 'The corrections plan has not finished for this finding.'
          : 'The analyzer proposed no edit that could be matched to the held source text.'
    return (
      <div className="ws-noprovider">
        <p className="ws-noproposal">
          <strong>No verified correction</strong>
        </p>
        <p>{sanitizeForDisplay(reason)}</p>
        {finding.fix ? (
          <div className="ws-advisory">
            <p className="eyebrow">Advisory note from the rule</p>
            <p>{sanitizeForDisplay(finding.fix.explanation)}</p>
            {finding.fix.whereItMayApply ? (
              <p className="ws-muted">Where it may apply: {sanitizeForDisplay(finding.fix.whereItMayApply)}</p>
            ) : null}
            {finding.fix.exampleCode.trim() !== '' ? (
              <pre className="code-block ws-advisory-code">
                <code>{sanitizeForDisplay(truncateForDisplay(finding.fix.exampleCode, 2_000))}</code>
              </pre>
            ) : null}
            <p className="ws-muted">
              Risk class: {finding.fix.riskClass}. {sanitizeForDisplay(finding.fix.riskReason)} This text
              is an example written by the rule; BugPilot has not checked that it applies to your file
              and has not applied it.
            </p>
          </div>
        ) : (
          <p className="ws-muted">
            The rule that raised this finding does not carry an example. Nothing has been invented to
            fill this panel.
          </p>
        )}
      </div>
    )
  }

  const { candidate } = state
  if (!source) {
    return (
      <div className="notice notice--sample" role="status">
        <p>
          <strong>Correction verified, source not held</strong>
        </p>
        <p>
          The correction for this finding was verified while the text of{' '}
          <code>{sanitizeForDisplay(candidate.file)}</code> was in memory, but that text is no longer
          held in this tab, so the original code cannot be shown.
        </p>
      </div>
    )
  }

  const diff = buildReviewDiff({
    file: candidate.file,
    before: source.text,
    after: applyEdits(source.text, candidate.edits),
    maskedSpans: candidate.maskedSpans,
  })
  const rows = diff.unified?.rows ?? []
  const shown = rows.slice(0, DIFF_ROWS_SHOWN)

  return (
    <div className="ws-proposal">
      <label className="ws-select" htmlFor={`ws-select-${candidate.findingId}`}>
        <input
          id={`ws-select-${candidate.findingId}`}
          type="checkbox"
          checked={checked}
          onChange={(event) => onToggle(candidate.findingId, event.target.checked)}
        />
        <span>
          <strong>Select this correction</strong>
          <span className="ws-muted">
            Selecting records your intent in this tab only. Nothing is applied to a file and nothing is
            exported.
          </span>
        </span>
      </label>

      <dl className="ws-facts">
        <div>
          <dt>Verification</dt>
          <dd>
            {diff.error
              ? 'The edit could not be rendered as a diff.'
              : `Applied to a copy of the held text and matched back to ${lineLabel({ startLine: candidate.targetStartLine, endLine: candidate.targetEndLine })}. Not applied to your file.`}
          </dd>
        </div>
        <div>
          <dt>Risk</dt>
          <dd>
            {candidate.riskClass === 'safe' ? 'Low risk' : 'Needs review'}
            {candidate.behaviourChange ? ' · changes program behaviour' : ' · behaviour unchanged'}
          </dd>
        </div>
        <div>
          <dt>Why</dt>
          <dd>{sanitizeForDisplay(candidate.description)}</dd>
        </div>
      </dl>

      {candidate.warnings.length > 0 ? (
        <ul className="ws-warnings">
          {candidate.warnings.map((warning, index) => (
            <li key={`${candidate.findingId}-w-${index}`}>{sanitizeForDisplay(warning)}</li>
          ))}
        </ul>
      ) : null}

      {diff.error ? (
        <div className="notice notice--alert" role="alert">
          <p>The diff could not be built: {sanitizeForDisplay(diff.error)}</p>
        </div>
      ) : rows.length === 0 ? (
        <p className="ws-muted">
          The correction produced no textual change on the held copy, so there is nothing to show.
        </p>
      ) : (
        <div className="fix-diff-scroll">
          <table className="fix-diff-table fix-diff-table--unified">
            <caption className="sr-only">
              Original code and proposed correction for {candidate.file}
            </caption>
            <thead>
              <tr>
                <th scope="col" className="fix-diff-num">
                  Line
                </th>
                <th scope="col" className="fix-diff-mark">
                  <span className="sr-only">Change</span>
                </th>
                <th scope="col">Code</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row, index) => (
                <tr
                  key={`${candidate.findingId}-${index}`}
                  className={
                    row.kind === 'add'
                      ? 'fix-diff-row fix-diff-row--add'
                      : row.kind === 'remove'
                        ? 'fix-diff-row fix-diff-row--remove'
                        : row.kind === 'hunk'
                          ? 'fix-diff-row fix-diff-row--hunk'
                          : 'fix-diff-row'
                  }
                >
                  <td className="fix-diff-num">
                    {row.oldLine ?? row.newLine ?? ''}
                  </td>
                  <td className="fix-diff-mark" aria-hidden="true">
                    {row.kind === 'add' ? '+' : row.kind === 'remove' ? '-' : ''}
                  </td>
                  <td className="fix-diff-code">
                    <code>{sanitizeForDisplay(row.text)}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > shown.length ? (
        <p className="ws-hidden-note">
          {rows.length - shown.length} diff row(s) not shown ({diff.unified?.changeCount ?? 0} change
          block(s) in total).
        </p>
      ) : null}
    </div>
  )
}
