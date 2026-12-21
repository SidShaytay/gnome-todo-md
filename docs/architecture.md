# Todo MD architecture

Todo MD runs in GNOME Shell. The configured Markdown file (default `~/todo.md`) holds tasks, categories and schedules. [GSettings](../todo-md@ertugrulsefal.github.com/schemas/) holds the path, panel dimensions, category colors, saved views, reminder delivery history and live reload switch. The widget keeps the current selection and unfinished task draft in memory.

| Change | Start here |
| --- | --- |
| Startup, settings signals or shutdown | [TodoExtension](../todo-md@ertugrulsefal.github.com/extension.js) for Shell, [prefs.js](../todo-md@ertugrulsefal.github.com/prefs.js) for GTK preferences |
| Markdown syntax or save conflicts | [storage.js](../todo-md@ertugrulsefal.github.com/storage.js) for document operations and Gio I/O, [TodoFile](../todo-md@ertugrulsefal.github.com/fileSync.js) for cache and write checks |
| Navigation, filtering or row actions | [MenuView](../todo-md@ertugrulsefal.github.com/menuView.js), [sidebar.js](../todo-md@ertugrulsefal.github.com/sidebar.js), [savedViews.js](../todo-md@ertugrulsefal.github.com/savedViews.js) and [RowFactory](../todo-md@ertugrulsefal.github.com/rowFactory.js) |
| Editor behavior or validation | [ManagementDialog](../todo-md@ertugrulsefal.github.com/managementDialog.js) for focus and confirmation, [taskEditor.js](../todo-md@ertugrulsefal.github.com/taskEditor.js) for fields, [taskDraft.js](../todo-md@ertugrulsefal.github.com/taskDraft.js) for draft validation |
| Completion or reminder delivery | [repeat.js](../todo-md@ertugrulsefal.github.com/repeat.js), [reminders.js](../todo-md@ertugrulsefal.github.com/reminders.js) and [NotificationScheduler](../todo-md@ertugrulsefal.github.com/notificationScheduler.js) |

## From file to panel

`TodoExtension._enableWidget()` wires the controllers together, adds the indicator and starts `_loadTodo({rewatch: true})`. The file monitor and opening the menu both trigger asynchronous reads. A path change clears the cache, advances its epoch and replaces the monitor. `TodoFile.load()` ignores callbacks from superseded reads and can skip a refresh for identical content already shown.

`MenuView.refreshTodoMenu()` reads the cached snapshot. `parseDocument()` records tasks with their zero-based source line numbers and retains notes and blank lines. `renderSections()` prepares the sidebar and list. All and category views use the document's outline for plain bullets and their nested rows. Saved views filter and sort checkbox tasks across sections. **A task index always refers to a line in the displayed snapshot.** A sorted row's screen position cannot identify the line to edit.

## From row to disk

1. `RowFactory` receives callbacks from the extension. For a title edit, [TaskActions](../todo-md@ertugrulsefal.github.com/taskActions.js) keeps the original task and snapshot in a draft. Closing the popup destroys the form but keeps a dirty task draft available to resume.
2. `_saveDraft()` validates the form with `taskDraftText()` and calls `replaceTaskText()` with the original line index and expected text. [DragDrop](../todo-md@ertugrulsefal.github.com/dragDrop.js) and [CategoryPanel](../todo-md@ertugrulsefal.github.com/categoryPanel.js) use their own document transformations and the same save boundary.
3. `TodoFile.commitDraft()` checks the snapshot against the cache. It re-reads the file, rechecks the path and snapshot, and verifies existence and bytes before atomic replacement. For an existing file it passes the fresh ETag to `replaceTodo()`. See [Data & privacy](../README.md#data--privacy) for the remaining race window.
4. Task saves reload on `conflict` and retain the draft. A pending read can return `pending`. Invalid UTF-8 and embedded NULs block edits. A missing file permits creation.

Category renames cross two stores. After saving the heading, `CategoryPanel._save()` updates the color map and category references in saved views. [SavedViewPanel](../todo-md@ertugrulsefal.github.com/savedViewPanel.js) edits view definitions directly in GSettings.

## Scheduling and background writes

`toggleScheduledTask()` handles completion. A valid repeating task advances in place, shifting its dates and fixed reminders. Review the resulting Markdown as well as the checkbox state.

A load or ordinary commit also refreshes reminders, even with the menu closed. `NotificationScheduler.refresh()` can assign `@notifyid` tags through the same commit path. The extension passes `notify: false` to avoid recursively refreshing the scheduler. When migrating existing delivery records, the scheduler stages old and new keys in `notification-watermarks` before writing IDs. Recovery checks which IDs reached disk. `planReminders()` computes deliveries and the next wake-up. The scheduler owns the timer and Shell notifications.

## Lifecycle and checks

The original extension instance stays registered in Shell and owns the optional [live reload loader](../todo-md@ertugrulsefal.github.com/liveReload.js). The loader watches the registered extension directory for JavaScript changes other than `prefs.js`. It copies the Shell modules to a fresh temporary directory so GJS imports them under new URIs. Replacement waits for the popup to close, drafts and drag operations to finish, file I/O to settle and the session to unlock. An import failure leaves the existing widget in place. If widget startup fails, the loader attempts to restart the outgoing widget. The loader itself, GTK preferences, styles and schemas have their own loading paths.

Pair widget setup with cleanup in `_disableWidget()`, including outstanding reads, timers, global handlers and actors. Check [metadata.json](../todo-md@ertugrulsefal.github.com/metadata.json) for supported Shell versions and [compat.js](../todo-md@ertugrulsefal.github.com/compat.js) for popup API differences.

- Run [the GJS suite](../tests/run_tests.mjs) with the temporary home command in [AGENTS.md](../AGENTS.md#run-checks-from-the-repository-root). Look for `RESULT_OK=true`. For storage changes, compare exact LF and CRLF output and exercise an external edit between display and save.
- For Shell interactions, use [the isolated Wayland checks](../README.md#development). `bash tests/saved-views.sh regression` exercises task actions and persistence across sessions. [The shell-tags harness](../tests/shell-tags.sh) also tests live reload, including draft preservation and failed builds. The smoke test checks extension state only.
- Add new runtime modules to the explicit file list in [make-package.sh](../tools/make-package.sh). Inspect the built ZIP before testing the packaged extension.
