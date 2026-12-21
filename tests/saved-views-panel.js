import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {UUID, actors, assert, click, control, defaultSeat, entryHasFocus, press, read, smoke, until, write} from './saved-views-shell.js';

let testRun;

async function testPanel() {
    const initial = read();
    await until(() => Main.extensionManager.lookup(UUID)?.stateObj?._indicator,
        'The packaged extension did not load');
    const ext = Main.extensionManager.lookup(UUID).stateObj;
    await until(() => ext._file.read().raw === initial && !ext._file.pending,
        'The packaged extension did not read the isolated Markdown');
    await smoke();
    const menu = ext._indicator.menu;
    menu.open(false);
    await until(() => menu.isOpen && !ext._file.pending, 'The panel did not open');
    const content = ext._contentSection.actor;
    const sidebar = ext._sidebar;
    const rail = sidebar.list;
    const names = () => actors(rail).filter(actor => actor instanceof St.Button
        && /^(All tasks$|Category: |View: )/.test(actor.accessible_name ?? ''))
        .map(button => button.accessible_name).join('|');
    const rows = () => actors(content).filter(actor => actor._todoIndex !== undefined);
    const settings = () => ext._settings.get_value('saved-views').recursiveUnpack();
    const editor = () => ext._management.actor;
    const filterActions = () => {
        click(rail, /^Actions for filter:/);
        assert(editor()?.mapped && menu.isOpen && menu.box.contains(editor()),
            'Filter editing did not stay inside the open popup');
    };
    const keyboard = defaultSeat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    assert(names() === 'All tasks|Category: Work|Category: Home|Category: Outside' &&
        settings().length === 0, 'The fresh profile showed a preset or changed category order');
    assert(control(menu.box, 'New category')?.mapped, 'The category button is no longer available');

    sidebar.newFilterButton.grab_key_focus();
    await press(keyboard, Clutter.KEY_Return);
    const name = control(editor(), 'Filter name');
    assert(entryHasFocus(name), 'The view editor did not focus the name');
    name.set_text('   önemli!!!   ');
    click(editor(), /^Categories:/);
    click(editor(), 'Category: Work');
    click(editor(), 'Category: Home');
    click(editor(), /^Repeat filter:/);
    click(editor(), 'Repeat: Every day');
    click(editor(), /^Star filter:/);
    click(editor(), 'Star: Starred');
    click(editor(), /^Completion filter:/);
    click(editor(), 'Completion: Open');
    click(editor(), /^Sort order:/);
    click(editor(), 'Sort: Due date ascending');
    click(editor(), 'Starred first');
    name.grab_key_focus();
    await press(keyboard, Clutter.KEY_Return);
    assert(names() === 'All tasks|Category: Work|Category: Home|Category: Outside|View: önemli!!!' &&
        control(rail, 'View: önemli!!!')?.has_key_focus(), 'Create did not focus the new saved tab');
    assert(rows().map(row => row._todoIndex).join() === '4,2' && read() === initial &&
        !actors(content).some(actor => actor.has_style_class_name?.('todo-task-title-target')) &&
        !control(content, 'Add task') &&
        actors(rows()[0]).some(actor => actor.text === 'Category: Home'),
    'The flat view lost order, source category or file integrity');
    assert(settings().length === 1 && settings()[0].slice(1).join('|') ===
        'önemli!!!|Work,Home|daily|starred|open|true|due-asc', 'The editor did not store all filter controls');
    // The selection refresh can replace these actors before the next layout.
    await until(() => ext._openIdleId === 0 && !ext._file.pending &&
        [sidebar.scroller, sidebar.categoryList, control(rail, 'Category: Outside'),
            control(rail, 'View: önemli!!!')].every(actor => actor?.mapped && actor.has_allocation()),
    'The category and filter choices were not allocated after selecting the new filter');
    const savedTab = control(rail, 'View: önemli!!!');
    const categoryTab = control(rail, 'Category: Outside');
    assert(savedTab.get_child() instanceof St.Label && savedTab.get_child().text === 'önemli!!!' &&
        savedTab.get_height() === categoryTab.get_height() &&
        sidebar.filterList.contains(savedTab) && sidebar.categoryList.contains(categoryTab) &&
        sidebar.actionButton.get_parent() === savedTab.get_parent(),
    'The filter choice and its actions were not in the filter group');
    const [categoryX, categoryY] = categoryTab.get_transformed_position();
    const [savedX, savedY] = savedTab.get_transformed_position();
    assert(ext._dnd.categorySlotAt(categoryX + 1, categoryY + categoryTab.get_height() * 0.75) === 3 &&
        ext._dnd.categorySlotAt(savedX + 1, savedY + savedTab.get_height() / 2) === null,
    'The last category drop slot was blocked or the filter group accepted a category drop');
    console.log('Saved views test: created and selected a Unicode view through the panel');

    filterActions();
    const draft = control(editor(), 'Filter name');
    assert(draft.get_text() === 'önemli!!!', 'Edit did not prefill the filter name');
    draft.set_text('Draft survives');
    const externalTask = initial.replace('Outside first', 'Outside changed');
    write(externalTask);
    await until(() => ext._file.read().raw === externalTask && !ext._file.pending,
        'The external task change did not refresh the file');
    assert(control(editor(), 'Filter name') === draft && entryHasFocus(draft) && draft.get_text() === 'Draft survives',
        'External task changes discarded or unfocused the filter editor');
    click(editor(), 'Cancel');
    assert(settings()[0][1] === 'önemli!!!' && sidebar.actionButton.has_key_focus(),
        'Cancelling a draft changed the filter or lost sidebar focus');
    filterActions();
    control(editor(), 'Filter name').set_text('önemli!!! updated');
    click(editor(), 'Save');
    assert(settings().length === 1 && names().endsWith('|View: önemli!!! updated'),
        'Editing did not update the existing filter');

    click(rail, 'Category: Work');
    click(rows()[0], 'Task actions');
    assert(!control(content, 'Reorder task') &&
        actors(rows()[0]).some(actor => actor.has_style_class_name?.('todo-task-title-target')),
    'The category did not move reordering to the title');
    click(rail, 'Actions for Work');
    const renameEntry = control(editor(), 'Category name');
    assert(entryHasFocus(renameEntry) && renameEntry.get_text() === 'Work',
        'Category edit did not focus the Markdown category name');
    renameEntry.set_text('Office');
    await press(keyboard, Clutter.KEY_Return);
    assert(read() === externalTask.replace('## Work\n', '## Office\n') &&
        settings()[0][2].join() === 'Office,Home', 'Panel category rename did not migrate the filter');

    click(rail, 'View: önemli!!! updated');
    const externalRename = read().replace('## Home\n', '## Renamed outside\n');
    write(externalRename);
    await until(() => rows().length === 1 && rows()[0]._todoCategory === 'Office',
        'External category rename silently broadened the filter');
    filterActions();
    click(editor(), /^Categories:/);
    assert(control(editor(), 'Category: Home (Missing)')?.checked,
        'The missing category did not remain checked in the draft');
    click(editor(), 'Cancel');

    const removed = externalRename.replace(/## Office\n[^\n]+\n/, '');
    write(removed);
    await until(() => actors(content).some(actor => actor.text === 'No matching tasks'),
        'Losing every selected category widened the filter');
    assert(settings()[0][2].join() === 'Office,Home', 'The missing names were removed from the stored filter');
    filterActions();
    click(editor(), 'Delete');
    assert(control(editor(), 'Cancel')?.has_key_focus(), 'Delete confirmation focused the destructive choice');
    click(editor(), 'Cancel');
    assert(settings().length === 1 && control(editor(), 'Filter name')?.mapped,
        'Cancelling the confirmation did not preserve the editor');
    click(editor(), 'Cancel');
    click(rail, 'Category: Outside');
    assert(!control(rail, /^Actions for filter:/)?.mapped,
        'The filter actions remained visible with a category selected');
    click(rail, 'New filter');
    control(editor(), 'Filter name').set_text('Daily');
    click(editor(), 'Create');
    assert(control(rail, 'View: Daily').checked && settings().length === 2,
        'Creating Daily did not select the new filter');

    click(rail, 'View: önemli!!! updated');
    filterActions();
    const externalEdit = settings();
    externalEdit[0][1] = 'Important external';
    ext._settings.set_value('saved-views', new GLib.Variant('a(ssassssbs)', externalEdit));
    control(editor(), 'Filter name').set_text('Overwritten');
    click(editor(), 'Save');
    assert(editor()?.mapped && settings()[0][1] === 'Important external',
        'The editor wrote over a changed saved filter');
    click(editor(), 'Cancel');
    assert(control(rail, 'View: Important external')?.checked && sidebar.actionButton.has_key_focus(),
        'The renamed selection did not retain its action focus');

    filterActions();
    control(editor(), 'Filter name').set_text('önemli!!!');
    click(editor(), 'Save');
    assert(control(rail, 'View: önemli!!!')?.checked && settings()[0][1] === 'önemli!!!' &&
        control(rail, 'View: Daily')?.mapped, 'Editing the selected filter changed another filter');
    for (const name of ['önemli!!!', 'Daily']) {
        click(rail, `View: ${name}`);
        filterActions();
        click(editor(), 'Delete');
        click(editor(), 'Delete');
        assert(control(rail, 'All tasks').checked && !control(rail, `View: ${name}`),
            'Deleting the selected filter did not return to All');
    }
    assert(settings().length === 0 && control(rail, 'All tasks')?.has_key_focus() && menu.isOpen &&
        names() === 'All tasks|Category: Renamed outside|Category: Outside' && read() === removed,
    'Deleting the view failed to return focus to All or changed Markdown');
    console.log('Saved views test: group boundaries, panel editors, category rename and selection passed');

    const outline = '# Tasks\n## Work\n- [ ] Planning\n  - [ ] Prepare agenda\n' +
        '- Client projects\n  + Research\n    - [ ] Review notes\n      * Bring previous results\n' +
        '  - Implementation\n    - [ ] Draft outline\n- - -\n## Notes\n- Keep this reference\n';
    write(outline);
    await until(() => ext._file.read().raw === outline && !ext._file.pending,
        'The outline fixture did not reach the panel');
    const expected = ['Planning', 'Prepare agenda', 'Client projects', 'Research',
        'Review notes', 'Bring previous results', 'Implementation', 'Draft outline'];
    const outlineLabels = () => actors(content).filter(actor => actor instanceof St.Label &&
        expected.includes(actor.text));
    assert(outlineLabels().map(({text}) => text).join('|') === expected.join('|'),
        'All must show plain bullets and checkboxes together in Markdown order');
    click(rail, 'Category: Work');
    await until(() => outlineLabels().length === expected.length &&
        outlineLabels().every(label => label.has_allocation()), 'The outline rows were not laid out');
    assert(outlineLabels().map(({text}) => text).join('|') === expected.join('|') &&
        rows().length === 4, 'A category lost its outline or counted bullets as tasks');
    const x = new Map(outlineLabels().map(label => [label.text, label.get_transformed_position()[0]]));
    assert(x.get('Client projects') < x.get('Research') && x.get('Research') < x.get('Review notes') &&
        x.get('Review notes') < x.get('Bring previous results') &&
        x.get('Research') === x.get('Implementation'),
    'Plain and checkbox descendants must share the same visual indentation scale');
    const dragFixture = '# Tasks\n## Work\n- [ ] First\n- [ ] Second\n  - Nested note\n';
    write(dragFixture);
    await until(() => rows().length === 2 && actors(content).some(actor =>
        actor.text === 'Nested note' && actor.has_allocation()), 'The drag fixture did not render');
    const [from, to] = rows();
    const note = ext._contentSection.box.get_children().find(actor =>
        actors(actor).some(child => child.text === 'Nested note'));
    ext._dnd.onDragBegin(from._todoIndex, 'Work', ext._file.read());
    try {
        ext._dnd.onDragMotion({targetActor: to});
        const [, expectedY] = note.get_transformed_position();
        assert(ext._dropLine.visible && Math.abs(ext._dropLine.y - expectedY - note.height) < 1,
            'The insertion line appeared before the target task’s nested bullet');
    } finally {
        ext._dnd.onDragEnd();
    }
    write(outline);
    await until(() => ext._file.read().raw === outline && !ext._file.pending,
        'The outline fixture did not return');
    click(rail, 'Category: Notes');
    assert(actors(content).some(actor => actor.text === 'Keep this reference') && rows().length === 0 &&
        read() === outline, 'A category containing only plain bullets must still render its list');
    console.log('Saved views test: plain bullets and checkbox descendants retain their outline');

    const categoryColors = () => ext._settings.get_value('category-colors').recursiveUnpack();
    const path = GLib.build_filenamev([GLib.get_home_dir(), 'second-todo.md']);
    const alternate = '## Personal\n- [ ] Alternate task\n';
    write(alternate, path);
    ext._settings.set_value('category-colors', new GLib.Variant('a{ss}', {Work: '#e01b24'}));
    assert(control(rail, 'Category: Work').get_style()?.includes('#e01b24'),
        'The first file did not show its color');
    ext._settings.set_string('todo-file-path', path);
    await until(() => ext._file.read().raw === alternate && !ext._file.pending &&
        control(rail, 'Category: Personal')?.mapped, 'Switching to the second file did not render it');
    assert(categoryColors().Work === '#e01b24', 'Opening a different file discarded the first file’s color');
    ext._settings.set_value('category-colors', new GLib.Variant('a{ss}',
        {...categoryColors(), Personal: '#3584e4'}));
    assert(control(rail, 'Category: Personal').get_style()?.includes('#3584e4'),
        'The second file did not show its color');
    ext._settings.set_string('todo-file-path', '');
    await until(() => ext._file.read().raw === outline && !ext._file.pending &&
        control(rail, 'Category: Work')?.mapped, 'Switching back did not render the first file');
    assert(control(rail, 'Category: Work').get_style()?.includes('#e01b24') &&
        categoryColors().Personal === '#3584e4', 'Switching back lost a category color');
    const withoutWork = outline.replace('## Work\n', '');
    write(withoutWork);
    await until(() => ext._file.read().raw === withoutWork && !ext._file.pending &&
        !control(rail, 'Category: Work'), 'The external heading removal did not reach the panel');
    assert(categoryColors().Work === '#e01b24' && categoryColors().Personal === '#3584e4',
        'An external heading removal changed category colors');
    console.log('Saved views test: file switches and external heading removal preserve category colors');

}

export function init() {
    testRun = testPanel().then(() => {
        console.log('SAVED_VIEWS_PANEL_OK');
        global.context.terminate();
    }).catch(error => {
        logError(error, 'Todo MD saved views panel test failed');
        global.context.terminate();
    });
}

export async function run() {
    await testRun;
}
