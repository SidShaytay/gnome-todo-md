import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {UUID, actors, assert, click, control, defaultSeat, entryHasFocus, press, read, smoke, until, write} from './saved-views-shell.js';

const lines = [
    '# Tasks',
    '## Work',
    '  -  [ ]  Duplicate @due(2090-12-02 at 11:15) @starred(1) @repeat(every=1d,by=due,anchor=2090-12-02)',
    '- [ ] Earlier without star @due(2090-12-01 at 09:30) @repeat(every=1d,by=due,anchor=2090-12-01)',
    '- [ ] Midnight @due(2090-12-02) @starred(1) @repeat(every=1d,by=due,anchor=2090-12-02)',
    '- [ ] Duplicate @starred(1) @case(toggle)',
    'Authored note stays here.',
    '## Home',
    '- [ ] Duplicate @due(2090-12-02 at 06:15) @starred(1) @repeat(every=1d,by=due,anchor=2090-12-02)',
    '- [ ] No due @start(2090-12-02) @starred(1) @repeat(every=1d,by=start,anchor=2090-12-02)',
    '## Outside',
    '- [ ] Outside daily @due(2090-12-03) @starred(1) @repeat(every=1d,by=due,anchor=2090-12-03)',
    '- [ ] Outside starred @starred(1)',
    '- [ ] Every other day @due(2090-11-29) @starred(1) @repeat(every=2d,by=due,anchor=2090-11-29)',
    '',
];
const expectedViews = [
    ['Daily', [], 'daily', 'any', 'any', true, 'due-asc'],
    ['önemli!!!', ['Work', 'Home'], 'any', 'starred', 'any', false, 'due-desc'],
];
const dailyAfterChanges = [10, 2, 3, 7, 8];
const importantAfterChanges = [2, 4, 8];
let testRun;

function selectedRows(content) {
    return actors(content).filter(actor => actor._todoIndex !== undefined);
}

function checkRows(content, expected, message) {
    const actual = selectedRows(content).map(row => row._todoIndex);
    assert(String(actual) === String(expected), `${message}. Expected [${expected}], got [${actual}]`);
}

function taskRow(content, index) {
    const row = selectedRows(content).find(actor => actor._todoIndex === index);
    assert(row, `No row for Markdown line ${index}`);
    return row;
}

function checkViews(settings) {
    const settingsValue = settings.get_value('saved-views').recursiveUnpack();
    const ids = settingsValue.map(([id]) => id);
    assert(ids.every(Boolean) && new Set(ids).size === expectedViews.length &&
        JSON.stringify(settingsValue.map(view => view.slice(1))) === JSON.stringify(expectedViews),
    'Saved view names, choices, ordering or IDs differ from the two authored views');
    return settingsValue;
}

function createView(ext, menu, name, configure) {
    click(menu.box, 'New filter');
    const dialog = ext._management.actor;
    control(dialog, 'Filter name').set_text(name);
    configure(dialog);
    click(dialog, 'Create');
}

