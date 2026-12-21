# Todo MD

A GNOME Shell todo extension that keeps your tasks in a plain **markdown
checkbox** file (`~/todo.md` by default) and shows them in the panel menu. No
database, no proprietary format, no cloud — the file stays readable in any
editor, on any device.

**[Download Todo MD 0.30.1](https://github.com/ErtugrulSefaL/gnome-todo-md/releases/tag/v0.30.1)**
for GNOME Shell 46–51 on Wayland. See [Install](#install) for setup.

<p align="center">
  <a href="docs/screenshots/todo-md-0.30.1-light.png"><img src="docs/screenshots/todo-md-0.30.1-light.png" width="48%" alt="Todo MD in light mode with seven tasks across Work, Home and Personal, two completed"></a>
  <a href="docs/screenshots/todo-md-0.30.1-dark.png"><img src="docs/screenshots/todo-md-0.30.1-dark.png" width="48%" alt="Todo MD in dark mode with the same tasks, including a reminder to send a project brief and a daily evening walk"></a>
</p>

## Your first task

Open the check mark in the top bar, choose **Add task**, type a title and
press **Enter**. Saving creates `~/todo.md` with a `General` heading if the
file is missing. To use an existing UTF-8 Markdown file, choose it in
**Preferences** before adding a task.

| While the panel is open | Action |
| --- | --- |
| Ctrl+N | Add a task or resume your draft |
| Space or Enter on a task | Toggle completion |
| Tab on a task | Reach its dates, reminders, star and actions |
| Alt+↑ or Alt+↓ | Move the focused task within its category |
| Esc | Leave the current menu or editor |

## Why Todo MD?

- **Plain Markdown.** A line like `- [ ] Send the invoice` is a task.
  A `## Work` heading starts a category. Edit the file in another editor
  and the panel picks up the changes.
- **Local storage.** The extension reads the configured file and stores its
  settings in GNOME. The Copy and Paste task actions use the system clipboard.
  The extension makes no network requests or subprocess calls.
- **Flexible organization.** Reorder tasks and categories in the panel.
  Saved filters let you see the same tasks in different orders without
  reorganizing the file.

## Features

- Panel indicator with a popup menu listing the tasks from your file
- **Sidebar**: `All`, `Categories` and collapsible `Filters` share a vertical
  navigation area that stays visible next to the task list.
  The header shows completed and total tasks for the current selection.
- **Category and filter management**: each group has a `+`. The selected item
  has a `⋯` button. The editor opens over the task area and deletion requires
  confirmation. Deleting a category removes the entire section, including notes.
- **Category colors**: the category editor includes a palette with a clearing
  swatch. The preferences window gives every category a
  free color dialog and a quick-palette menu with a `None` entry. Both write the
  same setting and changes apply to the menu instantly. Colors are stored by
  category name and shared by all todo files, so they survive switching files or
  removing a heading in another editor. Setting, clearing, renaming or deleting
  a category in the panel also affects its color entry for other files.
- **Quick add**. `Add task` opens the task form. A category view preselects that
  category. If there is only one destination, it is selected automatically.
  Otherwise, choose a destination in `All` or a saved filter.
  Press Enter in the title field to add the task once a category is selected.
  Tasks above the first category heading appear in `General`.
- **Checkbox column**: every row starts with a fixed-width circle — filled with
  the category color and checked when the task is done — so checking a task can
  never widen the menu
- **Scrollable menu**: the sidebar and task area scroll independently.
- **Plain bullets** appear in Markdown order in All and category views, at the
  same indentation as surrounding tasks. They can label task groups or hold
  notes under a task. Progress and saved filters use checkbox tasks.
- **Reordering**: press and hold the task title, then drag it relative to other
  tasks at the same level under the same parent. A parent moves together with its
  nested tasks and their order and tags. With the row focused, use Alt+Up /
  Alt+Down for the same move. To reorder a category,
  drag its item vertically in the sidebar. A category that cannot move (the
  implicit `General`, or a section
  holding lines above its heading) refuses the drop and says why
- **Move to category** in a task’s action menu moves the task and its nested
  content to another uniquely named category. A nested task becomes a top-level
  task in the destination.
- **Copy task as Markdown** copies a task and its nested content. **Paste
  Markdown below** inserts one copied subtree after the selected task’s nested
  content. Copied tasks receive new reminder identities on paste.
- **Fixed menu width**: the frame never widens or shrinks with the content; long
  texts truncate with an ellipsis
- Complete tasks and toggle stars from the row. The three-dot menu opens the task
  editor, adds or edits a tag, or opens the delete confirmation. Press an existing
  tag on the row to open its field directly.
- **Task scheduling**. The start and due fields open a calendar. Set the due
  time, reminders and repeat schedule in the same form. `Save changes` writes
  the title and scheduling fields together. If you switch lists or close the
  panel, use `Resume draft` to continue an unsaved task in the same Shell session.
- **Reminder delivery (v0.26.0)**. Renaming a task preserves its delivery
  history, and the next reminder uses the new title. Simultaneous and missed
  occurrences are combined into one notification per task.
- **Saved task views (v0.27.0)**. Use the sidebar's `Filters` group to create,
  edit or delete saved views. Combine category, recurrence, star, and completion filters
  with file order or due-date sorting, optionally putting starred tasks
  first. The view definitions live in your GNOME profile and the Markdown
  file keeps its original order.
- Completed tasks get a strikethrough and faded text
- **Live reload**: edits made outside the Shell (vim, atomic writes, anything)
  are picked up instantly

## Install

Install the prebuilt ZIP from GitHub Releases. The command below downloads and
installs it.

```bash
curl -fsSL -o /tmp/todo-md.zip https://github.com/ErtugrulSefaL/gnome-todo-md/releases/latest/download/todo-md.zip \
  && gnome-extensions install --force /tmp/todo-md.zip \
  && echo "Todo MD installed. Log out and back in, then enable it: gnome-extensions enable todo-md@ertugrulsefal.github.com" \
  || echo "Install FAILED - nothing was installed; the message above says why."
```

That always pulls the newest release zip and installs it; it stays quiet while
downloading and only speaks up if something goes wrong. `gnome-extensions
install` itself prints nothing on success, so the last line of the command is
what tells you it worked: **`Todo MD installed.`** means the files are in
`~/.local/share/gnome-shell/extensions/` (schema compiled too) — any other
message, or the `Install FAILED` line, means nothing was installed.

Now **log out and back in** — the Shell only scans that directory at startup —
then enable the extension and print its state:

```bash
gnome-extensions enable todo-md@ertugrulsefal.github.com
gnome-extensions info todo-md@ertugrulsefal.github.com | grep -E '^  (Version|State):'
```

The last line of that output must read `State: ACTIVE`, and the line above it
names the version you installed. `DISABLED` means it is installed but not
switched on (run the `enable` command again), `OUT OF DATE` means the zip does
not list your GNOME version, and `ERROR` means it failed to load — `journalctl -f`
in another terminal shows why.

### Update

Run the same command again — it ends with `Todo MD installed.` when it worked.
`--force` replaces the installed copy (without it the installer refuses to touch
an existing extension), and your settings and `~/todo.md` are untouched. Log out
and back in afterwards. Starting with v0.26.0, Todo MD assigns
[reminder identities](#reminder-identity) when it reads a writable task file.

### From source, one line (needs `git` and `zip`)

```bash
D=$(mktemp -d) && git clone --depth 1 https://github.com/ErtugrulSefaL/gnome-todo-md "$D" && bash "$D/tools/make-package.sh" && gnome-extensions install --force "$(ls -t "$D"/dist/*.zip | head -n1)" && echo "Todo MD installed."
```

This builds from the current `master` instead of the release, so use it when you
want the newest unreleased code. `sudo apt install git zip` if either is
missing; `make-package.sh` prints the install command for the zip it built.

### With the browser

The [latest release](https://github.com/ErtugrulSefaL/gnome-todo-md/releases/latest)
lists the same zip under **Assets** as `todo-md.zip` (and under its versioned
name); hand the downloaded file to the same installer:

```bash
gnome-extensions install --force ~/Downloads/todo-md.zip && echo "Todo MD installed."
```

### Troubleshooting

- **`Can’t recursively copy directory`** — `gnome-extensions install` unpacks
  through `~/.cache` first and then moves the result into `~/.local/share`,
  which fails when those two are on different filesystems (known Shell
  behaviour, [issue #2821](https://gitlab.gnome.org/GNOME/gnome-shell/-/issues/2821)).
  Unpack straight into the extension directory and compile the installed schema:

  ```bash
  DEST=~/.local/share/gnome-shell/extensions/todo-md@ertugrulsefal.github.com
  mkdir -p "$DEST"
  unzip -o /tmp/todo-md.zip -d "$DEST"
  glib-compile-schemas --strict "$DEST/schemas"
  ```

> [!NOTE]
> Once the review finishes, installs and updates move to extensions.gnome.org —
> the Extensions app and the website. These release zips stay available for the
> GNOME versions not published there yet.

## Settings

```bash
gnome-extensions prefs todo-md@ertugrulsefal.github.com
```

(Or: Extensions app → Todo MD → the gear icon.)

| Setting | Default | Range | Notes |
|---|---|---|---|
| Todo file path | `~/todo.md` | — | An empty value means the default; `~` and `~/` are expanded to your home directory. The file is watched live, and changing the path re-wires the watcher immediately — no Shell reload needed |
| Menu width | 500 px | 500–2000 | The sidebar and task area remain visible together. Long names can truncate with an ellipsis. |
| Max menu height | 400 px | 200–2000 | Height of the scrollable content area |
| Category colors | empty | — | Category name → CSS color; edited from the preferences window or from the panel menu |

## The file format

Try a copy of [the sample task file](examples/todo.md) to explore a busy list,
dated and recurring tasks, and tag repair. Saved filters are set up in the panel.

```markdown
# My TODOs

## General

- [ ] buy milk
- [x] already done

## Work

- [ ] report
```

Anything that is not a `##` heading or a checkbox line (notes, blank lines,
plain list items, other markers) is preserved verbatim on every rewrite — the
file stays hand-editable.

### Reminder identity

Todo MD adds an `@notifyid(...)` tag to tasks with a valid reminder rule when
their Markdown file is writable.
Keep that tag when renaming a task in an external editor. Each task has its own
delivery history, including tasks with identical titles and rules. On upgrade
from v0.25.0, Todo MD carries over delivery records that still match the task's
title and rule. Tasks in a read-only file keep using the earlier delivery
identity until Todo MD can write the tag.

### Deliberate normalizations

When Todo MD rebuilds a section, it can normalize the following Markdown:

| Written as | If you wrote | Why |
|---|---|---|
| `[x]` | `[X]` | one canonical spelling of "done" |
| `## Name` | `##Name` | the space is required by the format |
| `- [ ] text` | `-  [ ]  text` | canonical task prefix |

Line endings are **not** one of them: a file with Windows line endings is
written back with Windows line endings, so editing it through WSL or a Windows
editor does not produce a whole-file diff.

A UTF-8 byte order mark (BOM), the invisible signature some Windows editors put
at the start of a file, is also kept. Todo MD ignores it when reading the first
line and preserves its bytes on save.

## Data & privacy

Todo MD reads and writes exactly one file — the markdown todo file you configure
— plus its own GSettings schema. There are no network requests, no
subprocesses. Clipboard text is accessed only for explicit copy and paste
actions. Writes are atomic (`Gio.File.replace_contents`,
temp file + rename), and the `Gio.FileMonitor` on the file recognises the
extension's own writes so they do not trigger a second rebuild.

Before saving, the panel re-reads the file and checks that its contents and
existence still match the displayed document. It passes the latest ETag to the
atomic replacement. A writer that changes the file during the replacement
window while preserving its ETag can still race this check. If an external edit
is detected, check the refreshed list before retrying. A conflicting task draft
stays recoverable. Invalid UTF-8 or embedded NUL bytes block editing until the
file is repaired.

If headings share a category name, rename them in the Markdown file before
adding tasks to, renaming, deleting, or reordering that category. Existing tasks
can still be edited individually.

Like most panel extensions, Todo MD builds on GNOME Shell's internal JavaScript
modules (panel menu, popup menu, drag-and-drop) and on St/Clutter. These APIs may
change across Shell releases, so compatibility checks are part of release
verification.

## Development

Start with the [architecture guide](docs/architecture.md) for the runtime
entry points, data flow, and where to make and test changes.

```bash
# Automated checks (GJS, no running GNOME Shell needed)
gjs -m tests/run_tests.mjs

# Extension state check (after logging out and back in to load a UI change)
./tests/smoke.sh
```

The suite covers document logic, file synchronization, compatibility helpers
and static source checks. It writes fixtures in a temporary directory and reads
`~/todo.md` at startup and teardown for an integrity comparison. Look for
`RESULT_OK=true`. CI also checks the schema and each module's syntax, then runs
the Shexli gate on the package.

The smoke check should print `OK` with `ACTIVE`. For a locked-session `SKIP`,
unlock and rerun it. If `gnome-extensions` is unavailable, use a GNOME session
with the command installed. The maintainer verifies layout and interaction
manually.

For a development install symlinked to this checkout, run
`glib-compile-schemas --strict todo-md@ertugrulsefal.github.com/schemas/`
after a schema change, then log out and back in to load it on GNOME 50.

For local JavaScript development, turn on **Live-reload JavaScript** in
**Preferences → General → Development**. After a source edit, Todo MD refreshes
once the popup is closed and pending edits are resolved. The refresh button in
the header also requests a reload. A build that fails to import or start leaves
the previous widget running. The setting is off by default. GJS retains old
modules until sign-out, so repeated reloads can increase memory use during a
development session. Changes to the loader, stylesheets, or GSettings schemas
still need a fresh Shell session.

For the targeted headless Wayland test on GNOME 50.1, build the package with
`bash tools/make-package.sh` and pass its ZIP path to
`bash tests/shell-tags.sh`. The script starts a Shell with an isolated home
directory and settings.

Run `bash tests/saved-views.sh regression` for saved-view filtering, task
actions, and persistence across two headless Wayland sessions with the same
temporary profile. Run `bash tests/saved-views.sh panel` for view management.

To try the sample in an isolated Wayland window, run the following on GNOME 50
with Mutter Devkit installed:

```bash
TODO_MD_PHASE17_FIXTURE=examples/todo.md bash tests/phase17-ui.sh manual 500 light
```

## Planned

- [ ] Notification follow-up
- [ ] Interface and usability improvements
- [ ] Configurable global shortcut to open the panel
- [ ] Desktop widget

## File layout

| Path | Purpose |
|---|---|
| `todo-md@ertugrulsefal.github.com/extension.js` | Lifecycle, menu, interaction state |
| `todo-md@ertugrulsefal.github.com/storage.js` | Pure functions: parse, mutate, serialize `~/todo.md` |
| `todo-md@ertugrulsefal.github.com/sidebar.js` | Persistent category and filter navigation |
| `todo-md@ertugrulsefal.github.com/rowFactory.js` | Task rows and task actions menu |
| `todo-md@ertugrulsefal.github.com/taskEditor.js` | Shared task form |
| `todo-md@ertugrulsefal.github.com/taskDraft.js` | Task draft and scheduling validation |
| `todo-md@ertugrulsefal.github.com/scheduleControls.js` | Calendar and scheduling inputs |
| `todo-md@ertugrulsefal.github.com/compat.js` | Version shims for Shell APIs that changed shape |
| `todo-md@ertugrulsefal.github.com/menuView.js` | Menu view assembly: sections, scroll wrapper, rebuilds |
| `todo-md@ertugrulsefal.github.com/categoryPanel.js` | Category editing, colors, and deletion |
| `todo-md@ertugrulsefal.github.com/managementDialog.js` | In-panel editor layout, focus, and draft confirmation |
| `todo-md@ertugrulsefal.github.com/panelForm.js` | Shared editor fields and choice rows |
| `todo-md@ertugrulsefal.github.com/savedViewPanel.js` | Saved-filter editor |
| `todo-md@ertugrulsefal.github.com/savedViews.js` | Saved-view settings, filtering, and sorting |
| `todo-md@ertugrulsefal.github.com/taskActions.js` | Task editing, adding, toggling, and deletion |
| `todo-md@ertugrulsefal.github.com/dragDrop.js` | Task and category reordering, plus the keyboard task move |
| `todo-md@ertugrulsefal.github.com/fileSync.js` | The todo file: cached read, async load, atomic write, monitor |
| `todo-md@ertugrulsefal.github.com/prefs.js` | GTK preferences window |
| `todo-md@ertugrulsefal.github.com/stylesheet.css` | Menu styling |
| `todo-md@ertugrulsefal.github.com/metadata.json` | Extension metadata and supported GNOME Shell versions |
| `todo-md@ertugrulsefal.github.com/schemas/` | GSettings schema |
| `tests/run_tests.mjs` | GJS unit, integration and static checks |
| `tests/smoke.sh` | Check the extension state in the running Shell |
| `tests/shell-tags.sh` | Run packaged tag and reminder checks in a headless Wayland Shell |
| `tests/saved-views.sh` | Check saved views with temporary Markdown and settings |
| `tools/make-package.sh` | Build the installable zip |
| `tools/shell-api.sh` | Probe the installed Shell for every API the extension uses |
| `docs/screenshots/` | Screenshots, named after the version they show |

## License

GPL-3.0 — see `LICENSE`.
