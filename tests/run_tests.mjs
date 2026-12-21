/*
 * Phase 1 unit + integration tests for the todo extension.
 * Runs against the real storage.js module.
 *
 * SAFETY: the file-level tests write to a TEMPORARY file, never to
 * ~/todo.md. They used to snapshot the user's file, write over it and
 * restore it afterwards — which was destructive in a way the restore could
 * not undo: a live extension is watching ~/todo.md, so a fixture write
 * fired its file monitor, the refresh saw a document with no categories,
 * and it pruned the entire category-colors map through set_value. Silently,
 * permanently, on every single test run. The teardown check below now
 * proves the suite leaves the real file untouched.
 *
 * Each function is exercised individually; results print as:
 *   [PASS] <name> — detail
 *   [FAIL] <name> — detail
 *
 * Usage:  gjs -m tests/run_tests.mjs
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import * as Storage from '../todo-md@ertugrulsefal.github.com/storage.js';
import {TodoFile} from '../todo-md@ertugrulsefal.github.com/fileSync.js';
import {popupArgs} from '../todo-md@ertugrulsefal.github.com/compat.js';
import {testTaskDatesAndStars} from './task-dates-and-stars.mjs';
import {testRepeat} from './repeat-tests.mjs';
import {testReminders} from './reminder-tests.mjs';
import {testSavedViews} from './saved-view-tests.mjs';

// The extension's storage module no longer reads the disk (the Shell's read
// path is async), so the suite keeps its own synchronous read. This file is
// not shipped, so the sync read is not a Shell concern.
function readTodoSync(path) {
    const file = Gio.File.new_for_path(path);
    let content;
    try {
        const [, bytes] = file.load_contents(null);
        content = bytes ? new TextDecoder().decode(bytes) : '';
    } catch (e) {
        return {tasks: [], other: [], raw: '', ok: false};
    }
    return Storage.parseTodo(content);
}

// Where the file-level tests write.
const TODO = GLib.dir_make_tmp(null) + '/todo.md';
// The user's real file: read-only for this suite, verified at teardown.
const USER_TODO = GLib.get_home_dir() + '/todo.md';
const USER_RAW_AT_START = readTodoSync(USER_TODO).raw;

const results = []; // {name, ok, detail}
let ORIGINAL_RAW = '';

function record(name, ok, detail) {
    results.push({name, ok, detail: detail || ''});
}

// Snapshot the temporary test file once.
function snapshotOriginal() {
    ORIGINAL_RAW = readTodoSync(TODO).raw;
}

// Restore the original file using the (tested) write API.
// NOTE: when the file was absent (or empty) pre-test, delete it instead of
// writing '': GJS marshals an empty Uint8Array to NULL and
// g_file_replace_contents aborts on 'contents != NULL' — the write would be
// silently skipped. Absent and empty are equivalent inputs (readTodo yields
// '' for both), so restoring them by absence is byte-equivalent.
function restoreOriginal() {
    if (ORIGINAL_RAW === '') {
        try {
            Gio.File.new_for_path(TODO).delete(null);
        } catch (e) {
            // Nothing to delete; the file was already absent.
        }
        return;
    }
    Storage.writeTodo(TODO, ORIGINAL_RAW);
}

// ---- splitLines ----------------------------------------------------------

function testSplitLines() {
    const content = '# Title\n\n- [ ] Buy milk\n- [x] Write code\n\n## Notes\n- plain\n\n- [ ] Call mom\n';
    const parts = Storage.splitLines(content);

    record('splitLines: detects 3 tasks',
        parts.tasks.length === 3,
        JSON.stringify(parts.tasks.map(t => `${t.index}:${t.text}:${t.done}`)));

    record('splitLines: task fields correct',
        parts.tasks[0].text === 'Buy milk' && parts.tasks[0].done === false
        && parts.tasks[1].text === 'Write code' && parts.tasks[1].done === true
        && parts.tasks[2].text === 'Call mom' && parts.tasks[2].done === false,
        '');

    record('splitLines: preserves headings/notes/blank in other',
        parts.other.some(o => o.line === '# Title')
        && parts.other.some(o => o.line === '## Notes')
        && parts.other.some(o => o.line === '- plain')
        && parts.other.some(o => o.line === ''),
        JSON.stringify(parts.other));

    const crlf = Storage.splitLines('- [ ] a\r\n- [x] b\r\n');
    record('splitLines: handles CRLF',
        crlf.tasks.length === 2 && crlf.tasks[1].done === true,
        JSON.stringify(crlf.tasks));

    record('splitLines: empty string gives no tasks/other',
        Storage.splitLines('').tasks.length === 0 && Storage.splitLines('').other.length === 0,
        '');
}

// ---- readTodo ------------------------------------------------------------

function testReadTodo() {
    const f = Gio.File.new_for_path(TODO);
    const enc = new TextEncoder();
    f.replace_contents(enc.encode('- [ ] A\n- [x] B\n'), null, false, Gio.FileCreateFlags.NONE, null);
    const p = readTodoSync(TODO);
    record('readTodo: reads current file, returns raw+parsed',
        p.raw === '- [ ] A\n- [x] B\n'
        && p.tasks.length === 2 && p.other.length === 0,
        JSON.stringify({raw: p.raw, tasks: p.tasks}));
    restoreOriginal();
}

// ---- toggleTask ----------------------------------------------------------

function testToggleTask() {
    const base = '# H\n\n- [ ] Buy milk\n- [x] Write code\n';
    const toggled = Storage.toggleTask(base, 2);
    record('toggleTask: unchecked -> checked',
        toggled.includes('- [x] Buy milk'), toggled);

    const unToggle = Storage.toggleTask(toggled, 2);
    record('toggleTask: checked -> unchecked',
        unToggle.includes('- [ ] Buy milk'), unToggle);

    const nonCheck = Storage.toggleTask(base, 0);
    record('toggleTask: non-checkbox line untouched',
        nonCheck === base, nonCheck);

    const oob = Storage.toggleTask(base, 99);
    record('toggleTask: out-of-range index is no-op',
        oob === base, '');
}

// ---- deleteTask ----------------------------------------------------------

function testDeleteTask() {
    const base = '# H\n- [ ] a\n- [x] b\n';
    const delA = Storage.deleteTask(base, 1);
    record('deleteTask: removes line 1',
        !delA.includes('- [ ] a') && delA.includes('- [x] b'), delA);

    const del0 = Storage.deleteTask(base, 0);
    record('deleteTask: removes heading line',
        !del0.includes('# H') && del0.includes('- [ ] a'), del0);

    const oob = Storage.deleteTask(base, 99);
    record('deleteTask: out-of-range is no-op',
        oob === base, '');

    for (const separator of ['\n', '\r\n']) {
        const ending = separator === '\r\n' ? 'CRLF' : 'LF';
        const kept = ['# Title', '## Work', '', 'Keep this note  '].join(separator);
        const input = kept + separator + '- [ ] Last task';
        record(`deleteTask: unterminated ${ending} retains unrelated bytes`,
            Storage.deleteTask(input, 4) === kept, JSON.stringify(Storage.deleteTask(input, 4)));
        record(`deleteTask: terminated ${ending} keeps the last newline`,
            Storage.deleteTask(input + separator, 4) === kept + separator, '');
    }
    record('deleteTask: the only task still produces an empty document for the caller',
        Storage.deleteTask('- [ ] Only task', 0) === '', '');
}

// ---- editTask ------------------------------------------------------------

function testEditTask() {
    const base = '# H\n- [ ] a\n- [x] b\n';
    const editDone = Storage.editTask(base, 2, 'b edited');
    record('editTask: keeps checkbox state, replaces text',
        editDone === '# H\n- [ ] a\n- [x] b edited\n', JSON.stringify(editDone));

    const openEdit = Storage.editTask('# H\n- [ ] a\n', 1, 'a2');
    record('editTask: incomplete task text updated',
        openEdit === '# H\n- [ ] a2\n', JSON.stringify(openEdit));

    const multilineEdit = Storage.editTask('# H\r\n- [x] b\r\n- [ ] c\r\n', 1,
        'edited\r\n## Other\n- [ ] extra\rnote\u2028one\u2029two @due(mon)');
    record('editTask: collapses line separators in task text and keeps CRLF',
        multilineEdit === '# H\r\n- [x] edited ## Other - [ ] extra note one two @due(mon)\r\n'
            + '- [ ] c\r\n',
        JSON.stringify(multilineEdit));

    const nonCheck = Storage.editTask(base, 0, 'renamed heading');
    record('editTask: non-checkbox line replaced as plain text',
        nonCheck === 'renamed heading\n- [ ] a\n- [x] b\n', JSON.stringify(nonCheck));

    const oob = Storage.editTask(base, 99, 'x');
    record('editTask: out-of-range index is no-op',
        oob === base, '');
}

// ---- addTask -------------------------------------------------------------

function testAddTask() {
    // Faz 2 semantics: every UI-added task lands in 'General' (real heading).
    const base = '- [ ] a\n- [x] b\n';
    record('addTask: tasks before any ## form implicit General and gain the heading',
        Storage.addTask(base, 'c') === '# TODO\n## General\n- [ ] a\n- [x] b\n- [ ] c\n',
        JSON.stringify(Storage.addTask(base, 'c')));

    record('addTask: empty file starts clean under # TODO + ## General',
        Storage.addTask('', 'first') === '# TODO\n## General\n- [ ] first\n',
        JSON.stringify(Storage.addTask('', 'first')));

    const multilineAdd = Storage.addTask('# TODO\r\n## Cat\r\n- [x] keep\r\n',
        'new\n- [ ] extra\r\n\r\n## Other\rnote\u2028one\u2029two @due(mon)', 'Cat');
    record('addTask: collapses line separators in task text and keeps CRLF',
        multilineAdd === '# TODO\r\n## Cat\r\n- [x] keep\r\n'
            + '- [ ] new - [ ] extra ## Other note one two @due(mon)\r\n',
        JSON.stringify(multilineAdd));

    record('addTask: missing trailing newline is normalized',
        Storage.addTask('- [ ] a', 'b') === '# TODO\n## General\n- [ ] a\n- [ ] b\n',
        JSON.stringify(Storage.addTask('- [ ] a', 'b')));

    const authored = '# Title\n  -  [X]  **keep** @other(1)  \r\nnotes\n';
    record('addTask: implicit General gains its heading without rewriting authored lines',
        Storage.addTask(authored, 'New @starred(1)') ===
            '# Title\n## General\r\n  -  [X]  **keep** @other(1)  \r\n- [ ] New @starred(1)\r\nnotes\n',
        '');

    record('addTask: adding a new category preserves authored lines in the implicit category',
        Storage.addTask(authored, 'New @starred(1)', 'New') ===
            '# Title\n## General\r\n  -  [X]  **keep** @other(1)  \r\nnotes\n## New\r\n- [ ] New @starred(1)\r\n',
        '');
}

// ---- addTask: General fallback (Faz 2 step 4) -------------------------------

function testAddTaskCategorized() {
    // File with categories but no General: 'General' appended at the end.
    record('addTaskCategorized: no General in file → ## General appended at the end',
        Storage.addTask('# T\n## İş\n- [ ] a\n', 'orphan')
            === '# T\n## İş\n- [ ] a\n## General\n- [ ] orphan\n',
        JSON.stringify(Storage.addTask('# T\n## İş\n- [ ] a\n', 'orphan')));

    // Implicit General with trailing blank/notes: inserted after the LAST task,
    // keeping trailing extras at the end of the block.
    record('addTaskCategorized: inserted after last task, trailing extras stay at end',
        Storage.addTask('# T\n- [ ] a\n\n- [ ] b\n\n## Notes\n- [ ] x\n', 'new')
            === '# T\n## General\n- [ ] a\n\n- [ ] b\n- [ ] new\n\n## Notes\n- [ ] x\n',
        JSON.stringify(Storage.addTask('# T\n- [ ] a\n\n- [ ] b\n\n## Notes\n- [ ] x\n', 'new')));

    // Existing explicit General: appended to its task list.
    record('addTaskCategorized: appended to existing explicit ## General',
        Storage.addTask('# T\n## General\n- [ ] a\n\n## B\n- [ ] b\n', 'new')
            === '# T\n## General\n- [ ] a\n- [ ] new\n\n## B\n- [ ] b\n',
        JSON.stringify(Storage.addTask('# T\n## General\n- [ ] a\n\n## B\n- [ ] b\n', 'new')));

    // Tags typed in the entry text are preserved and parse consistently.
    const tagged = Storage.parseDocument(Storage.addTask('', 'buy milk @due(mon) @p(1)'));
    const t = Storage.categoryTasks(tagged.categories[0])[0];
    record('addTaskCategorized: @tag(value) in added text parses like parsed tasks',
        t.raw === 'buy milk @due(mon) @p(1)'
        && JSON.stringify(t.tags) === JSON.stringify([['due', 'mon'], ['p', '1']])
        && t.text === 'buy milk',
        JSON.stringify(t));

    // Outputs are canonical: parse∘serialize round-trips byte-identical.
    const outputs = [
        Storage.addTask('# T\n## İş\n- [ ] a\n', 'orphan'),
        Storage.addTask('# T\n- [ ] a\n\n- [ ] b\n\n## Notes\n- [ ] x\n', 'new'),
        Storage.addTask('# T\n## General\n- [ ] a\n\n## B\n- [ ] b\n', 'new'),
    ];
    record('addTaskCategorized: outputs are canonical (round-trip stable)',
        outputs.every(o => Storage.serializeDocument(Storage.parseDocument(o)) === o), '');

    // Faz 4: explicit category targeting.
    record('addTaskCategorized: named category receives the task after its last task',
        Storage.addTask('# T\n## A\n- [ ] a1\n- [ ] a2\n## B\n- [ ] b\n', 'a3', 'A')
            === '# T\n## A\n- [ ] a1\n- [ ] a2\n- [ ] a3\n## B\n- [ ] b\n', '');

    const rawBlock = '## Work  \r\n  -  [X]  **existing task** @project(x)  \nextra\r\n## Notes';
    record('addTaskCategorized: explicit-category insertion preserves authored lines and heading spacing',
        Storage.addTask(rawBlock, 'New @start(2099-01-01)', 'Work') ===
        rawBlock.replace('extra', '- [ ] New @start(2099-01-01)\r\nextra'));
    record('addTaskCategorized: empty explicit General takeover adds below its heading',
        Storage.addTask('  -  [X]  existing\r\n## General  \r\ntrailing', 'New') ===
        '  -  [X]  existing\r\n## General  \r\n- [ ] New\r\ntrailing');
    record('addTaskCategorized: existing category at unterminated CRLF EOF keeps no final newline',
        Storage.addTask('## Work\r\n- [ ] Existing', 'New', 'Work') ===
        '## Work\r\n- [ ] Existing\r\n- [ ] New');

    record('addTaskCategorized: missing named category is created explicitly at the end',
        Storage.addTask('# T\n## A\n- [ ] a\n', 'x', 'Yeni')
            === '# T\n## A\n- [ ] a\n## Yeni\n- [ ] x\n', '');

    record('addTaskCategorized: missing General stays implicit (fallback rule)',
        Storage.addTask('# T\n## A\n- [ ] a\n', 'x', 'General')
            === '# T\n## A\n- [ ] a\n## General\n- [ ] x\n', '');
}

// ---- writeTodo / round-trip ---------------------------------------------

function testWriteRead() {
    Storage.writeTodo(TODO, '- [ ] persisted\n');
    const p = readTodoSync(TODO);
    record('writeTodo -> readTodo: round-trip persists',
        p.raw === '- [ ] persisted\n' && p.tasks.length === 1
        && p.tasks[0].text === 'persisted' && p.tasks[0].done === false,
        JSON.stringify(p.tasks));
    restoreOriginal();
}

// ---- static UI regression checks -----------------------------------------
// The UI layer (extension.js) cannot be unit-tested without a GNOME Shell
// runtime, so we statically guard against the API mistakes that actually
// happened in this project (VERIFY-BEFORE-WRITE escape-hatches). Each check
// cites the real incident it prevents.

function readFileText(relPath) {
    const file = Gio.File.new_for_path(GLib.get_current_dir() + '/' + relPath);
    const [, bytes] = file.load_contents(null);
    return new TextDecoder().decode(bytes);
}

// Every regular .js file in `relDir`, sorted. Used to keep the guarded
// surface honest as the extension grows modules (see testStaticChecks).
//
// NOTE: `GLib.Dir.open(path)` throws "At least 2 arguments required" in GJS —
// the bare C name is not the exposed form. `Gio.File.enumerate_children()` is
// the API that works, verified against the offline mirror (gio20~2.0
// `gio.file`: `enumerate_children(attributes, flags, cancellable)` +
// `gio.file-enumerator.next_file`).
function listJsFiles(relDir) {
    const dir = Gio.File.new_for_path(GLib.get_current_dir() + '/' + relDir);
    const enumerator = dir.enumerate_children(
        'standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
    if (enumerator === null) {
        return [];
    }
    const names = [];
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        if (info.get_file_type() === Gio.FileType.REGULAR
            && info.get_name().endsWith('.js')) {
            names.push(info.get_name());
        }
    }
    enumerator.close(null);
    return names.sort();
}

function noMatch(name, content, forbiddenPattern, incident) {
    const m = content.match(forbiddenPattern);
    record(name, m === null, m === null ? incident : `found: "${m[0]}" — ${incident}`);
}

// Comment-integrity scanning (Faz 0.2 / audit D7). `node --check` cannot catch
// any of these defects: a duplicated, unclosed or misattached JSDoc block is
// still valid JavaScript, because all three survive the parser as comments.
// The audit found one of each in extension.js; the worst had swallowed four
// lines of live code plus the next method's docstring.
// Derived from the directory, not hand-listed: after the A1 split a hardcoded
// list would have quietly stopped scanning every new module, and the D7
// comment-integrity checks would have been measuring half the code.
const SOURCE_FILES = listJsFiles('todo-md@ertugrulsefal.github.com')
    .map(name => `todo-md@ertugrulsefal.github.com/${name}`);

// Source with comments removed. Negative guards ("this must never appear in
// the UI layer") otherwise match the prose that explains WHY the thing is
// forbidden — which every well-commented module eventually does.
function stripComments(src) {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

// Line starts a declaration a docstring is allowed to document: a function,
// class, constant, or a class method signature.
const DECLARATION = /^(export\s+)?(default\s+)?(async\s+)?(function|class|const|let|var|get)\b|^[A-Za-z_$][\w$]*\s*\(/;

// Every /** … */ block in `src`, as {start, end, lines} (end = the `*/` line).
function docBlocks(src) {
    const lines = src.split('\n');
    const blocks = [];
    for (let i = 0; i < lines.length; i++) {
        if (!lines[i].trim().startsWith('/**')) continue;
        const start = i;
        while (i < lines.length && !lines[i].includes('*/')) i++;
        blocks.push({start, end: i, lines});
    }
    return blocks;
}

