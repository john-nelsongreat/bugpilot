# Known risks and NOT TESTED register

## About this register

As at `2026-11-28`, measured against commit `307e472772ef5a4757a8a45e67e7b086c88a5d6d`. The risk
adjudication and the carry-forward census were performed by the M-11 auditor from
`handoff-audit/LOOP-A-P6-20261125/`; the rows below are transcribed from those measurements and the four
Loop-A-P4 reports named in the carry-forward table's `source` column. Where a status depends on a command,
the command's target file is named.

Re-adjudicated `2026-12-04`, measured against commit `604f4b005b8e2a14084d957493b37f46a869cf21` and graded
from CI run_id `47222181797` read out of its own log body (`193 files / 3,560 tests / 0 failed`). The cells
below carry the 2026-12-04 reading; §"What moved on 2026-12-04" at the end of this file records every change
beside the command that measured it. The 2026-11-28 paragraph above is left in place because it states what
the M-11 auditor actually did, and this register is corrected by dated addition, not by rewriting
provenance.

A row is marked `NOT TESTED` when no command established it. A row is never marked `NOT TESTED` because a
command failed — a failing command is evidence, and it is recorded as a finding instead.

## Risk register (roadmap R-01 to R-12, re-adjudicated)

The roadmap's register is a pre-loop snapshot. Four of its rows are now wrong: two have closed, one is
closed by exclusion and one is closed as scoped. Each row below carries its status as re-measured today,
not as the roadmap originally recorded it.

