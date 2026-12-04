# Contributing

BugPilot is a local-first analyzer: the analysis runs in the browser tab, and every report has to stay
honest about what it did not check. The rules below describe how this repository actually operates.

## 1. Branch and merge model

- Work happens on a task branch named `task-<item>-<slug>`, created from current `main` — for example
  `task-an19-tsc-guard`, `task-45-timing-floor`.
- The implementer pushes the task branch only, and nobody merges their own branch.
- Two landing routes are in use, and `git log --first-parent` shows both. Route A: task branch, pull
  request, planner-verified merge to `main` — used for AN-18 slice 3 (PR #15), the owner-gated fixes
  (PR #16), the M-05I H-4 audit gate (PR #19) and each UI leg (PRs #18, #20-#25). Dependabot bumps come
  through pull requests too (PRs #9-#13), and because they are squash-merged each lands as one commit.
  Route B: a direct commit on `main` by the planner seat under the standing grant below — used for
  `8161cc9` through `ed0cda7` and for `8636e4e`. The older sentence claiming that no feature commit ever
  lands directly on `main` was measured false on 2026-12-04 and has been removed.
- Whichever route is used, the planner audits the diff, re-runs the §3 gate set, lands the work, and pushes
  `main`; the full suite is the pushed run, and that CI run is the verdict venue.
- Disclosure: the earlier wording "no direct commits to main" and "the owner authorises each merge" is
  superseded for the planner seat by the owner's standing grant of 2026-11-24, which lets that seat
  push to `main` and merge when it judges the work fit. The grant is standing and stays in force; this
  section describes the workflow as it operates, not a per-merge approval step.

## 2. Commit messages

- Conventional Commits, as already practised: `feat:`, `fix:`, `test:`, `diag:`, `refactor:`, plus
  `docs:` for documentation-only commits.
- One logical change per commit.
- The work item's id appears in the subject's scope or body, for example `refactor(analyzer): delete
  the unused isTscCheckable guard (AN-19)`.

## 3. Implementer gates before push

- `npm run lint` — `oxlint --deny-warnings`, zero warnings and zero errors.
- `npm run build` — `tsc -b && vite build`, so the type check is part of this gate.
- `npx vitest run <files>` targeted at the modules the change touches, not the whole suite.
- Every result is read from its own exit marker in a saved log, never inferred from a wrapper's exit
  code or a task notification. Gate logs are archived outside the repository.
- The full suite is CI's job on `main`, not the implementer's local step.

## 4. CI policy

CI runs on push to `main` and on pull requests (`.github/workflows/ci.yml`), and a task-branch push
intentionally runs no CI: a task branch is never consumed, only `main` is, so every landing is
adjudicated by the CI run its merge fires. Before the fast-forward, a landing is graded on its own pull-request run:
the draft pull request names the expected aggregate in its body, and those digits are read back from the fetched log.
Extending the push triggers to task branches would duplicate
the implementer's local gates and invite a branch run to be misread as the merge gate.

Action references in the workflow files are pinned to full commit SHAs instead of mutable version tags, so an
upstream release cannot silently change what a run executes. `.github/dependabot.yml` maintains those pins: when a
pinned action or dependency gains a release, Dependabot opens a pull request, and the merge run against `main` is
where that version change is exercised. Dependabot is configured by that file; a real scheduled pull request is what
proves it is working, and the first one may need a maintainer to approve the workflow run before CI executes on it.

`Audit dependencies` runs `npm audit --audit-level=high` against the lockfile, so a high or critical advisory reddens the
landing before the test and build minutes are spent. It reads the lockfile rather than
`actions/dependency-review-action` because that action needs GitHub Advanced Security, which this plan does not carry.
The gate carries no allowlist and no exception flag on purpose: an advisory with no fixed version stays red until the
dependency is upgraded or dropped, and tolerating one is an owner decision recorded in the item's evidence, outside this
repository. A commented-out step or an `--audit-level` change would hide the debt instead of naming it.

## 5. Rule-change bar

A change to an analyzer rule — a new rule, a pattern widened or narrowed, a caveat edit, a retirement —
merges only when both of these hold:

1. Fixtures under `src/features/analyzer/rules/fixtures/` prove the rule fires on its annotated lines
   and nowhere else on the benign corpus. Each fixture is an ordinary source file carrying
   `ruleid: bugpilot/<rule>` on every line the rule must report and `ok: bugpilot/<rule>` on every line
   it must stay quiet about; `src/features/analyzer/rules/annotationHarness.test.ts` drives the real
   emit path and asserts, per rule, that the reported line set equals the annotated set — so an
   unannotated hit fails the run. The corpus is derived from the shipped `ANALYZER_RULES`, which means a
   rule added without fixtures turns that file red on its own.
2. Any false-positive-cost census the item's plan entry requires is measured before the change and
   recorded in that item's evidence.

The annotation corpus covers the `ANALYZER_RULES` ids. Tree-sitter AST rules and sensitive-file-name
rules are covered by their own suites (`src/features/analyzer/engines/astRules.test.ts`,
`src/features/analyzer/rules/sensitiveFiles.test.ts`), and a change there carries the same bar through
those suites' negative cases. The next rule change is the demonstration of this bar.

## 6. Tags and governance

- Tags are owner-reserved. A seat creates a tag only under an express owner release naming tag creation, and the tag
  message states that release beside the graded run it certifies.
- Loop and audit evidence lives outside this repository and never enters a commit.