// compat.js: the popup open()/close() argument shape. Both Shell shapes are
// reproduced here as plain objects, so the detector is exercised without a
// live Shell: the arity of the method decides which argument to pass.
function testCompatPopupArgs() {
    // GNOME 50 and older: open(animate) / close(animate).
    const legacy = {
        open(animate) { this.animate = animate; },
        close(animate) { this.animate = animate; },
    };
    // GNOME 51 and newer: open(params = {}) / close(params = {}).
    const modern = {
        open(params = {}) { this.params = params; },
        close(params = {}) { this.params = params; },
    };

    const legacyOpen = popupArgs(legacy, 'open', true);
    record('compat: legacy open() receives the bare animate flag',
        legacyOpen === true && typeof legacyOpen === 'boolean',
        'a popup on 46-50 takes the boolean itself');

    // The regression this shim exists for: an options object is truthy, so
    // passing one to a legacy popup would make a no-animation close animate
    // anyway. The flag must survive as a flag.
    const legacyClose = popupArgs(legacy, 'close', false);
    record('compat: legacy close() keeps animate=false (not a truthy object)',
        legacyClose === false && !legacyClose,
        'an object argument would be truthy and defeat close(false)');

    const modernOpen = popupArgs(modern, 'open', true);
    const modernClose = popupArgs(modern, 'close', false);
    record('compat: modern open() receives an options object',
        modernOpen !== null && typeof modernOpen === 'object'
        && modernOpen.animate === true,
        `got ${JSON.stringify(modernOpen)}`);
    record('compat: modern close() receives an options object',
        modernClose !== null && typeof modernClose === 'object'
        && modernClose.animate === false,
        `got ${JSON.stringify(modernClose)}`);

    // A typo in the method name must fail loudly rather than silently pass a
    // boolean to a 51+ popup that reads params.animate.
    let threw = false;
    try {
        popupArgs(modern, 'opne', true);
    } catch {
        threw = true;
    }
    record('compat: an unknown method name throws instead of guessing',
        threw, 'menu[method] is undefined, so reading .length throws');
}

