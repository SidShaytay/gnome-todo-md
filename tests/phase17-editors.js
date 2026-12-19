import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {sleep} from 'resource:///org/gnome/shell/ui/scripting.js';

import {UUID, actors, assert, automation, click, control, defaultSeat, entryHasFocus, press, read, smoke, until, write} from './saved-views-shell.js';

const identity = ' @notifyid(0a000000-0000-4000-8000-000000000001)';
const date = ' @due(2090-12-05 at 17:30)';
const repeat = ' @repeat(every=1d,by=due,anchor=2090-12-05)';
const initial = [
    '# Overlay editor fixture',
    '## Work',
    `  -  [ ]  Twin${date} @notify(before=due,offset=2h)${repeat}${identity} @unrelated(keep)`,
    '- [ ] Editor sample @unrelated(keep)',
    '## Home',
    '- [ ] Twin @due(2090-12-12)',
    '',
].join('\r\n');

function taskRow(ext, index) {
    return actors(ext._contentSection.actor).find(actor => actor._todoIndex === index);
}

function field(dialog, name) {
    return actors(dialog).find(actor => actor instanceof St.Entry && actor.accessible_name === name);
}

function focusedTag(ext, index, name) {
    const row = taskRow(ext, index);
    return row && control(row, name)?.has_key_focus();
}

async function settle(ext, expected = read()) {
    await until(() => !ext._file.pending && !ext._file.saving && ext._file.read().raw === expected,
        'The file monitor did not settle');
    assert(read() === expected, 'The isolated Markdown bytes changed unexpectedly');
}

async function expectOverlay(ext, heading, entryName) {
    const menu = ext._indicator.menu;
    await until(() => ext._management.actor?.mapped && ext._management.actor.has_allocation(),
        `${heading} did not open inside the popup`);
    const dialog = ext._management.actor;
    const area = ext._menu._taskArea;
    const taskScroll = ext._scrollWrapper;
    const [x, y] = dialog.get_transformed_position();
    const [width, height] = dialog.get_transformed_size();
    const [areaX, areaY] = area.get_transformed_position();
    const [areaWidth, areaHeight] = area.get_transformed_size();
    assert(menu.isOpen && menu.box.contains(area) && area.contains(dialog) &&
        x >= areaX - 1 && y >= areaY - 1 &&
        x + width <= areaX + areaWidth + 1 && y + height <= areaY + areaHeight + 1,
    [heading, 'editor', x, y, width, height, 'task area', areaX, areaY, areaWidth, areaHeight].join(' '));
    assert(taskScroll.get_effect('todo-management-blur') instanceof Shell.BlurEffect &&
        !ext._menu.header.get_effect('todo-management-blur') &&
        !ext._sidebar.bar.get_effect('todo-management-blur'), 'Only the underlying task area should have blur');
    assert(!actors(taskScroll).some(actor => actor.can_focus),
        'A background task can take keyboard focus during editing');
    assert(actors(dialog).some(actor => actor.text === heading || actor.text?.startsWith(`${heading} · `)), `Missing the editor heading ${heading}`);
    if (entryName) {
        assert(entryHasFocus(field(dialog, entryName)), `The editor did not focus ${entryName}`);
    }
    return dialog;
}

async function expectClosed(ext, expected) {
    await until(() => !ext._management.actor && ext._indicator.menu.isOpen,
        'Closing the editor did not leave Todo MD open');
    assert(!ext._scrollWrapper.get_effect('todo-management-blur'), 'Closing the editor left the task area blurred');
    await settle(ext, expected);
}

async function openTaskEditor(ext, keyboard, index, heading) {
    await settle(ext);
    const row = taskRow(ext, index);
    assert(row, `Task line ${index} did not appear`);
    click(row, 'Task actions');
    const edit = control(ext._indicator.menu.box, 'Edit Task');
    await until(() => !ext._menu._taskActions?.placing && edit?.mapped,
        'The task action did not expose Edit task');
    edit.grab_key_focus();
    await press(keyboard, Clutter.KEY_Return);
    return expectOverlay(ext, heading, 'Task title');
}

