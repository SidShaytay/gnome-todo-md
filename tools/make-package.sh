#!/usr/bin/env bash
# Build the extensions.gnome.org package zip WITHOUT touching the repo layout.
#
# The zip root must contain only runtime files (EGO review rules):
#   extension.js metadata.json prefs.js storage.js sidebar.js rowFactory.js
#   fileSync.js liveReload.js taskActions.js categoryPanel.js managementDialog.js dragDrop.js menuView.js
#   panelForm.js taskEditor.js taskDraft.js scheduleControls.js compat.js repeat.js reminders.js
#   notificationScheduler.js savedViews.js savedViewPanel.js stylesheet.css
#   schemas/<id>.gschema.xml LICENSE
# README.md / CHANGELOG.md / tests/ / docs/ / *.compiled are never packaged.
#
# Usage:  bash tools/make-package.sh
# Output: dist/<uuid>-<version-name>.zip + the exact install command to run.
# Needs:  bash + zip only. jq is NOT required (the README's install path must
#         work on a machine that has nothing but git and zip).
set -euo pipefail
cd "$(dirname "$0")/.."

EXT_DIR="todo-md@ertugrulsefal.github.com"
DIST_DIR="dist"
METADATA="$EXT_DIR/metadata.json"

# Read uuid + version from metadata.json (single source of truth).
read_meta() {
    sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$METADATA" | head -n1
}

UUID=$(read_meta uuid)
VERSION=$(read_meta version-name)
SCHEMA_ID=$(read_meta settings-schema)
SCHEMA_FILE="$EXT_DIR/schemas/$SCHEMA_ID.gschema.xml"

if [ -z "$UUID" ] || [ -z "$VERSION" ] || [ -z "$SCHEMA_ID" ]; then
    echo "ERROR: could not read uuid / version-name / settings-schema from $METADATA" >&2
    exit 1
fi

# Fixed package list. LICENSE lives at the repo root (single copy, GitHub
# detection); the script copies it into the zip root at packaging time.
FILES=(
    "$EXT_DIR/extension.js"
    "$EXT_DIR/metadata.json"
    "$EXT_DIR/prefs.js"
    "$EXT_DIR/storage.js"
    "$EXT_DIR/fileSync.js"
    "$EXT_DIR/liveReload.js"
    "$EXT_DIR/taskActions.js"
    "$EXT_DIR/categoryPanel.js"
    "$EXT_DIR/managementDialog.js"
    "$EXT_DIR/panelForm.js"
    "$EXT_DIR/dragDrop.js"
    "$EXT_DIR/menuView.js"
    "$EXT_DIR/sidebar.js"
    "$EXT_DIR/rowFactory.js"
    "$EXT_DIR/taskEditor.js"
    "$EXT_DIR/taskDraft.js"
    "$EXT_DIR/scheduleControls.js"
    "$EXT_DIR/compat.js"
    "$EXT_DIR/repeat.js"
    "$EXT_DIR/reminders.js"
    "$EXT_DIR/notificationScheduler.js"
    "$EXT_DIR/savedViews.js"
    "$EXT_DIR/savedViewPanel.js"
    "$EXT_DIR/stylesheet.css"
    "$SCHEMA_FILE"
    "LICENSE"
)

# Fail fast if any expected file is missing (e.g. schema renamed again).
for f in "${FILES[@]}"; do
    [ -f "$f" ] || { echo "ERROR: missing package file: $f" >&2; exit 1; }
done

mkdir -p "$DIST_DIR"
STAGING=$(mktemp -d "$DIST_DIR/.package.XXXXXXXX")
trap 'rm -rf "$STAGING"' EXIT
OUT="$DIST_DIR/$UUID-$VERSION.zip"

# Fixed order and ZIP timestamps make the same source reproducible across hosts.
entries=()
for f in "${FILES[@]}"; do
    entry=${f#"$EXT_DIR"/}
    mkdir -p "$STAGING/$(dirname "$entry")"
    cp "$f" "$STAGING/$entry"
    entries+=("$entry")
done
(
    cd "$STAGING"
    export TZ=UTC
    touch -t 198001010000.00 -- "${entries[@]}"
    zip -X -q package.zip "${entries[@]}"
    unzip -tq package.zip
    diff -u <(printf '%s\n' "${entries[@]}") <(unzip -Z1 package.zip)
)

# Reject an omitted runtime module even if the package list itself is stale.
for f in "$EXT_DIR"/*.js; do
    [ -f "$STAGING/${f##*/}" ] || { echo "Missing runtime module: $f" >&2; exit 1; }
done
if unzip -Z1 "$STAGING/package.zip" | grep '\.compiled$'; then
    echo "ERROR: gschemas.compiled leaked into the package" >&2
    exit 1
fi
mv "$STAGING/package.zip" "$OUT"

echo "OK: $OUT"
echo "version-name: $VERSION  uuid: $UUID"
unzip -Z1 "$OUT" | grep -v '/$' | sort | sed 's/^/  /'

echo
echo "Install it with:"
echo "  gnome-extensions install --force $OUT"
