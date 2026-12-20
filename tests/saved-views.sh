#!/usr/bin/env bash
set -euo pipefail

if [[ $# -eq 0 || $# -gt 2 ||
      ("$1" != model && "$1" != panel && "$1" != regression) ||
      ("$1" == model && $# -ne 1) ]]; then
    printf 'Usage: bash tests/saved-views.sh model | {panel|regression} [extension.zip]\n' >&2
    exit 2
fi

package=
if [[ $# -eq 2 ]]; then
    if [[ ! -f "$2" ]]; then
        printf 'Extension ZIP not found: %s\n' "$2" >&2
        exit 2
    fi
    package=$(realpath "$2")
fi

repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
profile=$(mktemp -d /tmp/todo-md-views.XXXXXXXX)
trap 'rm -rf "$profile"' EXIT
mkdir -m 700 "$profile"/{home,config,data,cache,state,runtime,tmp,schemas}
export HOME="$profile/home" XDG_CONFIG_HOME="$profile/config" XDG_DATA_HOME="$profile/data"
export XDG_CACHE_HOME="$profile/cache" XDG_STATE_HOME="$profile/state" XDG_RUNTIME_DIR="$profile/runtime"
export TMPDIR="$profile/tmp"

if [[ "$1" != model ]]; then
    extension=todo-md@ertugrulsefal.github.com
    if [[ -z "$package" ]]; then
        stage="$profile/source"
        mkdir -p "$stage/tools"
        cp tools/make-package.sh "$stage/tools/"
        cp -R LICENSE "$extension" "$stage/"
        bash "$stage/tools/make-package.sh" > "$profile/package.log" 2>&1 || {
            cat "$profile/package.log"
            exit 1
        }
        packages=("$stage"/dist/"$extension"-*.zip)
        package=${packages[0]}
    fi
    export GSETTINGS_BACKEND=keyfile XDG_CURRENT_DESKTOP=GNOME LIBGL_ALWAYS_SOFTWARE=1
    export WAYLAND_DISPLAY=gnome-shell-saved-views-test TODO_MD_SMOKE="$repo/tests/smoke.sh"
    unset DISPLAY WAYLAND_SOCKET GSETTINGS_SCHEMA_DIR
fi

if [[ "$1" == panel ]]; then
    cat > "$profile/home/todo.md" <<'MARKDOWN'
# Tasks
## Work
- [ ] Work first @due(2026-12-05) @starred(1) @repeat(every=1d,by=due,anchor=2026-12-05)
## Home
- [ ] Home first @due(2026-12-01) @starred(1) @repeat(every=1d,by=due,anchor=2026-12-01)
- [x] Done @due(2026-12-02) @starred(1) @repeat(every=1d,by=due,anchor=2026-12-02)
## Outside
- [ ] Outside first @due(2026-11-01) @starred(1) @repeat(every=1d,by=due,anchor=2026-11-01)
MARKDOWN
    if ! timeout --kill-after=5s 45s dbus-run-session -- gnome-shell-test-tool \
        --headless --disable-animations --extension "$package" "$repo/tests/saved-views-panel.js" \
        > "$profile/shell.log" 2>&1 ||
        ! rg -q 'SAVED_VIEWS_PANEL_OK$' "$profile/shell.log" ||
        ! rg -q 'is ACTIVE$' "$profile/shell.log"; then
        cat "$profile/shell.log"
        exit 1
    fi
    rg 'SAVED_VIEWS_PANEL_OK$|Saved views test:|is ACTIVE$' "$profile/shell.log"
    exit 0
fi

if [[ "$1" == regression ]]; then
    bash "$repo/tests/saved-views.sh" model

    installed="$XDG_DATA_HOME/gnome-shell/extensions/$extension"
    mkdir -p "$installed"
    unzip -q "$package" -d "$installed"
    glib-compile-schemas --strict "$installed/schemas"
    gsettings set org.gnome.shell enabled-extensions "['$extension']"
    gsettings set org.gnome.desktop.interface enable-animations false
    export TODO_MD_VIEWS_CHECKPOINT="$profile/checkpoint.json"
    export SHELL_BACKGROUND_IMAGE=/usr/share/gnome-shell/perf-background.xml

    # Both launches keep HOME, XDG_DATA_HOME and the keyfile backend's configuration.
    for phase in first restart; do
        log="$profile/$phase.log"
        if ! TODO_MD_VIEWS_PHASE="$phase" timeout --kill-after=5s 45s dbus-run-session -- gnome-shell \
            --headless --virtual-monitor 1280x720 --wayland-display "todo-md-views-$phase" \
            --automation-script "$repo/tests/saved-views-regression.js" > "$log" 2>&1 ||
            ! rg -q "SAVED_VIEWS_SESSION_OK $phase$" "$log" ||
            ! rg -q 'is ACTIVE$' "$log"; then
            cat "$log"
            exit 1
        fi
        rg 'SAVED_VIEWS_SESSION_OK |Saved views test:|is ACTIVE$' "$log"
    done

    bash "$repo/tests/shell-tags.sh" "$package"
    printf '%s\n' SAVED_VIEWS_REGRESSION_OK
    exit 0
fi

export GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR="$profile/schemas"
printf '%s\n' '## Work' \
    '- [ ] Daily fixture @due(2026-12-01) @repeat(every=1d,by=due,anchor=2026-12-01)' \
    > "$profile/home/todo.md"
cp todo-md@ertugrulsefal.github.com/schemas/*.gschema.xml "$GSETTINGS_SCHEMA_DIR/"
glib-compile-schemas --strict "$GSETTINGS_SCHEMA_DIR"

if ! gjs -m tests/saved-view-settings.mjs > "$profile/model.log" 2>&1 ||
    ! rg -qx 'SAVED_VIEWS_MODEL_OK' "$profile/model.log"; then
    cat "$profile/model.log"
    exit 1
fi
if ! gjs -m tests/run_tests.mjs > "$profile/gjs.log" 2>&1 ||
    ! rg -q 'RESULT_OK=true$' "$profile/gjs.log"; then
    cat "$profile/gjs.log"
    exit 1
fi
rg 'SUMMARY:|RESULT_OK=true$' "$profile/gjs.log"
rg -x 'SAVED_VIEWS_MODEL_OK' "$profile/model.log"