async function openTagEditor(ext, keyboard, index, trigger, heading, field) {
    await settle(ext);
    const tag = control(taskRow(ext, index), trigger);
    assert(tag?.mapped, `The task is missing its ${trigger} action`);
    tag.grab_key_focus();
    await press(keyboard, Clutter.KEY_Return);
    return expectOverlay(ext, heading, field);
}

async function testTaskActions(ext, keyboard) {
    const fixture = '# Gesture fixture\n## Work\n- [ ] First\n- [ ] Second\n## Home\n- [ ] Third\n';
    write(fixture);
    await settle(ext, fixture);
    click(ext._sidebar.list, 'Category: Work');
    const menu = ext._indicator.menu;
    const seat = defaultSeat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const title = index => {
        const row = taskRow(ext, index);
        return row && actors(row).find(actor => actor.has_style_class_name?.('todo-task-title-target'));
    };
    await sleep(250);
    if (!menu.isOpen) {
        menu.open(false);
    }
    await until(() => !ext._file.pending && !ext._file.saving && title(2)?.mapped && title(2).has_allocation(),
        ['The first title was never allocated', menu.isOpen, ext._activeCategory,
            title(2)?.mapped, title(2)?.has_allocation()].join(' '));
    const point = async actor => {
        await until(() => actor?.mapped && actor.has_allocation(), 'The pointer target was not allocated');
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        for (let i = 0; i < 2; i++) {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + width / 2, y + height / 2);
            await sleep(100);
        }
        const [px, py] = global.get_pointer();
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
        assert(picked && actor.contains(picked),
            [actor.accessible_name, 'at', x, y, width, height, 'pointer', px, py, 'picked', picked].join(' '));
    };
    const mouse = state => pointer.notify_button(GLib.get_monotonic_time(), 1, state);
    const mousePress = () => mouse(Clutter.ButtonState.PRESSED);
    const mouseRelease = () => mouse(Clutter.ButtonState.RELEASED);
    const shortClick = async actor => {
        await point(actor);
        mousePress();
        await sleep(70);
        mouseRelease();
        await sleep(100);
    };

    await shortClick(title(2));
    const completed = fixture.replace('[ ] First', '[x] First');
    await settle(ext, completed);
    assert(!ext._dragging && menu.isOpen, 'A short title click started a drag or closed Todo MD');
    await shortClick(title(2));
    await settle(ext, fixture);

    await point(title(2));
    mousePress();
    try {
        await until(() => ext._dragging?.kind === 'task', 'Holding the task title did not begin a drag');
        assert(read() === fixture, 'The hold toggled the task before a drop');
        await point(title(3));
        assert(ext._dropLine.visible, 'The drag did not show a drop target');
    } finally {
        mouseRelease();
    }
    const reordered = fixture.replace('- [ ] First\n- [ ] Second', '- [ ] Second\n- [ ] First');
    await until(() => !ext._dragging && read() === reordered,
        'Dropping the held title did not reorder the task');
    await settle(ext, reordered);

    await point(control(menu.box, 'Extension preferences'));
    taskRow(ext, 3).grab_key_focus();
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Alt_L, Clutter.KeyState.PRESSED);
    try {
        await press(keyboard, Clutter.KEY_Up);
    } finally {
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Alt_L, Clutter.KeyState.RELEASED);
    }
    await settle(ext, fixture);
    assert(taskRow(ext, 2).has_key_focus(), 'Keyboard reorder did not restore the moved row focus');

    const assertMenuBelow = async anchor => {
        await until(() => !ext._menu._taskActions?.placing &&
            ext._menu._taskActions?.scroll.has_allocation(), 'The anchored menu did not finish placement');
        const popup = ext._menu._taskActions.scroll;
        const [anchorX, anchorY] = anchor.get_transformed_position();
        const [anchorWidth, anchorHeight] = anchor.get_transformed_size();
        const [popupX, popupY] = popup.get_transformed_position();
        const [popupWidth, popupHeight] = popup.get_transformed_size();
        const area = ext._menu._taskArea;
        const [, areaY] = area.get_transformed_position();
        assert(Math.abs(popupY - anchorY - anchorHeight - 4) <= 1 &&
            Math.abs(popupX + popupWidth - anchorX - anchorWidth) <= 1 &&
            popupY + popupHeight <= areaY + area.get_height() + 1,
        ['The popup did not fit below the anchor', anchorX, anchorY, anchorWidth, anchorHeight,
            popupX, popupY, popupWidth, popupHeight, areaY, area.get_height()].join(' '));
    };
    const overflow = () => control(taskRow(ext, 2), 'Task actions');
    const rowHeight = taskRow(ext, 2).get_height();
    await shortClick(overflow());
    await assertMenuBelow(overflow());
    await point(control(menu.box, 'Extension preferences'));
    await point(title(2));
    assert(control(menu.box, 'Edit Task')?.has_key_focus() &&
        control(menu.box, 'Delete Task')?.mapped &&
        !control(menu.box, 'Reorder task') && !ext._dragging && read() === fixture,
    'The overflow did not show text actions, or its click dragged or toggled the task');
    assert(taskRow(ext, 2).get_height() === rowHeight, 'Opening the overflow resized the task row');
    await press(keyboard, Clutter.KEY_Tab);
    assert(control(menu.box, 'Add start date').has_key_focus(),
        'Tab did not navigate to the first tag action');
    await press(keyboard, Clutter.KEY_Escape);
    assert(overflow().has_key_focus() && !control(menu.box, 'Edit Task') && menu.isOpen,
        'Escape did not return from the popover to the originating button');

    await shortClick(overflow());
    await shortClick(control(menu.box, 'Add start date'));
    const dialog = await expectOverlay(ext, 'Edit task');
    click(dialog, /^Choose start date/);
    click(dialog, 'Set start date to today');
    assert(read() === fixture, 'The calendar selection saved before the task was confirmed');
    click(dialog, 'Save changes');
    const withTag = fixture.replace('First\n', `First @start(${today()})\n`);
    await expectClosed(ext, withTag);
    assert(overflow().has_key_focus(), 'Adding a tag from the menu did not restore the overflow focus');
    await shortClick(overflow());
    assert(control(menu.box, /^Edit start date:/)?.mapped, 'The new tag still offered Add');
    click(menu.box, 'Delete Task');
    assert(control(menu.box, 'Cancel task deletion')?.has_key_focus() && read() === withTag,
        'Opening the deletion confirmation wrote to the file or missed the safe action');
    click(menu.box, 'Cancel task deletion');
    assert(control(menu.box, 'Delete Task')?.has_key_focus() && read() === withTag,
        'Cancelling the deletion did not restore its action');
    await press(keyboard, Clutter.KEY_Escape);
    const lastOverflow = control(taskRow(ext, 3), 'Task actions');
    await shortClick(lastOverflow);
    await assertMenuBelow(lastOverflow);
    await press(keyboard, Clutter.KEY_Escape);
    assert(lastOverflow.has_key_focus() && menu.isOpen, 'The last task lost focus after closing its menu');
    await press(keyboard, Clutter.KEY_Escape);
    await until(() => !menu.isOpen, 'Escape outside the editor did not close the panel');
    console.log('Phase 17 editors: pointer click and hold, pointer and keyboard reorder, action menu and additions passed');
}