| ID | roadmap text (abridged) | status today | how I know |
|---|---|---|---|
| R-01 | D-45-1: unexplained 5,850 ms ReDoS growth red | OPEN WATCH | CI run_id `47222181797` graded from its own body as `0 failed` on `604f4b0`; the same class still reddens locally on this host (box state, 2 logical CPUs). Read the skip, not the green: `8d1efc3` put the wall-clock arms behind `TIMING_ENFORCED = process.env.CI !== 'true'` (`src/diagnostics/redos.test.ts:185`), so a passing CI run does not assert the ratio |
| R-02 | Production deployment commit unverified | **CLOSED (content-level)** | 2026-12-04, same turn: production serves `/assets/index-Gt9EzkQ8.css` at 67,817 B, sha256 `58d9e222fb420111c12a91be2df376774d60f5e72ba9371a67a4085b863c7d4d`, byte-identical to `npm run build` output from the `604f4b0` tree. `604f4b0` changes only `docs/MANUAL_TEST_CHECKLIST.md`, so the deployed bundle equals both `8636e4e` and `604f4b0` at the byte level, and the theme fix is on the live site. Limit: this is content identity, not behaviour evidence — no live interaction was graded here. `Last-Modified: 03 Dec 2026 22:57:41 GMT` is a CDN fill time, not a deploy clock — which the same fetch
confirmed hours later: the identical bytes came back on 2026-12-04 with `Last-Modified: Fri, 04 Dec 2026
00:21:28 GMT`, `cache-control: public, max-age=31536000, immutable` and `Content-Length: 67,817`. |
| R-03 | Branch protection and required checks unobservable | **MEASURED ABSENT** | 2026-12-04: `gh api repos/john-nelsongreat/bugpilot/branches/main/protection` returns `{"status":"404","message":"Branch not protected"}`. The risk is therefore not unobserved any more, it is observed: nothing on the platform blocks a push to `main`, so the CI run a push fires is a *report*, not a *gate*, and the planner seat's own audit is the only control |
| R-04 | Screen-reader, Firefox, Safari, physical-device QA not performed | OPEN (bounded) | M-06 was executed with residuals. P11 moved rows 4, 5, 7, 8 from bare NOT TESTED to TESTED-bounded; P15 re-measured the blockers in the same turn it reported them (`handoff-audit/LOOP-A-P15-GATES-EXEC-20261202/07-124-AT-DEVICE-REPROBE-P15.md`): no `nvda`/`jaws`/`narrator` process, none of the AT install directories present, `adb NOT FOUND`, `xcrun NOT FOUND`. Rows 1-3 and 6 stay NOT TESTED as capability absences, not assumptions, and nothing was simulated |
| R-05 | #99 depends on the final mascot mark and #80 design | **CLOSED** | The reserved UI STOP was released by the owner on 2026-12-02 and every held leg landed through a pull request graded on its own CI run: #80-NAV, #80-HOME, #80-L6, #80-L9, AN-17, L4-3 (`6c3bc51` = tag `baseline-80nav`, run_id `46811504190`, 193 files / 3,557 tests / 0 failed). The residual is not a dependency: `#80-DESIGN` and `#80-NAV` are now settled areas, so a further change there — including the mascot guard behind F-P15-122-1 — needs its own authorisation rather than inheriting this one |
| R-06 | M-07 / M-08 implementation scope unknown until P-02 | CLOSED-BY-EXCLUSION | P-02, P-02b, M-07R, M-08R all delivered; `grep -c` on `PLAN-01.md` gives `M-07I=0` and `M-08I=0`, so no implementation item was ever enumerated for them. Positive control that the filter fires: `AN-18=3`, `M-05I=4` on the same file — a zero here is absence, not a broken needle |
| R-07 | Local `main` is stale at `e227707` | **CLOSED** | 2026-12-04: `git ls-remote origin main HEAD` reads `604f4b005b8e2a14084d957493b37f46a869cf21` for both refs, equal to the local `HEAD` |
| R-08 | #152 may expand the improvement surface | CLOSED-AS-SCOPED | the competitor investigation is complete and, per the directive, reported that it authorised nothing |
| R-09 | Squash history: `a8bf6c0` is not an ancestor of `main` | STILL TRUE | 2026-12-04: `git merge-base --is-ancestor a8bf6c0 HEAD` returned non-zero and printed `NOT_ancestor_of_main` against `604f4b0`. Dependabot PRs #9-#13 were squash-merged, so the same effect now applies to five more pre-merge commits |
| R-10 | CI does not run on branch pushes alone | STILL TRUE | 2026-12-04, live file `.github/workflows/ci.yml` lines 3-6: `on:` / `push:` / `branches:` / `- main`, with `pull_request:` at :7 |
| R-11 | Tracker remains unchanged | OPEN (policy) | O-11 was never granted. This round modifies no tracker or plan file inside the repository — the loop tracker lives in the evidence tree outside git — and it edits four shipped docs plus two session-list items (#122 ruled, #124 carried) |
| R-12 | Governance ceiling forbids ledger growth | OPEN (policy) | The S2 seal was revoked on 2026-12-02 (P12): `c160-final.mjs --grade` now prints `FINAL-RED verified=false` with `GRADE_RC=1`, because the LIVE half of its `binding \| index` row no longer matches the tree it pinned. S2 activation and any §274 stay owner-only, and that grader lives outside the Git repository, so no CI run adjudicates it |

Net: 3 closed, 1 closed-by-exclusion, 1 closed-as-scoped, 1 measured-absent, 2 still-true-by-measurement,
1 open-bounded, 1 open-watch, 2 open-policy. The two NOT TESTED rows of the 2026-11-28 pass (R-02, R-03) are
both measured now, so no row in this register is left unobserved.

## Risks that arose during the loop and are not in the roadmap register

- **N-1 command provenance gap (from V-01).** 15 of 45 matrix rows record no command
  (`command_recorded=15`, `command_provenance: verdict_field=0 carrier_context=15 not_recorded=15`,
  `exit_status_recorded=27`) — measured on `v01-matrix.run7.log`. So "every item was verified by a
  command" is a claim the evidence does not support; "every delivered item inherits to `main` through a
  git-resolvable leg" is the claim it does support.
- **N-2 `NOT_ASSERTED_UNDER_CI=10`.** Ten CI checks declare, in their own log lines, that a timing assertion
  is not exercised in the CI venue. Measured on run_id `47222181797`'s own body on 2026-12-04. The arms:
  redos growth gate (ratio), redos clone control (ratio), analyzer ceiling (elapsed), analyzer baseline
  (elapsed), python scan cost (growth), scan cost (growth), repo secret scan (elapsed), archive guard
  (`durationMs=49`), manifest ratio gate (growth), analyze page (cancel latency). Every one names the
  deterministic check that carries its verdict instead, which is the designed shape since `8d1efc3` — but the
  number is still reported because a green CI run genuinely says nothing about those ten. Up from 9 since
  the 2026-11-28 pass; the tenth is the analyze-page cancel-latency arm.
- **N-3 box-relative reds.** Re-measured `2026-12-04` over all six files carrying a wall-clock arm
  (`src/repoSecrets.test.ts`, `src/diagnostics/redos.test.ts`, `src/diagnostics/pythonScanCost.test.ts`,
  `src/diagnostics/scanCostBound.test.ts`, `src/features/analyzer/archive/guard.test.ts`,
  `src/features/analyzer/suppression/manifest.test.ts`): **one** reddens on this 2-logical-CPU host, and it is
  the timing-floor clock refusal. `src/test/timingFloor.ts:96` throws at `:97` when a sweep yields fewer than
  `MIN_SWEEP_STEPS = 32` (`:68`) increments, and this box produced
  `the clock advanced only 31 time(s) in 10 ms after 31 read(s)`, which fails
  `src/diagnostics/pythonScanCost.test.ts` as a whole at import from `:57`. The run read
  1 failed file / 5 passed, 101 tests passed, `SUITE_RC=1`, 106.63 s. The 2026-11-28 pair no longer
  reproduces, and not because the box got faster: `repoSecrets.test.ts` ran 7 tests in 58 ms green and
  `redos.test.ts` ran 22 green including its 22,145 ms adversarial arm, because the absolute caps that
  reddened them were retired in B-4 — `86be5ea` and `a2711e9` removed the `repoSecrets` wall-clock ceiling
  and `e7a3775` made the per-file budget machine-relative. Two properties of the surviving red are named
  deliberately. First, the calibration call sits at module scope and is **not** inside the file's own
  `CI !== 'true'` escape hatch (`GROWTH_ARM_ENFORCED`, `pythonScanCost.test.ts:45`, applied at `:194`), so a
  coarse clock would redden that file on a runner too; it is read from the code, not observed — this SHA is
  green under CI, so CI's runners are not coarse. Second, the message prints `steps.length` and discards the
  iteration count it measured, which is N-4's mechanism visible in this round's own output. Documented rule
  unchanged: a census pin may follow a real change, a threshold may not.
- **N-4 D-45-1 remains unclosed.** Its mechanism is still not established, and F-241-4 stays PROPOSED
  because `:97` prints `steps.length` and discards the iterations it counted — a starved box therefore
  reads as a coarse clock. That is precisely why it is a watch and not a task.
- **N-5 the "no HCL parser" wording family.** Three README sites (`L794`, `L102`, `L1195`) read "no HCL
  parser". At the language level that is true: `src/features/analyzer/engines/engineSources.ts` has no
  `hcl` entry, and Terraform is a separate entry that `L791` already lists as available. Editing one of
  the three sites alone would make the README inconsistent with the other two, and the misleading licence
  clause is already correctly carried by `docs/ENGINE-LICENCES.md:68,74,111` (re-pointed 2026-12-04: the
  version note added in this round shifted those lines by +6 from the `:62,68,105` first cited here) with
  `public/licenses/Apache-2.0-tree-sitter-hcl.txt` present. Left unchanged as a family; any rewrite is a
  PROPOSED item and is not authorised here.
- **N-6 stale dependency numerals in shipped prose (found and corrected 2026-12-04).** Six numerals in the
  two docs the pinned-claim harness reads had drifted from `package.json`: `README.md:111` router `7.18.4`
  (installed `7.18.7`), `:112` lucide `1.61.0` (`1.80.0`), `:115` jsdom `30.1.3` (`31.0.1`), `:119` and
  `:808` and `docs/ENGINE-LICENCES.md:20` `web-tree-sitter` `0.27.1` (`0.27.2`, raised by Dependabot PR #9,
  commit `437993d`). The same edit also retired a false licence sentence at `README.md:119`, which said
  "two MIT packages and one Apache-2.0 package" when all three npm packages are MIT and the single
  Apache-2.0 work is one grammar. The mechanism is a gap in the gate, not a missing gate:
  `src/features/analyzer/engines/engineCounts.test.ts` pins 36 count claims (`expect(CLAIMS.length).toBe(36)`
  at `:390`) and **none** of the 36 patterns captures a dependency version, so the class is invisible to CI.
  A 37th claim was deliberately not added here — it moves that census pin, and `PLAN-01` budgets no such
  change. Recorded as **F-P18-1, PROPOSED, not authorised**: a version-claim arm needs its own item.
- **N-7 F-P12-1 (seal binds a mutable live-index line) is a decided design question, not an open defect.**
  Owner adopted Option A on 2026-12-02 (`handoff-audit/LOOP-A-P15-GATES-EXEC-20261202/11-FP121-DECISION-P15.md`):
  the successor's `binding | index` row is snapshot-bound against the index copy frozen inside
  `evidence/closeout-s2-276/MEMORY.md` at the seal instant. Consequence for anyone running the local grader:
  `c160-final.mjs --grade` prints `FINAL-RED verified=false` (`GRADE_RC=1`) on the current tree **by design
  until S2 is activated**, and that grader sits outside the Git repository, so no CI run adjudicates it and a
  green CI is not a counter-argument.
- **N-8 the animated-mascot guard models visibility, it does not measure paint.** `VISIBLE_FLOOR = 0.45`
  (`src/components/mascotGeometry.ts:19`) is justified in its own comment by three surviving analytic pairs
  measuring 53.7-57.2%. P15's real pixel capture contradicts that for the airborne poses: painted L2/L5 legs
  are 0.0% visible while the model reports 45.27% — the printed `MAX_ABS_DELTA` is 45.27 pp against a 25 pp
  expectation. The disagreement is genuine occlusion behind the body, not an unpainted path (the `ink0`
  control appears nowhere). Decision this round: the analytic contract stays as shipped and the geometry file
  is untouched, because `mascotGeometry.ts` and the `#80-DESIGN`/`#80-NAV` settlement are a reserved area and
  the remedy is a redesign, not the single guard value the plan budgets. Tracked as
  **F-P15-122-1, PROPOSED, carried to Loop B**. See
  `handoff-audit/LOOP-A-P15-GATES-EXEC-20261202/03-122-PIXEL-CAPTURE-RECORD-P15.md`.

## NOT TESTED carry-forward (34 rows: 33 with per-row provenance, not deduplicated, plus NT-34)

The 33 carry-forward rows are transcribed verbatim from four Loop-A-P4 reports — eleven, eight, six and
eight rows respectively — and are not deduplicated: where two reports make the same or a near-same
statement, both rows are kept and the later one names the report it was carried from.
Rows NT-01…NT-11 come from the first report's §12, NT-12…NT-19 from the second's §9, NT-20…NT-25 from the
third's §7, and NT-26…NT-33 from the fourth's §8. NT-34 is the one new row this register adds.

| id | subject | source | where | status |
|---|---|---|---|---|
| NT-01 | Browser worker, IndexedDB, real uploads, `.zip`/`.tar` paths — the CLI runs `runEngineFile` on plain disk files only (§0) | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-02 | Pattern rules, secret rules, sensitive-file-name rules, notebook cell scanning, clean-export — not imported by the CLI (§0) | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-03 | Fixer dispatch, verification re-analysis, overlap resolution, idempotence — not imported by the CLI; only the dispatch table was read (§4) | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-04 | README "34 of 174 seeded defects (19.5%)" — spike corpus is browser-pipeline, not reproducible here (§9) | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-05 | `totalBudgetMs` exhaustion in practice — no run came close (largest run 29.1 s vs 120 s) | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-06 | Abort/cancellation path (`signal`, `DownloadFailure: 'cancelled'`) — no cancellation was triggered | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-07 | `maxDownloadBytes` refusal path — never exercised; every asset is under the ceiling | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-08 | Whether any test asserts budget behaviour — not searched exhaustively | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-09 | Concurrency: multiple grammars fetched in flight — every instrument awaited serially | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-10 | Cold-network (real remote fetch, proxy, DNS) — everything here is loopback or local file | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-11 | Ruff settings sweep that produced "zero fix-bearing findings" — historical spike claim, not re-run (§9) | P-02-analyzer-measurement.md | §12 | NOT TESTED |
| NT-12 | Browser-side cost of any export at any scale: no tab was opened. The `Blob` copy (`export/reportFiles.ts:185`) and the 60 s revoke deferral (`:194`) are read, not measured | P-02b-rule-ts-export-addendum.md | §9 | NOT TESTED |
| NT-13 | False-positive cost of the F-P02b-1 vocabulary widening — no repository corpus was scanned, and `NON_CREDENTIAL_SEGMENTS` tolerance was not probed | P-02b-rule-ts-export-addendum.md | §9 | NOT TESTED |
| NT-14 | Whether `isCredentialIdentifier` (`rules/secrets.ts:99`) returns true for the string `api-key` in isolation: the function is module-private (only `secretRules` is exported, `:519`), so the mechanism is established from the public behaviour plus the pattern classes, not by calling the gate directly | P-02b-rule-ts-export-addendum.md | §9 | NOT TESTED |
| NT-15 | Which of `fix` / `verificationSteps` / `limitations` individually dominates the 1,247 B/finding floor — only the combined deletion was measured | P-02b-rule-ts-export-addendum.md | §9 | NOT TESTED |
| NT-16 | Ordering/interleaving behaviour when one file exceeds `maxFindingsPerFile = 200` (which rule's findings survive the cut) | P-02b-rule-ts-export-addendum.md | §9 | NOT TESTED |
| NT-17 | `bugpilot/syntax/json` inside a multi-file archive where the engine, not `analyzeEntries`, decides what reaches the rules | P-02b-rule-ts-export-addendum.md | §9 | NOT TESTED |
| NT-18 | Reachability of 200,000 findings from a real archive (see F-P02b-4's honesty condition) | P-02b-rule-ts-export-addendum.md | §9 | NOT TESTED |
| NT-19 | The 19.5 % detection figure remains unreproduced, as the main report §9 already states; this slice does not touch it (carried-from P-02 §12) | P-02b-rule-ts-export-addendum.md | §9 | NOT TESTED |
| NT-20 | that tolerating an S1 line collapses the downstream cascade. Corpus hits are counted per hit; the engine recovers at region level, so removing the root `MISSING ";"` may remove the residual 52 hits or may not. The 54% figure for C10 is a floor on hit coverage, not a predicted FP reduction, and must not be quoted as one | M-08R-macro-c-false-positives.md | §7 | NOT TESTED |
| NT-21 | any of this in the browser/worker path. All numbers come from the Node CLI over flattened copies; the app's archive path also feeds archives and applies the same engines, and the CLI strips a UTF-8 BOM (`analyzeCli.ts:48`) which the archive readers may not | M-08R-macro-c-false-positives.md | §7 | NOT TESTED |
| NT-22 | The 12-region cap's effect on the census; 114 is a reported count | M-08R-macro-c-false-positives.md | §7 | NOT TESTED |
| NT-23 | the "0.10 deletes one file" row of the previous round. It is not reproducible from the clean side (0 files above 0.10) or from the seeded C/C++ pair (max 0.0203). The originating probe was deliberately deleted — `syntax.realGrammar.test.ts:477-482` says the test pins the fact "without the probe that measured it" | M-08R-macro-c-false-positives.md | §7 | NOT MEASURED |
| NT-24 | C++ and other macro-heavy grammars. `MACRO_BLIND_MISSING_TOKEN_GRAMMARS` contains `c` only; the C++ seeded file produced 1 hit at frac 0.0059 with no caveat, which hints the same S2 shape exists in C++ unguarded. Not investigated | M-08R-macro-c-false-positives.md | §7 | NOT TESTED |
| NT-25 | Fixture validity is by inspection. No C compiler exists on this box (`gcc`, `clang`, `cc`, `tcc`, `cl` all absent), so "these fixtures are valid C" is argued from the corpus (real upstream cJSON / Unity sources that build in their own projects) and from reading, not from a compile | M-08R-macro-c-false-positives.md | §7 | NOT TESTED |
| NT-26 | Where the ~3.6 s inside `m.yml`'s window actually goes. Untouched by any probe on file — this is P-0's reason for existing | M-07R-performance-reassessment.md | §8 | NOT TESTED |
| NT-27 | Browser-side cost of any export at any scale. No tab was opened; the `Blob` copy and 60 s `revokeObjectURL` deferral (`reportFiles.ts:185`, `:194`) are read, not measured. Node heap is a lower bound on a tab, not an estimate of one (carried-from P-02b §9) | M-07R-performance-reassessment.md | §8 | NOT TESTED |
| NT-28 | Whether a unit test already asserts budget behaviour (carried-from P-02 §5.2) | M-07R-performance-reassessment.md | §8 | NOT TESTED |
| NT-29 | Cost of P-1's pre-warm on a 1–3-file run — the case most users actually hit | M-07R-performance-reassessment.md | §8 | NOT TESTED |
| NT-30 | Whether the `engine-unavailable` fetch failure is reproducible, or what distinguishes that run's assets server from the probe's | M-07R-performance-reassessment.md | §8 | NOT TESTED |
| NT-31 | `g.rs` in isolation, and any grammar whose cold load exceeds the total budget | M-07R-performance-reassessment.md | §8 | NOT TESTED |
| NT-32 | Concurrency. `analyzeCli.ts:120-123` is sequential; parallelising is untested, and given the RAM band on file it could be counter-productive | M-07R-performance-reassessment.md | §8 | NOT TESTED |
| NT-33 | `full` / `full-warm` process wall — never recorded (no `summary.txt`), hence §6 item 3 | M-07R-performance-reassessment.md | §8 | NOT TESTED |
| NT-34 | The grammar-load ceiling cannot be exercised on a host where the wasm read returns an empty buffer; it reproduces in isolation at `src/features/analyzer/engines/treeSitter.test.ts`, test `does not arm the ceiling when ceilingMs is omitted or zero` | m11-fullsuite-baseline-307e472.log | treeSitter.test.ts | NOT TESTED |

NT-34 is kept honest by two facts: the `go` wasm file is a valid module on disk (217,720 B, leading bytes
`00 61 73 6d`), so the read is the unverified part and the cause is unestablished; and CI #123 (run_id 46163609154) graded the
same SHA from its own body as 184 files / 3,474 tests / 0 failed. It is not described as a product defect.
Dated addition `2026-12-04`: the same instrument class was re-graded on the current tip — CI run_id
`47222181797`, read out of its own body, answers 193 files / 3,560 tests / 0 failed, and that file's tests are
inside the passing count, so the empty-buffer condition did not recur on that runner. The row stays NOT
TESTED: a green run shows the condition was absent, not that the ceiling path was exercised.

## Icon and metadata provenance gap

Row **R-GAP-1**, re-measured `2026-12-04`. The document declares four images and all four are tracked in
`public/`:

| asset | worktree bytes | size read from the file header | declared at | declaration agrees? |
|---|---|---|---|---|
| `public/favicon.svg` | 1,491 | `viewBox="0 0 32 32"` | `index.html:5` (`rel="icon" type="image/svg+xml"`) | yes |
| `public/favicon.ico` | 1,030 | ICO header `count=1`, one directory entry `64x64` (1,008 B payload) | `index.html:6` (`rel="icon" sizes="48x48"`) | **no → F-P18-2** |
| `public/apple-touch-icon-180x180.png` | 1,168 | PNG `IHDR` `180x180` | `index.html:7` (`sizes="180x180"`) | yes |
| `public/og-image.png` | 45,023 | PNG `IHDR` `1200x630` | `index.html:22`, `:23`, `:24` | yes |

The sizes were read from the bytes, not inferred from the filenames — which is how the `favicon.ico`
mismatch became visible at all: PNG `IHDR` big-endian words at offset 16 and 20, ICO header at offset 0 with
directory entries at `6 + 16·i`, taken by a throwaway Node script kept in round scratch outside the
repository. The offsets are named above so the reading is reproducible without that script.

Provenance is better than the 2026-11-28 wording in this row claimed. The raster set is derived from the SVG,
and the derivation is recorded in commit `8fd9e6b`, which names `@vite-pwa/assets-generator` as the generator,
states that only the two icons the document references were kept, and says nothing from it is bundled; the
package is a devDependency at `package.json:41`, version `2.0.0`, licence MIT, matching the installed tree.
Commit `7428406` carries the mascot head into `favicon.svg`, and `src/components/Mascot.mark.test.ts:51`
("the favicon carries the mascot head verbatim") pins the same head geometry in both marks, so the SVG's
provenance is in-repo authorship under a test. Commit `fd30b03` records how `og-image.png` was composed: the
`theme-color` background `#1f1f1f`, the `public/favicon.svg` plate, and the `<meta name="description">` copy.

What still survives those facts, stated narrowly: the derivation exists only in commit messages — no tracked
`.md` names the generator (`grep -rln "assets-generator" --include=*.md` answers inside `node_modules/` only),
no MIT text for it ships anywhere, and `public/licenses/` holds exactly one file,
`Apache-2.0-tree-sitter-hcl.txt`. Tracked licence-bearing files are `LICENSE`, `docs/ENGINE-LICENCES.md`,
`public/licenses/Apache-2.0-tree-sitter-hcl.txt` and `src/features/analyzer/engines/grammarLicences.test.ts`;
the second covers the three runtime wasm packages, not a build-time generator. So the honest status is
**documented in Git history, undocumented in the shipped tree**.

New finding from the same measurement, **F-P18-2, LOW, PROPOSED, not authorised**: `index.html:6` declares
`sizes="48x48"` for a file whose only ICO entry is `64x64`. The declaration misstates the asset. Browsers
scale, so the effect is cosmetic, which is why it is filed instead of fixed here: correcting it means either
regenerating and re-committing a binary asset, or editing a declaration to describe a file nobody produced —
both are asset acts, and this round touches documentation only.

## Versioning and release policy

Facts, re-measured `2026-12-04`: `package.json` line 4 reads `"version": "0.1.0"` and line 3 reads
`"private": true`. `git tag` answers **10** tags — `baseline-80home`, `baseline-80l6`, `baseline-80l9`,
`baseline-80nav`, `baseline-99-i`, `baseline-an17`, `baseline-an18s3`, `baseline-h4-audit`, `baseline-kbfix`,
`baseline-l43`. The sentence below this heading claimed on 2026-11-28 that "the only tag in the repo is
`baseline-99-i`" was true of the tree at that commit and was overtaken by the Loop A baseline convention (tags
named `baseline-<item>`); it is corrected by dated addition, not rewritten. `.github/workflows/ci.yml`
triggers on `push: [main]` and on pull requests, contains no release or deploy job, and does not run on a
branch push alone. The gap this row states is unchanged: no versioning scheme, changelog or release policy is
defined anywhere in the tree, the tags are audit baselines rather than releases, and this document does not
invent one.

Dated addition, later the same day: the census above is superseded by this round's own closing act. After it
was taken, `baseline-p18` was created on `02317cc` and pushed, so `git tag` answers **11**. The tag points at
the graded tip that carries the CI-body paragraph below, and the commit that adds this sentence is a later
docs-only commit on the same line of work; `baseline-p18` was deliberately not moved onto it, because a
published tag that a report already cites is an anchor and an annotated tag cannot be rewritten without
invalidating every read-back of it. The audit-baseline-not-release reading of the tag set is unchanged: no tag
names a version, and `package.json` still answers `0.1.0`.

## Handover checklist

A newcomer can run these steps in order; whether each runs clean depends on the host.

- `npm install`
- `npm run dev`
- `npm test`
- `npm run lint`
- `npm run build`

Where things live:

- Browser analysis pipeline: `src/features/analyzer/analysis/engine.ts` (`analyzeFile`, `analyzeEntries`)
  and `src/features/analyzer/analysis/session.ts` (`analyzeUpload`).
- Engine layer: `src/features/analyzer/engines/runFile.ts` (`runEngineFile`).
- CLI: `src/features/analyzer/cli/analyzeCli.ts` (`analyzeMain`).
- Pinned claim tests: `src/features/analyzer/engines/engineCounts.test.ts` asserts 36 pinned README and
  licence claim patterns, with `expect(CLAIMS.length).toBe(36)`.

One check reddens on this low-CPU box independent of branch state: the timing-floor clock refusal, which fails
`src/diagnostics/pythonScanCost.test.ts` at import. Row N-3 carries the reading, the two former reds that no
longer reproduce, and the commits that retired them. The standing rule beside it: a census pin may follow a
real change, a threshold may not. The 2026-11-28 wording here named three checks and called the first a
"byte ceiling"; it was an elapsed-millisecond cap (`repoSecrets.test.ts:88`), and that cap is gone.

Whether each checklist item runs clean on a given machine is host-dependent; the M-11 worker evidence
records the gates that were actually executed, and this document records no checklist run of its own.

## What moved on 2026-12-04

The header of this file promises that every change is recorded beside the command that measured it, so that
is what this section is. Four shipped files were edited in this round; no source file, no asset, no workflow,
no protected file.

### The measurement recipe

Every 16-character pin below is `sha256sum | cut -c1-16` — sha256, first 16 hex characters, not the sha1-16
headers some older Loop A evidence uses. Pre-edit pins were taken from the committed blobs with
`git show HEAD:<path>` piped through `tr -cd '\n' | wc -c`, `wc -c` and `sha256sum`; post-edit pins from the
same three commands against the worktree file, plus `tr -cd '\r' | wc -c` for CR, all in one turn, which is
why they are quoted as a set. `git config core.autocrlf` answers `true` on this host, and `git diff` warns
that the two LF files here "will be replaced by CRLF the next time Git touches" them. Consequence, stated
plainly: **the worktree digests below describe this checkout, not the repository.** README.md and
CONTRIBUTING.md are CRLF in the worktree while every blob is LF, so no digest in this table is CI evidence,
and none is offered as one.

| file | what changed | committed blob (pre-edit, measured this turn) | post-edit worktree |
|---|---|---|---|
| `README.md` | five stale dependency numerals (`:111`, `:112`, `:115`, `:119`, `:808`) and the false licence sentence at `:119` — see N-6 | 1,391 LF / 225,954 B / `bd65152b2da55de6` | 1,391 LF / 1,391 CR / 227,413 B / `cc565278e144bcce` |
| `docs/ENGINE-LICENCES.md` | `:20` version `0.27.1` → `0.27.2`, plus a 6-line dated derivation note after the install fence; `:33`'s historical `0.27.1` left in place and annotated | 143 LF / 12,156 B / `668f3941d3b49d53` | 149 LF / 0 CR / 12,677 B / `928734fbcd1fc893` |
| `CONTRIBUTING.md` | §1 replaced two untrue bullets with the two landing routes `git log --first-parent` shows, and removed this round's own error ("runs the full suite locally") in favour of the CI venue §3 already names | 82 LF / 5,465 B / `9917df9cc152abb1` | 88 LF / 88 CR / 6,224 B / `5275399be0fefd27` |
| `docs/KNOWN-RISKS-AND-NOT-TESTED.md` | this register: header re-adjudication paragraph, R-01…R-12, N-2…N-8, the NT-34 dated addition, the R-GAP-1 rewrite, the Versioning tag census, the handover note, and this section | 149 LF / 16,044 B / `3e8f21515d0dacc0` | mid-round state was 192 LF / 22,476 B / `68f6725654bc8549`; the final post-image cannot be embedded in itself, so it is pinned in the P18 carrier's `MANIFEST.txt` |

### Numbers re-derived rather than remembered

`node -e` over `./node_modules/<pkg>/package.json` and `./package.json` answers, and both columns agree:
`react-router-dom 7.18.7` (MIT), `lucide-react 1.80.0` (ISC), `jsdom 31.0.1` (MIT),
`web-tree-sitter 0.27.2` (MIT), `tree-sitter-wasm 2.0.4` (MIT), `@astral-sh/ruff-wasm-web 0.17.3` (MIT). The
rewritten sentence at `README.md:119` claims MIT for the three wasm engine packages only, which is what that
output shows; `lucide-react`'s ISC licence is not asserted anywhere in the changed text. The count claims the
pinned harness reads still hold: `grep -c "2\.0\.4 (" README.md` = 2, matching `engineCounts.test.ts`'s
`occurrences: 2` arm, and the line count of README did not move.

`docs/ENGINE-LICENCES.md`'s note adds 6 lines, which shifted three line references this register had already
published (`:62`, `:68`, `:105` → `:68`, `:74`, `:111`); N-5 carries the re-point and the arithmetic.

Icon sizes came from `node scratch/p18/assetdims.mjs` reading headers, tags from `git tag` (10), and the
derivation commits from `git log --oneline -- public/favicon.ico public/apple-touch-icon-180x180.png
public/og-image.png public/favicon.svg` (`fd30b03`, `8fd9e6b`, `7428406`, `210fb79`). The generator claim was
read from `package.json:41` and the installed `@vite-pwa/assets-generator/package.json` (`2.0.0`, MIT), and its
absence from documentation from `grep -rln "assets-generator" --include=*.md`, which answers only inside
`node_modules/`.

### Gates run for this round

| gate | command | result, read from its own exit marker |
|---|---|---|
| lint | `npm run lint` | `LINT_RC=0` |
| build | `npm run build` (`tsc -b && vite build`) | `BUILD_RC=0`; `dist/assets/index-Gt9EzkQ8.css` 67,817 B, sha256 `58d9e222fb420111c12a91be2df376774d60f5e72ba9371a67a4085b863c7d4d` |
| deployed content | `curl` the same path from production, then `sha256sum` | identical digest and `Content-Length: 67,817`; `cache-control: immutable`; `last-modified: Fri, 04 Dec 2026 00:21:28 GMT`, which is a CDN fill time and not a deploy clock |
| docs-consuming tests | `npx vitest run` over the ten files that read shipped text from disk (`scratch/p18/docs-reader-files.txt` is the list-producing command) | `DOCS_RC=0`, 10 files / 236 tests passed, 293.90 s |
| timing-arm files | `npx vitest run` over the six files carrying a wall-clock arm | `SUITE_RC=1`: 1 failed file / 5 passed, 101 tests passed, 106.63 s. The one failure is N-3's box red, not a regression from this round |
| full local suite | `npx vitest run` | **SUPERSEDED — no verdict.** Killed at the harness background ceiling; the log ends with no `Test Files` line and no exit marker, so it is filed as an aborted run and cited as nothing. The process table was confirmed at 0 `node.exe` before the next run started |

The docs-consuming set was derived rather than remembered: the producing command greps `src` for test files
that both call `readFileSync` and name a shipped document, which returns ten files, and no test or script in
the tree reads this register (`grep -rn "KNOWN-RISKS" src scripts` is empty) — so this file can be corrected
without reddening anything, which is worth knowing before trusting a green run as proof of its text.

Because the full local suite produced no verdict, whole-suite adjudication for these edits belongs to the CI
run this push fires — the venue `CONTRIBUTING.md` §1 and §3 now both name. Until that run is graded from its
own log body, this round's suite status is **NOT YET GRADED**, and nothing above should be read as claiming
otherwise. The prediction to grade against, published before the run: 193 files and 3,560 tests, 0 failed,
because no test-observable behaviour changed and the only text-consuming assertions are the ones the
236-test set above already exercises.

#### Dated addition, same day: that run landed and is now graded, so the status above is resolved

The work was committed as `b374a9e` (CONTRIBUTING only, so the register describes already-landed routing text)
then `527b4fc` (README, ENGINE-LICENCES, this register), pushed `604f4b0..527b4fc`; `git ls-remote origin main`
reads `527b4fcb87d3ec545e19654d1adbb6cc9084e0ff`, equal to local `HEAD`. That push fired CI run_id
`47246611150` (workflow number 165, started `2026-12-04T01:48:37Z`, one job, `Lint, test, and build`). Graded
from its own log body rather than from the platform verdict — `gh run view --log 47246611150`, then the
caret-form ANSI strip in `scratch/p18/grade-ci-47246611150.mjs`, which is the recipe for every number here:
`oxlint --deny-warnings` printed `Found 0 warnings and 0 errors.` on 369 files with 116 rules; vitest printed
`Test Files 193 passed (193)` and `Tests 3560 passed (3560)` in 37.31 s; `tsc -b && vite build` printed
`✓ built in 1.99s`; no `FAIL` row exists in the log (the three case-insensitive `fail` hits are test *titles*
printing stdout, e.g. `generic rule: 2 MiB failing-run file scanned in 15.8 ms, 1 hit`). So the prediction
above was hit digit-for-digit, and this round's suite status is **GRADED: 193 files / 3,560 tests / 0 failed**.
The per-file rows agree with the summary only if the pattern includes `mjs`: 193 rows summing to 3,560 tests,
against 192 rows and 3,495 for a `.test.[tj]sx?`-only filter, because `scripts/check-live.test.mjs` (65 tests)
is silently dropped otherwise. What the green run still does not prove is stated in R-01 and is measurable in
the same log: 10 lines across 7 files print `not asserted under CI` (`src/diagnostics/redos.test.ts` four
times, plus `pythonScanCost.test.ts`, `scanCostBound.test.ts`, `src/repoSecrets.test.ts`,
`src/features/analyzer/archive/guard.test.ts`, `src/features/analyzer/suppression/manifest.test.ts`,
`src/pages/AnalyzePage.test.tsx`), so every wall-clock arm ran its deterministic pins and skipped its ratio.
That 10 is not comparable with the `NOT_ASSERTED=9` cited at the AN-25 round, which published no filter recipe;
the discrepancy is a provenance gap in the older number, not evidence that an arm was added.

One further append, because the block above is about a commit it cannot describe: the push carrying it fired
run_id `47247959518` (workflow number 166) on `02317cc`, which is the tip `baseline-p18` names, and that log
grades identically from its own body — `Test Files 193 passed (193)`, `Tests 3560 passed (3560)`, `oxlint`
`Found 0 warnings and 0 errors.`, `✓ built in 1.70s`, `Duration 29.93s`, no `FAIL` row. The commit that adds
this paragraph is a later docs-only commit on the same line of work and cannot cite its own run; that run is
cited in the P18 carrier, cut after these bytes exist.

### Deliberately not done

- No 37th pinned claim in `engineCounts.test.ts`: it would move `expect(CLAIMS.length).toBe(36)`, and the
  version-claim arm is N-6 / **F-P18-1, PROPOSED**.
- No change to `index.html`, `public/**`, `src/**`, `c160-final.mjs`, `WORKFLOW-FINAL.md`, or the S1 seal:
  F-P18-2 and F-P15-122-1 stay PROPOSED, and the reserved areas hold.
- No re-pin of the live project index, no ledger §274–§276, no S2 activation, no BugPilot 2.0 work:
  owner-only, and withheld here on purpose.

## Dated addition 2026-12-06: the Version 2 workspace (`/workspace`)

Added on the BugPilot 2.0 UI increment, a child of `df3ccad` on branch
`qoder/bugpilot-2.0-phase2-complete-project-zip`. The commit that carries these bytes cannot cite its own CI
run, so it cites the work it measured instead. The carry-forward table above holds 34 rows as of the round that
wrote it; the six rows below bring the register to 40, and none of those 34 is re-adjudicated here, because
nothing in this increment touched an engine path.

What the browser did establish, so the rows below read as coverage gaps rather than unknowns. The page was driven
in Chromium against `npm run preview` on `http://localhost:4173/workspace`, and the served build was attributed by
content before anything was graded: `index-CKW-hSG5.js`, `index-ciH-C0M9.css`, and a 200 for
`/assets/WorkspacePage-h0ncgyL7.js`, which exists only in this tree. Those three are the build the browser actually loaded, emitted at 22:17; the commit's own `npm run build` re-emits them as `index-CykvWPRU.js`, `index-C_wkC1TL.css` and `WorkspacePage-QTDKvyex.js`, because the focus rule and the checklist section landed afterwards, and that changes nothing graded above. A 2,113-byte zip was dispatched into
`#ws-archive-input`, and the shipped intake and analyzer produced the sequence the panel then rendered —
`Checking archive entries: 10 record(s) read.`, `Extracting: 1 of 4 file(s), 79 B decoded.`,
`Pattern rules: 0 of 4 file(s) checked.`, `TypeScript syntax: checking src/config.js / src/legacy.js` — with the
progress bar indeterminate plus its explanatory caption until the engine reported a file total for the stage, and
`value=0.25` with the share line once it had. The finished scan read *Scan completed* and reported three findings
grouped by file with `Showing 3 of 3` (one `Critical`, two `Low`). Selecting a finding, by mouse activation and
again with `ArrowDown`, moved the inspector to `src/config.js` at `LINE 2, COLUMNS 14-44` on the real held text,
marked. The corrections panel settled on the honest state: `0 READY · 0 SELECTED`, then *No verified correction*
above the engine's own sentence `The syntax re-check did not finish within 5000 ms, so the fix did not verify.`
None of that is simulated; each string came from the engine during that run.

| id | subject | source | where | status |
|---|---|---|---|---|
| NT-35 | Screen-reader and AT behaviour on the workspace: whether the scan-status region is announced as it changes, whether a selection change is announced at all, and whether the corrections footer reads as a statement rather than noise. The automated pass runs axe-core in jsdom with the colour-contrast rule switched off, so it grades structure, not speech | this round | `docs/MANUAL_TEST_CHECKLIST.md` §19.7 | NOT TESTED |
| NT-36 | The physical OS folder picker. `showDirectoryPicker()` and the `webkitdirectory` fallback were read in source and their handlers exercised by setting `files` directly; the picker window itself, its cancelled state, and the relative-path shape a real folder arrives with have not been driven by hand | this round | `docs/MANUAL_TEST_CHECKLIST.md` §19.2 | NOT TESTED |
| NT-37 | A *Correction ready* row in a real browser: the selection control, the `remove`/`add` diff, and a credential-shaped value arriving masked in the remove row. That state is covered by component tests — `src/pages/WorkspacePage.test.tsx` renders it through `prepareFixPlan`, `applyEdits` and `buildReviewDiff` — but on this two-logical-CPU host the live run settled every candidate at *Set aside*, because the engine's own 5000 ms syntax re-check budget was exceeded, so the ready row was never painted in Chromium. No threshold was changed to obtain it | this round | `docs/MANUAL_TEST_CHECKLIST.md` §19.6 | NOT TESTED |
| NT-38 | Firefox and WebKit for `/workspace`: the one-column layout, the `accept` list a container picker honours, and whether the focus ring survives each engine's default styling. Every observation in this increment is Chromium | this round | `docs/MANUAL_TEST_CHECKLIST.md` §19.7 | NOT TESTED |
| NT-39 | The page's own drop handler (`onDrop` into `sourcesFromDrop`). The module behind it is covered by `src/features/analyzer/upload/sources.test.ts`; the workspace's wiring, its dragging style, and a folder drop through a real `DataTransfer` were not exercised, because the browser surface stopped answering before that step | this round | `docs/MANUAL_TEST_CHECKLIST.md` §19.2 | NOT TESTED |
| NT-40 | Rendered responsive layout and forced colours: the `1439px` and `900px` grid rules were read out of `src/App.css` and restated in the checklist, not observed in a painted viewport, and no screenshot was taken — the in-app browser's viewport could not be attached (`NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`) and its script channel later timed out on every route including an untouched one, which is why the layout rows stay manual | this round | `docs/MANUAL_TEST_CHECKLIST.md` §19.7 | NOT TESTED |

Two things this addition deliberately does not claim. The workspace writes nothing and exports nothing, so no row
above is about a destructive path: the complete-project ZIP export remains on *Analyze code*, and
`docs/MANUAL_TEST_CHECKLIST.md` §19 says so in its opening paragraph. And the timeout behind NT-37 and NT-40 is
the same host property already carried as NT-34 — a grammar reload that overruns a fixed budget on a loaded
machine — so it is recorded as a machine state and a coverage gap, not as a product defect.
