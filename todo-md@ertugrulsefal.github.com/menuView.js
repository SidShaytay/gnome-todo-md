import St from 'gi://St';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Storage from './storage.js';
import {Sidebar, makeIconButton} from './sidebar.js';
import {readSavedViews, selectSavedViewTasks} from './savedViews.js';
import {formColumn} from './panelForm.js';

// The popup menu: the header, side navigation and task rows.
export class MenuView {
    constructor(ext, onPreferences) {
        this._ext = ext;
        this._onPreferences = onPreferences;
        this._statusButtons = new Map();
    }

    _makeLayout(menu) {
        this._ext._contentSection = new PopupMenu.PopupMenuSection();
        this._ext._scrollWrapper = new St.ScrollView({
            style_class: 'todo-scroll',
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            hscrollbar_policy: St.PolicyType.NEVER,
            clip_to_allocation: true,
            x_expand: true,
        });
        this._ext._scrollWrapper.add_child(this._ext._contentSection.actor);
        const sidebar = new Sidebar({
            onNewCategory: () => this._openFirstCategory(),
            onNewFilter: () => this._ext._management.requestChange(() =>
                this._ext._savedViewPanel.open()),
            drag: {
                onBegin: (name, index) => this._ext._dnd.onCategoryDragBegin(name, index),
                onEnd: () => this._ext._dnd.onDragEnd(),
                onDrop: () => this._ext._dnd.onCategoryDrop(),
            },
        });
        this._ext._sidebar = sidebar;
        this.header = new St.BoxLayout({style_class: 'todo-menu-header', x_expand: true});
        this._title = new St.Label({style_class: 'todo-menu-title', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        this._title.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this.header.add_child(this._title);
        this._progressTrack = new St.BoxLayout({
            style_class: 'todo-progress-track', y_align: Clutter.ActorAlign.CENTER,
        });
        this.progressFill = new St.Widget({style_class: 'todo-progress-fill'});
        this._progressTrack.add_child(this.progressFill);
        this.header.add_child(this._progressTrack);
        this.progressCount = new St.Label({
            style_class: 'todo-progress-count',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.header.add_child(this.progressCount);
        this._addButton = new St.Button({
            label: '+ Add task',
            accessible_name: 'Add task',
            style_class: 'button todo-editor-button',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._addButton.connect('clicked', () => this._openTaskForm());
        this.header.add_child(this._addButton);
        this._preferencesButton = makeIconButton('Extension preferences',
            'preferences-system-symbolic', () => this._openPreferences());
        this.header.add_child(this._preferencesButton);
        this._reloadButton = makeIconButton('Reload Todo MD',
            'view-refresh-symbolic', () => this._ext.requestReload());
        this.header.add_child(this._reloadButton);
        this.updateReloadButton();
        this._body = new St.BoxLayout({style_class: 'todo-menu-body', x_expand: true});
        this._taskArea = new St.Widget({layout_manager: new Clutter.BinLayout(),
            clip_to_allocation: true, x_expand: true});
        this._taskArea.add_child(this._ext._scrollWrapper);
        this._body.add_child(sidebar.bar);
        this._body.add_child(this._taskArea);
        menu.box.add_child(this.header);
        this._notice = new St.Label({style_class: 'todo-action-notice', visible: false});
        this._notice.clutter_text.set_line_wrap(true);
        menu.box.add_child(this._notice);
        menu.box.add_child(this._body);
    }

    get width() {
        return Math.max(500, this._ext._settings.get_int('menu-width'));
    }

    resize() {
        this.closeTaskActions();
        if (!this._body) {
            return;
        }
        const width = this.width;
        const height = this._ext._settings.get_int('max-menu-height');
        this._ext._indicator.menu.box.set_style(`width: ${width}px; max-width: ${width}px;`);
        this._ext._scrollWrapper.set_style(`max-height: ${height}px;`);
        this._taskArea.set_style(`max-height: ${height}px;`);
        this._ext._sidebar.setMaxHeight(height);
    }

    _updateHeader(title, tasks, canAdd) {
        this._title.text = title;
        const total = tasks.length;
        const done = tasks.filter(task => task.done).length;
        const color = total === 0 ? 'neutral' : done === total ? 'green'
            : 3 * done < total ? 'red' : 3 * done < 2 * total ? 'orange' : 'yellow';
        this.progressCount.text = `${done}/${total}`;
        this.progressCount.accessible_name = `${done} of ${total} tasks completed`;
        this.progressFill.set_style_class_name(`todo-progress-fill todo-progress-${color}`);
        // A zero-width fill leaves the track exposed; distinguish a zero count from an empty list.
        this._progressTrack.set_style_class_name(total > 0 && done === 0
            ? 'todo-progress-track todo-progress-zero' : 'todo-progress-track');
        this.progressFill.set_width(total ? Math.round(44 * done / total) : 0);
        const editing = this._ext._management.actor !== null;
        const canResume = !editing && this._ext._tasks.hasDraft;
        this._addButton.label = canResume ? 'Resume draft' : '+ Add task';
        this._addButton.accessible_name = canResume ? 'Resume draft' : 'Add task';
        this._addButton.set_reactive((canAdd || canResume) && !editing);
        this._addButton.set_can_focus((canAdd || canResume) && !editing);
        this._preferencesButton.set_reactive(!editing);
        this._preferencesButton.set_can_focus(!editing);
        this._reloadButton.set_reactive(!editing);
        this._reloadButton.set_can_focus(!editing);
    }

    updateReloadButton() {
        this._reloadButton.visible = this._ext.canRequestReload;
    }

    _openTaskForm(fromStatus = false) {
        this._ext._tasks.openAdd(this._ext._activeCategory, this._ext._file.read(), fromStatus);
    }

    _openFirstCategory(origin = 'category-create') {
        this._ext._management.requestChange(() => this._ext._panel.open(null, origin));
    }

    _openPreferences() {
        this._ext._indicator.menu.close();
        this._onPreferences();
    }

    _retryFile() {
        if (!this._ext._file.pending) {
            this._ext._loadTodo({rewatch: true});
            this.refreshTodoMenu();
        }
    }

    _showStatus(title, description, actions, stackActions = false) {
        const row = new PopupMenu.PopupBaseMenuItem({
            activate: false, can_focus: false, reactive: false,
            style_class: 'todo-empty-row',
        });
        row.set_x_expand(true);
        const column = formColumn('todo-status-content');
        const addLabel = (text, styleClass) => {
            const label = new St.Label({text, style_class: styleClass});
            label.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
            label.clutter_text.set_line_wrap(true);
            column.add_child(label);
        };
        addLabel(title, 'todo-empty-title');
        if (description) {
            addLabel(description, 'todo-status-description');
        }
        const buttons = stackActions ? formColumn('todo-status-actions')
            : new St.BoxLayout({style_class: 'todo-status-actions'});
        for (const [index, [label, activate]] of actions.entries()) {
            const button = new St.Button({label, accessible_name: label, can_focus: true,
                style_class: 'button todo-editor-button'});
            if (index === 0) {
                button.add_style_class_name('todo-form-primary');
            }
            button.set_x_align(Clutter.ActorAlign.START);
            button.connect('clicked', activate);
            this._statusButtons.set(label, button);
            buttons.add_child(button);
        }
        column.add_child(buttons);
        row.add_child(column);
        this._ext._contentSection.addMenuItem(row);
    }

    _showContentStatus(todo, emptyDocument, rows, visibleSections) {
        const preferences = ['Open Preferences', () => this._openPreferences()];
        const create = ['Create your first category', () => this._openFirstCategory('first-category')];
        const add = [this._addButton.accessible_name, () => this._openTaskForm(true)];
        if (this._ext._file.waitingForContent) {
            this._showStatus('Loading tasks…', null, [preferences]);
        } else if (!todo.ok && todo.missing) {
            this._showStatus('Add your first task',
                'Saving a task creates your Markdown file. Start in General or create a category.',
                [add, create, preferences], true);
        } else if (!todo.ok) {
            this._showStatus('Could not read the todo file',
                'Check the path in Preferences and make sure the file is UTF-8 text.',
                [['Retry', () => this._retryFile()], preferences]);
        } else if (rows?.length === 0) {
            this._showStatus('No matching tasks', null,
                [['Show all tasks', () => this.switchTo(null)]]);
        } else if (emptyDocument) {
            this._showStatus('Add your first task', 'Start in General or create a category.',
                [add, create], true);
        } else if (!rows && visibleSections.every(section => section.rows.length === 0)) {
            this._showStatus('No tasks yet', visibleSections.length > 1
                ? 'Choose a category for your first task.' : 'Add the first task to this category.', [add]);
        } else {
            return false;
        }
        return true;
    }

    get taskActionsOpen() {
        return this._taskActions !== null && this._taskActions !== undefined;
    }

    toggleTaskActions(anchor, create) {
        const isOpen = this._taskActions?.anchor === anchor;
        this.closeTaskActions(isOpen);
        if (isOpen) {
            return;
        }

        const area = this._taskArea;
        if (!area.contains(anchor)) {
            return;
        }
        const listAdjustment = this._ext._scrollWrapper.vadjustment;
        const areaBox = area.get_allocation_box();
        const areaWidth = areaBox.x2 - areaBox.x1;
        const areaHeight = areaBox.y2 - areaBox.y1;
        const anchorBox = anchor.get_allocation_box();
        const anchorHeight = anchorBox.y2 - anchorBox.y1;
        const anchorTop = () => {
            let top = -listAdjustment.value;
            for (let actor = anchor; actor !== area; actor = actor.get_parent()) {
                top += actor.get_allocation_box().y1;
            }
            return top;
        };
        const anchorRight = () => {
            const [areaX] = area.get_transformed_position();
            const [x] = anchor.get_transformed_position();
            const [width] = anchor.get_transformed_size();
            const right = x + width - areaX;
            return right > 0 && right <= areaWidth ? right : areaWidth - 4;
        };
        const top = anchorTop();
        const width = Math.min(248, areaWidth - 8);
        const maxHeight = areaHeight - anchorHeight - 12;
        if (width <= 0 || maxHeight <= 0) {
            return;
        }
        const {content, first} = create(() => this.closeTaskActions(true));
        const layer = new St.Widget({layout_manager: new Clutter.FixedLayout(),
            x_expand: true, y_expand: true});
        const scroll = new St.ScrollView({
            style_class: 'todo-task-popover',
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            hscrollbar_policy: St.PolicyType.NEVER,
            clip_to_allocation: true,
            reactive: true,
        });
        scroll.add_child(content);
        layer.add_child(scroll);
        area.add_child(layer);
        const [, naturalHeight] = content.get_preferred_height(width - 12);
        const height = Math.min(maxHeight, naturalHeight + 12);
        const below = top + anchorHeight + 4;
        const maxX = areaWidth - width - 4;
        const maxY = areaHeight - height - 4;
        const oldScroll = listAdjustment.value;
        const shift = top < 4 ? top - 4 : Math.max(0, below - maxY);
        const targetScroll = Math.max(listAdjustment.lower, oldScroll + shift);
        const extraSpace = targetScroll + listAdjustment.page_size - listAdjustment.upper;

        const horizontalPosition = () => Math.max(4, Math.min(anchorRight() - width, maxX));
        const actions = {anchor, layer, scroll, placing: true, placementId: 0, alignId: 0, spacer: null,
            previousScroll: oldScroll, placedScroll: oldScroll};
        const setPosition = (x, y) => {
            if (x !== actions.x || y !== actions.y) {
                actions.x = x;
                actions.y = y;
                scroll.set_position(x, y);
            }
        };
        const align = () => {
            const [, anchorY] = anchor.get_transformed_position();
            const [, buttonHeight] = anchor.get_transformed_size();
            const [, areaY] = area.get_transformed_position();
            const y = Math.round(anchorY + buttonHeight - areaY + 4);
            if (y >= 4) {
                setPosition(Math.round(horizontalPosition()), y);
            }
        };
        setPosition(horizontalPosition(), below - (targetScroll - oldScroll));
        scroll.set_size(width, height);
        this._taskActions = actions;
        const queueAlignment = () => {
            if (actions.placing || actions.alignId) {
                return;
            }
            actions.alignId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                actions.alignId = 0;
                align();
                return GLib.SOURCE_REMOVE;
            });
        };
        area.connectObject('notify::allocation', queueAlignment, layer);
        anchor.connectObject('notify::allocation', queueAlignment, layer);
        const place = () => {
            listAdjustment.value = targetScroll;
            actions.placedScroll = listAdjustment.value;
            setPosition(horizontalPosition(), anchorTop() + anchorHeight + 4);
            actions.placementId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                actions.placementId = 0;
                align();
                actions.placing = false;
                first.grab_key_focus();
                return GLib.SOURCE_REMOVE;
            });
        };
        if (shift > 0 && extraSpace > 0) {
            // The last row needs scroll space below it for its menu.
            const spacer = new St.Widget({height: Math.ceil(extraSpace), reactive: false, can_focus: false});
            actions.spacer = spacer;
            const allocationId = spacer.connect('notify::allocation', () => {
                spacer.disconnect(allocationId);
                actions.placementId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    actions.placementId = 0;
                    place();
                    return GLib.SOURCE_REMOVE;
                });
            });
            this._ext._contentSection.box.add_child(spacer);
        } else {
            place();
        }
        global.stage.connectObject('notify::key-focus', () => {
            const focused = global.stage.get_key_focus();
            if (!focused || !content.contains(focused) || !focused.has_allocation()) {
                return;
            }
            const [, focusY] = focused.get_transformed_position();
            const [, viewportY] = scroll.get_transformed_position();
            const adjustment = scroll.vadjustment;
            if (focusY < viewportY) {
                adjustment.value += focusY - viewportY;
            } else if (focusY + focused.get_height() > viewportY + adjustment.page_size) {
                adjustment.value += focusY + focused.get_height() - viewportY - adjustment.page_size;
            }
        }, layer);
    }

