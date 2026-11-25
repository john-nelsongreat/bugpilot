<!--
Internal work lands as a planner-verified fast-forward merge of a task branch, so no internal pull
request is opened. This template serves pull requests coming from outside that flow.
-->

## Checklist

- [ ] Branch and item: the branch is named `task-<item>-<slug>` and the work item id appears in the
      commit subject or body.
- [ ] Local gates, with their results: `npm run lint` (`oxlint --deny-warnings`, zero warnings),
      `npm run build` (`tsc -b && vite build`), and `npx vitest run <files>` targeted at the modules
      this change touches.
- [ ] Evidence: the path or link to the run logs and notes that back those results. Keep them outside
      the repository; they are not part of the commit.
- [ ] Rule changes: name the fixtures that prove the rule fires on its annotated lines and nowhere
      else, per `CONTRIBUTING.md` section 5.
- [ ] Honest scope: state what the change does not check, in the same words the report will use.

External pull requests may be squash-merged; planner task-branch merges are fast-forwards.
