import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {sleep} from 'resource:///org/gnome/shell/ui/scripting.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {UUID, actors, assert, automation, click, control, defaultSeat, entryHasFocus, press, read, smoke, until, write} from './saved-views-shell.js';

function progress(menuView, count, level) {
    assert(menuView.progressCount.text.replace(/\s/g, '') === count &&
        menuView.progressFill.has_style_class_name(`todo-progress-${level}`),
    `Expected ${count} ${level}; got ${menuView.progressCount.text} ${menuView.progressFill.style_class}`);
}

function taskRow(content, title) {
    const row = actors(content).find(actor => actor._todoIndex !== undefined &&
        actors(actor).some(child => child instanceof St.Label && child.text === title));
    assert(row, `Missing task row ${title}`);
    return row;
}

function sectionText(text, category) {
    return text.split(`## ${category}\n`)[1]?.split('\n## ')[0] ?? '';
}

function inScrollView(actor, scrollView) {
    const [, actorY] = actor.get_transformed_position();
    const [, viewY] = scrollView.get_transformed_position();
    return actorY >= viewY && actorY + actor.get_height() <= viewY + scrollView.get_height();
}

async function settleFile(ext) {
    await until(() => !ext._file.pending && !ext._file.saving && ext._file.read().raw === read(),
        'The isolated file did not settle');
}

async function submitTask(ext, root, keyboard, title, category) {
    const entry = control(root, 'Task title');
    assert(entryHasFocus(entry), 'The task title did not receive focus');
    entry.set_text(title);
    await press(keyboard, Clutter.KEY_Return);
    await settleFile(ext);
    const document = read();
    const errors = actors(root).filter(actor => actor instanceof St.Label && actor.mapped &&
        actor.has_style_class_name('todo-editor-message')).map(actor => actor.text);
    assert(sectionText(document, category).includes(`- [ ] ${title}\n`) && document.split(title).length === 2,
        `Quick add did not write one task to ${category}; editor: ${control(root, 'Task title')?.get_text() ?? 'closed'}; ` +
        `messages: ${errors.join(' | ') || '(none)'}`);
}