    closeTaskActions(restoreFocus = false) {
        const actions = this._taskActions;
        if (!actions) {
            return;
        }
        this._taskActions = null;
        for (const id of [actions.placementId, actions.alignId]) {
            if (id) {
                GLib.Source.remove(id);
            }
        }
        actions.layer.destroy();
        const adjustment = this._ext._scrollWrapper.vadjustment;
        if (adjustment.value === actions.placedScroll) {
            adjustment.value = actions.previousScroll;
        }
        actions.spacer?.destroy();
        if (restoreFocus && actions.anchor.mapped) {
            actions.anchor.grab_key_focus();
        }
    }

    handlePanelEvent(event) {
        if (event.type() === Clutter.EventType.KEY_PRESS && !this.taskActionsOpen &&
            this._addButton?.reactive && !this._ext._management.actor) {
            const modifiers = event.get_state() & Clutter.ModifierType.MODIFIER_MASK
                & ~(Clutter.ModifierType.LOCK_MASK | Clutter.ModifierType.MOD2_MASK);
            const key = event.get_key_symbol();
            if (modifiers === Clutter.ModifierType.CONTROL_MASK &&
                (key === Clutter.KEY_n || key === Clutter.KEY_N)) {
                this._openTaskForm();
                return true;
            }
        }
        if (!this._taskActions) {
            return false;
        }
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN ||
            type === Clutter.EventType.SCROLL) {
            const source = event.get_source();
            const {anchor, scroll} = this._taskActions;
            if (source && !anchor.contains(source) && !scroll.contains(source)) {
                this.closeTaskActions();
            }
        }
        return false;
    }

    categoryNames() {
        const todo = this._ext._file.read();
        if (!todo.ok || this._ext._file.waitingForContent) {
            return null;
        }
        return Storage.parseDocument(todo.raw).categories.map(({name}) => name);
    }

    showManagement(actor) {
        this.showNotice('');
        this._taskArea.add_child(actor);
        this.refreshTodoMenu();
    }

    finishManagement({category, filter, focus}) {
        if (category !== undefined) {
            this._ext._activeCategory = category;
            this._ext._activeViewId = filter;
        }
        this.refreshTodoMenu();
        if (focus === 'first-category') {
            const status = this._statusButtons.get('Create your first category');
            (status ?? this._ext._sidebar.newCategoryButton).grab_key_focus();
        } else if (focus?.add) {
            const status = focus.fromStatus ? this._statusButtons.get(this._addButton.accessible_name) : null;
            (status ?? this._addButton).grab_key_focus();
        } else if (focus?.task) {
            const {task, key} = focus;
            const row = this._ext._contentSection.box.get_children().find(actor =>
                actor._todoIndex === task.index && actor._todoRaw === task.raw);
            if (row) {
                row._todoRestoreEditorFocus(key);
            } else {
                this._ext._sidebar.focusSelection();
            }
        } else {
            this._ext._sidebar.restoreManagementFocus(focus);
        }
    }

    showNotice(text) {
        this._notice.text = text;
        this._notice.visible = !!text;
    }

    refreshAfterAction(index, removed) {
        const taskRows = () => this._ext._contentSection.box.get_children()
            .filter(row => row._todoIndex !== undefined);
        const position = taskRows().findIndex(row => row._todoIndex === index);
        this.refreshTodoMenu();
        // Deletion shifts source line numbers. Filtered tasks can also disappear.
        const rows = taskRows();
        const same = !removed && rows.find(row => row._todoIndex === index);
        const target = same || rows[Math.min(position, rows.length - 1)];
        if (target) {
            target.grab_key_focus();
        } else {
            this._ext._sidebar.focusSelection();
        }
    }

    switchTo(categoryName) {
        this.showNotice('');
        this._ext._activeCategory = categoryName;
        this._ext._activeViewId = null;
        // Scroll position is not reset: the persistent wrapper keeps it.
        this.refreshTodoMenu();
        this._ext._sidebar.focusSelection();
    }

    switchToSavedView(id) {
        this.showNotice('');
        this._ext._activeCategory = null;
        this._ext._activeViewId = id;
        this.refreshTodoMenu();
        this._ext._sidebar.focusSelection();
    }

    refreshTodoMenu() {
        this.closeTaskActions();
        const todo = this._ext._file.read();
        // The monitor compares against this so our own writes do not rebuild.
        this._ext._file.noteShown();
        const doc = Storage.parseDocument(todo.raw);
        const sections = Storage.renderSections(doc);
        const emptyDocument = Storage.hasNoCategories(doc);
        const colors = this._ext._settings.get_value('category-colors').recursiveUnpack();
        const colorsAreAuthoritative = todo.ok && !this._ext._file.pending;
        const prunedColors = colorsAreAuthoritative
            ? Storage.prunedColorsForDocument(colors, doc)
            : colors;
        // The successful write can refresh synchronously before the actors are detached.
        if (colorsAreAuthoritative && prunedColors !== colors) {
            this._ext._settings.set_value('category-colors',
                GLib.Variant.new('a{ss}', prunedColors));
        }

        const views = readSavedViews(this._ext._settings);
        const activeView = views.find(view => view.id === this._ext._activeViewId);
        if (this._ext._activeViewId !== null && !activeView) {
            this._ext._activeViewId = null;
            this._ext._activeCategory = null;
        }
        const menu = this._ext._indicator.menu;
        if (!this._body) {
            this._makeLayout(menu);
            this.resize();
        }
        const previousAction = [...this._statusButtons].find(([, button]) => button.has_key_focus())?.[0];

        const ALL_TAB = null;
        if (this._ext._activeCategory === undefined) {
            this._ext._activeCategory = ALL_TAB;
        }
        if (this._ext._activeCategory !== ALL_TAB
            && !sections.some(section => section.name === this._ext._activeCategory)) {
            this._ext._activeCategory = ALL_TAB;
        }
        const sidebar = this._ext._sidebar;
        sidebar.refill({
            sections: emptyDocument ? [] : sections,
            colors: prunedColors,
            category: this._ext._activeCategory,
            filters: views,
            filterId: this._ext._activeViewId,
            editing: this._ext._management.target,
            managementOpen: this._ext._management.actor !== null,
            onSelect: name => this._ext._management.requestChange(() => this.switchTo(name), {navigation: true}),
            onCategoryActions: name => this._ext._management.requestChange(() =>
                this._ext._panel.open(name)),
            onCategoryContext: name => this._ext._management.requestChange(() => {
                this.switchTo(name);
                this._ext._panel.open(name);
            }),
            onFilter: id => this._ext._management.requestChange(() => this.switchToSavedView(id), {navigation: true}),
            onFilterActions: () => this._ext._management.requestChange(() =>
                this._ext._savedViewPanel.open(this._ext._activeViewId)),
        });
        const waiting = this._ext._file.waitingForContent;
        sidebar.setCategoryCreation(!waiting && (todo.ok || todo.missing), emptyDocument);

        const contentSection = this._ext._contentSection;
        const visibleSections = emptyDocument ? [] : this._ext._activeCategory === ALL_TAB
            ? sections : sections.filter(section => section.name === this._ext._activeCategory);
        const filteredRows = activeView ? selectSavedViewTasks(sections, activeView) : null;
        this._updateHeader(activeView?.name ?? this._ext._activeCategory ?? 'All tasks',
            filteredRows ? filteredRows.map(({task}) => task)
                : visibleSections.flatMap(({tasks}) => tasks),
            !waiting && (todo.ok || todo.missing));
        this._ext._savedViewPanel.updateCategories(todo.ok && !this._ext._file.waitingForContent
            ? doc.categories.map(({name}) => name) : null);

        // Row callbacks capture the document, including its path epoch. Date labels
        // can change at midnight even if the Markdown is unchanged.
        const rowKey = JSON.stringify([this._ext._activeCategory, activeView, prunedColors,
            this.width, Storage.localDateString()]);
        const reuse = todo.ok && !waiting && this._rows?.raw === todo.raw &&
            this._rows.epoch === todo.epoch && this._rows.key === rowKey;
        this._ext._management.unlockTaskFocus();
        if (reuse && this._ext._focusIndex === -1) {
            this._ext._management.lockTaskFocus();
            return;
        }
        this._rows = null;
        this._statusButtons.clear();
        contentSection.removeAll();
        const focusTarget = this._ext._focusIndex;
        this._ext._focusIndex = -1;
        if (this._showContentStatus(todo, emptyDocument, filteredRows, visibleSections)) {
            this._ext._management.lockTaskFocus();
            if (!this._ext._management.actor) {
                const action = this._statusButtons.get(previousAction);
                if (action) {
                    action.grab_key_focus();
                } else if (previousAction || focusTarget !== -1) {
                    sidebar.focusSelection();
                }
            }
            return;
        }
        if (previousAction && !this._ext._management.actor) {
            sidebar.focusSelection();
        }
        this._rows = {raw: todo.raw, epoch: todo.epoch, key: rowKey};
        if (filteredRows) {
            this._showSavedView(filteredRows, prunedColors, todo, focusTarget);
            this._ext._management.lockTaskFocus();
            return;
        }

        let focusRow = null;

        for (const section of visibleSections) {
            const header = new PopupMenu.PopupBaseMenuItem(
                {activate: false, can_focus: false});
            const label = new St.Label({
                text: section.name,
                style_class: 'todo-category-header',
                y_align: Clutter.ActorAlign.CENTER,
            });
            // Fixed ellipsize; a long name must not widen the menu.
            label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
            const colorCss = Storage.categoryColorCss(section.name, prunedColors);
            const headerStyle
                = `max-width: ${this.width}px;`;
            label.set_style(headerStyle + (colorCss || ''));
            label.set_x_expand(true);
            header.add_child(label);

            header.set_x_expand(true);
            contentSection.addMenuItem(header);

            for (const item of section.rows) {
                if (item.type === 'bullet') {
                    contentSection.addMenuItem(this._ext._rowFactory.makeBulletRow(item));
                    continue;
                }
                const taskRow = this._addTaskRow(item, section.name, prunedColors, todo);
                if (item.index === focusTarget) {
                    focusRow = taskRow;
                }
            }
        }

        if (focusRow) {
            focusRow.grab_key_focus();
        }
        this._ext._management.lockTaskFocus();
    }

    _showSavedView(rows, colors, todo, focusTarget) {
        let focusRow = null;
        for (const {task, categoryName} of rows) {
            const taskRow = this._addTaskRow(task, categoryName, colors, todo, true);
            if (task.index === focusTarget) {
                focusRow = taskRow;
            }
        }
        if (focusRow) {
            focusRow.grab_key_focus();
        } else if (focusTarget !== -1) {
            this._ext._sidebar.focusSelection();
        }
    }

    _addTaskRow(task, categoryName, colors, todo, inSavedView = false) {
        const row = this._ext._rowFactory.makeTaskRow(task, categoryName, colors, todo, inSavedView);
        row.set_x_expand(true);
        this._ext._contentSection.addMenuItem(row);
        return row;
    }
}