function testStaticChecks() {
    const prefs = readFileText('todo-md@ertugrulsefal.github.com/prefs.js');
    const meta = readFileText('todo-md@ertugrulsefal.github.com/metadata.json');
    const css = readFileText('todo-md@ertugrulsefal.github.com/stylesheet.css');
    const store = readFileText('todo-md@ertugrulsefal.github.com/storage.js');
    // The guarded UI surface is DERIVED FROM THE DIRECTORY, not hardcoded.
    // When extension.js is split into modules, every "this must not appear in
    // the UI layer" guard would keep passing simply because the code moved
    // out of the one file it reads — the same failure mode as audit N1's
    // tautological D1 test, inverted: a guard that measures nothing and is
    // green. Deriving the list means a new module joins the surface the day
    // it is created, and the check below fails loudly if one does not.
    // prefs.js is excluded on purpose: different process, checked separately.
    const EXT_DIR = 'todo-md@ertugrulsefal.github.com';
    const dirJsFiles = listJsFiles(EXT_DIR);
    // prefs.js is the only excluded file: it runs in the preferences process.
    const uiNames = dirJsFiles.filter(name => name !== 'prefs.js');
    const uiSources = uiNames.map(name => readFileText(`${EXT_DIR}/${name}`));
    const ui = uiSources.join('\n');
    const all = ui + '\n' + prefs + '\n' + store;
    // The tripwire: `dirJsFiles` is counted independently of the list that is
    // actually read, so replacing the derived list with hardcoded names (the
    // obvious future edit) makes the two counts diverge and this fails. Without
    // it, a module left out of the guards is invisible AND green.
    record('static: the guarded UI surface covers every shell-side module',
        dirJsFiles.length === uiNames.length + 1
        && uiNames.includes('extension.js')
        && uiSources.length >= 2
        && ui.length > 10000
        && ui.includes('export default class TodoExtension'),
        `guarded: ${uiNames.join(', ')} (${ui.length} chars); a module left out `
        + 'is invisible to every static guard — and a guard that measures '
        + 'nothing still reports PASS');

    // Real incident: idle_add(() => ...) threw on every menu open (Phase 1).
    record('static: every GLib.idle_add call passes (priority, func)',
        ui.match(/idle_add\(/g)?.length === ui.match(/idle_add\(GLib\.PRIORITY/g)?.length,
        'GLib.idle_add takes (priority, func); single-arg calls throw at runtime');

    // Real incidents from the historical edit-feature revert. NOTE: the
    // `.add(` guard applies to the SHELL-side UI layer only — prefs.js is
    // GTK4/Adwaita code where Gtk container .add() is the correct API.
    noMatch('static: no GTK hexpand/vexpand (Clutter uses set_x_expand)',
        all, /set_hexpand\(|hexpand:|vexpand/, 'GTK layout API on St actors silently misbehaves');
    noMatch('static: no GLib.Bytes for replace_contents',
        all, /GLib\.Bytes/, 'replace_contents needs a Uint8Array from TextEncoder');
    noMatch('static: no key::release / key::press pseudo-signals',
        all, /key::(release|press)/, 'GObject signals use dashes: key-release-event');
    noMatch('static: no legacy imports.* API',
        all, /\bimports\./, 'GNOME 45+ is ESM; imports.* is removed in Shell');
    const actorAddSources = uiSources.map(source => {
        const sets = source.matchAll(/\bconst ([A-Za-z_]\w*)\s*=\s*new Set\(/g);
        let guarded = source.replaceAll('Main.messageTray.add(', '');
        for (const [, name] of sets) {
            guarded = guarded.replace(new RegExp(`(?<![\\w.$])${name}\\.add\\(`, 'g'), '');
        }
        return guarded;
    });
    noMatch('static: no legacy .add( child call in the Shell-side UI',
        actorAddSources.join('\n'), /\.add\(/,
        'use add_child() on Clutter/St actors; Set and the Shell message tray use add()');

    // Faz 2 step 3: the write path must stay atomic (temp + rename) — the
    // ONLY permitted write mechanism is Gio.File.replace_contents.
    record('static: writes go through Gio.File.replace_contents (atomic temp+rename)',
        /replace_contents\(/.test(store), 'the single write path; do not add others');
    noMatch('static: no in-place/truncate write APIs (truncate-and-write forbidden)',
        store, /open_output_stream|create_readwrite|create_sync|append_to|truncate|output_stream_write|write_bytes/,
        'use Gio.File.replace_contents (atomic temp+rename) only');

    // Real incident (GNOME 51, 2026-10-23): St.BoxLayout dropped its `vertical`
    // property, so constructing the empty-state box threw
    // "No property vertical on StBoxLayout" and aborted the whole menu build —
    // only visible with a todo file that has no category, which no VM round or
    // probe check covered. `orientation: Clutter.Orientation.VERTICAL` exists
    // on 46-51.
    // Same class as 0.22.1's 51 breakage, from the other side: `orientation` does
    // not exist before 48 and `vertical` is gone from 51 on, so NEITHER may be
    // passed to the constructor across 46-51. Measured: GNOME 46 has set_vertical
    // only, GNOME 50 has both. compat.verticalBox() applies the existing setter.
    noMatch('static: no St.BoxLayout orientation/vertical constructor property',
        ui, /(?:vertical|orientation)\s*:\s*(?:Clutter\.Orientation|true|false)\b/,
        'neither property exists across 46-51; the box goes through '
        + 'compat.setVerticalOrientation(), which applies the setter that exists');

    record('static: the vertical box goes through compat.setVerticalOrientation()',
        /export function setVerticalOrientation/.test(readFileText(`${EXT_DIR}/compat.js`))
        && /setVerticalOrientation\(/.test(ui),
        'orientation exists only from 48 and vertical only to 50 — a shim is the '
        + 'only shape that works on all six releases');

    // Same class of defect: GNOME 51 changed PopupMenu/PopupSubMenu
    // open()/close() from a boolean to an options object. A raw flag still
    // works there by falling back to the default, so the wrong shape is
    // silent — route every call through compat.popupArgs.
    noMatch('static: popup open()/close() go through compat.popupArgs',
        ui, /\.(?:open|close)\((?:true|false)\)/,
        'pass popupArgs(menu, \'open\'|\'close\', flag) so the argument '
        + 'matches the Shell (boolean up to 50, {animate} from 51)');

    record('static: the task section and the editor have a dedicated shared layout',
        /_taskArea = new St\.Widget\(\{layout_manager: new Clutter\.BinLayout\(\)/.test(ui)
        && /_taskArea\.add_child\(this\._ext\._scrollWrapper\)/.test(ui),
        'the Shell grab is released before restoring the popup and its focus');

    // The static guard checks the declared list. The release journal records
    // the short Wayland check and applicable additional checks for each version.
    const verifiedShells = ['46', '47', '48', '49', '50', '51'];
    record('static: metadata shell-version matches the verified GNOME 46–51 matrix',
        JSON.stringify(JSON.parse(meta)['shell-version']) === JSON.stringify(verifiedShells),
        'keep the declared shell-version list aligned with the release test matrix');
    noMatch('static: no opacity in CSS (actor label.opacity is used instead)',
        css, /opacity\s*:/, 'CSS opacity is unreliable on St.Label; use actor opacity');

    // Faz 3: the UI layer resolves the file path via _todoPath() (GSettings
    // aware); no direct default-path calls are allowed there.
    noMatch('static: extension.js does not call Storage.todoPath() directly',
        ui, /Storage\.todoPath\(/, 'use this._todoPath() so the configured path is honored');

    // Faz 3: settings infrastructure must be complete — getSettings() falls
    // back to metadata["settings-schema"] and loads schemas/ from the ext dir.
    record('static: metadata declares the settings-schema id',
        /"settings-schema"\s*:\s*"org\.gnome\.shell\.extensions\.todo-md"/.test(meta),
        'ExtensionBase.getSettings() reads metadata["settings-schema"]');

    // Faz 0.3: reviewers flag capabilities the description does not declare —
    // this extension reads and writes a user file, so the description has to
    // say so. Parsed (not regexed) so a key that merely looks like a
    // description cannot satisfy the check.
    const metaObj = JSON.parse(meta);
    const description = metaObj.description;
    const declaredShellVersions = metaObj['shell-version'];
    record('static: metadata description declares file access and compatibility',
        /\b(file|read|writes?|disk|filesystem|storage)/i.test(description)
        && /GNOME Shell/.test(description)
        // Self-maintaining: EVERY declared shell version must be named in the
        // description, so widening shell-version forces the compatibility line
        // to be updated in the same change (R3).
        && declaredShellVersions.every(v => new RegExp(`\\b${v}\\b`).test(description))
        && /\n\*/.test(description)
        && description.length >= 200,
        'EGO expects the description to state what the extension reads/writes, '
        + 'which shell versions it supports (every declared one), and to list '
        + 'features as bullets');
    // The schema XML is the only file the review guidelines require; GNOME 45+
    // compiles the binary at install time and shipping gschemas.compiled is the
    // single most frequent extensions.gnome.org rejection reason ("Please
    // remove schemas/gschemas.compiled. Not needed for 45+ packages.").
    // The binary stays in the working tree (the extension is installed through
    // a symlink and getSettings() reads it at runtime), so this guard asserts
    // that git can never pick it up again.
    record('static: schemas/gschemas.compiled is NOT committed',
        /^\*\.compiled$/m.test(readFileText('.gitignore')),
        'do not commit schemas/gschemas.compiled — reviewers reject it on every 45+ upload');

    const sidebarSrc = readFileText('todo-md@ertugrulsefal.github.com/sidebar.js');
    // Unused imports: the A1 split added three modules and one of them shipped
    // with a dead `PopupMenu` import (the tab-bar guard flagged it by accident).
    // Dead imports are noise a reviewer sees immediately, so check them here.
    const unusedImports = [];
    for (const rel of SOURCE_FILES) {
        const src = stripComments(readFileText(rel));
        // Strip ALL import statements first, module path included. Leaving the
        // `'gi://Meta'` specifier in place satisfied the word-boundary test by
        // itself, so the first version of this guard passed while an unused
        // import sat in the file — caught by mutation, not by reading.
        const bodyWithoutImports = src.replace(/^import[^;]+;$/gm, '');
        const importRe = /^import\s+(?:\*\s+as\s+(\w+)|(\w+)|\{([^}]*)\})\s+from/gm;
        let m;
        while ((m = importRe.exec(src)) !== null) {
            const names = m[1] ? [m[1]] : m[2] ? [m[2]]
                : m[3].split(',').map(n => n.trim().split(/\s+as\s+/).pop());
            for (const name of names.filter(Boolean)) {
                if (!new RegExp(`\\b${name}\\b`).test(bodyWithoutImports)) {
                    unusedImports.push(`${rel.split('/').pop()}:${name}`);
                }
            }
        }
    }
    // The inverse, and the one that actually bit: a module that USES a binding
    // it never imported. `rowFactory.js` shipped that way during the A1 split
    // (`Storage is not defined` at runtime — invisible to every other guard,
    // and the menu came up empty). Only a real `Alt+F2 -> r` showed it.
    const KNOWN_BINDINGS = ['St', 'Clutter', 'GLib', 'Gio', 'Pango', 'Atk',
        'Meta', 'Shell', 'Main', 'PanelMenu', 'PopupMenu', 'Storage',
        'Sidebar', 'RowFactory'];
    const unimported = [];
    for (const rel of SOURCE_FILES) {
        const src = stripComments(readFileText(rel));
        const body = src.replace(/^import[^;]+;$/gm, '');
        const imported = new Set();
        const importRe = /^import\s+(?:\*\s+as\s+(\w+)|(\w+)|\{([^}]*)\})\s+from/gm;
        let m;
        while ((m = importRe.exec(src)) !== null) {
            if (m[1]) imported.add(m[1]);
            if (m[2]) imported.add(m[2]);
            if (m[3]) {
                for (const part of m[3].split(',')) {
                    const name = part.trim().split(/\s+as\s+/).pop();
                    if (name) imported.add(name);
                }
            }
        }
        for (const name of KNOWN_BINDINGS) {
            if (imported.has(name)) {
                continue;
            }
            if (new RegExp(`(?<![\\w$.])${name}\\.`).test(body)) {
                unimported.push(`${rel.split('/').pop()}:${name}`);
            }
        }
    }
    // Named imports must resolve to a real export in the target module.
    // Dropping the `export` keyword while the importer still lists the name
    // survives every other check here and fails only at runtime (import error),
    // so the linkage is verified from both ends.
    const missingExports = [];
    for (const rel of SOURCE_FILES) {
        const src = stripComments(readFileText(rel));
        const importRe = /import\s+\{([^}]*)\}\s+from\s+'\.\/([\w.]+)'/g;
        let m;
        while ((m = importRe.exec(src)) !== null) {
            const target = `${rel.split('/')[0]}/${m[2]}`;
            let targetSrc = '';
            try {
                targetSrc = readFileText(target);
            } catch (e) {
                missingExports.push(`${rel.split('/').pop()} -> ${m[2]} (no such module)`);
                continue;
            }
            for (const part of m[1].split(',')) {
                const name = part.trim().split(/\s+as\s+/)[0].trim();
                if (!name) {
                    continue;
                }
                const exported = new RegExp(
                    `export\\s+(?:default\\s+)?(?:async\\s+)?(?:function|class|const|let|var)\\s+${name}\\b`
                    + `|export\\s*\\{[^}]*\\b${name}\\b`).test(targetSrc);
                if (!exported) {
                    missingExports.push(`${rel.split('/').pop()} -> ${m[2]}:${name}`);
                }
            }
        }
    }
    record('static: every named import resolves to a real export',
        missingExports.length === 0,
        missingExports.join(', ') || 'each imported name is exported by its module');

    record('static: no module uses a binding it did not import',
        unimported.length === 0,
        unimported.join(', ') || 'every namespace used is imported');

    // A1-split regression class (found 2026-11-15): a mechanical rename left 21
    // call sites at `_menu.refresh()` while the module defines `refreshTodoMenu()`
    // — enable() threw, and this suite never noticed, because the UI layer is
    // never executed here and the guard above only looks at namespaces.
    const subObjects = {
        _menu: 'menuView.js', _file: 'fileSync.js', _tasks: 'taskActions.js',
        _panel: 'categoryPanel.js', _dnd: 'dragDrop.js',
        _management: 'managementDialog.js', _savedViewPanel: 'savedViewPanel.js',
        _rowFactory: 'rowFactory.js', _sidebar: 'sidebar.js',
    };
    const memberNames = src => {
        const names = new Set();
        for (const line of src.split('\n')) {
            if (line.trimStart().startsWith('//'))
                continue;
            const call = line.match(/^\s+(?:get\s+|set\s+|static\s+|async\s+)?([A-Za-z_$][\w$]*)\s*\(/);
            if (call && !['if', 'for', 'while', 'switch', 'catch', 'return', 'function']
                .includes(call[1]))
                names.add(call[1]);
            const prop = line.match(/^\s+this\.([A-Za-z_$][\w$]*)\s*=/);
            if (prop)
                names.add(prop[1]);
        }
        return names;
    };
    const subMembers = {};
    for (const [obj, file] of Object.entries(subObjects))
        subMembers[obj] = memberNames(readFileText(`${EXT_DIR}/${file}`));
    const unknownCalls = [];
    const callRe = new RegExp(
        `\\.(?:this\\._ext\\.|this\\.)?(${Object.keys(subObjects).join('|')})`
        + '\\.([A-Za-z_$][\\w$]*)\\s*\\(', 'g');
    for (const file of uiNames) {
        readFileText(`${EXT_DIR}/${file}`).split('\n').forEach((line, index) => {
            if (line.trimStart().startsWith('//'))
                return;
            for (const m of line.matchAll(callRe)) {
                if (!subMembers[m[1]].has(m[2]))
                    unknownCalls.push(`${file}:${index + 1} ${m[1]}.${m[2]}()`);
            }
        });
    }
    // `this._ext.<method>()` calls resolve against extension.js the same way.
    const extMembers = memberNames(readFileText(`${EXT_DIR}/extension.js`));
    const extCallRe = /this\._ext\.([A-Za-z_$][\w$]*)\s*\(/g;
    for (const file of uiNames) {
        readFileText(`${EXT_DIR}/${file}`).split('\n').forEach((line, index) => {
            if (line.trimStart().startsWith('//'))
                return;
            for (const m of line.matchAll(extCallRe)) {
                if (!extMembers.has(m[1]))
                    unknownCalls.push(`${file}:${index + 1} _ext.${m[1]}()`);
            }
        });
    }
    record('static: every call on an injected sub-object names a member it defines',
        unknownCalls.length === 0,
        unknownCalls.join(', ') || 'each call resolves to a member of the owning module');

    // Same split, second gap: `PANEL_FADE_MS` stayed in extension.js while its
    // only use moved to menuView.js — valid-looking code that throws a
    // ReferenceError the moment that panel opens.
    const privateDecls = new Map();
    const exportedNames = new Set();
    for (const file of [...uiNames, 'prefs.js']) {
        const src = readFileText(`${EXT_DIR}/${file}`);
        for (const m of src.matchAll(
            /^(export\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm))
            privateDecls.set(m[2], {file, exported: Boolean(m[1])});
        for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) {
            for (const part of m[1].split(','))
                exportedNames.add(part.split(' as ').pop().trim());
        }
    }
    const privateUses = [];
    for (const [name, where] of privateDecls) {
        if (where.exported || exportedNames.has(name))
            continue;
        for (const file of [...uiNames, 'prefs.js']) {
            if (file === where.file)
                continue;
            readFileText(`${EXT_DIR}/${file}`).split('\n').forEach((line, index) => {
                const trimmed = line.trimStart();
                if (trimmed.startsWith('//') || trimmed.startsWith('import'))
                    return;
                if (new RegExp(`(^|[^.\\w$])${name}([^\\w$]|$)`).test(line))
                    privateUses.push(`${file}:${index + 1} ${name} (private to ${where.file})`);
            });
        }
    }
    record('static: no module uses a binding that is private to another module',
        privateUses.length === 0,
        privateUses.join(', ') || 'every cross-module name is exported by its module');

    record('static: no unused imports in any source file',
        unusedImports.length === 0,
        unusedImports.join(', ') || 'every import is referenced');

    record('static: the persistent navigation and layout are plain actors',
        !/(PopupMenu\s*\.\s*Popup\w*MenuItem)|(\bPopupMenuItem\b)|(\baddMenuItem\b)/
            .test(stripComments(sidebarSrc))
        && /menu\.box\.add_child\(this\.header\)/.test(ui)
        && /menu\.box\.add_child\(this\._body\)/.test(ui),
        'the persistent descendants must survive content section refreshes');
    record('static: schema declares menu-width with a described default',
        /<key name="menu-width" type="i">[\s\S]*?<default>500<\/default>[\s\S]*?<description>[\s\S]+?<\/description>/.test(
            readFileText('todo-md@ertugrulsefal.github.com/schemas/org.gnome.shell.extensions.todo-md.gschema.xml')),
        'menu-width is a described int key defaulting to 500');
    record('static: no tab-bar-mode remnants (mode removed entirely)',
        !/tab-bar-mode|tabModes|scrollMode/.test(ui + '\n'
            + readFileText('todo-md@ertugrulsefal.github.com/prefs.js'))
            && !/tab-bar-mode/.test(
                readFileText('todo-md@ertugrulsefal.github.com/schemas/org.gnome.shell.extensions.todo-md.gschema.xml')),
        'shrink mode and the mode setting were removed (user decision)');
    record('static: sidebar uses the vertical scroll adjustment',
        /vscrollbar_policy: St\.PolicyType\.AUTOMATIC/.test(sidebarSrc)
        && /scroller\.vadjustment/.test(sidebarSrc),
        'category list overflow must be reachable with native scrolling and key focus');
    record('static: task rows have a fixed-width checkbox area',
        /todo-check/.test(ui) && /todo-check/.test(css)
            && !/setOrnament\(PopupMenu\.Ornament\.CHECK\)/.test(ui),
        'checkbox is a fixed-width actor, never appended text (user decision)');
    record('static: task/header labels ellipsize via clutter_text (never CSS)',
        /clutter_text\.set_ellipsize\(Pango\.EllipsizeMode\.END\)/.test(ui)
            && !/\.todo-text\s*{[^}]*text-overflow/.test(css),
        'Pango.EllipsizeMode on the Clutter text (verified pattern)');
    record('static: sidebar and tasks have no horizontal scrollbar',
        /hscrollbar_policy: St\.PolicyType\.NEVER/.test(sidebarSrc)
        && /hscrollbar_policy: St\.PolicyType\.NEVER/.test(readFileText(`${EXT_DIR}/menuView.js`)),
        'both panes constrain their contents to the menu width');

    // Faz 0.2 / audit D7: comment integrity. These three defects are invisible
    // to `node --check` — a duplicated, unclosed or misattached JSDoc block is
    // valid JavaScript, because all three survive the parser as comments.
    record('static: no duplicated JSDoc blocks (two /** blocks back-to-back)',
        SOURCE_FILES.every(rel => {
            const lines = readFileText(rel).split('\n');
            return !lines.some((line, i) => line.trim() === '*/'
                && i + 1 < lines.length && lines[i + 1].trim() === '/**');
        }),
        'a docstring was copy-pasted over another; delete the stale copy');
    record('static: no code swallowed by a JSDoc block',
        SOURCE_FILES.every(rel => docBlocks(readFileText(rel)).every(block =>
            block.lines.slice(block.start + 1, block.end).every(line => {
                const text = line.trim();
                return text === '' || text.startsWith('*');
            }))),
        'a /** block was never closed, so live code became comment text');
    record('static: every JSDoc block documents a declaration',
        SOURCE_FILES.every(rel => docBlocks(readFileText(rel)).every(block => {
            let i = block.end + 1;
            while (i < block.lines.length && block.lines[i].trim() === '') i++;
            return i >= block.lines.length
                || DECLARATION.test(block.lines[i].trim());
        })),
        'a docstring drifted away from the code it documents');

    record('static: sidebar labels ellipsize within their rows',
        /clutter_text\.set_ellipsize\(Pango\.EllipsizeMode\.END\)/.test(sidebarSrc),
        'long category and filter names must not force a wider sidebar');
    record('static: text actors are width-capped (ellipsize needs constraint)',
        /max-width: \$\{this\.width\}px/.test(ui)
            && /Math\.max\(500, this\._ext\._settings\.get_int\('menu-width'\)\)/.test(ui)
            && !/max-width:\s*28em/.test(css)
            && !/max-width:\s*28em/.test(ui),
        'width cap comes from the menu-width setting, not a fixed value');

    // Empty state (post-Faz-10 work unit): the UI asks the document, never the
    // rendered section list. renderSections() synthesizes 'General' for a
    // category-less document on purpose, so keying the empty state off
    // `sections` would show a pointless tab.
    record('static: the empty state keys off Storage.hasNoCategories, not a section count',
        /Storage\.hasNoCategories\(doc\)/.test(ui),
        'hasNoCategories is the deliberate, non-renderSections question; '
        + 'renderSections keeps synthesizing General');

    const taskActions = readFileText(`${EXT_DIR}/taskActions.js`);
    record('static: quick add and tag shortcuts open the same task draft form',
        !/this\._(?:editingIndex|editingTag|addingCategory|choosingAddCategory)\b/.test(ui) &&
        /openAdd\([\s\S]*?this\._openDraft\(false, fromStatus\)/.test(taskActions) &&
        /startTagEditing\([\s\S]*?this\._openDraft\(!!anotherTask\)/.test(taskActions),
        'one draft backs every entry point');
    record('static: a failed task write leaves the draft available',
        /commitDraft\(updated, snapshot, \{whileRefreshing: true\}\);[\s\S]{0,120}?if \(status !== 'saved'\) \{[\s\S]{0,240}?return \{error:/.test(taskActions) &&
        /still here\.'\};\s*\}\s*if \(this\._draft === draft\) \{\s*this\._draft = null;/.test(taskActions),
        'the pending text is cleared only after a successful write');

    const uiLines = ui.split('\n');
    const handlerBody = signature => {
        const start = uiLines.findIndex(line => line.includes(signature));
        if (start === -1) {
            return null;
        }
        for (let i = start + 1; i < uiLines.length; i++) {
            if (uiLines[i] === '    }') {
                return uiLines.slice(start, i).join('\n');
            }
        }
        return null;
    };
    const dialogSrc = readFileText(`${EXT_DIR}/managementDialog.js`);
    const categorySrc = readFileText(`${EXT_DIR}/categoryPanel.js`);
    record('static: management stays in the task area with an actor-mode blur',
        !/new ModalDialog\(/.test(dialogSrc)
        && /_taskArea\.add_child\(actor\)/.test(ui)
        && /_scrollWrapper\.add_effect_with_name\(BLUR_NAME/.test(dialogSrc)
        && /mode: Shell\.BlurMode\.ACTOR/.test(dialogSrc)
        && /_scrollWrapper\.remove_effect_by_name\(BLUR_NAME/.test(dialogSrc)
        && /this\._management\.destroy\(\)/.test(ui),
        'the editor and blur belong to task-area actors and leave the panel open');

    record('static: the selected category action is in the sidebar',
        /this\._updateSelection\(button, `Actions for \$\{category/.test(sidebarSrc)
        && /this\._addActions\(button\.get_parent\(\), actionName, activate\)/.test(sidebarSrc)
        && /view-more-symbolic/.test(sidebarSrc),
        'category management belongs to the selected navigation row');
    record('static: right-click on a category opens the same dialog',
        /event\.get_button\(\) !== 3[\s\S]{0,160}?onCategoryContext\(name\);\s*return Clutter\.EVENT_STOP;/.test(sidebarSrc),
        'left click selects and right click opens category management');
    record('static: the task content has no category management trigger',
        !/header\.connect\('button-press-event'/.test(ui),
        'category management is reached through the sidebar');

    const saveCategory = handlerBody('_save(base, categoryName, name, color, oldColor) {') ?? '';
    const deleteCategory = handlerBody('_delete(base, name) {') ?? '';
    const writeCategory = handlerBody('_write(base, updated) {') ?? '';
    record('static: category writes are guarded before changing settings',
        /commitDraft\(updated, base\)/.test(writeCategory)
        && [saveCategory, deleteCategory].every(body =>
            body.includes('const error = await this._write(base, updated);')
            && body.indexOf('this._setColors(') > body.indexOf('if (error)')),
        'file failure or a stale draft must not mutate category settings');
    record('static: category rename updates selection before settings',
        saveCategory.indexOf('this._ext._activeCategory = name;') >= 0
        && saveCategory.indexOf('this._setColors(') > saveCategory.indexOf('this._ext._activeCategory = name;')
        && saveCategory.indexOf('renameSavedViewCategory(') > saveCategory.indexOf('this._setColors('),
        'synchronous settings refreshes must see the new file and selection');

    const uiNoStore = uiNames.filter(name => name !== 'storage.js')
        .map(name => readFileText(`${EXT_DIR}/${name}`)).join('\n');
    record('static: category swatches use the shared palette and names',
        Storage.CATEGORY_PALETTE.every(hex => !uiNoStore.includes(hex))
        && /\.\.\.Storage\.CATEGORY_PALETTE/.test(categorySrc)
        && /accessible_name:[\s\S]{0,180}?Storage\.CATEGORY_PALETTE_NAMES\[index\]/.test(categorySrc),
        'the palette, screen reader names and auto-assignment share their source');

    // --- Theme-aware colours (B2/B3) ---------------------------------------
    // St's stylesheet grammar has no `currentColor` (verified against libst),
    // so a colour that must follow the theme is chosen in JS from
    // St.Settings.color_scheme and applied through a class on the menu box.
    const schemeBody = handlerBody('_applyColorScheme() {');

    record('static: the menu box is tagged from St.Settings.color_scheme',
        schemeBody !== null
        && /St\.Settings\.get\(\)\.color_scheme/.test(schemeBody)
        && /St\.SystemColorScheme\.PREFER_DARK/.test(schemeBody)
        && /add_style_class_name\(dark \? 'todo-dark' : 'todo-light'\)/.test(schemeBody)
        && /this\._indicator\.menu\.box/.test(schemeBody),
        'CSS cannot read the theme, so the scheme has to be read in JS');

    record('static: the menu event handler is disconnected before indicator destruction',
        /this\._captureSignal = this\._indicator\.menu\.actor\.connect\('captured-event'/.test(ui)
        && /disable\(\) \{[\s\S]*?this\._indicator\.menu\.actor\.disconnect\(this\._captureSignal\);[\s\S]*?this\._indicator\.destroy\(\)/.test(ui),
        'the captured-event handler must not outlive its menu');

    record('static: the colour-scheme handler is disconnected in disable()',
        /'notify::color-scheme'/.test(ui)
        && /St\.Settings\.get\(\)\.disconnect\(this\._colorSchemeSignal\)/.test(ui),
        'St.Settings is a shell singleton — a handler left behind calls back '
        + 'into a torn-down menu');

    // Extract the UNSCOPED base rules and check THOSE: white is only allowed
    // inside a .todo-dark block. A file-wide regex also matched the .todo-dark
    // rule, so a mutation that put white back into the base rule slipped past
    // (mutation test, 2026-10-12).
    const baseRule = selector =>
        (css.match(new RegExp(`^${selector}\\s*\\{[^}]*\\}`, 'm')) || [''])[0];
    const WHITE = /(#fff{1,2}\b|rgba?\(\s*255\s*,\s*255\s*,\s*255|:\s*white\b)/i;
    record('static: no theme-dependent ring is hard-coded white any more',
        baseRule('\\.todo-check') !== ''
        && !WHITE.test(baseRule('\\.todo-check'))
        && !WHITE.test(baseRule('\\.todo-swatch:checked'))
        && !WHITE.test(baseRule('\\.todo-swatch-none')),
        'the light shell theme made the white rings invisible (B2) — white may '
        + 'only appear inside the .todo-dark blocks');

    record('static: every StScrollBar rule is scoped to our own scroll views',
        /StScrollBar/.test(css) && !/^[ \t]*StScrollBar/m.test(css),
        'a bare StScrollBar rule would restyle every scrollbar in the shell (B3)');

    record('static: both schemes define every theme-dependent colour',
        ['.todo-light .todo-check {', '.todo-dark .todo-check {',
            '.todo-light .todo-swatch:checked {', '.todo-dark .todo-swatch:checked {',
            '.todo-light .todo-swatch-none {', '.todo-dark .todo-swatch-none {',
        ].every(selector => css.includes(selector))
        && /\.todo-light \.todo-scroll StScrollBar/.test(css)
        && /\.todo-dark \.todo-scroll StScrollBar/.test(css),
        'a scheme falling back to the mid-grey fallback is only half a fix');

    record('static: the picker rings the colour the category actually has',
        /Storage\.categoryColorHex\(categoryName, this\._colors\(\)\)/.test(categorySrc)
        && /button\.set_checked\(color === selected\)/.test(categorySrc),
        'the picker must show the current colour, not just offer choices');

    // Audit D8: an icon-only button with no accessible_name is announced as
    // just "button".
    const iconButtons = (ui.match(/new St\.Button\(\{/g) || []).length;
    // Rewritten after the A1 split: counting "6 named / 8 buttons" was tied to
    // one file and to a fixed shape, so moving one button broke it while
    // measuring nothing. The rule is now per-button: every St.Button is either
    // named with accessible_name.
    const buttonBlocks = (src) => {
        // Scan the COMMENT-STRIPPED text end to end: matching on the original
        // and slicing from it would mix two coordinate systems (the first
        // version did exactly that and matched a `new St.Button(` mentioned
        // inside prose).
        const clean = stripComments(src);
        const out = [];
        const re = /new St\.Button\(\{/g;
        let m;
        while ((m = re.exec(clean)) !== null) {
            let depth = 0;
            let i = m.index + 'new St.Button('.length - 1;
            for (; i < clean.length; i++) {
                if (clean[i] === '{') depth++;
                else if (clean[i] === '}' && --depth === 0) break;
            }
            out.push(clean.slice(m.index, i + 1));
            re.lastIndex = i + 1;
        }
        return out;
    };
    const buttons = buttonBlocks(ui);
    const unnamed = buttons.filter(block =>
        !/accessible_name:/.test(block));
    record('static: every button is named or carries a visible label',
        buttons.length >= 7 && unnamed.length === 0,
        `${unnamed.length} unnamed of ${buttons.length}; an icon-only button `
        + 'without accessible_name is announced as just "button" (audit D8) — '
        + `first: ${unnamed[0] ? unnamed[0].slice(0, 80) : 'n/a'}`);

    record('static: task rows carry the checkable-menu-item semantics',
        /import Atk from 'gi:\/\/Atk';/.test(ui)
        && /row\.accessible_role = Atk\.Role\.CHECK_MENU_ITEM;/.test(ui)
        && /row\.label_actor = label;/.test(ui)
        && /row\.add_accessible_state\(Atk\.StateType\.CHECKED\);/.test(ui),
        'a screen reader must learn what a row is and whether it is done '
        + '(PopupBaseMenuItem has no checkAccessibleState — that is only on '
        + 'PopupSwitchMenuItem, so the state is maintained here)');

    // Audit S6: a main loop source that is not tracked cannot be removed in
    // disable(), which the review guidelines require even when the callback
    // returns SOURCE_REMOVE — a pending idle would refresh a torn-down menu.
    const idleLine = uiLines.findIndex(line => line.includes('= GLib.idle_add('));
    record('static: the open-menu idle is tracked and cancelled in disable()',
        /this\._openIdleId = GLib\.idle_add\(/.test(ui)
        && idleLine !== -1
        && uiLines.slice(idleLine, idleLine + 8)
            .some(line => line.includes('this._openIdleId = 0;'))
        && /disable\(\)\s*\{[\s\S]{0,900}?this\._disableWidget\(\)/.test(ui)
        && /_disableWidget\(\)\s*\{[\s\S]{0,900}?GLib\.Source\.remove\(this\._openIdleId\)/.test(ui),
        'store the GLib.idle_add source id and remove it in disable() — every '
        + 'main loop source must be removable when the extension is turned off');

    record('readTodo: reports whether the read actually succeeded',
        readTodoSync('/nonexistent/todo.md').ok === false
        && readTodoSync('/nonexistent/todo.md').raw === ''
        && (() => {
            Storage.writeTodo(TODO, '- [ ] ok probe\n');
            const read = readTodoSync(TODO);
            restoreOriginal();
            return read.ok === true && read.raw === '- [ ] ok probe\n';
        })(),
        'ok:false means "could not read", not "the file is empty"');

    // Shexli EGO-X-004 (the review page's gate): the Shell's JS must not read
    // the disk synchronously. prefs.js is exempt: it runs in the preferences
    // process, not the Shell, and a sync read there is fine.
    record('static: no synchronous file read in the shell-side modules',
        !/load_contents\s*\(|load_bytes\s*\(/.test(ui),
        'Shexli EGO-X-004 flags load_contents()/load_bytes() in Shell code; '
        + 'the read path must be load_contents_async + load_contents_finish');
}

// ---- parseDocument (Faz 2 step 1: parser) --------------------------------

function testParseDocument() {
    const FIXTURE = [
        '# My TODOs',
        '- [ ] orphan task @tag(v)',
        '',
        '## Notes',
        '- keep me',
        '',
        '- [x] done thing',
        '## İş',
        '- [ ] write report @due(monday) @p(1)',
        '- [X] uppercase done',
        'trailing note',
    ].join('\n');
    const doc = Storage.parseDocument(FIXTURE);

    record('parseDocument: H1 stored raw as title',
        doc.title === '# My TODOs', JSON.stringify(doc.title));

    record('parseDocument: categories in file order (General first)',
        doc.categories.length === 3
        && doc.categories[0].name === 'General'
        && doc.categories[1].name === 'Notes'
        && doc.categories[2].name === 'İş',
        JSON.stringify(doc.categories.map(c => c.name)));

    const genel = doc.categories[0];
    record('parseDocument: task before first ## falls into General (fallback)',
        genel.items.length === 2
        && genel.items[0].type === 'task'
        && genel.items[0].text === 'orphan task'
        && genel.items[0].done === false
        && genel.items[1].type === 'extra' && genel.items[1].raw === '',
        JSON.stringify(genel.items));

    record('parseDocument: tags are free-form ordered [key, value] pairs',
        JSON.stringify(genel.items[0].tags) === JSON.stringify([['tag', 'v']]),
        JSON.stringify(genel.items[0].tags));

    const notes = doc.categories[1];
    record('parseDocument: extras kept verbatim, interleaved in original order',
        notes.items.length === 3
        && notes.items[0].type === 'extra' && notes.items[0].raw === '- keep me'
        && notes.items[1].type === 'extra' && notes.items[1].raw === ''
        && notes.items[2].type === 'task' && notes.items[2].text === 'done thing'
        && notes.items[2].done === true,
        JSON.stringify(notes.items));

    const is = doc.categories[2];
    record('parseDocument: task text excludes tags; multiple tags keep order',
        is.items[0].text === 'write report'
        && JSON.stringify(is.items[0].tags)
            === JSON.stringify([['due', 'monday'], ['p', '1']]),
        JSON.stringify(is.items[0]));

    record('parseDocument: [X] accepted as done=true (normalized on write)',
        is.items[1].done === true && is.items[1].text === 'uppercase done',
        JSON.stringify(is.items[1]));

    record('parseDocument: trailing non-task line is an extra of its category',
        is.items[2].type === 'extra' && is.items[2].raw === 'trailing note',
        JSON.stringify(is.items[2]));

    record('parseDocument: categoryTasks() returns only task items',
        Storage.categoryTasks(genel).length === 1
        && Storage.categoryTasks(notes).length === 1
        && Storage.categoryTasks(is).length === 2,
        '');

    const noTitle = Storage.parseDocument('- [ ] only task\n## A\n- [ ] x\n');
    record('parseDocument: file without H1 → title null, General fallback works',
        noTitle.title === null && noTitle.categories.length === 2
        && noTitle.categories[0].name === 'General',
        JSON.stringify(noTitle.categories.map(c => c.name)));

    record('parseDocument: ### subheading is an extra, not a category',
        Storage.parseDocument('## A\n### sub\n').categories[0].items[0].type === 'extra',
        '');

    const twoH1 = Storage.parseDocument('# One\n# Two\n');
    record('parseDocument: second H1 line preserved as an extra (no data loss)',
        twoH1.title === '# One' && twoH1.categories[0].items[0].raw === '# Two',
        JSON.stringify(twoH1));

    record('parseDocument: task items carry their 0-based line index',
        genel.items[0].index === 1
        && notes.items[2].index === 6
        && is.items[0].index === 8
        && is.items[1].index === 9,
        JSON.stringify([genel.items[0].index, notes.items[2].index,
            is.items[0].index, is.items[1].index]));

    record('parseDocument: empty content → empty document',
        Storage.parseDocument('').title === null
        && Storage.parseDocument('').categories.length === 0,
        '');
}

// ---- serializeDocument (Faz 2 step 2: serializer) ------------------------

function testSerializeDocument() {
    // Strict byte-identical round-trip on a canonical file.
    const CANONICAL = [
        '# My TODOs',
        '',
        '## General',
        '- [ ] orphan task @tag(v)',
        '',
        '## Notes',
        '- keep me',
        '',
        '- [x] done thing',
        '## İş',
        '- [ ] write report @due(monday) @p(1)',
        '- [ ] uppercase done',
        'trailing note',
    ].join('\n') + '\n';
    record('serializeDocument: canonical file round-trips byte-identical',
        Storage.serializeDocument(Storage.parseDocument(CANONICAL)) === CANONICAL,
        JSON.stringify(Storage.serializeDocument(Storage.parseDocument(CANONICAL))));

    const nested = '# TODO\n## Notes\n- [ ] parent\n  - [ ] child\n\t- [x] deeper\n';
    const nestedDoc = Storage.parseDocument(nested);
    const nestedTasks = Storage.categoryTasks(nestedDoc.categories[0]);
    record('nested tasks retain their indentation for display',
        JSON.stringify(nestedTasks.map(task => task.indent)) === JSON.stringify(['', '  ', '\t']), '');
    record('category changes preserve nested task indentation',
        Storage.renameCategory(nested, 'Notes', 'Later') === nested.replace('## Notes', '## Later'), '');

    // Real-world shape: blanks between the title and the first '##' (implicit
    // General holding only extras) must not gain a '## General' heading.
    const REAL_LIKE = '# My TODOs\n\n\n## Notes\n- keep me\n\n- [x] done\n';
    record('serializeDocument: extras-only implicit General stays headingless',
        Storage.serializeDocument(Storage.parseDocument(REAL_LIKE)) === REAL_LIKE, '');

    // Locked rule: tasks in an implicit General gain a real '## General' heading.
    record('serializeDocument: implicit General with tasks gains ## General heading',
        Storage.serializeDocument(Storage.parseDocument('# T\n- [ ] a\n## B\n- [ ] b\n'))
            === '# T\n## General\n- [ ] a\n## B\n- [ ] b\n', '');

    // An explicit '## General' takes over the implicit fallback bucket, keeping
    // byte order: pre-heading items stay before the heading.
    const merged = Storage.parseDocument('# T\n- [ ] a\n## General\n- [ ] b\n');
    record('serializeDocument: implicit+explicit General merge keeps line order',
        merged.categories.length === 1
        && Storage.serializeDocument(merged) === '# T\n- [ ] a\n## General\n- [ ] b\n',
        JSON.stringify(merged.categories));

    // Locked rule: missing H1 gains '# TODO'.
    record('serializeDocument: missing H1 gains # TODO',
        Storage.serializeDocument(Storage.parseDocument('- [ ] a\n')) === '# TODO\n## General\n- [ ] a\n', '');

    // Locked, documented normalization (README "Deliberate normalizations"):
    // the file is always written with LF. Line-level mutations keep the CR
    // bytes because they edit raw lines; only the document-level ones rewrite
    // the file. No content is lost either way.
    const CRLF = '# TODO\r\n## C\r\n- [ ] a\r\n';
    record('CRLF: checking a task works (the regex could not see past \\r)',
        Storage.toggleTask(CRLF, 2) === '# TODO\r\n## C\r\n- [x] a\r\n'
        && Storage.toggleTask(Storage.toggleTask(CRLF, 2), 2)
            === CRLF,
        JSON.stringify(Storage.toggleTask(CRLF, 2)));

    record('CRLF: inline editing keeps the checkbox',
        Storage.editTask(CRLF, 2, 'b') === '# TODO\r\n## C\r\n- [ ] b\r\n',
        JSON.stringify(Storage.editTask(CRLF, 2, 'b')));

    record('CRLF: deleting a task still works',
        Storage.deleteTask(CRLF, 2) === '# TODO\r\n## C\r\n',
        JSON.stringify(Storage.deleteTask(CRLF, 2)));

    record('CRLF: a non-checkbox line is still replaced verbatim, CR kept',
        Storage.editTask(CRLF, 0, 'z') === 'z\r\n## C\r\n- [ ] a\r\n'
        && Storage.editTask('# TODO\n- [ ] a\n', 0, 'z') === 'z\n- [ ] a\n',
        JSON.stringify(Storage.editTask(CRLF, 0, 'z')));

    record('CRLF: document-level writes keep the file\'s line endings',
        Storage.addTask(CRLF, 'b', 'C')
            === '# TODO\r\n## C\r\n- [ ] a\r\n- [ ] b\r\n'
        && Storage.addCategory(CRLF, 'D')
            === '# TODO\r\n## C\r\n- [ ] a\r\n## D\r\n',
        JSON.stringify(Storage.addTask(CRLF, 'b', 'C')));

    record('CRLF: round-trip is byte-identical (the whole point)',
        Storage.serializeDocument(Storage.parseDocument(CRLF)) === CRLF,
        JSON.stringify(Storage.serializeDocument(Storage.parseDocument(CRLF))));

    record('LF: round-trip stays byte-identical (no eol regression)',
        Storage.serializeDocument(Storage.parseDocument(
            '# TODO\n## C\n- [ ] a\n')) === '# TODO\n## C\n- [ ] a\n', '');

    record('eol: any CRLF in the file means CRLF for the whole file',
        // Mixed input (last line LF-only): the output is CRLF throughout.
        // ('## General' is the documented implicit-category heading.)
        Storage.serializeDocument(Storage.parseDocument('# T\r\n- [ ] a\n'))
            === '# T\r\n## General\r\n- [ ] a\r\n',
        JSON.stringify(Storage.serializeDocument(
            Storage.parseDocument('# T\r\n- [ ] a\n'))));

    record('serializeDocument: empty document → only # TODO',
        Storage.serializeDocument(Storage.parseDocument('')) === '# TODO\n', '');

    // Locked rule: [X] normalized to [x] on write.
    record('serializeDocument: [X] normalized to [x]',
        Storage.serializeDocument(Storage.parseDocument('- [X] a\n')) === '# TODO\n## General\n- [x] a\n', '');

    // Heading and task-prefix normalizations + trailing newline.
    record('serializeDocument: headings, prefixes, trailing newline normalized',
        Storage.serializeDocument(Storage.parseDocument('##Notes\n-  [ ] a'))
            === '# TODO\n## Notes\n- [ ] a\n', '');

    // Interleaved inline tags survive verbatim (raw is authoritative).
    const INTERLEAVED = '# T\n## General\n- [ ] buy @due(x) milk\n';
    record('serializeDocument: interleaved inline tags preserved verbatim',
        Storage.serializeDocument(Storage.parseDocument(INTERLEAVED)) === INTERLEAVED, '');

    // serialize ∘ parse is idempotent.
    const once = Storage.serializeDocument(Storage.parseDocument(CANONICAL));
    record('serializeDocument: idempotent (serialize∘parse applied twice is stable)',
        Storage.serializeDocument(Storage.parseDocument(once)) === once, '');
}

// ---- category name hygiene (audit D5) -----------------------------------

// addCategory writes `## <name>`. A name that cannot survive that round-trip
// used to be written anyway: 'a\nb' escaped the heading and left `b` as stray
// text, and '## Injected' produced a nested-looking heading. Both are now
// rejected, and the caller keeps the entry open so Enter is not a dead key.
function testCategoryNameHygiene() {
    const BASE = '# TODO\n## Notes\n- [ ] x\n';

    const added = name => {
        const out = Storage.addCategory(BASE, name);
        return out === BASE ? '<reddedildi>' : out;
    };

    record('addCategory: a line break in the name is rejected',
        added('a\nb') === '<reddedildi>'
        && added('a\rb') === '<reddedildi>'
        && added('\n') === '<reddedildi>',
        JSON.stringify(added('a\nb')));

    record('addCategory: a leading # is rejected (no nested heading)',
        added('## Injected') === '<reddedildi>'
        && added('# TODO') === '<reddedildi>'
        && added('### Derin') === '<reddedildi>',
        JSON.stringify(added('## Injected')));

    record('addCategory: empty and whitespace-only names are rejected',
        added('') === '<reddedildi>'
        && added('   ') === '<reddedildi>'
        && added('\t') === '<reddedildi>', '');

    record('addCategory: an existing name is still rejected',
        added('Notes') === '<reddedildi>', '');

    record('addCategory: a rejected call returns the file byte-identically',
        Storage.addCategory(BASE, 'a\nb') === BASE, '');

    record('addCategory: ordinary names are accepted and trimmed',
        added('   Work   ') === '# TODO\n## Notes\n- [ ] x\n## Work\n'
        && added('İş takip') === '# TODO\n## Notes\n- [ ] x\n## İş takip\n',
        JSON.stringify(added('   Work   ')));

    record('addCategory: names that look like content but are legal',
        added('- [ ] x') === '# TODO\n## Notes\n- [ ] x\n## - [ ] x\n'
        && added('...') === '# TODO\n## Notes\n- [ ] x\n## ...\n', '');

    const created = Storage.parseDocument(added('İş takip')).categories;
    record('addCategory: the stored name is exactly what was accepted',
        created[created.length - 1].name === 'İş takip',
        JSON.stringify(created.map(c => c.name)));

    record('isUsableCategoryName: rejects only what would corrupt the file',
        Storage.isUsableCategoryName('Work') === true
        && Storage.isUsableCategoryName('İş takip') === true
        && Storage.isUsableCategoryName('- [ ] x') === true
        && Storage.isUsableCategoryName('') === false
        && Storage.isUsableCategoryName('#x') === false
        && Storage.isUsableCategoryName('a\nb') === false
        && Storage.isUsableCategoryName('a\rb') === false, '');
}

// ---- category delete / rename (Faz 7) ------------------------------------

// deleteCategory / renameCategory / moveCategoryColor: the pure layer of the
// tab action menu. Destructive semantics are deliberate (approved Faz 7
// decision A: heading + tasks + extras all go); the two-step confirmation
// lives in the UI. Every rejection returns the content byte-identically.
function testAmbiguousCategoryNames() {
    const cases = [
        ['repeated', '# T\n## A\n- [ ] first\n## B\nOther notes\n## A\n- [ ] second\n', 'A'],
        ['trimmed', '# T\n## A\n- [ ] first\n## B\nOther notes\n## A  \n- [ ] second\n', 'A'],
        ['implicit and explicit General',
            '# T\n- [ ] before headings\n## B\nOther notes\n## General\n- [ ] later\n', 'General'],
    ];
    for (const [name, content, ambiguous] of cases) {
        record(`category: ${name} duplicate blocks adding to an ambiguous section`,
            Storage.addTask(content, 'new', ambiguous) === content, '');
        record(`category: ${name} duplicate blocks deletion of an ambiguous section`,
            Storage.deleteCategory(content, ambiguous) === content, '');
        record(`category: ${name} duplicate blocks renaming an ambiguous section`,
            Storage.renameCategory(content, ambiguous, 'Renamed') === content, '');
        record(`category: ${name} duplicate blocks moving an ambiguous section`,
            Storage.moveCategoryTo(content, ambiguous, 2) === content, '');
    }

    const original = '# T\n## A\n- [ ] one\n## B\n- [ ] two\n';
    record('category: uniquely named sections still support adding, deleting, renaming and moving',
        Storage.addTask(original, 'new', 'A') === '# T\n## A\n- [ ] one\n- [ ] new\n## B\n- [ ] two\n'
        && Storage.deleteCategory(original, 'A') === '# T\n## B\n- [ ] two\n'
        && Storage.renameCategory(original, 'A', 'Renamed') === '# T\n## Renamed\n- [ ] one\n## B\n- [ ] two\n'
        && Storage.moveCategoryTo(original, 'A', 1) === '# T\n## B\n- [ ] two\n## A\n- [ ] one\n', '');
}

function testCategoryDeleteRename() {
    const BASE = '# TODO\n## A\n- [ ] a1\nnote\n- [x] a2\n## B\n- [ ] b1\n';

    record('deleteCategory: removes heading, tasks and extras of that category only',
        Storage.deleteCategory(BASE, 'A')
            === '# TODO\n## B\n- [ ] b1\n'
        && Storage.deleteCategory(BASE, 'B')
            === '# TODO\n## A\n- [ ] a1\nnote\n- [x] a2\n',
        JSON.stringify(Storage.deleteCategory(BASE, 'A')));

    record('deleteCategory: an unknown name is a byte-identical no-op',
        Storage.deleteCategory(BASE, 'Nope') === BASE, '');

    record('deleteCategory: the implicit General bucket is refused',
        Storage.deleteCategory('Note\n- [ ] t\n', 'General') === 'Note\n- [ ] t\n', '');

    record('deleteCategory: an explicit General heading IS deletable',
        Storage.deleteCategory('# TODO\n## General\n- [ ] g\n', 'General')
            === '# TODO\n', '');

    record('deleteCategory: deleting the last category leaves a title-only file',
        Storage.deleteCategory('# TODO\n## A\n- [ ] a\n', 'A') === '# TODO\n', '');

    record('deleteCategory: the explicit General with preamble loses the preamble too',
        Storage.deleteCategory('- [ ] pre\n## General\n- [ ] post\n', 'General')
            === '# TODO\n',
        JSON.stringify(Storage.deleteCategory('- [ ] pre\n## General\n- [ ] post\n', 'General')));

    record('deleteCategory: the result round-trips stably',
        (() => {
            const once = Storage.deleteCategory(BASE, 'A');
            return Storage.serializeDocument(Storage.parseDocument(once)) === once;
        })(), '');

    const RENAMED = Storage.renameCategory(BASE, 'A', 'Work');
    record('renameCategory: rewrites the heading in place, tasks untouched',
        RENAMED === '# TODO\n## Work\n- [ ] a1\nnote\n- [x] a2\n## B\n- [ ] b1\n',
        JSON.stringify(RENAMED));

    record('renameCategory: the new name is trimmed',
        Storage.renameCategory(BASE, 'A', '  Work  ') === RENAMED, '');

    record('renameCategory: unusable names are rejected byte-identically',
        Storage.renameCategory(BASE, 'A', 'a\nb') === BASE
        && Storage.renameCategory(BASE, 'A', '## Injected') === BASE
        && Storage.renameCategory(BASE, 'A', '') === BASE
        && Storage.renameCategory(BASE, 'A', '  ') === BASE, '');

    record('renameCategory: an existing name (case-sensitive) is rejected',
        Storage.renameCategory(BASE, 'A', 'B') === BASE
        && Storage.renameCategory('# TODO\n## A\n- [ ] a\n## a\n- [ ] b\n',
            'a', 'A') === '# TODO\n## A\n- [ ] a\n## a\n- [ ] b\n', '');

    record('renameCategory: the identical name is a no-op',
        Storage.renameCategory(BASE, 'A', 'A') === BASE
        && Storage.renameCategory(BASE, 'A', ' A ') === BASE, '');

    record('renameCategory: an unknown source name is a no-op',
        Storage.renameCategory(BASE, 'Nope', 'X') === BASE, '');

    record('renameCategory: the implicit General bucket is refused',
        Storage.renameCategory('Note\n- [ ] t\n', 'General', 'X')
            === 'Note\n- [ ] t\n', '');

    record('renameCategory: an implicit General counts as existing for duplicates',
        Storage.renameCategory('note\n## X\n- [ ] a\n', 'X', 'General')
            === 'note\n## X\n- [ ] a\n', '');

    record('renameCategory: extras and blank lines survive under the new name',
        Storage.renameCategory('# TODO\n## A\n\nextra\n- [ ] a1\n', 'A', 'W')
            === '# TODO\n## W\n\nextra\n- [ ] a1\n', '');

    // Faz 7 verification probe: renaming the explicit '## General' that took
    // over the pre-heading preamble used to leave those items ABOVE the new
    // heading, so the next read orphaned them into a fresh implicit 'General'
    // bucket — the serialized form was not stable. The items now follow the
    // renamed heading (they belong to that category either way).
    const PREAMBLE = 'no title\n- [ ] pre\n## General\n- [ ] post\n## Other\nextra\n';
    const PRE_RENAMED = Storage.renameCategory(PREAMBLE, 'General', 'Work');
    record('renameCategory: a preamble-carrying General takes its items along',
        PRE_RENAMED === '# TODO\n## Work\nno title\n- [ ] pre\n- [ ] post\n## Other\nextra\n',
        JSON.stringify(PRE_RENAMED));
    record('renameCategory: the preamble rename round-trips stably',
        Storage.serializeDocument(Storage.parseDocument(PRE_RENAMED)) === PRE_RENAMED,
        JSON.stringify(Storage.serializeDocument(Storage.parseDocument(PRE_RENAMED))));

    record('renameCategory: the result round-trips stably',
        Storage.serializeDocument(Storage.parseDocument(RENAMED)) === RENAMED, '');

    const COLORS = {A: '#111111', B: '#222222'};
    const MOVED = Storage.moveCategoryColor(COLORS, 'A', 'C');
    record('moveCategoryColor: the entry moves, others survive, input is not mutated',
        MOVED.B === '#222222' && MOVED.C === '#111111' && !('A' in MOVED)
        && COLORS.A === '#111111' && COLORS.B === '#222222',
        JSON.stringify(MOVED));

    record('moveCategoryColor: no entry to move is returned unchanged',
        Storage.moveCategoryColor(COLORS, 'Nope', 'C') === COLORS, '');

    record('moveCategoryColor: identical names are a no-op',
        Storage.moveCategoryColor(COLORS, 'A', 'A') === COLORS, '');

    record('moveCategoryColor: a stale target entry is overwritten',
        JSON.stringify(Storage.moveCategoryColor({A: '#111111', C: '#999999'}, 'A', 'C'))
            === '{"C":"#111111"}', '');

    record('moveCategoryColor: a missing map is returned unchanged',
        Storage.moveCategoryColor(null, 'A', 'C') === null
        && Storage.moveCategoryColor(undefined, 'A', 'C') === undefined, '');

    record('removeCategoryColor: drops one entry, keeps the rest, input untouched',
        (() => {
            const c = {A: '#111111', B: '#222222'};
            const out = Storage.removeCategoryColor(c, 'A');
            return !('A' in out) && out.B === '#222222'
                && c.A === '#111111' && c.B === '#222222';
        })(), '');

    record('removeCategoryColor: an absent name returns the same map',
        (() => {
            const c = {A: '#111111'};
            return Storage.removeCategoryColor(c, 'Nope') === c;
        })(), '');

    record('removeCategoryColor: a missing map is returned unchanged',
        Storage.removeCategoryColor(null, 'A') === null
        && Storage.removeCategoryColor(undefined, 'A') === undefined, '');

    // A category literally named '__proto__' is an edge the settings layer
    // cannot represent: GJS packs the key into a{ss} but deep_unpack drops it,
    // so no colour can ever be stored/read for it. Both facts are pinned here
    // — if a future GJS changes the unpack behaviour, these tests tell us.
    const protoMap = () => {
        const m = {B: '#222222'};
        Object.defineProperty(m, '__proto__',
            {value: '#111111', enumerable: true, writable: true, configurable: true});
        return m;
    };
    record('moveCategoryColor: a __proto__ target is refused, not silently dropped',
        (() => {
            const m = protoMap();
            const out = Storage.moveCategoryColor(m, 'B', '__proto__');
            return out === m && out.B === '#222222';
        })(), '');

    record('GJS a{ss}: a __proto__ key packs but is dropped by deep_unpack',
        (() => {
            const dict = protoMap();
            const variant = new GLib.Variant('a{ss}', dict);
            const unpacked = variant.deep_unpack();
            return variant.print(true).includes('__proto__')
                && Object.keys(unpacked).length === 1
                && unpacked.B === '#222222'
                && !Object.prototype.hasOwnProperty.call(unpacked, '__proto__');
        })(),
        'a category named __proto__ can never carry a colour (settings limitation)');
}

// ---- preamble fidelity (audit D2 + D4, one model change) ---------------

// The region of a file before its first explicit '## Name' heading used to be
// parked in a SECOND item list (`preItems`). Every consumer read `items`, so
// those tasks were invisible in the menu and silently refused tags and moves.
// Now one list holds them and `preCount` marks where the heading goes. D2 rides
// along: a '# ' heading that does not open the file stays where the user put
// it instead of being hoisted to the top on the next write.
function testPreambleFidelity() {
    const PREAMBLE = '# T\n- [ ] a\n## General\n- [ ] b\n';

    const doc = Storage.parseDocument(PREAMBLE);
    record('preamble: one item list, no second list to go stale',
        doc.categories.length === 1
        && doc.categories[0].items.length === 2
        && !('preItems' in doc.categories[0]),
        JSON.stringify(Object.keys(doc.categories[0])));

    record('preamble: round-trip is byte-identical (heading position kept)',
        Storage.serializeDocument(doc) === PREAMBLE,
        JSON.stringify(Storage.serializeDocument(doc)));

    // D4 — the menu saw only the tasks below the heading.
    const rendered = Storage.renderSections(doc);
    record('D4: tasks above the heading are rendered in the menu',
        rendered.length === 1
        && JSON.stringify(rendered[0].tasks.map(task => task.text))
            === JSON.stringify(['a', 'b']),
        JSON.stringify(rendered.map(s => s.tasks.map(t => t.text))));

    // D4 — addTaskTag silently ignored any index it could not find.
    record('D4: a task above the heading accepts an inline tag',
        Storage.addTaskTag(PREAMBLE, 1, 'due', 'mon')
            === '# T\n- [ ] a @due(mon)\n## General\n- [ ] b\n',
        JSON.stringify(Storage.addTaskTag(PREAMBLE, 1, 'due', 'mon')));

    // D2 — the '# ' line used to jump to the top of the file.
    const midTitle = '## A\n\n# T\n\n- [ ] x\n';
    const rewritten = Storage.serializeDocument(Storage.parseDocument(midTitle));
    record('D2: a title line below a heading stays inside its section',
        rewritten === '# TODO\n## A\n\n# T\n\n- [ ] x\n',
        JSON.stringify(rewritten));

    record('D2: no line of the user\'s file changes order',
        JSON.stringify(rewritten.split('\n').filter(line => line !== '# TODO'))
            === JSON.stringify(midTitle.split('\n')),
        JSON.stringify(rewritten.split('\n')));

    record('D2: a file-opening heading is still the document title',
        Storage.parseDocument('# TODO\n## A\n# T\n').title === '# TODO',
        JSON.stringify(Storage.parseDocument('# TODO\n## A\n# T\n').title));

    record('D2: addCategory no longer hoists a mid-file title',
        Storage.addCategory(midTitle, 'B')
            === '# TODO\n## A\n\n# T\n\n- [ ] x\n## B\n',
        JSON.stringify(Storage.addCategory(midTitle, 'B')));
}

// ---- B1: a blank line is layout, not a category ---------------------------

function testPreambleBlanks() {
    // The report: '# title' + blank + '## heading' rendered an implicit
    // 'General' section that the user could neither rename nor delete.
    const DOC = '# Todo\n\n## Work\n- [ ] a\n';
    const doc = Storage.parseDocument(DOC);

    record('B1: a blank line after the title invents no category',
        doc.categories.length === 1 && doc.categories[0].name === 'Work',
        JSON.stringify(doc.categories.map(c => c.name)));

    record('B1: the blank line is kept as preamble (1 item)',
        (doc.preamble ?? []).length === 1
        && doc.preamble[0].type === 'extra' && doc.preamble[0].raw === '',
        JSON.stringify(doc.preamble));

    record('B1: round-trip stays byte-identical',
        Storage.serializeDocument(doc) === DOC,
        JSON.stringify(Storage.serializeDocument(doc)));

    record('B1: the menu renders no General section',
        JSON.stringify(Storage.renderSections(doc).map(s => s.name))
            === JSON.stringify(['Work']),
        JSON.stringify(Storage.renderSections(doc).map(s => s.name)));

    const two = Storage.parseDocument('# T\n\n\n## W\n');
    record('B1: two blank lines share the preamble, still no category',
        two.categories.length === 1 && (two.preamble ?? []).length === 2,
        JSON.stringify(two.categories.map(c => c.name)) + ' / '
        + (two.preamble ?? []).length);

    const ws = Storage.parseDocument('# T\n   \n## W\n');
    record('B1: a whitespace-only line counts as blank',
        ws.categories.length === 1 && (ws.preamble ?? []).length === 1,
        JSON.stringify(ws.categories.map(c => c.name)));

    const CRLF = '# T\r\n\r\n## W\r\n- [ ] a\r\n';
    const crlf = Storage.parseDocument(CRLF);
    record('B1: CRLF preamble — no category, round-trip byte-identical',
        crlf.categories.length === 1
        && Storage.serializeDocument(crlf) === CRLF,
        JSON.stringify(Storage.serializeDocument(crlf)));

    // Regression guard: the fix must not swallow real pre-heading content.
    const orphan = Storage.parseDocument('# T\n\n- [ ] orphan\n## W\n');
    record('B1: real orphan content still forms the implicit General',
        orphan.categories.length === 2
        && orphan.categories[0].name === 'General'
        && orphan.categories[0].implicit === true
        && Storage.categoryTasks(orphan.categories[0]).length === 1
        && (orphan.preamble ?? []).length === 0,
        JSON.stringify(orphan.categories.map(c => c.name)));

    // Regression guard: a blank line AFTER a heading belongs to that category.
    const after = Storage.parseDocument('# T\n## W\n- [ ] a\n\n## Other\n');
    record('B1: a blank line after a heading stays in that category',
        after.categories.length === 2
        && after.categories[0].items.some(i => i.type === 'extra' && i.raw === '')
        && (after.preamble ?? []).length === 0,
        JSON.stringify(after.categories.map(c => c.items.length)));

    const onlyBlank = '# T\n\n';
    const ob = Storage.parseDocument(onlyBlank);
    record('B1: title + blank only — no category, round-trip identical',
        ob.categories.length === 0
        && Storage.serializeDocument(ob) === onlyBlank,
        JSON.stringify(ob.categories.map(c => c.name)));
}

// ---- moveTaskTo: drop-anywhere reordering (Faz 9 step 1) ------------------

function testMoveTaskSubtree() {
    const lines = [
        '# T',
        '## Work',
        '- [ ] Parent A',
        '  - [ ] A first @starred(1)',
        '    - [ ] A grandchild',
        '    A private note',
        '  - [x] A second',
        '- [ ] Parent B',
        '  - [ ] B first',
        '  - [ ] B second',
    ];
    const content = lines.join('\n') + '\n';
    const parentsSwapped = [...lines.slice(0, 2), ...lines.slice(7), ...lines.slice(2, 7)];
    const expected = parentsSwapped.join('\n') + '\n';

    record('moveTaskTo: moving a parent down keeps both subtrees together',
        Storage.moveTaskTo(content, 2, 7) === expected, '');
    record('moveTaskTo: moving a parent up keeps children, tags and indented notes in order',
        Storage.moveTaskTo(content, 7, 2) === expected, '');

    const siblingsSwapped = [...lines.slice(0, 8), lines[9], lines[8]].join('\n') + '\n';
    record('moveTaskTo: leaf tasks can be reordered under the same parent',
        Storage.moveTaskTo(content, 8, 9) === siblingsSwapped, '');
    record('moveTaskTo: a parent cannot be dropped on its own descendant',
        Storage.moveTaskTo(content, 2, 4) === content, '');
    record('moveTaskTo: children cannot be reordered across parents',
        Storage.moveTaskTo(content, 6, 8) === content, '');

    const crlf = lines.join('\r\n');
    const crlfSwapped = parentsSwapped.join('\r\n');
    record('moveTaskTo: moving down to the final subtree preserves CRLF and unterminated EOF',
        Storage.moveTaskTo(crlf, 2, 7) === crlfSwapped, '');
    record('moveTaskTo: moving the final subtree up preserves CRLF and unterminated EOF',
        Storage.moveTaskTo(crlf, 7, 2) === crlfSwapped, '');

    const uneven = '## Work\n- [ ] Parent\n    - [ ] A\n  - [ ] B\n';
    record('moveTaskTo: an uneven indent cannot silently change the parent of a sibling',
        Storage.moveTaskTo(uneven, 2, 3) === uneven, '');

    const flat = '# T\n## Work\n- [ ] one\n- [ ] two\n- [ ] three\n';
    record('moveTaskTo: crossing flat siblings retains the existing drag direction',
        Storage.moveTaskTo(flat, 2, 4) === '# T\n## Work\n- [ ] two\n- [ ] three\n- [ ] one\n'
        && Storage.moveTaskTo(flat, 4, 2) === '# T\n## Work\n- [ ] three\n- [ ] one\n- [ ] two\n', '');
}

function testMoveTaskToCategory() {
    const source = [
        '# T', '## Work', '- [ ] Parent', '  - [ ] Selected @starred(1)',
        '    - [x] Grandchild @due(2026-12-24)', '      Grandchild note',
        '  - [ ] Left behind', '## Home', '- [ ] Existing',
    ].join('\r\n');
    const moved = [
        '# T', '## Work', '- [ ] Parent', '  - [ ] Left behind', '## Home',
        '- [ ] Existing', '- [ ] Selected @starred(1)',
        '  - [x] Grandchild @due(2026-12-24)', '    Grandchild note',
    ].join('\r\n');

    record('moveTaskToCategory: moves a selected branch, rebases its root and preserves CRLF and EOF',
        Storage.moveTaskToCategory(source, 3, 'Home') === moved, '');
    record('moveTaskToCategory: missing or current destination leaves Markdown untouched',
        Storage.moveTaskToCategory(source, 3, 'Missing') === source
        && Storage.moveTaskToCategory(source, 3, 'Work') === source, '');

    const tabs = '## A\n- [ ] Parent\n  -\t[ ] Child @notifyid(x)\n    - note\n## B\n';
    const promoted = '## A\n- [ ] Parent\n## B\n- [ ] Child @notifyid(x)\n  - note\n';
    const back = '## A\n- [ ] Parent\n- [ ] Child @notifyid(x)\n  - note\n## B\n';
    const afterPromotion = Storage.moveTaskToCategory(tabs, 2, 'B');
    record('moveTaskToCategory: rebasing a tab after a bullet keeps the following note attached',
        afterPromotion === promoted && Storage.moveTaskToCategory(afterPromotion, 3, 'A') === back, '');

    const duplicateDestination = source + '\r\n## Home  \r\n- [ ] Another home task';
    record('moveTaskToCategory: ambiguous destination leaves Markdown untouched',
        Storage.moveTaskToCategory(duplicateDestination, 3, 'Home') === duplicateDestination, '');
    record('moveTaskToCategory: a heading cannot be moved as a task',
        Storage.moveTaskToCategory(source, 1, 'Home') === source, '');
}

function testTaskMarkdownClipboard() {
    const content = [
        '# T', '## Today', '- [ ] Parent', '  - [x] Selected @starred(1)',
        '    - [ ] Child @due(2026-12-24)', '      Child note', '  - [ ] Other',
    ].join('\r\n');
    const copied = Storage.copyTaskMarkdown(content, 3);
    record('copyTaskMarkdown: copies just the selected subtree with a rebased root and LF',
        typeof copied === 'string'
        && copied.replace(/\n$/, '') === '- [x] Selected @starred(1)\n  - [ ] Child @due(2026-12-24)\n    Child note',
        JSON.stringify(copied));

    const destination = [
        '# T', '## Today', '- [ ] Parent', '  - [ ] Target',
        '    - [x] Target child', '  - [ ] Next sibling',
    ].join('\r\n');
    const markdown = [
        '- [x] Pasted @starred(1) @notifyid(11111111-1111-4111-8111-111111111111)',
        '  - [ ] Pasted child @due(2026-12-24) @notifyid(22222222-2222-4222-8222-222222222222)',
        '    Pasted child note',
    ].join('\n');
    const pasted = [
        '# T', '## Today', '- [ ] Parent', '  - [ ] Target',
        '    - [x] Target child', '  - [x] Pasted @starred(1)',
        '    - [ ] Pasted child @due(2026-12-24)', '      Pasted child note',
        '  - [ ] Next sibling',
    ].join('\r\n');
    record('pasteTaskMarkdown: creates a sibling after the target subtree with new reminder identities',
        Storage.pasteTaskMarkdown(destination, 3, markdown) === pasted, '');

    const eof = '# T\r\n## Today\r\n- [ ] Target';
    record('pasteTaskMarkdown: inserting after the final task preserves document CRLF and unterminated EOF',
        Storage.pasteTaskMarkdown(eof, 2, '- [ ] Pasted\n') === eof + '\r\n- [ ] Pasted', '');

    const invalid = [
        '- Plain bullet',
        '## Inserted heading\n- [ ] Task',
        '- [ ] First root\n- [ ] Second root',
        '- [ ] Valid-looking task\u0000',
        '- [ ] ',
        '- [ ] @starred(1)',
        '- [ ] Text\u0001with unsafe control',
        '- [ ] Root\n  -\u00a0[ ] Hidden @notifyid(11111111-1111-4111-8111-111111111111)',
    ];
    for (const clipboard of invalid) {
        record(`pasteTaskMarkdown: rejects ${JSON.stringify(clipboard)} with no document change`,
            Storage.pasteTaskMarkdown(destination, 3, clipboard) === destination, '');
    }
    const note = '## A\n-   [ ] Target\n  - plain note\n';
    record('pasteTaskMarkdown: refuses an insertion that would adopt an existing note',
        Storage.pasteTaskMarkdown(note, 1, '- [ ] Inserted') === note, '');
    record('pasteTaskMarkdown: invalid target leaves Markdown untouched',
        Storage.pasteTaskMarkdown(destination, 1, '- [ ] Task') === destination, '');
}

function testMoveTaskTo() {
    const FOUR = '# T\n## C\n- [ ] one\n- [ ] two\n- [ ] three\n- [ ] four\n';

    // The task ends up at the TARGET task's position in the task sequence.
    record('moveTaskTo: first task down onto the 3rd',
        Storage.moveTaskTo(FOUR, 2, 4)
            === '# T\n## C\n- [ ] two\n- [ ] three\n- [ ] one\n- [ ] four\n',
        JSON.stringify(Storage.moveTaskTo(FOUR, 2, 4)));

    record('moveTaskTo: last task up onto the 2nd',
        Storage.moveTaskTo(FOUR, 5, 3)
            === '# T\n## C\n- [ ] one\n- [ ] four\n- [ ] two\n- [ ] three\n',
        JSON.stringify(Storage.moveTaskTo(FOUR, 5, 3)));

    record('moveTaskTo: first task onto the last lands last',
        Storage.moveTaskTo(FOUR, 2, 5)
            === '# T\n## C\n- [ ] two\n- [ ] three\n- [ ] four\n- [ ] one\n',
        JSON.stringify(Storage.moveTaskTo(FOUR, 2, 5)));

    record('moveTaskTo: last task onto the first lands first',
        Storage.moveTaskTo(FOUR, 5, 2)
            === '# T\n## C\n- [ ] four\n- [ ] one\n- [ ] two\n- [ ] three\n',
        JSON.stringify(Storage.moveTaskTo(FOUR, 5, 2)));

    // Rejected paths are byte-identical no-ops.
    record('moveTaskTo: same index is a no-op',
        Storage.moveTaskTo(FOUR, 2, 2) === FOUR, '');
    record('moveTaskTo: an index no task owns is a no-op',
        Storage.moveTaskTo(FOUR, 2, 99) === FOUR, '');
    record('moveTaskTo: two indices in different categories is a no-op',
        Storage.moveTaskTo('# T\n## A\n- [ ] a1\n- [ ] a2\n## B\n- [ ] b1\n- [ ] b2\n',
            2, 5) === '# T\n## A\n- [ ] a1\n- [ ] a2\n## B\n- [ ] b1\n- [ ] b2\n', '');

    // Extras keep their slots; only tasks move.
    const EXTRA = '# T\n## C\n- [ ] a\n\nnote line\n- [ ] b\n- [ ] c\n';
    record('moveTaskTo: interleaved extras keep their slots',
        Storage.moveTaskTo(EXTRA, 2, 6)
            === '# T\n## C\n\nnote line\n- [ ] b\n- [ ] c\n- [ ] a\n',
        JSON.stringify(Storage.moveTaskTo(EXTRA, 2, 6)));

    // Crossing the implicit '## General' heading boundary: the heading is
    // emitted first once nothing is left above it (same rule as moveTask).
    record('moveTaskTo: crossing the heading boundary downward',
        Storage.moveTaskTo('# T\n- [ ] a\n## General\n- [ ] b\n', 1, 3)
            === '# T\n## General\n- [ ] b\n- [ ] a\n',
        JSON.stringify(Storage.moveTaskTo('# T\n- [ ] a\n## General\n- [ ] b\n', 1, 3)));

    record('moveTaskTo: crossing the heading boundary upward',
        Storage.moveTaskTo('# T\n## General\n- [ ] b\n- [ ] a\n', 3, 2)
            === '# T\n## General\n- [ ] a\n- [ ] b\n',
        JSON.stringify(Storage.moveTaskTo('# T\n## General\n- [ ] b\n- [ ] a\n', 3, 2)));

    // Blank layout lines between the title and the first heading survive.
    record('moveTaskTo: the preamble stays put',
        Storage.moveTaskTo('# T\n\n## W\n- [ ] a\n- [ ] b\n', 3, 4)
            === '# T\n\n## W\n- [ ] b\n- [ ] a\n',
        JSON.stringify(Storage.moveTaskTo('# T\n\n## W\n- [ ] a\n- [ ] b\n', 3, 4)));

    const rawLine = '  -  [ ]  **raw title**  @start(2099-01-01) @other(A)  ';
    const authored = `## Work  \r\n${rawLine}\r\nAn interleaved note\n\t- [X] other`;
    const reordered = `## Work  \r\nAn interleaved note\n\t- [X] other\r\n${rawLine}`;
    const movedBack = `## Work  \r\nAn interleaved note\n${rawLine}\r\n\t- [X] other`;
    record('moveTaskTo: moving a future task preserves authored Markdown and line endings without a title',
        Storage.moveTaskTo(authored, 1, 3) === reordered &&
        Storage.moveTaskTo(reordered, 3, 2) === movedBack);
    record('moveTaskTo: reordering above an explicit General heading keeps the tasks above it',
        Storage.moveTaskTo('- [ ] a\n- [ ] b\n## General\n- [ ] c\n', 0, 1)
            === '- [ ] b\n- [ ] a\n## General\n- [ ] c\n');

    // Every moved output is canonical.
    const moved = Storage.moveTaskTo(FOUR, 2, 5);
    record('moveTaskTo: output round-trips byte-identical',
        Storage.serializeDocument(Storage.parseDocument(moved)) === moved,
        JSON.stringify(moved));
}

// ---- moveCategoryTo: category reordering (Faz 10 step 1) ------------------

function testMoveCategoryTo() {    const BASE = '# TODO\n## A\n- [ ] a1\n## B\n- [ ] b1\n## C\n- [ ] c1\n';

    // `toIndex` is the FINAL index: 0 is the first category.
    record('moveCategoryTo: the first category moves to the end',
        Storage.moveCategoryTo(BASE, 'A', 2)
            === '# TODO\n## B\n- [ ] b1\n## C\n- [ ] c1\n## A\n- [ ] a1\n',
        JSON.stringify(Storage.moveCategoryTo(BASE, 'A', 2)));

    record('moveCategoryTo: the last category moves to the front',
        Storage.moveCategoryTo(BASE, 'C', 0)
            === '# TODO\n## C\n- [ ] c1\n## A\n- [ ] a1\n## B\n- [ ] b1\n',
        JSON.stringify(Storage.moveCategoryTo(BASE, 'C', 0)));

    record('moveCategoryTo: the middle category takes the first slot',
        Storage.moveCategoryTo(BASE, 'B', 0)
            === '# TODO\n## B\n- [ ] b1\n## A\n- [ ] a1\n## C\n- [ ] c1\n',
        JSON.stringify(Storage.moveCategoryTo(BASE, 'B', 0)));

    // A category is its heading, its tasks AND its extras: all three travel.
    const MIXED = '# T\n## A\n- [ ] a\nnote\n- [x] b\n## B\n- [ ] c\n';
    record('moveCategoryTo: heading, tasks and extras travel together',
        Storage.moveCategoryTo(MIXED, 'A', 1)
            === '# T\n## B\n- [ ] c\n## A\n- [ ] a\nnote\n- [x] b\n',
        JSON.stringify(Storage.moveCategoryTo(MIXED, 'A', 1)));

    // Rejected paths are byte-identical no-ops.
    record('moveCategoryTo: the same index is a no-op',
        Storage.moveCategoryTo(BASE, 'B', 1) === BASE, '');
    record('moveCategoryTo: an unknown name is a no-op',
        Storage.moveCategoryTo(BASE, 'Nope', 0) === BASE, '');
    record('moveCategoryTo: an out-of-range toIndex is a no-op',
        Storage.moveCategoryTo(BASE, 'A', 3) === BASE
        && Storage.moveCategoryTo(BASE, 'A', -1) === BASE, '');

    const IMPLICIT = '# T\n- [ ] x\n## A\n- [ ] a\n';
    record('moveCategoryTo: the implicit General bucket is refused',
        Storage.moveCategoryTo(IMPLICIT, 'General', 1) === IMPLICIT, '');

    // Position 0 is a fixed anchor while a category carries content above its
    // heading: neither that category nor anything dropping in front of it moves.
    const CARRIER = '# T\n- [ ] pre\n## General\n- [ ] g\n## W\n- [ ] w\n## X\n- [ ] x\n';
    record('moveCategoryTo: a category carrying content above its heading is refused',
        Storage.moveCategoryTo(CARRIER, 'General', 1) === CARRIER, '');
    record('moveCategoryTo: nothing may land before such a carrier',
        Storage.moveCategoryTo(CARRIER, 'X', 0) === CARRIER, '');
    record('moveCategoryTo: the other categories still move freely',
        Storage.moveCategoryTo(CARRIER, 'W', 2)
            === '# T\n- [ ] pre\n## General\n- [ ] g\n## X\n- [ ] x\n## W\n- [ ] w\n',
        JSON.stringify(Storage.moveCategoryTo(CARRIER, 'W', 2)));

    // Blank preCount lines are layout (L-044): the category moves and the line
    // stays under the title, so the serialization is still canonical.
    const BLANK = '# T\n\n## General\n- [ ] g\n## W\n- [ ] w\n';
    const MOVED_BLANK = Storage.moveCategoryTo(BLANK, 'General', 1);
    record('moveCategoryTo: a blank-only preCount category moves, blank line kept',
        MOVED_BLANK === '# T\n\n## W\n- [ ] w\n## General\n- [ ] g\n',
        JSON.stringify(MOVED_BLANK));

    // Every move is either a byte-identical no-op or a stable, loss-less
    // reorder: the output round-trips and keeps its categories and tasks.
    const FUZZ = '# T\n## A\n- [ ] a\n## B\nnote\n- [ ] b\n## C\n- [ ] c\n## D\n\n- [ ] d\n';
    const NAMES = ['A', 'B', 'C', 'D'];
    let fuzzOk = true;
    let nonNoop = 0;
    for (const name of NAMES) {
        for (let i = 0; i < NAMES.length; i++) {
            const out = Storage.moveCategoryTo(FUZZ, name, i);
            if (out === FUZZ) {
                continue;
            }
            nonNoop++;
            const doc = Storage.parseDocument(out);
            if (Storage.serializeDocument(doc) !== out
                || doc.categories.length !== NAMES.length
                || doc.categories.reduce((k, c) => k + Storage.categoryTasks(c).length, 0) !== 4) {
                fuzzOk = false;
            }
        }
    }
    record('moveCategoryTo: 16 moves stay loss-less and round-trip stably',
        fuzzOk && nonNoop === 12, `nonNoop=${nonNoop}`);

    const moved = Storage.moveCategoryTo(BASE, 'A', 2);
    record('moveCategoryTo: output round-trips byte-identical',
        Storage.serializeDocument(Storage.parseDocument(moved)) === moved,
        JSON.stringify(moved));

    // The reason the menu shows when it refuses a drop.
    record('categoryMoveBlocker: the implicit bucket, the carrier and the free case',
        Storage.categoryMoveBlocker(IMPLICIT, 'General') === 'implicit'
        && Storage.categoryMoveBlocker(CARRIER, 'General') === 'carrier'
        && Storage.categoryMoveBlocker(CARRIER, 'W') === null
        && Storage.categoryMoveBlocker(CARRIER, 'Nope') === 'unknown', '');
    record('categoryMoveBlocker: blank-only content above a heading is not a reason',
        Storage.categoryMoveBlocker(BLANK, 'General') === null
        && Storage.categoryMoveBlocker(BASE, 'A') === null, '');

    record('firstCategoryMoveBlocker: position 0 is fixed for an implicit or carrier first category',
        Storage.firstCategoryMoveBlocker(IMPLICIT) === 'implicit'
        && Storage.firstCategoryMoveBlocker(CARRIER) === 'carrier'
        && Storage.firstCategoryMoveBlocker(BLANK) === null
        && Storage.firstCategoryMoveBlocker(BASE) === null
        && Storage.firstCategoryMoveBlocker('') === null, '');
}

// ---- empty state (Faz 10 sonrası ara iş birimi) ----------------------------
function testEmptyState() {
    const empty = Storage.parseDocument('');
    const titleOnly = Storage.parseDocument('# Todo\n');
    const plainTasks = Storage.parseDocument('# Todo\n\n- [ ] a\n');
    const withHeading = Storage.parseDocument('# Todo\n\n## Work\n- [ ] a\n');

    record('hasNoCategories: an empty or title-only file names no category',
        Storage.hasNoCategories(empty) && Storage.hasNoCategories(titleOnly),
        'the menu answers those with its empty state instead of a General section');
    record('hasNoCategories: plain tasks without a heading DO name a category',
        !Storage.hasNoCategories(plainTasks) && !Storage.hasNoCategories(withHeading),
        'the implicit General bucket keeps the "readable in any editor" case normal');
    record('renderSections: an empty document still renders General',
        Storage.renderSections(empty).map(section => section.name).join(',') === 'General',
        'the empty state must never reach renderSections');
}

// ---- extensibility skeleton (Faz 2 step 7: no UI yet) --------------------

function testExtensibilitySkeleton() {
    // addCategory appends an explicit (always-headed) empty category.
    record('skeleton: addCategory appends an explicit category',
        Storage.addCategory('# T\n## A\n- [ ] a\n', 'Test')
            === '# T\n## A\n- [ ] a\n## Test\n', '');

    record('skeleton: addCategory on empty content gains # TODO',
        Storage.addCategory('', 'Test') === '# TODO\n## Test\n', '');

    // No-ops: duplicates and empty names leave the content untouched.
    record('skeleton: addCategory duplicate name is a no-op',
        Storage.addCategory('# T\n## Test\n- [ ] a\n', 'Test')
            === '# T\n## Test\n- [ ] a\n', '');
    record('skeleton: addCategory empty name is a no-op',
        Storage.addCategory('# T\n', '  ') === '# T\n', '');

    // An implicit 'General' counts as existing — no second 'General' section.
    record('skeleton: implicit General counts as existing for addCategory',
        Storage.addCategory('# T\n- [ ] a\n## A\n- [ ] b\n', 'General')
            === '# T\n- [ ] a\n## A\n- [ ] b\n', '');

    // addTaskTag appends the pair and keeps raw/text in sync.
    const tagged = Storage.addTaskTag('# T\n## C\n- [ ] buy milk\n', 2, 'due', 'mon');
    record('skeleton: addTaskTag appends @due(mon) and keeps raw in sync',
        tagged === '# T\n## C\n- [ ] buy milk @due(mon)\n', JSON.stringify(tagged));
    const reparsed = Storage.parseDocument(tagged);
    const t = Storage.categoryTasks(reparsed.categories[0])[0];
    record('skeleton: added tag parses back as a structured pair',
        JSON.stringify(t.tags) === JSON.stringify([['due', 'mon']])
        && t.text === 'buy milk', JSON.stringify(t));

    // Targets the task at the given line index across categories.
    record('skeleton: addTaskTag targets the task at the given line index',
        Storage.addTaskTag('# T\n## A\n- [ ] a\n## B\n- [ ] b\n', 4, 'p', '1')
            === '# T\n## A\n- [ ] a\n## B\n- [ ] b @p(1)\n', '');

    // Invalid input is rejected (the tag could not be parsed back).
    record('skeleton: addTaskTag rejects non-\\w keys',
        Storage.addTaskTag('# T\n## C\n- [ ] a\n', 2, 'önem', '2')
            === '# T\n## C\n- [ ] a\n', '');
    record('skeleton: addTaskTag rejects ")" or newline in values',
        Storage.addTaskTag('# T\n## C\n- [ ] a\n', 2, 'due', 'mo)n')
            === '# T\n## C\n- [ ] a\n', '');
    record('skeleton: addTaskTag rejects empty values',
        Storage.addTaskTag('# T\n## C\n- [ ] a\n', 2, 'due', '')
            === '# T\n## C\n- [ ] a\n', '');
    record('skeleton: addTaskTag with unknown index is a no-op',
        Storage.addTaskTag('# T\n## C\n- [ ] a\n', 99, 'due', 'mon')
            === '# T\n## C\n- [ ] a\n', '');
}

// ---- due date tags ------------------------------------------------------

function testTaskDue() {
    const dueCases = [
        ['buy milk', 'absent'],
        ['buy milk @DUE(2026-12-07)', 'absent'],
        ['buy milk @due(2026-12-07', 'absent'],
        ['buy milk @note(@due(2026-12-07))', 'absent'],
        ['buy milk @due(mon)', 'invalid'],
        ['buy milk @due()', 'invalid'],
        ['buy milk @due(2026-2-07)', 'invalid'],
        ['buy milk @due(2026-12-07 )', 'invalid'],
        ['buy milk @due(0000-01-01)', 'invalid'],
        ['buy milk @due(0001-01-01)', 'valid', '0001-01-01'],
        ['buy milk @due(9999-12-31)', 'valid', '9999-12-31'],
        ['buy milk @due(1900-02-29)', 'invalid'],
        ['buy milk @due(2000-02-29)', 'valid', '2000-02-29'],
        ['buy milk @due(2026-04-31)', 'invalid'],
        ['buy milk @due(2026-00-01)', 'invalid'],
        ['buy milk @due(2026-12-00)', 'invalid'],
        ['buy milk @due(2026-12-07) @due()', 'duplicate'],
        ['buy milk @due(2026-12-07) @due(2026-12-07)', 'duplicate'],
    ];
    for (const [raw, status, date] of dueCases) {
        const result = Storage.getTaskDue(raw);
        record(`getTaskDue: ${status} for "${raw}"`,
            result.status === status && result.date === date, JSON.stringify(result));
    }

    const legacy = '# T\n## C\n- [ ] buy milk @due() @note(x) @due(mon)\n';
    const task = Storage.categoryTasks(Storage.parseDocument(legacy).categories[0])[0];
    record('getTaskDue: legacy generic parser and task label still handle empty values as before',
        task.text === 'buy milk @due()'
        && JSON.stringify(task.tags) === JSON.stringify([['note', 'x'], ['due', 'mon']]),
        JSON.stringify(task));

    const date = '2026-12-07';
    const mutationCases = [
        ['append before trailing whitespace', 'buy milk @p(1)  ', date, {}, 'buy milk @p(1) @due(2026-12-07)  '],
        ['replace a legacy value in place', 'buy @due(mon) milk @p(1)', date, {}, 'buy @due(2026-12-07) milk @p(1)'],
        ['replace an empty value', '@due() buy milk', date, {}, '@due(2026-12-07) buy milk'],
        ['set the current date', 'buy milk @due(2026-12-07)', date, {}, 'buy milk @due(2026-12-07)'],
        ['clear a trailing token', 'buy milk @due(2026-12-07)', null, {}, 'buy milk'],
        ['clear a leading token', '@due(2026-12-07) buy milk', null, {}, 'buy milk'],
        ['clear a token between words', 'buy @due(2026-12-07)milk', null, {}, 'buy milk'],
        ['preserve deliberate spacing and unknown tags', 'buy  @due(mon) @p(1)', null, {}, 'buy   @p(1)'],
        ['ignore missing due on clear', 'buy milk', null, {}, 'buy milk'],
        ['reject invalid input', 'buy milk', '2026-02-29', {}, 'buy milk'],
        ['reject date with trailing newline', 'buy milk', '2026-12-07\n', {}, 'buy milk'],
        ['decline implicit duplicate replacement', 'buy @due(mon) milk @due()', date, {}, 'buy @due(mon) milk @due()'],
        ['decline implicit duplicate clear', 'buy @due(mon) milk @due()', null, {}, 'buy @due(mon) milk @due()'],
        ['replace duplicates explicitly', 'buy @due(mon) milk @due() @p(1)', date, {resolveDuplicates: true}, 'buy @due(2026-12-07) milk @p(1)'],
        ['clear duplicates explicitly', 'buy @due(mon) milk @due() @p(1)', null, {resolveDuplicates: true}, 'buy milk @p(1)'],
        ['keep a task with no other title', '@due(2026-12-07)', null, {}, '@due(2026-12-07)'],
        ['keep a tag-only task', '@p(1) @due(2026-12-07)', null, {}, '@p(1) @due(2026-12-07)'],
        ['reject new token made by a splice', '@du@due(2026-12-07)e(2026-12-10) buy milk', null, {}, '@du@due(2026-12-07)e(2026-12-10) buy milk'],
        ['do not complete a previously open tag', 'buy @note(', date, {}, 'buy @note('],
    ];
    const prefix = '# T\r\n## Other\r\n - [X] untouched\r\n## C\n\t-  [X]\t';
    for (const [name, raw, value, options, expected] of mutationCases) {
        for (const ending of ['\r\nextra\r\n', '\nextra\n', '']) {
            const output = Storage.updateTaskDue(prefix + raw + ending, 4, raw, value, options);
            record(`updateTaskDue: ${name} with ending ${JSON.stringify(ending)}`,
                output === prefix + expected + ending, JSON.stringify(output));
        }
    }

    const raw = 'buy milk';
    const content = prefix + raw;
    record('updateTaskDue: rejects unknown, non-task and stale line targets',
        Storage.updateTaskDue(content, 99, raw, date) === content
        && Storage.updateTaskDue(content, 3, '## C', date) === content
        && Storage.updateTaskDue(content, 4, 'stale task', date) === content
        && Storage.updateTaskDue(content, '4', raw, date) === content
        && Storage.updateTaskDue(content, 4, undefined, date) === content,
        '');
}

// ---- atomic write path (Faz 2 step 3) ------------------------------------

function testAtomicWritePath() {
    // Normal writes keep working: fixed content survives a real disk write
    // and comes back complete (no partial/truncated state).
    const CONTENT = '# My TODOs\n\n## General\n- [ ] alpha @due(mon)\n\n## Notes\n- keep me\n\n- [x] beta\n';
    Storage.writeTodo(TODO, CONTENT);
    record('atomicWrite: write → read back is byte-identical (complete file)',
        readTodoSync(TODO).raw === CONTENT, JSON.stringify(readTodoSync(TODO).raw));

    // The Document pipeline connects to the real write path: mutate the model
    // → serialize → writeTodo → read back must equal the serialized string.
    // (Hand-built task object on purpose: mutation helpers arrive later.)
    const doc = Storage.parseDocument(CONTENT);
    doc.categories[0].items.push({type: 'task', raw: 'gamma', done: false, tags: [], text: 'gamma'});
    const rewritten = Storage.serializeDocument(doc);
    Storage.writeTodo(TODO, rewritten);
    record('atomicWrite: Document mutation → serialize → write → read is consistent',
        readTodoSync(TODO).raw === rewritten, '');

    restoreOriginal();
    record('atomicWrite: file restored to the original content after write tests',
        readTodoSync(TODO).raw === ORIGINAL_RAW, '');
}

// ---- explicit path support (Faz 3 step 2) --------------------------------

function testPathParams() {
    // Temp-dir round-trip: read/write honor the explicit path.
    // GLib.dir_make_tmp takes ONE argument in GJS (2-arg call warns).
    const tmpDir = GLib.dir_make_tmp('todo-test-XXXXXX');
    const tmpPath = `${tmpDir}/todo.md`;

    const CONTENT = '# T\n\n## General\n- [ ] path test\n';
    Storage.writeTodo(tmpPath, CONTENT);
    record('pathParams: write → read round-trip honors the explicit path',
        readTodoSync(tmpPath).raw === CONTENT, '');

    record('pathParams: todoPath() still returns the default ~/todo.md',
        Storage.todoPath() === GLib.get_home_dir() + '/todo.md', '');

    // Missing file → empty model, no throw (same contract as the default path).
    const missing = readTodoSync(`${tmpDir}/missing.md`);
    record('pathParams: missing file yields an empty model without throwing',
        missing.raw === '' && missing.tasks.length === 0, '');

    // Missing parent directory: write fails gracefully (caught, no crash).
    const orphan = `${tmpDir}/no/such/dir/todo.md`;
    Storage.writeTodo(orphan, '# x\n');
    const orphanRead = readTodoSync(orphan);
    record('pathParams: write to a missing parent dir fails gracefully',
        orphanRead.raw === '', '');

    // Loud failure guard: writeTodo without content must throw, not silently
    // encode `undefined` into an empty file (data-loss guard).
    let threw = false;
    try {
        Storage.writeTodo(tmpPath);
    } catch (e) {
        threw = true;
    }
    record('pathParams: writeTodo without content throws loudly (no data loss)',
        threw, '');

    // GJS quirk found by CI: an empty Uint8Array marshals to NULL and
    // replace_contents aborts, silently skipping the write — so empty
    // content must be rejected loudly instead.
    let emptyThrew = false;
    try {
        Storage.writeTodo(tmpPath, '');
    } catch (e) {
        emptyThrew = true;
    }
    record('pathParams: empty content write is rejected loudly (GJS NULL-Array quirk)',
        emptyThrew, '');

    // Cleanup.
    Gio.File.new_for_path(tmpPath).delete(null);
    Gio.File.new_for_path(tmpDir).delete(null);
}

// ---- resolveTodoPath (Faz 3 step 3) ---------------------------------------

function testResolveTodoPath() {
    record('resolveTodoPath: empty and whitespace values fall back to the default',
        Storage.resolveTodoPath('') === Storage.todoPath()
        && Storage.resolveTodoPath('   ') === Storage.todoPath(), '');

    record('resolveTodoPath: null input falls back to the default',
        Storage.resolveTodoPath(null) === Storage.todoPath(), '');

    record('resolveTodoPath: bare tilde expands to the home dir',
        Storage.resolveTodoPath('~') === GLib.get_home_dir(), '');

    record('resolveTodoPath: ~/ prefix expands to the home dir',
        Storage.resolveTodoPath('~/my-todo.md') === GLib.get_home_dir() + '/my-todo.md',
        '');

    record('resolveTodoPath: absolute paths pass through verbatim',
        Storage.resolveTodoPath('/home/x/notes/todo.md') === '/home/x/notes/todo.md',
        '');
}

// ---- category colors (Faz 5 step 2) --------------------------------------

function testCategoryColors() {
    const map = {'İş': '#e01b24', 'Notes': '#3584e4', 'Eski': '#ffa348'};

    record('categoryColorCss: an accent keeps the theme text color',
        Storage.categoryColorCss('İş', map) === 'border-color: #e01b24;', '');
    record('checkMarkColor: bright and dark fills use contrasting symbols',
        Storage.checkMarkColor('#f6d32d') === '#000000' &&
        Storage.checkMarkColor('#33d17a') === '#000000' &&
        Storage.checkMarkColor('#111') === '#ffffff' &&
        Storage.checkMarkColor('#234578') === '#ffffff', '');

    record('categoryColorCss: missing map or uncolored category gets empty CSS',
        Storage.categoryColorCss('Notes', {}) === ''
        && Storage.categoryColorCss('Yok', undefined) === ''
        && Storage.categoryColorCss('Yok', null) === '', '');

    record('categoryColorCss: invalid color values are rejected (CSS injection guard)',
        Storage.categoryColorCss('İş', {'İş': 'url(evil); color: red'})
            === ''
        && Storage.categoryColorCss('İş', {'İş': 'red; background: url(x)'})
            === '', '');

    record('categoryColorHex: valid hex passes through (Faz 6.6 checkbox fill)',
        Storage.categoryColorHex('İş', map) === '#e01b24'
        && Storage.categoryColorHex('Yok', map) === null
        && Storage.categoryColorHex('İş', {'İş': 'url(evil)'}) === null
        && Storage.categoryColorHex('İş', null) === null, '');

    // Faz 8: the palette and its spoken names are index-aligned, and every
    // entry is a plain 6-digit hex (they are pasted straight into an inline
    // style, so a malformed entry would be an invisible bug).
    record('CATEGORY_PALETTE: every entry is a plain #rrggbb hex',
        Storage.CATEGORY_PALETTE.length === 8
        && Storage.CATEGORY_PALETTE.every(hex => /^#[0-9a-f]{6}$/.test(hex))
        && new Set(Storage.CATEGORY_PALETTE).size === 8, '');

    record('CATEGORY_PALETTE_NAMES: aligned with the palette, unique, non-empty',
        Storage.CATEGORY_PALETTE_NAMES.length === Storage.CATEGORY_PALETTE.length
        && Storage.CATEGORY_PALETTE_NAMES.every(n => typeof n === 'string' && n.length > 0)
        && new Set(Storage.CATEGORY_PALETTE_NAMES).size
            === Storage.CATEGORY_PALETTE_NAMES.length, '');

    // The two neutrals that read poorly as header text were replaced (user
    // decision 2026-10-10) by the modern Adwaita accents; pinned so a future
    // "cleanup" cannot quietly bring the muddy colours back.
    record('CATEGORY_PALETTE: brown/gray are gone, teal/pink took their slots',
        !Storage.CATEGORY_PALETTE.includes('#986a44')
        && !Storage.CATEGORY_PALETTE.includes('#9a9996')
        && Storage.CATEGORY_PALETTE[6] === '#2190a4'
        && Storage.CATEGORY_PALETTE[7] === '#d56199'
        && Storage.nextCategoryColor(6) === '#2190a4'
        && Storage.nextCategoryColor(7) === '#d56199', '');

    const colorBase = {A: '#111111'};
    record('setCategoryColor: sets a new entry without mutating the input',
        (() => {
            const out = Storage.setCategoryColor(colorBase, 'B', '#2190a4');
            return out.B === '#2190a4' && out.A === '#111111'
                && !('B' in colorBase);
        })(), '');

    record('setCategoryColor: replaces an existing entry',
        Storage.setCategoryColor(colorBase, 'A', '#d56199').A === '#d56199', '');

    record('setCategoryColor: an invalid hex is refused (same map back)',
        Storage.setCategoryColor(colorBase, 'A', 'url(evil)') === colorBase
        && Storage.setCategoryColor(colorBase, 'A', 'red') === colorBase
        && Storage.setCategoryColor(colorBase, 'A', '') === colorBase, '');

    record('setCategoryColor: a __proto__ key is refused (prototype write)',
        Storage.setCategoryColor(colorBase, '__proto__', '#2190a4') === colorBase, '');

    record('setCategoryColor: a missing map is treated as empty',
        JSON.stringify(Storage.setCategoryColor(null, 'A', '#2190a4'))
            === '{"A":"#2190a4"}'
        && JSON.stringify(Storage.setCategoryColor(undefined, 'A', '#2190a4'))
            === '{"A":"#2190a4"}', '');

    const emptyDoc = Storage.parseDocument('');
    const emptySections = Storage.renderSections(emptyDoc);
    const populatedDoc = Storage.parseDocument('# TODO\n## İş\n- [ ] x\n## Notes\n');
    record('renderSections: empty document renders the implicit General section',
        emptySections.length === 1
        && emptySections[0].name === Storage.FALLBACK_CATEGORY
        && emptySections[0].tasks.length === 0,
        JSON.stringify(emptySections.map(s => s.name)));

    record('renderSections: keeps document order and per-category tasks',
        JSON.stringify(Storage.renderSections(populatedDoc).map(s => s.name))
            === JSON.stringify(['İş', 'Notes'])
        && Storage.renderSections(populatedDoc)[0].tasks.length === 1
        && Storage.renderSections(populatedDoc)[1].tasks.length === 0, '');

    record('writeTodo: a failed write reports false so the caller can react',
        Storage.writeTodo(TODO + '/no/such/dir/todo.md', 'x') === false
        && Storage.writeTodo(TODO, '- [ ] probe\n') === true,
        'audit N4: writeTodo used to swallow the failure and return nothing, so '
        + 'the UI closed the inline entry and refreshed from the unchanged file '
        + '- whatever the user had typed vanished with no message');

    record('writeTodo: empty content still throws loudly (never a false return)',
        (() => { try {
            Storage.writeTodo(TODO, '');
            return false;
        } catch (e) {
            return true;
        } })(),
        'the empty-write guard is a programming error, not an I/O failure, so '
        + 'it must not be downgraded to a false return');

    record('rgbToHex: 8-bit RGB values become #rrggbb',
        Storage.rgbToHex(224, 27, 36) === '#e01b24'
        && Storage.rgbToHex(0, 0, 0) === '#000000'
        && Storage.rgbToHex(255, 255, 255) === '#ffffff', '');

    record('nextCategoryColor: palette order cycles after the last entry',
        Storage.nextCategoryColor(0) === Storage.CATEGORY_PALETTE[0]
        && Storage.nextCategoryColor(7) === Storage.CATEGORY_PALETTE[7]
        && Storage.nextCategoryColor(8) === Storage.CATEGORY_PALETTE[0]
        && Storage.nextCategoryColor(9) === Storage.CATEGORY_PALETTE[1]
        && Storage.nextCategoryColor(10) === Storage.CATEGORY_PALETTE[2], '');
}

// ---- runner --------------------------------------------------------------

snapshotOriginal();
testSplitLines();
testReadTodo();
testToggleTask();
testDeleteTask();
testEditTask();
testAddTask();
testAddTaskCategorized();
testMoveTaskTo();
testTaskMarkdownClipboard();
testMoveTaskToCategory();
testMoveTaskSubtree();
testMoveCategoryTo();
testEmptyState();
testExtensibilitySkeleton();
testTaskDue();
testTaskDatesAndStars(record);
testRepeat(record);
testSavedViews(record);
testWriteRead();
restoreOriginal();
testParseDocument();
testSerializeDocument();
testCategoryNameHygiene();
testCategoryDeleteRename();
testAmbiguousCategoryNames();
testPreambleFidelity();
testPreambleBlanks();
testAtomicWritePath();
testPathParams();
testResolveTodoPath();
testCategoryColors();
testCompatPopupArgs();
testReminders(record);
testStaticChecks();

// Final integrity check against the pre-test snapshot.
const finalRead = readTodoSync(TODO);
record('teardown: the temporary test file is back to its pre-test state',
    finalRead.raw === ORIGINAL_RAW, '');
record('teardown: the suite writes to a temp file, never to ~/todo.md',
    TODO !== USER_TODO,
    'writing fixtures to the real file fires the running extension\'s '
    + 'monitor; its refresh then pruned the whole category-colors map');
record('teardown: ~/todo.md is untouched by the test suite',
    readTodoSync(USER_TODO).raw === USER_RAW_AT_START,
    'the file must survive the suite byte-for-byte');

// ---- fileSync: a read in flight must not clobber newer state -------------
// Phase A is deterministic: clear() is a state change, not a disk race, so the
// in-flight result is stale with respect to it every time. Phase B is
// adversarial: whether the read captures the bytes before the write depends on
// scheduling, so it is a regression detector (stale in 2 of 10 rounds without
// the guard, 0 of 40 with it), not a proof.
function testFileSyncRace(done) {
    const dir = GLib.dir_make_tmp('todo-fsync-XXXXXX');
    const p1 = `${dir}/one.md`;
    const p2 = `${dir}/two.md`;
    const put = (p, s) => Gio.File.new_for_path(p)
        .replace_contents(new TextEncoder().encode(s), null, false,
            Gio.FileCreateFlags.NONE, null);

    const X1 = '# T\n- [ ] one\n';
    const C0 = '# T\n- [ ] old\n';
    const C1 = '# T\n- [ ] old\n- [ ] NEW\n';

    put(p1, X1);
    const a = new TodoFile(() => p1);
    let aCallback = false;
    a.load(() => {
        aCallback = true;
    });                                    // read in flight
    a.clear();                             // what a path change does to the cache
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
        record('fileSync: a read in flight cannot resurrect cleared content',
            a.read().raw === '' && !aCallback,
            `clear() then the in-flight read: raw=${JSON.stringify(a.read().raw)}, `
            + `callback=${aCallback}`);

        let stale = 0, round = 0;
        const nextRound = () => {
            if (round === 20) {
                record('fileSync: a read in flight cannot undo a write (20 rounds)',
                    stale === 0, `stale=${stale}/20`);
                // Best-effort cleanup: a throw here must not eat the completion.
                try {
                    Gio.File.new_for_path(p1).delete(null);
                    Gio.File.new_for_path(p2).delete(null);
                    Gio.File.new_for_path(dir).delete(null);
                } catch (e) {
                    // The files may already be gone; the dir lives in the tmp dir.
                }
                done();
                return;
            }
            round++;
            put(p2, C0);
            const b = new TodoFile(() => p2);
            b.load(async snapshot => {
                b.load(() => {});
                const status = await b.commitDraft(C1, snapshot, {whileRefreshing: true});
                b.noteShown();
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
                    if (status !== 'saved' || b.read().raw !== C1) {
                        stale++;
                    }
                    nextRound();
                    return GLib.SOURCE_REMOVE;
                });
            });
        };
        nextRound();
        return GLib.SOURCE_REMOVE;
    });
}

async function testStaleDraftFileIdentity() {
    const dir = GLib.dir_make_tmp('todo-stale-draft-XXXXXX');
    const path = `${dir}/todo.md`;
    const file = Gio.File.new_for_path(path);
    const todo = new TodoFile(() => path);
    const load = () => new Promise(resolve => todo.load(resolve));
    const original = '- [ ] old\n';
    const external = '- [ ] new\n';
    try {
        Storage.writeTodo(path, original);
        const deleted = await load();
        file.delete(null);
        const deletionResult = await todo.commitDraft('- [x] old\n', deleted);
        record('draft: deleting a previously loaded file invalidates the draft',
            deletionResult === 'conflict' && !file.query_exists(null), deletionResult);

        Storage.writeTodo(path, original);
        const edited = await load();
        const originalEtag = file.load_contents(null)[2];
        // A local Gio ETag is unchanged when the modification timestamp is restored.
        const flags = Gio.FileQueryInfoFlags.NONE;
        const times = file.query_info('time::modified,time::modified-usec,time::modified-nsec', flags, null);
        Storage.writeTodo(path, external);
        file.set_attributes_from_info(times, flags, null);
        const editedEtag = file.load_contents(null)[2];
        record('draft fixture: same-size edit preserves the local Gio ETag',
            originalEtag === editedEtag, `${originalEtag} vs ${editedEtag}`);

        // Reminder ID writes suppress onCommitted but must check the same snapshot.
        const editResult = await todo.commitDraft('- [ ] old @notifyid(test)\n', edited, {notify: false});
        record('draft: a same-ETag external edit is preserved during reminder ID writes',
            editResult === 'conflict' && readTodoSync(path).raw === external,
            `${editResult}: ${JSON.stringify(readTodoSync(path).raw)}`);
    } finally {
        todo.destroy();
        if (file.query_exists(null))
            file.delete(null);
        file.get_parent().delete(null);
    }
}

async function testFileSyncDraft() {
    const dir = GLib.dir_make_tmp('todo-draft-XXXXXX');
    const path = `${dir}/todo.md`;
    const original = '# T\n- [ ] original\n';
    const external = '# T\n- [ ] someone else changed the file\n';
    const draft = '# T\n- [ ] original @due(2026-12-07)\n';
    const todo = new TodoFile(() => path);
    const load = () => new Promise(resolve => todo.load(resolve));
    try {
        Storage.writeTodo(path, original);
        await load();
        const snapshot = todo.read();
        const inFlight = load();
        record('draft: a pending read blocks a draft save',
            await todo.commitDraft(draft, snapshot) === 'pending', '');
        await inFlight;

        GLib.usleep(2000);
        Storage.writeTodo(path, external);
        record('draft: an external write before the monitor is protected by ETag',
            await todo.commitDraft(draft, snapshot) === 'conflict'
            && readTodoSync(path).raw === external, '');

        await load();
        record('draft: refreshed external content rejects an older draft',
            await todo.commitDraft(draft, snapshot) === 'conflict', '');
        const current = todo.read();
        GLib.usleep(2000);
        Storage.writeTodo(path, external);
        await load();
        record('draft: rereading identical content refreshes the ETag',
            await todo.commitDraft(draft, current) === 'saved'
            && readTodoSync(path).raw === draft, '');

        const loaded = todo.read();
        todo.load(() => {});
        record('draft: an opted-in save can replace an unchanged file while refreshing',
            await todo.commitDraft(original, loaded, {whileRefreshing: true}) === 'saved' &&
            !todo.pending && readTodoSync(path).raw === original, '');

        const sameContent = todo.read();
        GLib.usleep(2000);
        Storage.writeTodo(path, external);
        const refreshingExternal = load();
        record('draft: an opted-in save still checks the ETag while refreshing',
            await todo.commitDraft(draft, sameContent, {whileRefreshing: true}) === 'conflict' &&
            readTodoSync(path).raw === external, '');
        await refreshingExternal;

        const beforeReset = todo.read();
        todo.clear();
        await load();
        record('draft: a reset invalidates an older draft even for identical content',
            await todo.commitDraft(original, beforeReset) === 'conflict', '');

        Gio.File.new_for_path(path).delete(null);
        await load();
        const missing = todo.read();
        Storage.writeTodo(path, external);
        record('draft: a new file that appeared after an absent read is preserved',
            await todo.commitDraft(draft, missing) === 'conflict'
            && readTodoSync(path).raw === external, '');
        Gio.File.new_for_path(path).delete(null);
        await load();
        record('draft: a still-missing file can receive its first task',
            await todo.commitDraft(draft, todo.read()) === 'saved'
            && readTodoSync(path).raw === draft, '');

        const simultaneous = todo.read();
        const [firstCommit, secondCommit] = await Promise.all([
            todo.commitDraft(original, simultaneous),
            todo.commitDraft(external, simultaneous),
        ]);
        record('draft: only one concurrent edit against the same snapshot can save',
            [firstCommit, secondCommit].filter(status => status === 'saved').length === 1 &&
            [firstCommit, secondCommit].filter(status => status === 'conflict').length === 1 &&
            readTodoSync(path).raw === (firstCommit === 'saved' ? original : external), '');
        const canceled = todo.commitDraft(draft, todo.read());
        todo.clear();
        record('draft: resetting the file cancels validation before writing',
            await canceled === 'conflict' && readTodoSync(path).raw !== draft, '');
        await load();
        await todo.commitDraft(draft, todo.read());

        todo.noteShown();
        let repeatedContent = false;
        todo.load(() => {
            repeatedContent = true;
        });
        todo.noteShown(); // A menu interaction renders while the monitor read is pending.
        await new Promise(resolve => {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
                if (todo.pending) {
                    return GLib.SOURCE_CONTINUE;
                }
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
        record('fileSync: rendering during a read does not re-emit identical content',
            !repeatedContent && todo.read().raw === draft, '');

        let notifiedAfterRetry = false;
        todo.load(() => {}, {forceNotify: true});
        todo.load(() => { notifiedAfterRetry = true; });
        await new Promise(resolve => {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
                if (todo.pending) {
                    return GLib.SOURCE_CONTINUE;
                }
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
        record('fileSync: a superseding read still notifies after a same-content conflict',
            notifiedAfterRetry && todo.read().raw === draft, '');

        const file = Gio.File.new_for_path(path);
        for (const byte of [255, 0]) {
            const bytes = new Uint8Array([45, 32, 91, 32, 93, 32, byte, 10]);
            file.replace_contents(bytes, null, false, Gio.FileCreateFlags.NONE, null);
            const invalid = await load();
            record('fileSync: unsafe input blocks writes and preserves byte ' + byte,
                !invalid.ok && !invalid.missing && await todo.commitDraft(original, invalid) === 'failed' &&
                file.load_contents(null)[1].join() === bytes.join(), '');
            Storage.writeTodo(path, draft);
            await load();
            record('fileSync: repaired content recovers after byte ' + byte,
                todo.read().ok && todo.read().raw === draft, '');
        }
    } finally {
        GLib.unlink(path);
        GLib.rmdir(dir);
    }
}

async function testFileSyncUtf8Bom() {
    const dir = GLib.dir_make_tmp('todo-bom-XXXXXX');
    const file = Gio.File.new_for_path(`${dir}/todo.md`);
    const todo = new TodoFile(() => file.get_path());
    const encoder = new TextEncoder();
    const bom = '\uFEFF';
    const load = () => new Promise(resolve => todo.load(resolve));
    const put = content => file.replace_contents(encoder.encode(content), null,
        false, Gio.FileCreateFlags.NONE, null);
    const matchesBytes = expected => file.load_contents(null)[1].join() === encoder.encode(expected).join();
    try {
        for (const eol of ['\n', '\r\n']) {
            const lineEndings = eol === '\n' ? 'LF' : 'CRLF';
            const content = ['## Work', '- [ ] café', '', '- keep this note', ''].join(eol);
            put(bom + content);
            const snapshot = await load();
            const doc = Storage.parseDocument(snapshot.raw);
            record(`BOM: first heading is recognized (${lineEndings})`,
                snapshot.ok && snapshot.raw === content && doc.categories[0].name === 'Work', '');
            const added = Storage.addCategory(snapshot.raw, 'Inbox');
            const expected = '# TODO' + eol + content + '## Inbox' + eol;
            record(`BOM: adding a category preserves the signature and unrelated bytes (${lineEndings})`,
                await todo.commitDraft(added, snapshot) === 'saved' && matchesBytes(bom + expected), '');
            const checked = expected.replace('- [ ] café', '- [x] café');
            record(`BOM: immediate follow-up save matches the cached bytes (${lineEndings})`,
                await todo.commitDraft(checked, todo.read()) === 'saved' && matchesBytes(bom + checked), '');
        }

        const content = '- [ ] first\n\n- note\n';
        const updated = content.replace('[ ]', '[x]');
        put(bom + content);
        const firstTask = await load();
        const task = Storage.splitLines(firstTask.raw).tasks[0];
        record('BOM: a checkbox on the first line is actionable',
            firstTask.raw === content && task?.index === 0 && task.text === 'first' &&
            await todo.commitDraft(Storage.toggleTask(firstTask.raw, task.index), firstTask) === 'saved' &&
            matchesBytes(bom + updated), '');

        put(content);
        const stale = await load();
        put(bom + content);
        record('BOM: a signature-only external edit conflicts before the monitor runs',
            await todo.commitDraft(updated, stale) === 'conflict' && matchesBytes(bom + content), '');
        const fresh = await load();
        record('BOM: reloading the same Markdown with a different signature invalidates the stale snapshot',
            fresh.raw === stale.raw && fresh.epoch !== stale.epoch &&
            await todo.commitDraft(updated, stale) === 'conflict' && matchesBytes(bom + content), '');
        record('BOM: a fresh edit recovers with the external signature intact',
            await todo.commitDraft(updated, fresh) === 'saved' && matchesBytes(bom + updated), '');

        put(content);
        record('BOM: a BOM-free file stays BOM-free',
            await todo.commitDraft(updated, await load()) === 'saved' && matchesBytes(updated), '');
        put(bom + '# Title\n\n- [ ] under title\n');
        const titleSnapshot = await load();
        record('BOM: a first-line title is recognized',
            Storage.parseDocument(titleSnapshot.raw).title === '# Title', '');

        put(bom);
        const bomOnly = await load();
        record('BOM: a signature-only file can receive its first task',
            bomOnly.ok && bomOnly.raw === '' &&
            await todo.commitDraft(content, bomOnly) === 'saved' && matchesBytes(bom + content), '');

        put(bom + content);
        const beforeRemoval = await load();
        put(content);
        record('BOM: a signature-only removal also conflicts and preserves external bytes',
            await todo.commitDraft(updated, beforeRemoval) === 'conflict' && matchesBytes(content), '');

        for (const [label, bytes] of [
            ['invalid UTF-8 after signature', [0xef, 0xbb, 0xbf, 0xff]],
            ['NUL after signature', [0xef, 0xbb, 0xbf, 0]],
            ['truncated signature', [0xef, 0xbb]],
        ]) {
            file.replace_contents(Uint8Array.from(bytes), null, false, Gio.FileCreateFlags.NONE, null);
            const bad = await load();
            record(`BOM: blocks writes with ${label}`,
                !bad.ok && !bad.missing && await todo.commitDraft(updated, bad) === 'failed' &&
                file.load_contents(null)[1].join() === bytes.join(), '');
        }

        put('- [ ] remove me\n' + bom + content);
        const beforeDeletion = await load();
        const afterDeletion = Storage.deleteTask(beforeDeletion.raw, 0);
        const deletion = await todo.commitDraft(afterDeletion, beforeDeletion);
        const afterFirstSave = todo.read();
        const followUp = await todo.commitDraft(Storage.toggleTask(afterFirstSave.raw, 0), afterFirstSave);
        record('BOM: deleting the first line and immediately editing keeps a single signature',
            deletion === 'saved' && afterFirstSave.raw === content && followUp === 'saved' &&
            matchesBytes(bom + updated), '');

        put(bom + bom + '- note\n- [ ] first\n');
        const withLeadingContent = await load();
        record('BOM: a second leading U+FEFF remains document content',
            withLeadingContent.raw === bom + '- note\n- [ ] first\n' &&
            await todo.commitDraft(withLeadingContent.raw.replace('[ ]', '[x]'), withLeadingContent) === 'saved' &&
            matchesBytes(bom + bom + '- note\n- [x] first\n'), '');
    } finally {
        todo.destroy();
        file.delete(null);
        GLib.rmdir(dir);
    }
}

async function testFileSyncCancel() {
    const dir = GLib.dir_make_tmp('todo-cancel-XXXXXX');
    const path = `${dir}/todo.md`;
    const original = '- [ ] first session\n';
    const updated = '- [ ] second session\n';
    const first = new TodoFile(() => path);
    const second = new TodoFile(() => path);
    let staleCallback = false;
    try {
        Storage.writeTodo(path, original);
        first.watch(() => {});
        first.load(() => {
            staleCallback = true;
        });
        const shutdownRead = first._readCancellable;
        first.destroy();
        record('fileSync: shutdown cancels the Gio read and clears pending',
            shutdownRead.is_cancelled() && !first.pending, '');

        Storage.writeTodo(path, updated);
        second.load(() => {
            staleCallback = true;
        });
        const supersededRead = second._readCancellable;
        await new Promise(resolve => second.load(resolve));
        record('fileSync: a new load cancels an older Gio read',
            supersededRead.is_cancelled() && !second.pending, '');

        await new Promise(resolve => {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
        record('fileSync: canceled reads cannot change either session or invoke callbacks',
            first.read().raw === '' && second.read().raw === updated && !staleCallback, '');
    } finally {
        first.destroy();
        second.destroy();
        GLib.unlink(path);
        GLib.rmdir(dir);
    }
}

// The async phase needs the main loop (gjs does not run it for a plain script);
// the watchdog makes a failure in the phase a FAIL instead of a hang.
const fsyncLoop = new GLib.MainLoop(null, false);
let fsyncDone = false;
const fsyncWatchdog = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 10, () => {
    if (!fsyncDone) {
        record('fileSync: the async phase finished', false, 'timed out after 10s');
    }
    fsyncLoop.quit();
    return GLib.SOURCE_REMOVE;
});
testFileSyncRace(() => {
    testFileSyncDraft().then(testStaleDraftFileIdentity).then(testFileSyncUtf8Bom).then(testFileSyncCancel).catch(error => {
        record('fileSync: async tests complete', false, String(error));
    }).finally(() => {
        fsyncDone = true;
        GLib.Source.remove(fsyncWatchdog);
        fsyncLoop.quit();
    });
});
fsyncLoop.run();

report();

// ---- output --------------------------------------------------------------
function report() {
    let pass = 0, fail = 0;
    for (const r of results) {
        if (r.ok) pass++; else fail++;
        console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
    }
    console.log(`\nSUMMARY: ${pass} passed, ${fail} failed (out of ${results.length})`);
    console.log(`RESULT_OK=${fail === 0}`);
}