async function testEditors() {
    await until(() => Main.extensionManager.lookup(UUID)?.stateObj?._indicator,
        'The candidate did not load');
    const ext = Main.extensionManager.lookup(UUID).stateObj;
    await until(() => !Main.layoutManager._startingUp, 'Shell startup did not finish');
    await smoke();
    write(initial);
    await settle(ext, initial);

    const keyboard = defaultSeat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const {menu} = ext._indicator;
    menu.open(false);
    await until(() => menu.isOpen && taskRow(ext, 3)?.mapped, 'The Todo MD popup did not open');
    const rail = ext._sidebar.list;

    let dialog = await openTaskEditor(ext, keyboard, 3, 'Edit task');
    const title = field(dialog, 'Task title');
    assert(title.get_text() === 'Editor sample', 'The title exposed Markdown tag syntax');
    title.set_text('Editor sample renamed');
    click(dialog, 'Due date: Not set');
    const chooseDue = control(dialog, /^Choose due date/);
    assert(chooseDue.has_key_focus(), 'The date picker did not receive focus');
    click(dialog, /^Choose due date/);
    const todayButton = control(dialog, 'Set due date to today');
    await until(() => todayButton?.mapped && todayButton.has_allocation(), 'Calendar did not fit in the panel');
    assert(dialog.contains(global.stage.get_key_focus()) &&
        global.stage.get_key_focus().has_style_class_name('todo-calendar-day'),
        'Opening the calendar did not focus a day');
    await press(keyboard, Clutter.KEY_Right);
    assert(global.stage.get_key_focus()?.has_style_class_name('todo-calendar-day'),
        'Arrow navigation lost focus in the calendar');
    await press(keyboard, Clutter.KEY_Escape);
    assert(chooseDue.has_key_focus() && !control(dialog, 'Set due date to today')?.mapped,
        'Escape did not close the calendar and focus its opener');
    click(dialog, /^Choose due date/);
    click(dialog, 'Set due date to today');
    field(dialog, 'Due time (optional) hour').set_text('99');
    field(dialog, 'Due time (optional) minute').set_text('45');
    click(dialog, 'Save changes');
    assert(read() === initial && actors(dialog).some(actor => actor.mapped && /hour from 0 to 23/.test(actor.text ?? '')),
        'An invalid hour wrote to the file or had no validation message');
    field(dialog, 'Due time (optional) hour').set_text('18');
    assert(read() === initial, 'Editing a time wrote to the file early');
    click(dialog, 'Back to task details');
    assert(control(dialog, /^Due date: .*18:45$/)?.mapped, 'The staged time did not appear in the overview');
    click(dialog, 'Save changes');
    const renamed = initial.replace('Editor sample @unrelated(keep)',
        `Editor sample renamed @unrelated(keep) @due(${today()} at 18:45)`);
    await expectClosed(ext, renamed);
    await until(() => focusedTag(ext, 3, 'Task actions'),
        'Saving did not return focus to the originating task actions');
    console.log('Phase 17 editors: title, calendar keyboard navigation, staged date, time and exact write passed');

    dialog = await openTagEditor(ext, keyboard, 2, /^Edit due date:/, 'Edit task');
    assert(field(dialog, 'Due time (optional) hour')?.get_text() === '17',
        'The shortcut loaded the wrong twin');
    click(dialog, /^Choose due date/);
    click(dialog, 'Previous month');
    click(dialog, 'Previous month');
    const lastDay = control(dialog, /October 31, 2090$/);
    const closeCalendar = control(dialog, 'Close calendar');
    await until(() => lastDay?.mapped && lastDay.has_allocation() &&
        closeCalendar?.mapped && closeCalendar.has_allocation(), 'The six-week month did not open');
    const bottom = control(dialog, 'Close calendar');
    const [, topY] = dialog.get_transformed_position();
    const [, bottomY] = bottom.get_transformed_position();
    assert(bottomY + bottom.get_height() <= topY + dialog.get_height(),
        'The six-week calendar overflowed the task overlay');
    click(dialog, 'Next year');
    assert(control(dialog, /October 31, 2091$/)?.mapped, 'The year navigation selected the wrong month');
    await press(keyboard, Clutter.KEY_Escape);
    click(dialog, 'Increase due time (optional) hour');
    field(dialog, 'Due time (optional) minute').set_text('45');
    click(rail, 'Category: Home');
    await expectClosed(ext, renamed);
    assert(control(menu.box, 'Resume draft')?.mapped, 'Changing lists lost the draft');
    menu.close(false);
    menu.open(false);
    await until(() => menu.isOpen && control(menu.box, 'Resume draft')?.mapped, 'Panel reopen lost the draft');
    click(rail, 'All tasks');
    click(menu.box, 'Resume draft');
    dialog = await expectOverlay(ext, 'Edit task');
    assert(field(dialog, 'Due time (optional) hour')?.get_text() === '18' &&
        field(dialog, 'Due time (optional) minute')?.get_text() === '45',
        'Resuming did not restore the task section and time');
    await settle(ext, renamed);
    click(dialog, 'Save changes');
    const changedDue = renamed.replace(date, ' @due(2090-12-05 at 18:45)');
    await expectClosed(ext, changedDue);
    await until(() => focusedTag(ext, 2, /^Edit due date:/), 'Saving lost the due tag focus');
    assert(read().includes(identity) && read().includes('## Home\r\n- [ ] Twin @due(2090-12-12)'),
        'The edit changed another task or the reminder identity');

    dialog = await openTagEditor(ext, keyboard, 2, /^Edit reminders:/, 'Edit task');
    click(dialog, 'Remove reminder 1');
    click(dialog, 'Add reminder');
    click(dialog, 'Reminder type: Before due');
    field(dialog, 'Before due').set_text('3');
    click(dialog, 'Before due unit: Hours');
    click(dialog, 'Send again: At intervals');
    field(dialog, 'Reminder interval').set_text('2');
    click(dialog, 'Reminder interval unit: Hours');
    assert(read() === changedDue && actors(dialog).some(actor => actor.text === '3 hours before due · Every 2 hours'),
        'The reminder summary or staged write was incorrect');
    click(dialog, 'Save changes');
    const withReminder = changedDue.replace('offset=2h)', 'offset=3h,every=2h)');
    await expectClosed(ext, withReminder);

    dialog = await openTaskEditor(ext, keyboard, 2, 'Edit task');
    field(dialog, 'Task title').set_text('Rejected local revision');
    const external = withReminder.replace('# Overlay editor fixture', '# Updated externally');
    write(external);
    click(dialog, 'Save changes');
    await until(() => !ext._file.saving && actors(dialog).some(actor =>
        actor.mapped && /file (changed|is loading)/i.test(actor.text ?? '')),
    'A stale save did not finish reporting the conflict');
    assert(read() === external && ext._management.actor === dialog &&
        field(dialog, 'Task title').get_text() === 'Rejected local revision' &&
        actors(dialog).some(actor => actor.mapped && /file (changed|is loading)/i.test(actor.text ?? '')),
        'An external change was overwritten or lost the pending draft');
    click(dialog, 'Cancel');
    click(dialog, 'Discard draft');
    await expectClosed(ext, external);
    console.log('Phase 17 editors: draft resume, reminder options and stale-write protection passed');

    click(rail, 'View: Daily');
    dialog = await openTagEditor(ext, keyboard, 2, /^Edit repeat:/, 'Edit task');
    click(dialog, 'Repeat: No repeat');
    assert(read() === external, 'Disabling repeat wrote before Save changes');
    click(dialog, 'Save changes');
    await expectClosed(ext, external.replace(repeat, ''));
    await until(() => !taskRow(ext, 2) && control(rail, 'View: Daily')?.has_key_focus(),
        'The task stayed in its filter, or focus did not fall back to the selected view');
    console.log('Phase 17 editors: repeat controls and filter updates passed');
    await testTaskActions(ext, keyboard);

    menu.open(false);
    await until(() => menu.isOpen && taskRow(ext, 2)?.mapped && !ext._file.pending && !ext._file.saving,
        'Could not reopen the task list for the in-flight draft test');
    dialog = await openTaskEditor(ext, keyboard, 2, 'Edit task');
    field(dialog, 'Task title').set_text('Saved while closing');
    click(dialog, 'Save changes');
    assert(ext._file.saving, 'The draft save was not in flight');
    menu.close(false);
    menu.open(false);
    ext._tasks.openAdd(null, ext._file.read());
    assert(!ext._management.actor && ext._menu._notice.text.includes('current task save'),
        'Reopening the panel allowed a second editor to replace the saving draft');
    await until(() => !ext._file.saving && read().includes('Saved while closing'),
        'Closing the menu interrupted the accepted save');
    console.log('PHASE17_EDITORS_OK');
}

function today() {
    const date = new Date();
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map((value, index) => String(value).padStart(index === 0 ? 4 : 2, '0')).join('-');
}

export const {init, run} = automation(testEditors);