async function testNavigation() {
    await until(() => Main.extensionManager.lookup(UUID)?.stateObj?._indicator,
        'The installed candidate did not enable');
    const ext = Main.extensionManager.lookup(UUID).stateObj;
    await settleFile(ext);
    await smoke();
    Main.overview.hide();
    await until(() => !Main.overview.visible, 'Overview stayed open');
    const menu = ext._indicator.menu;
    menu.open(false);
    await until(() => menu.isOpen && !!ext._sidebar?.scroller?.mapped, 'Wide navigation did not open');
    const sidebar = ext._sidebar;
    const root = menu.box;
    const content = ext._contentSection.actor;
    const keyboard = defaultSeat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const select = name => click(sidebar.scroller, name);
    const category = name => control(sidebar.scroller, `Category: ${name}`);
    const filter = name => control(sidebar.scroller, `View: ${name}`);

    assert(control(sidebar.scroller, 'All tasks').checked && sidebar.newCategoryButton.mapped &&
        sidebar.newFilterButton.mapped && control(root, 'Extension preferences').mapped &&
        control(root, 'Add task').mapped, 'Wide panel omitted a primary control');
    assert(sidebar.newCategoryButton.get_child() instanceof St.Icon &&
        sidebar.newFilterButton.get_child() instanceof St.Icon, 'Group plus controls are not icon-only');
    progress(ext._menu, '2/15', 'red');

    const originalRows = ext._contentSection.box.get_children();
    const sameRows = () => {
        const rows = ext._contentSection.box.get_children();
        return rows.length === originalRows.length && rows.every((row, i) => row === originalRows[i]);
    };
    menu.close(false);
    menu.open(false);
    await settleFile(ext);
    await until(() => !ext._openIdleId, 'Reopening did not settle');
    assert(sameRows(), 'Reopening an unchanged file replaced the list');
    click(root, 'Add task');
    assert(sameRows(), 'Opening the editor replaced the underlying list');
    await press(keyboard, Clutter.KEY_Escape);
    assert(!ext._management.actor && sameRows(), 'Cancelling a draft rebuilt the list');

    category('Work').grab_key_focus();
    await press(keyboard, Clutter.KEY_Return);
    assert(category('Work').checked && sidebar.actionButton.mapped &&
        sidebar.actionButton.get_parent() === category('Work').get_parent(),
    'Category keyboard selection did not reveal its adjacent actions');
    const tagged = taskRow(content, 'Prepare next release and read through all of the regressions in the very long test checklist');
    for (const [label, kind] of [[/^Edit due date:/, 'due'], [/^Edit reminders:/, 'notify'], [/^Edit repeat:/, 'repeat']]) {
        const tag = control(tagged, label);
        assert(tag?.mapped && tag.has_style_class_name(`todo-tag-${kind}`),
            `Missing the editable ${kind} tag styling`);
    }

    select('Category: Progress');
    progress(ext._menu, '0/3', 'red');
    for (const [title, count, color] of [
        ['First progress task', '1/3', 'orange'],
        ['Second progress task', '2/3', 'yellow'],
        ['Third progress task', '3/3', 'green'],
    ]) {
        const row = taskRow(content, title);
        assert(actors(row).some(actor => actor instanceof St.Widget && actor.has_style_class_name('todo-check')),
            `Missing checkbox for ${title}`);
        row.grab_key_focus();
        if (title === 'First progress task') {
            ext._loadTodo();
            row.activate(null);
        } else {
            await press(keyboard, Clutter.KEY_Return);
        }
        await settleFile(ext);
        assert(menu.isOpen && taskRow(content, title).has_key_focus(),
            'Completion lost the focused task');
        progress(ext._menu, count, color);
        assert(sectionText(read(), 'Progress').includes(`- [x] ${title}\n`),
            `Completion wrote the wrong task for ${title}`);
    }
    click(taskRow(content, 'Third progress task'), 'Add star');
    await until(() => sectionText(read(), 'Progress').includes('Third progress task @starred(1)'),
        'The inline star did not finish saving');
    await settleFile(ext);
    assert(sectionText(read(), 'Progress').includes('Third progress task @starred(1)') &&
        control(taskRow(content, 'Third progress task'), 'Remove star')?.mapped,
    'The inline star did not update the expected task');
    select('Category: Empty category');
    progress(ext._menu, '0/0', 'neutral');
    console.log('Phase 17 navigation: primary controls, metadata, completion and thresholds passed');

    sidebar.filterToggle.grab_key_focus();
    await press(keyboard, Clutter.KEY_Return);
    assert(!filter('Daily')?.mapped && category('Work').mapped,
        'Collapsing Filters affected categories or left a filter visible');
    await press(keyboard, Clutter.KEY_Return);
    await until(() => filter('Daily')?.mapped, 'Filters did not expand by keyboard');
    select('View: Daily');
    assert(filter('Daily').checked && sidebar.actionButton.mapped &&
        sidebar.actionButton.get_parent() === filter('Daily').get_parent(),
    'Selecting a filter did not show its adjacent actions');
    click(root, 'Add task');
    click(root, 'Add to category: Choose a category');
    click(root, 'Home');
    control(root, 'Task title').grab_key_focus();
    await submitTask(ext, root, keyboard, 'Added from Daily', 'Home');
    assert(filter('Daily').checked, 'Quick add displaced the selected filter');

    select('All tasks');
    // A file-monitor read can begin after the Add button's last render.
    ext._loadTodo();
    assert(ext._file.pending && control(root, 'Add task').reactive,
        'Could not exercise quick add during the same-file refresh');
    click(root, 'Add task');
    click(root, 'Add to category: Choose a category');
    await settleFile(ext);
    assert(control(root, 'Outside')?.mapped,
        'Re-reading the last saved task discarded the category options');
    click(root, 'Outside');
    control(root, 'Task title').grab_key_focus();
    await submitTask(ext, root, keyboard, 'Added from All', 'Outside');
    select('Category: Work');
    click(root, 'Add task');
    await submitTask(ext, root, keyboard, 'Added from Work', 'Work');
    console.log('Phase 17 navigation: filter disclosure and quick-add destinations passed');

    category('Last category').grab_key_focus();
    await until(() => sidebar.scroller.vadjustment.value > 0 &&
        inScrollView(category('Last category'), sidebar.scroller),
        'Keyboard focus did not scroll the last category into the sidebar');
    for (const entry of [category('Last category'), filter('Important')]) {
        entry.grab_key_focus();
        await until(() => inScrollView(entry, sidebar.scroller),
            'The focused navigation entry did not scroll into view');
        const scroll = sidebar.scroller.vadjustment.value;
        await press(keyboard, Clutter.KEY_Return);
        assert(sidebar.activeButton === entry && entry.has_key_focus() &&
            sidebar.actionButton.get_parent() === entry.get_parent() &&
            Math.abs(sidebar.scroller.vadjustment.value - scroll) < 1,
        'Switching lists replaced the focused row or moved the sidebar');
    }
    category('Work').grab_key_focus();
    await until(() => inScrollView(category('Work'), sidebar.scroller),
        'Focusing Work did not bring it back into view');
    select('Category: Work');
    const homeRow = category('Home').get_parent();
    const [rowX, rowY] = homeRow.get_transformed_position();
    const dropX = rowX + homeRow.get_width() / 2;
    const dropY = rowY + homeRow.get_height() / 4;
    assert(ext._dnd.categorySlotAt(dropX, dropY) === 1 &&
        ext._dnd.categorySlotAt(dropX, rowY + homeRow.get_height() * 3 / 4) === 2,
    'The vertical drop slots did not split around the Home row center');
    ext._dnd.onCategoryDragBegin('Outside', 2);
    try {
        ext._dnd.onCategoryDragMotion({x: dropX, y: dropY});
        assert(ext._dnd.onCategoryDrop(), 'The vertical category drop was not accepted');
    } finally {
        ext._dnd.onDragEnd();
    }
    await until(() => read().indexOf('## Outside\n') < read().indexOf('## Home\n'),
        'The accepted drop did not finish saving');
    await settleFile(ext);
    assert(read().indexOf('## Work\n') < read().indexOf('## Outside\n') &&
        read().indexOf('## Outside\n') < read().indexOf('## Home\n'),
    'Dropping Outside before Home did not change the Markdown heading order');

    await until(() => ext._dnd.categorySlotAt(dropX, dropY) === 1,
        'Reordered category positions did not settle');
    const competing = read() + '\nExternal note during drag\n';
    ext._dnd.onCategoryDragBegin('Home', 2);
    try {
        ext._dnd.onCategoryDragMotion({x: dropX, y: dropY});
        assert(ext._dragging.toIndex === 1, 'The competing drop was not a valid move');
        write(competing);
        assert(ext._dnd.onCategoryDrop(), 'The drop should be accepted for validation');
        await until(() => ext._menu._notice.text.includes('file changed'),
            'The queued drop did not report the external edit');
        assert(read() === competing, 'A category drop overwrote an external edit');
    } finally {
        ext._dnd.onDragEnd();
    }
    await settleFile(ext);

    menu.close(false);
    const pointer = defaultSeat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    await sleep(300);
    menu.open(false);
    await settleFile(ext);
    const move = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await sleep(100);
    };
    await until(() => category('Home').mapped && category('Home').has_allocation() &&
        inScrollView(category('Home'), sidebar.scroller),
        'Home is not visible after the conflict');
    const source = category('Home');
    const [left, top] = source.get_transformed_position();
    const x = left + source.get_width() / 2;
    const y = top + source.get_height() / 2;
    await move(x, y);
    await move(x, y);
    const [px, py] = global.get_pointer();
    const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
    assert(hit && source.contains(hit), ['Pointer missed category', x, y, px, py, hit, menu.isOpen].join(' '));
    pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.PRESSED);
    try {
        await sleep(100);
        await move(x, y - 20);
        await move(dropX, dropY);
        await move(dropX, dropY);
        assert(ext._dragging?.toIndex === 1, ['Pointer did not reach the category slot',
            x, y, dropX, dropY, ext._dragging?.kind, ext._dragging?.toIndex, ext._dragX, ext._dragY,
            ext._dnd.categorySlotAt(dropX, dropY)].join(' '));
    } finally {
        pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.RELEASED);
    }
    await until(() => !ext._dragging && read().indexOf('## Home\n') < read().indexOf('## Outside\n'),
        'Pointer drag did not restore category order');
    await settleFile(ext);
    assert(read().includes('External note during drag'), 'Reordering lost the external note');

    const defaultWidth = root.get_width();
    ext._settings.set_int('menu-width', 650);
    await until(() => root.get_width() > defaultWidth && sidebar.scroller.mapped,
        'Increasing the width did not resize the panel with the sidebar visible');
    ext._settings.set_int('menu-width', 350);
    await until(() => root.get_width() === defaultWidth && sidebar.scroller.mapped &&
        ext._menu._taskArea.mapped && sidebar.actionButton.mapped,
    'The legacy width did not render both panes at the default width');
    assert(!control(root, 'Navigation') &&
        sidebar.actionButton.get_parent() === category('Work').get_parent(),
    'The category actions are not in the permanent sidebar');
    select('Category: Home');
    await until(() => sidebar.scroller.mapped && category('Home').has_key_focus(),
        'Selecting a list did not focus it in the permanent sidebar');
    assert(control(root, 'Add task').mapped && control(root, 'Extension preferences').mapped,
        'The primary commands did not remain visible');
    const future = taskRow(content, 'Sort paperwork');
    const beforeStart = read();
    future.grab_key_focus();
    await press(keyboard, Clutter.KEY_space);
    assert(read() === beforeStart && future.has_key_focus() && ext._menu._notice.mapped &&
        ext._menu._notice.text.includes('2090-12-04'), 'Future task was changed or gave no feedback');
    const nested = '# Tasks\n## Hierarchy\n- [ ] Parent one\n  - [ ] Child one @starred(1)\n' +
        '    Nested note\n- [ ] Parent two\n  - [ ] Child two\n';
    const swapped = '# Tasks\n## Hierarchy\n- [ ] Parent two\n  - [ ] Child two\n' +
        '- [ ] Parent one\n  - [ ] Child one @starred(1)\n    Nested note\n';
    write(nested);
    await settleFile(ext);
    select('Category: Hierarchy');
    const parentOne = taskRow(content, 'Parent one');
    const parentTwo = taskRow(content, 'Parent two');
    const childOne = taskRow(content, 'Child one');
    ext._dnd.onDragBegin(parentOne._todoIndex, 'Hierarchy', ext._file.read());
    try {
        assert(!ext._dnd.onDrop(childOne._todoIndex, 'Hierarchy'),
            'A parent could be dropped onto its own child');
        assert(ext._dnd.onDrop(parentTwo._todoIndex, 'Hierarchy'),
            'The panel rejected a drop onto another parent');
    } finally {
        ext._dnd.onDragEnd();
    }
    await until(() => read() === swapped, 'Dropping the parent did not move its entire subtree');
    await settleFile(ext);
    taskRow(content, 'Parent one').grab_key_focus();
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Alt_L, Clutter.KeyState.PRESSED);
    try {
        await press(keyboard, Clutter.KEY_Up);
    } finally {
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Alt_L, Clutter.KeyState.RELEASED);
    }
    await until(() => read() === nested && taskRow(content, 'Parent one').has_key_focus(),
        'Alt+Up did not restore the subtree and return focus to the parent');
    const destinationFixture = nested + '## Destination\n- [ ] Existing destination task\n';
    write(destinationFixture);
    await settleFile(ext);
    const movedChild = taskRow(content, 'Child one');
    click(movedChild, 'Task actions');
    click(root, 'Move to category');
    assert(control(root, 'Move to “Destination”').mapped, 'A unique destination was not offered');
    click(root, 'Back to task actions');
    assert(control(root, 'Move to category').has_key_focus(), 'The move menu lost its focus on Back');
    click(root, 'Move to category');
    click(root, 'Move to “Destination”');
    const movedFile = destinationFixture.replace('  - [ ] Child one @starred(1)\n    Nested note\n', '') +
        '- [ ] Child one @starred(1)\n  Nested note\n';
    await until(() => read() === movedFile, 'The move did not preserve the child, note and priority');
    await settleFile(ext);
    select('Category: Destination');
    assert(taskRow(content, 'Child one').mapped, 'The relocated task is missing from its destination');
    click(taskRow(content, 'Child one'), 'Task actions');
    click(root, 'Copy task as Markdown');
    const clipboard = St.Clipboard.get_default();
    const pasteType = St.ClipboardType.CLIPBOARD;
    const copied = await new Promise(resolve => clipboard.get_text(pasteType, (_clipboard, text) => resolve(text)));
    assert(copied === '- [ ] Child one @starred(1)\n  Nested note' && read() === movedFile,
        'Copy changed the source or lost the task, tag or note');

    select('Category: Hierarchy');
    click(taskRow(content, 'Parent one'), 'Task actions');
    click(root, 'Paste Markdown below');
    const pasted = movedFile.replace('- [ ] Parent one\n',
        '- [ ] Parent one\n- [ ] Child one @starred(1)\n  Nested note\n');
    await until(() => read() === pasted, 'Pasting did not insert the copied subtree at the requested row');
    await settleFile(ext);

    clipboard.set_text(pasteType, '## Not a task');
    click(taskRow(content, 'Parent one'), 'Task actions');
    click(root, 'Paste Markdown below');
    await until(() => ext._menu._notice.text.includes('Paste one Markdown checkbox'),
        'Invalid clipboard text produced no feedback');
    assert(read() === pasted, 'Invalid clipboard text changed the todo file');
    console.log('Phase 17 navigation: keyboard scrolling, ordering and minimum width passed');
}

async function runNavigation() {
    await testNavigation();
    console.log('PHASE17_NAVIGATION_OK');
}

export const {init, run} = automation(runNavigation);