async function exerciseViews(ext, menu, content, rail, expected) {
    const readyForTaskAction = () => until(
        () => !ext._file.pending && !ext._file.saving && ext._file.read().raw === expected.join('\r\n'),
        'The file monitor did not settle before the next task action');
    createView(ext, menu, 'Daily', dialog => {
        click(dialog, /^Repeat filter:/);
        click(dialog, 'Repeat: Every day');
        click(dialog, /^Sort order:/);
        click(dialog, 'Sort: Due date ascending');
        click(dialog, 'Starred first');
    });
    checkRows(content, [4, 8, 2, 11, 3, 9], 'Daily lost daily-only, timed due, star priority or undated-last order');

    createView(ext, menu, 'önemli!!!', dialog => {
        click(dialog, /^Categories:/);
        click(dialog, 'Category: Work');
        click(dialog, 'Category: Home');
        click(dialog, /^Star filter:/);
        click(dialog, 'Star: Starred');
        click(dialog, /^Sort order:/);
        click(dialog, 'Sort: Due date descending');
    });
    checkRows(content, [2, 8, 4, 5, 9], 'The important view did not restrict stars to selected categories');
    checkViews(ext._settings);
    click(rail, 'View: Daily');
    click(rail, 'Category: Work');
    checkRows(content, [2, 3, 4, 5], 'The ordinary Work tab did not retain file order');
    assert(read() === expected.join('\r\n'), 'Creating, sorting or switching views changed Markdown bytes');
    console.log('Saved views test: both examples match their filters and sorting');

    const keyboard = defaultSeat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    click(rail, 'View: Daily');
    await readyForTaskAction();
    click(taskRow(content, 8), 'Task actions');
    click(menu.box, 'Edit Task');
    const edit = control(ext._management.actor, 'Task title');
    assert(entryHasFocus(edit) && edit.get_text() === 'Duplicate',
        'Editing the sorted duplicate opened another task');
    edit.set_text(edit.get_text().replace('Duplicate', 'Home edited'));
    await press(keyboard, Clutter.KEY_Return);
    await until(() => !ext._management.actor, 'The keyboard edit did not finish');
    expected[8] = expected[8].replace('Duplicate', 'Home edited');
    assert(read() === expected.join('\r\n'), 'Editing a sorted duplicate changed wrong Markdown bytes');
    click(rail, 'View: önemli!!!');
    assert(actors(taskRow(content, 8)).some(actor => actor.text === 'Home edited'),
        'The edit did not appear in the other saved view');

    await readyForTaskAction();
    taskRow(content, 5).activate(null);
    expected[5] = expected[5].replace('[ ]', '[x]');
    await until(() => read() === expected.join('\r\n'), 'Completion toggled the wrong duplicate');
    click(rail, 'View: Daily');
    await readyForTaskAction();
    taskRow(content, 2).activate(null);
    expected[2] = expected[2].replace('@due(2090-12-02 at', '@due(2090-12-03 at');
    await until(() => read() === expected.join('\r\n'), 'Recurring completion failed to advance exactly one original line');
    checkRows(content, [4, 8, 11, 2, 3, 9], 'The recurrence did not re-sort within Daily');
    click(rail, 'View: önemli!!!');
    assert(actors(taskRow(content, 2)).some(actor => actor.text?.includes('2090-12-03 at 11:15')),
        'The new occurrence did not appear in the other saved view');

    await readyForTaskAction();
    click(taskRow(content, 8), 'Remove star');
    expected[8] = expected[8].replace(' @starred(1)', '');
    await until(() => read() === expected.join('\r\n'), 'Unstarring changed the wrong source line');
    checkRows(content, [2, 4, 5, 9], 'A task that lost its star stayed in the important view');
    assert(taskRow(content, 4).has_key_focus(), 'Removing a star lost the next visible task');
    click(rail, 'View: Daily');
    checkRows(content, [4, 11, 2, 3, 8, 9], 'The unstarred task did not re-sort in Daily');

    await readyForTaskAction();
    click(taskRow(content, 4), 'Task actions');
    click(menu.box, 'Delete Task');
    click(menu.box, 'Confirm delete task');
    expected.splice(4, 1);
    await until(() => read() === expected.join('\r\n'), 'Deletion changed other Markdown bytes or line endings');
    checkRows(content, dailyAfterChanges, 'Daily did not refresh after deletion');
    assert(taskRow(content, dailyAfterChanges[0]).has_key_focus(), 'Deleting the first task lost focus');
    click(rail, 'View: önemli!!!');
    checkRows(content, importantAfterChanges, 'The deleted task stayed in the other view');

    await readyForTaskAction();
    const staleStar = control(taskRow(content, 2), 'Remove star');
    expected[0] = '# Tasks updated externally';
    write(expected.join('\r\n'));
    staleStar.emit('clicked', 1);
    await until(() => ext._menu._notice.visible && ext._menu._notice.text.includes('file changed'),
        'An external edit caused a silent failure');
    assert(read() === expected.join('\r\n'), 'A stale displayed task overwrote an external Markdown write');
    await until(() => ext._file.read().raw === expected.join('\r\n') && !ext._file.pending,
        'The monitor did not pick up the external Markdown change');
    click(rail, 'Category: Work');
    checkRows(content, [2, 3, 4], 'Original category sort changed after the saved-view actions');
    click(taskRow(content, 2), 'Task actions');
    assert(!control(content, 'Reorder task') && actors(taskRow(content, 2))
        .some(actor => actor.has_style_class_name?.('todo-task-title-target')),
    'The ordinary category row did not move reordering to its title');
    assert(read() === expected.join('\r\n'), 'Reading views after the actions changed Markdown bytes');
    console.log('Saved views test: duplicate-title line updates, shared refresh and stale-write guard passed');
}

async function runSession() {
    const phase = GLib.getenv('TODO_MD_VIEWS_PHASE');
    const checkpoint = GLib.getenv('TODO_MD_VIEWS_CHECKPOINT');
    const bus = GLib.getenv('DBUS_SESSION_BUS_ADDRESS');
    assert((phase === 'first' || phase === 'restart') && checkpoint && bus, 'Missing isolated test parameters');
    const expected = [...lines];
    if (phase === 'first') {
        write(expected.join('\r\n'));
    }
    await until(() => Main.extensionManager.lookup(UUID)?.stateObj?._indicator, 'The candidate did not load');
    const ext = Main.extensionManager.lookup(UUID).stateObj;
    await until(() => !ext._file.pending && !ext._file.saving && ext._file.read().raw === read(),
        'The candidate did not read the private fixture');
    await smoke();
    const menu = ext._indicator.menu;
    menu.open(false);
    await until(() => menu.isOpen && !ext._file.pending, 'The popup never opened');
    const content = ext._contentSection.actor;
    const rail = ext._sidebar.list;
    if (phase === 'first') {
        assert(ext._settings.get_value('saved-views').recursiveUnpack().length === 0,
            'The isolated profile did not start empty');
        await exerciseViews(ext, menu, content, rail, expected);
        write(JSON.stringify({bus, views: checkViews(ext._settings), markdown: expected.join('\r\n')}), checkpoint);
    } else {
        const previous = JSON.parse(read(checkpoint));
        assert(bus !== previous.bus && previous.bus, 'The restart reused the first session D-Bus address');
        assert(JSON.stringify(checkViews(ext._settings)) === JSON.stringify(previous.views),
            'The second session did not restore the same saved view IDs and options');
        assert(read() === previous.markdown, 'The second session changed Markdown bytes');
        click(rail, 'View: Daily');
        checkRows(content, dailyAfterChanges, 'Daily did not restore its results and sort order');
        click(rail, 'View: önemli!!!');
        checkRows(content, importantAfterChanges, 'The important view did not restore its results and sort order');
        assert(read() === previous.markdown, 'Opening restored views changed Markdown bytes');
        console.log('Saved views test: a new Shell and private D-Bus session restored both views');
    }
    console.log(`SAVED_VIEWS_SESSION_OK ${phase}`);
}

export function init() {
    testRun = runSession().then(() => global.context.terminate()).catch(error => {
        logError(error, 'Todo MD saved views regression test failed');
        global.context.terminate();
    });
}

export async function run() {
    await testRun;
}
