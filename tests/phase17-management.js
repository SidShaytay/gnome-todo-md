import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {UUID, actors, assert, automation, click, control, defaultSeat, entryHasFocus, press, read, smoke, until, write} from './saved-views-shell.js';

const newCategory = 'Faz 17 sample';
const newFilter = 'Faz 17 daily';

function bounds(actor) {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return {x, y, right: x + width, bottom: y + height, width, height};
}

function checkOverlay(ext, dialog) {
    const {menu} = ext._indicator;
    const taskArea = ext._menu._taskArea;
    const taskScroll = ext._scrollWrapper;
    const {header} = ext._menu;
    const sidebar = ext._sidebar.bar;
    assert(menu.isOpen && menu.box.contains(taskArea) && taskArea.contains(dialog) &&
        taskArea.contains(taskScroll) && taskScroll.mapped && header.mapped,
    'The editor or tasks left the open popup');
    const editor = bounds(dialog);
    const area = bounds(taskArea);
    assert(editor.width > 0 && editor.height > 0 && editor.x >= area.x - 1 &&
        editor.y >= area.y - 1 && editor.right <= area.right + 1 && editor.bottom <= area.bottom + 1,
    'The editor exceeds the task area');
    assert(bounds(header).bottom <= area.y + 1 &&
        (!sidebar.mapped || bounds(sidebar).right <= area.x + 1),
    'The editor region overlaps the clear header or sidebar');
    const blur = taskScroll.get_effect('todo-management-blur');
    assert(blur instanceof Shell.BlurEffect && blur.mode === Shell.BlurMode.ACTOR &&
        !header.get_effect('todo-management-blur') &&
        !sidebar.get_effect('todo-management-blur'), 'Blur is absent from the tasks or reaches the panel chrome');
    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
        Math.floor(area.x + area.width / 2), Math.floor(area.y + area.height / 2));
    assert(picked && taskArea.contains(picked) && !taskScroll.contains(picked),
        'Pointer picking escaped the editor area or reached the blurred tasks');
}

async function checkEditingTarget(ext, dialog, name, heading) {
    const target = control(ext._sidebar.list, name);
    const row = target?.get_parent();
    const badge = row?.get_parent().get_children().find(actor => actor.text === 'Editing');
    assert(target?.checked && badge?.mapped && actors(dialog).some(actor => actor.text === heading),
    `The edit target ${name} was not identified in both the sidebar and editor heading`);
    await until(() => row.has_allocation() && badge.has_allocation(),
        `The Editing badge for ${name} was not allocated`);
    assert(bounds(badge).y >= bounds(row).bottom - 1, `The Editing badge for ${name} is not below its choice`);
}

async function openDialog(ext, trigger) {
    await until(() => !ext._file.pending && !ext._file.saving && ext._file.read().raw === read(),
        `The fixture was still loading before ${trigger}`);
    const sidebar = ext._sidebar;
    const categoryRows = [...sidebar.categoryButtons];
    const selected = sidebar.activeButton;
    const action = sidebar.actionButton;
    click(sidebar.list, trigger);
    await until(() => ext._management.actor?.mapped && ext._management.actor.has_allocation(),
        `${trigger} did not open an allocated task editor`);
    const dialog = ext._management.actor;
    assert(dialog.contains(global.stage.get_key_focus()), `${trigger} put focus outside the editor`);
    assert(sidebar.activeButton === selected && sidebar.actionButton === action &&
        categoryRows.every((row, index) => sidebar.categoryButtons[index] === row),
    `${trigger} rebuilt unchanged sidebar rows`);
    checkOverlay(ext, dialog);
    return dialog;
}

function focusedEntry(dialog, name) {
    const entry = control(dialog, name);
    assert(entryHasFocus(entry), `${name} did not receive initial focus`);
    return entry;
}

function footerButton(dialog, label) {
    const button = control(dialog, label);
    assert(button instanceof St.Button && button.mapped, `The editor is missing ${label}`);
    return button;
}

function activateFooter(dialog, label) {
    footerButton(dialog, label).emit('clicked', 1);
}

async function expectReturned(ext, focusName) {
    const menu = ext._indicator.menu;
    await until(() => {
        const dialog = ext._management.actor;
        const error = dialog && actors(dialog).find(actor => actor.mapped &&
            actor.has_style_class_name?.('todo-editor-message'));
        assert(!error, `The management editor remained open: ${error?.text}`);
        return !dialog && menu.isOpen;
    }, 'The management editor did not close inside the open panel');
    await until(() => control(menu.box, focusName)?.has_key_focus(),
        `Closing the dialog did not return focus to ${focusName}`);
    assert(!ext._scrollWrapper.get_effect('todo-management-blur') &&
        !actors(ext._sidebar.list).some(actor => actor.text === 'Editing'),
    'Closing the editor left blur or an Editing marker behind');
}

