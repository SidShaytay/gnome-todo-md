# Todo MD

Before changing task handling, read “The file format” and “Development” in [README.md](README.md). Runtime code lives in `todo-md@ertugrulsefal.github.com/`.

## Choose the level of review

Use the most serious plausible consequence of a mistake, even for a one-line patch. Reassess if the scope changes. Keep the evidence in the task or pull request.

- **Trivial** changes leave behavior intact, such as correcting a typo. State the intended correction, check the rendered text or link and read the final diff. A short summary and the check result suffice. No deployment is needed.
- **Moderate** changes include UI interactions, filters and validation. Describe an observable success case and an edge case. Reproduce bugs before editing when possible. Add a regression test that fails for the original reason, then show it passes. For interaction-only changes, record repeatable steps and observed results in an isolated Shell. Run the GJS suite and relevant checks below. Review the diff against both cases, including the tests. If deployed, verify the changed interaction on the installed version.
- **Critical** changes can lose or corrupt tasks, break reminder identity, destabilize Shell, expose private data or publish a broken release. Follow the moderate steps. Before editing, describe what must survive failure and how to recover. Exercise the failure and recovery with disposable data. Have an independent reviewer inspect the implementation and evidence before merge. Resolve blocking findings and retest affected paths. For deployment, identify the previous working version, verify the exact package and repeat the safety check with a fixture. Stop rollout if verification fails.

Sid owns decisions about scope, residual risk, merging and deployment. Follow the authorization already given. A `v*` tag push triggers publication. Keep it separate from merging.

Before merging, check CI on the revision being merged. Report the actual review outcomes, remaining gaps and merge status. If Sid requested specific reviewers, identify each reviewer and what they examined. Never count self-review as independent review or a skipped check as a pass. Distinguish a built ZIP, a published release and a running installation. Give the revision or version and observed result for each step performed.

## Protect tasks and the desktop

- Keep Markdown parsing and edits in `storage.js`. For format changes, round-trip notes, blank lines and both LF and CRLF. Assert the exact output, including unrelated lines. Only apply the documented normalizations.
- Use `TodoFile.commitDraft()` in `fileSync.js` with the snapshot the user saw. Keep atomic writes and ETag checks. Test an external edit between display and save. The external edit must survive, the list must refresh and unsaved text must remain recoverable. Invalid UTF-8 and embedded NULs must block editing.
- Keep GTK preferences in `prefs.js` and panel UI in Shell modules. Check supported versions in `metadata.json` and isolate version-specific calls in `compat.js`. On disable, disconnect signals, cancel pending callbacks and monitors, and destroy actors. For lifecycle changes, disable with work pending and re-enable. Check for stale callbacks, duplicate handlers and Shell errors.

## Run checks from the repository root

The GJS suite reads `~/todo.md`, so use a temporary home. Check for `RESULT_OK=true` even when the command exits successfully.

```bash
(
    test_home=$(mktemp -d) || exit 1
    trap 'rm -rf -- "$test_home"' EXIT
    HOME="$test_home" gjs -m tests/run_tests.mjs
)
```

- For schema edits, run `glib-compile-schemas --strict --dry-run todo-md@ertugrulsefal.github.com/schemas/`.
- Add new runtime modules to the explicit list in `tools/make-package.sh`. For packaging changes, run `bash tools/make-package.sh` and inspect the ZIP contents. CI also checks module syntax and runs Shexli on the package.
- For UI changes, use `bash tests/saved-views.sh regression` or the relevant isolated Wayland test in the README with sample data. Record the Shell version and interactions checked. `tests/smoke.sh` only checks extension state in the current session.
