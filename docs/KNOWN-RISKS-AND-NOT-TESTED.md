# Known risks and NOT TESTED register

## About this register

As at `2026-11-28`, measured against commit `307e472772ef5a4757a8a45e67e7b086c88a5d6d`. The risk
adjudication and the carry-forward census were performed by the M-11 auditor from
`handoff-audit/LOOP-A-P6-20261125/`; the rows below are transcribed from those measurements and the four
Loop-A-P4 reports named in the carry-forward table's `source` column. Where a status depends on a command,
the command's target file is named.

A row is marked `NOT TESTED` when no command established it. A row is never marked `NOT TESTED` because a
command failed — a failing command is evidence, and it is recorded as a finding instead.

## Risk register (roadmap R-01 to R-12, re-adjudicated)

The roadmap's register is a pre-loop snapshot. Four of its rows are now wrong: two have closed, one is
closed by exclusion and one is closed as scoped. Each row below carries its status as re-measured today,
not as the roadmap originally recorded it.

| ID | roadmap text (abridged) | status today | how I know |
|---|---|---|---|
| R-01 | D-45-1: unexplained 5,850 ms ReDoS growth red | OPEN WATCH | CI **#117** body-graded `0 failed` on `7746c68`; the same class still reddens locally on this host (recorded in the F-24-1 close-out as box state, 2 logical CPUs) |
| R-02 | Production deployment commit unverified | NOT TESTED | no Vercel observation of `7746c68` from this session; `gh`/dashboard reads were never granted, and per owner rule the observation is asked for rather than a token |
| R-03 | Branch protection and required checks unobservable | NOT TESTED | never observed; unchanged since the roadmap was written |
| R-04 | Screen-reader, Firefox, Safari, physical-device QA not performed | OPEN | M-06 is still queued; automated tests are not manual evidence |
| R-05 | #99 depends on the final mascot mark and #80 design | OPEN / conditional | `PLAN-01:265` heads the block "UI items (owner rule: UI last)" and `:267` defines #80-HOME without an approval marker; the explicit NOT-AUTHORISED ruling is recorded in `an21b-closeout-handoff-payload.md:47`, and the sibling items carry `Depends: ... O-06` (`PLAN-01:269`). The UI phase stays a reserved STOP |
| R-06 | M-07 / M-08 implementation scope unknown until P-02 | CLOSED-BY-EXCLUSION | P-02, P-02b, M-07R, M-08R all delivered; `grep -c` on `PLAN-01.md` gives `M-07I=0` and `M-08I=0`, so no implementation item was ever enumerated for them. Positive control that the filter fires: `AN-18=3`, `M-05I=4` on the same file — a zero here is absence, not a broken needle |
| R-07 | Local `main` is stale at `e227707` | **CLOSED** | `git ls-remote` read `main` = `origin/main` = `7746c68845b61803ef6a87474231ae7eeecb27b8` this session |
| R-08 | #152 may expand the improvement surface | CLOSED-AS-SCOPED | the competitor investigation is complete and, per the directive, reported that it authorised nothing |
| R-09 | Squash history: `a8bf6c0` is not an ancestor of `main` | STILL TRUE | `git merge-base --is-ancestor a8bf6c0 7746c68` returned non-zero and printed `NOT_ancestor_of_main` |
| R-10 | CI does not run on branch pushes alone | STILL TRUE | `git show 7746c68:.github/workflows/ci.yml` lines 3-6: `on:` / `push:` / `branches:` / `- main` |
| R-11 | Tracker remains unchanged | OPEN (policy) | O-11 was not granted; nothing here modifies the tracker |
| R-12 | Governance ceiling forbids ledger growth | OPEN (policy) | S2 is sealed with no §274; this round's record lives in the separate post-governance audit ledger, not the S2 ledger |

Net: 2 closed, 1 closed-by-exclusion, 1 closed-as-scoped, 2 still-true-by-measurement, 2 NOT TESTED,
4 open policy/watch.

## Risks that arose during the loop and are not in the roadmap register

- **N-1 command provenance gap (from V-01).** 15 of 45 matrix rows record no command
  (`command_recorded=15`, `command_provenance: verdict_field=0 carrier_context=15 not_recorded=15`,
  `exit_status_recorded=27`) — measured on `v01-matrix.run7.log`. So "every item was verified by a
  command" is a claim the evidence does not support; "every delivered item inherits to `main` through a
  git-resolvable leg" is the claim it does support.
- **N-2 `NOT_ASSERTED_UNDER_CI=9`.** Nine CI assertions are not exercised in the CI venue. Stable at 9
  since CI #114; measured on #117's own body.
- **N-3 box-relative reds.** Three pre-flight checks redden on this host independent of branch state
  (`repoSecrets` 22,508 > 15,000, ReDoS ratio 3.39, timingFloor clock refusal) because the machine has 2
  logical CPUs. Documented rule: a census pin may follow a real change, a threshold may not.
- **N-4 D-45-1 remains unclosed.** Its mechanism is still not established, and F-241-4 stays PROPOSED
  because `:97` prints `steps.length` and discards the iterations it counted — a starved box therefore
  reads as a coarse clock. That is precisely why it is a watch and not a task.
- **N-5 the "no HCL parser" wording family.** Three README sites (`L794`, `L102`, `L1195`) read "no HCL
  parser". At the language level that is true: `src/features/analyzer/engines/engineSources.ts` has no
  `hcl` entry, and Terraform is a separate entry that `L791` already lists as available. Editing one of
  the three sites alone would make the README inconsistent with the other two, and the misleading licence
  clause is already correctly carried by `docs/ENGINE-LICENCES.md:62,68,105` with
  `public/licenses/Apache-2.0-tree-sitter-hcl.txt` present. Left unchanged as a family; any rewrite is a
  PROPOSED item and is not authorised here.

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

## Icon and metadata provenance gap

Row **R-GAP-1**: the two icons and their `index.html` declarations exist — `public/favicon.ico` and
`public/apple-touch-icon-180x180.png` are declared at `index.html:6` and `:7` — but no committed document
names them, and `public/licenses/` holds only the HCL text. The limit this states: the repo cannot at
present show a licence chain for `favicon.ico` or `apple-touch-icon-180x180.png`. These are facts only;
no licence, generator or provenance is asserted for either icon.

## Versioning and release policy

Facts: `package.json` line 4 reads `"version": "0.1.0"`, and the package is `"private": true`. The only tag
in the repo is `baseline-99-i`. `.github/workflows/ci.yml` triggers on `push: [main]` and on pull requests,
and contains no release or deploy job; it does not run on a branch push alone. The gap this states: no
versioning scheme, changelog or release policy is defined anywhere in the tree, and this document does not
invent one.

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

Three checks redden on a low-CPU box independent of branch state: the `repoSecrets` byte ceiling, the
ReDoS ratio, and the timing-floor clock refusal. The standing rule beside them: a census pin may follow a
real change, a threshold may not.

Whether each checklist item runs clean on a given machine is host-dependent; the M-11 worker evidence
records the gates that were actually executed, and this document records no checklist run of its own.