async function confirmDelete(dialog) {
    activateFooter(dialog, 'Delete');
    await until(() => footerButton(dialog, 'Cancel').has_key_focus(),
        'The deletion confirmation did not focus its safe action');
    assert(footerButton(dialog, 'Delete').mapped, 'The deletion confirmation has no Delete action');
}

function filterSettings(ext) {
    return ext._settings.get_value('saved-views').recursiveUnpack();
}

function colors(ext) {
    return ext._settings.get_value('category-colors').recursiveUnpack();
}

function exactFilter(ext, id) {
    return filterSettings(ext).find(candidate => candidate[0] === id);
}

async function testManagement() {
    await until(() => Main.extensionManager.lookup(UUID)?.stateObj?._indicator,
        'The installed candidate did not enable');
    const ext = Main.extensionManager.lookup(UUID).stateObj;
    await until(() => !ext._file.pending && !ext._file.saving && ext._file.read().raw === read(),
        'The installed candidate did not read the isolated fixture');
    const initialFile = read();
    await smoke();
    const keyboard = defaultSeat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const menu = ext._indicator.menu;
    menu.open(false);
    await until(() => menu.isOpen && ext._sidebar?.scroller.mapped, 'The panel did not open');
    const rail = ext._sidebar.list;
    const adjustment = ext._scrollWrapper.vadjustment;
    await until(() => ext._openIdleId === 0 && adjustment.upper - adjustment.page_size > 40,
        'The fixture task list did not become scrollable');
    adjustment.value = 40;

    const initialSettings = JSON.stringify(filterSettings(ext));
    let dialog = await openDialog(ext, 'New category');
    focusedEntry(dialog, 'Category name').set_text('Discard this category');
    await press(keyboard, Clutter.KEY_Escape);
    await expectReturned(ext, 'New category');
    assert(read() === initialFile && JSON.stringify(filterSettings(ext)) === initialSettings,
        'Esc committed data from the category form');
    assert(adjustment.value === 40, 'Opening and cancelling the editor reset task scroll');

    dialog = await openDialog(ext, 'New category');
    focusedEntry(dialog, 'Category name').set_text(newCategory);
    activateFooter(dialog, 'Create');
    await expectReturned(ext, `Category: ${newCategory}`);
    const withCategory = read();
    assert(control(rail, `Category: ${newCategory}`).checked &&
        withCategory.startsWith(initialFile) && withCategory.includes(`\n## ${newCategory}\n`),
    'Category creation did not select or append the expected section');

    dialog = await openDialog(ext, 'New filter');
    focusedEntry(dialog, 'Filter name').set_text(newFilter);
    assert(actors(dialog).some(actor => actor.text === 'Match tasks') &&
        actors(dialog).some(actor => actor.text === 'Sort results'),
    'Filter conditions and sorting did not appear as separate form groups');
    assert(footerButton(dialog, 'Create').has_style_class_name('todo-form-primary'),
        'Creating the filter did not expose a primary action');
    click(dialog, /^Categories:/);
    const categoryDivider = actors(dialog).find(actor =>
        actor.has_style_class_name?.('todo-filter-category-divider'));
    assert(categoryDivider?.mapped, 'The expanded category group did not show its separator');
    click(dialog, 'Category: Work');
    click(dialog, `Category: ${newCategory}`);
    click(dialog, /^Repeat filter:/);
    click(dialog, 'Repeat: Every day');
    click(dialog, /^Star filter:/);
    const any = control(dialog, 'Star: Any');
    const starred = control(dialog, 'Star: Starred');
    const selectionMark = button => actors(button).find(actor =>
        actor.has_style_class_name?.('todo-filter-option-mark'));
    assert(!categoryDivider.mapped && any.checked && selectionMark(any).mapped &&
        !starred.checked && !selectionMark(starred).mapped,
    'Only the current filter choice should show the selection mark');
    click(dialog, 'Star: Starred');
    assert(control(dialog, 'Star filter: Starred').has_key_focus(),
        'Selecting a filter option did not focus its summary row');
    click(dialog, /^Star filter:/);
    assert(starred.checked && selectionMark(starred).mapped && !any.checked && !selectionMark(any).mapped,
        'Reopening the selector did not show the newly selected option');
    click(dialog, /^Star filter:/);
    click(dialog, /^Completion filter:/);
    click(dialog, 'Completion: Open');
    click(dialog, /^Sort order:/);
    click(dialog, 'Sort: Due date ascending');
    click(dialog, 'Starred first');
    activateFooter(dialog, 'Create');
    await expectReturned(ext, `View: ${newFilter}`);
    const created = filterSettings(ext).find(candidate => candidate[1] === newFilter);
    assert(created?.slice(1).join('|') === `${newFilter}|Work,${newCategory}|daily|starred|open|true|due-asc` &&
        control(rail, `View: ${newFilter}`).checked && read() === withCategory,
    'Filter creation did not preserve all form values and Markdown bytes');
    const [filterId] = created;
    console.log('Phase 17 management: focused category and filter creation, Esc and persistence passed');

    click(rail, 'Category: Work');
    dialog = await openDialog(ext, 'Actions for Work');
    const homeOption = control(rail, 'Category: Home');
    assert(focusedEntry(dialog, 'Category name').get_text() === 'Work', 'Category edit targeted another row');
    await checkEditingTarget(ext, dialog, 'Category: Work', 'Edit category · Work');
    for (let tab = 0; tab < 8; tab++) {
        await press(keyboard, Clutter.KEY_Tab);
        const focused = global.stage.get_key_focus();
        assert(!focused || !ext._scrollWrapper.contains(focused),
            'Tab focus reached the blurred tasks');
    }
    click(dialog, 'Set category colour to purple');
    assert(colors(ext).Work !== '#c061cb', 'Picking a draft colour immediately changed settings');
    click(rail, 'Category: Home');
    assert(actors(dialog).some(actor => actor.text === 'Discard changes?') &&
        footerButton(dialog, 'Keep editing').has_key_focus() && control(rail, 'Category: Work').checked,
    'A dirty destination switch did not ask for confirmation with safe initial focus');
    activateFooter(dialog, 'Keep editing');
    assert(footerButton(dialog, 'Save').mapped && control(dialog, 'Set category colour to purple').checked,
        'Keeping the editor open did not retain the draft');
    click(rail, 'Category: Home');
    activateFooter(dialog, 'Discard');
    await expectReturned(ext, 'Category: Home');
    assert(ext._sidebar.activeButton === homeOption && homeOption.checked &&
        colors(ext).Work !== '#c061cb' && read() === withCategory,
        'Discard did not switch destinations cleanly or applied the draft colour');

    click(rail, 'Category: Work');
    await openDialog(ext, 'Actions for Work');
    click(rail, 'Category: Home');
    await expectReturned(ext, 'Category: Home');
    assert(ext._sidebar.activeButton === homeOption && homeOption.checked,
        'Leaving a clean editor blocked selection or replaced the destination row');

    click(rail, 'Category: Work');
    dialog = await openDialog(ext, 'Actions for Work');
    focusedEntry(dialog, 'Category name').set_text('Studio');
    click(dialog, 'Set category colour to purple');
    activateFooter(dialog, 'Save');
    await expectReturned(ext, 'Actions for Studio');
    const renamedFile = withCategory.replace('## Work\n', '## Studio\n');
    assert(control(rail, 'Category: Studio').checked && read() === renamedFile &&
        colors(ext).Studio === '#c061cb' && !Object.hasOwn(colors(ext), 'Work') &&
        exactFilter(ext, filterId)[2].join('|') === `Studio|${newCategory}`,
    'Rename did not preserve tasks, colour, filter ID or filter category references');

    dialog = await openDialog(ext, 'Actions for Studio');
    focusedEntry(dialog, 'Category name').set_text('Stale Studio');
    const externalFile = renamedFile.replace('Follow up on the last entry', 'External edit');
    write(externalFile);
    await until(() => !ext._file.pending && !ext._file.saving && ext._file.read().raw === externalFile,
        'Markdown change did not reach the open editor');
    activateFooter(dialog, 'Save');
    await until(() => actors(dialog).some(actor => actor.mapped && /file changed/i.test(actor.text ?? '')),
        'Validation did not report the stale category');
    assert(dialog.mapped && focusedEntry(dialog, 'Category name').get_text() === 'Stale Studio' &&
        actors(dialog).some(actor => actor.mapped && /file changed/i.test(actor.text ?? '')) && read() === externalFile,
    'Stale category save lost its draft or overwrote the external edit');
    activateFooter(dialog, 'Cancel');
    await expectReturned(ext, 'Actions for Studio');
    write(renamedFile);
    await until(() => !ext._file.pending && !ext._file.saving && ext._file.read().raw === renamedFile,
        'Restored fixture did not settle after the stale category test');

    click(rail, `Category: ${newCategory}`);
    dialog = await openDialog(ext, `Actions for ${newCategory}`);
    await confirmDelete(dialog);
    assert(read() === renamedFile, 'Opening delete confirmation changed Markdown');
    activateFooter(dialog, 'Cancel');
    assert(control(dialog, 'Category name')?.get_text() === newCategory && read() === renamedFile,
        'Cancelling category deletion did not restore the editor without deleting');
    await confirmDelete(dialog);
    activateFooter(dialog, 'Delete');
    await expectReturned(ext, 'All tasks');
    const afterDeletion = read();
    assert(afterDeletion === initialFile.replace('## Work\n', '## Studio\n') &&
        !control(rail, `Category: ${newCategory}`) && !Object.hasOwn(colors(ext), newCategory) &&
        exactFilter(ext, filterId)[2].includes(newCategory),
    'Deleting the category changed unrelated Markdown, left its colour, or silently widened a saved filter');
    const repeated = afterDeletion + '\n## Studio  \n- [ ] Another section\n';
    write(repeated);
    await until(() => !ext._file.pending && ext._file.read().raw === repeated,
        'The duplicate category fixture did not load');
    click(rail, 'Category: Studio');
    click(rail, 'Actions for Studio');
    assert(!ext._management.actor && ext._menu._notice.text.includes('duplicate headings') && read() === repeated,
        'An ambiguous category could open destructive actions');
    write(afterDeletion);
    await until(() => !ext._file.pending && ext._file.read().raw === afterDeletion,
        'The unique category fixture did not reload');
    console.log('Phase 17 management: category colour draft, rename, references and delete confirmation passed');

    click(rail, `View: ${newFilter}`);
    dialog = await openDialog(ext, `Actions for filter: ${newFilter}`);
    await checkEditingTarget(ext, dialog, `View: ${newFilter}`, `Edit filter · ${newFilter}`);
    const renamedFilter = 'Faz 17 edited';
    focusedEntry(dialog, 'Filter name').set_text(renamedFilter);
    click(dialog, /^Categories:/);
    const missing = control(dialog, `Category: ${newCategory} (Missing)`);
    assert(missing?.mapped && missing.checked, 'Category deletion discarded its missing filter selection');
    click(dialog, /^Sort order:/);
    click(dialog, 'Sort: Due date descending');
    const beforeConcurrency = filterSettings(ext);
    const daily = beforeConcurrency.find(candidate => candidate[0] === 'daily');
    daily[1] = 'Externally renamed';
    ext._settings.set_value('saved-views', new GLib.Variant('a(ssassssbs)', beforeConcurrency));
    activateFooter(dialog, 'Save');
    await expectReturned(ext, `Actions for filter: ${renamedFilter}`);
    assert(exactFilter(ext, filterId).slice(1).join('|') ===
        `${renamedFilter}|Studio,${newCategory}|daily|starred|open|true|due-desc` &&
        exactFilter(ext, 'daily')[1] === 'Externally renamed' && read() === afterDeletion,
    'Filter edit overwrote an unrelated settings change, changed its ID, or wrote Markdown');

    ext._settings.set_int('menu-width', 350);
    dialog = await openDialog(ext, `Actions for filter: ${renamedFilter}`);
    assert(ext._sidebar.scroller.mapped && !control(menu.box, 'Navigation'),
        'The editor hid the permanent sidebar at a legacy width');
    await press(keyboard, Clutter.KEY_Escape);
    await expectReturned(ext, `Actions for filter: ${renamedFilter}`);
    assert(ext._sidebar.scroller.mapped && control(rail, `View: ${renamedFilter}`).checked,
        'Esc did not preserve the sidebar and selected filter');

    dialog = await openDialog(ext, `Actions for filter: ${renamedFilter}`);
    await confirmDelete(dialog);
    assert(exactFilter(ext, filterId), 'Opening filter delete confirmation changed settings');
    activateFooter(dialog, 'Cancel');
    assert(control(dialog, 'Filter name')?.get_text() === renamedFilter && exactFilter(ext, filterId),
        'Cancelling filter deletion did not restore its editor without deleting');
    await confirmDelete(dialog);
    activateFooter(dialog, 'Delete');
    await expectReturned(ext, 'All tasks');
    assert(!exactFilter(ext, filterId) && filterSettings(ext).length === 2 && read() === afterDeletion,
        'Confirming filter deletion did not delete only the target filter');
    console.log('Phase 17 management: filter edits, concurrent settings, permanent sidebar focus and deletion passed');
    console.log('PHASE17_MANAGEMENT_OK');
}

export const {init, run} = automation(testManagement);
