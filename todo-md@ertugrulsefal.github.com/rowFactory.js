import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import Atk from 'gi://Atk';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';

import * as Storage from './storage.js';
import {setVerticalOrientation} from './compat.js';
import {formColumn} from './panelForm.js';
import {getTaskReminderSummary} from './reminders.js';
import {getTaskRepeatSummary} from './repeat.js';

const TAG_LABELS = {
    start: 'Start date',
    due: 'Due date',
    notify: 'Reminders',
    repeat: 'Repeat',
};

function dateLabel(task, key) {
    const {status, date, time} = key === 'start'
        ? Storage.getTaskStart(task.raw)
        : Storage.getTaskDue(task.raw);
    if (status === 'absent') {
        return null;
    }
    if (status === 'invalid') {
        return `Invalid ${TAG_LABELS[key].toLowerCase()}`;
    }
    if (status === 'duplicate') {
        return `Multiple ${key} tags`;
    }
    if (key === 'start') {
        const due = Storage.getTaskDue(task.raw);
        return due.status === 'valid' && date > due.date
            ? `Start is after due date · ${date}` : `Starts ${date}`;
    }
    const display = time ? `${date} at ${time}` : date;
    if (task.done) {
        return `Due ${display}`;
    }

    // Compare calendar dates as UTC midnights so DST does not change the day count.
    const todayDay = Date.parse(`${Storage.localDateString()}T00:00:00Z`);
    const days = (Date.parse(`${date}T00:00:00Z`) - todayDay) / 86_400_000;
    if (days < 0) {
        return `Overdue · ${display}`;
    }
    if (days === 0) {
        return `Due today · ${display}`;
    }
    if (days === 1) {
        return `Due tomorrow · ${display}`;
    }
    return days <= 7 ? `Due in ${days} days · ${display}` : `Due ${display}`;
}

function editorButton(label, callback, accessibleName = label) {
    const button = new St.Button({label, accessible_name: accessibleName, can_focus: true,
        style_class: 'button todo-editor-button'});
    button.connect('clicked', callback);
    return button;
}

// Cap an actor's width to the `menu-width` setting (also used by extension.js).
export function capWidth(actor, menuWidth) {
    actor.set_style(`max-width: ${menuWidth}px;`);
}

function setListIndent(actor, indent) {
    // Keep enough space for labels even with deeply nested lists.
    const columns = Math.min(Storage.indentationColumns(indent ?? ''), 8);
    const edge = actor.get_text_direction() === Clutter.TextDirection.RTL ? 'right' : 'left';
    actor.set_style(`padding-${edge}: ${columns * 7}px;`);
}

// Row builders: task rows, inline add/edit entries.
// Callbacks are injected; this module keeps no extension state.
export class RowFactory {
    constructor({menuWidth, onToggle, onToggleStar, onEdit, onEditTag, onTaskActions, onDelete, onMove, onMoveCategory,
        onCopyMarkdown, onPasteMarkdown, onDragBegin,
        onDragEnd, onDrop}) {
        this._menuWidth = menuWidth;
        this._onToggle = onToggle;
        this._onToggleStar = onToggleStar;
        this._onEdit = onEdit;
        this._onEditTag = onEditTag;
        this._onTaskActions = onTaskActions;
        this._onDelete = onDelete;
        this._onMove = onMove;
        this._onMoveCategory = onMoveCategory;
        this._onCopyMarkdown = onCopyMarkdown;
        this._onPasteMarkdown = onPasteMarkdown;
        this._onDragBegin = onDragBegin;
        this._onDragEnd = onDragEnd;
        this._onDrop = onDrop;
    }

    makeBulletRow({text, indent, index}) {
        const row = new PopupMenu.PopupBaseMenuItem({activate: false, can_focus: false,
            reactive: false, hover: false});
        const line = new St.BoxLayout({style_class: 'todo-task-first-line', x_expand: true});
        setListIndent(line, indent);
        const marker = new St.Bin({style_class: 'todo-bullet-marker', y_align: Clutter.ActorAlign.CENTER,
            child: new St.Label({text: '•', x_align: Clutter.ActorAlign.CENTER})});
        const label = this.makeEditorLabel(text, 'todo-text');
        label.set_y_align(Clutter.ActorAlign.CENTER);
        line.add_child(marker);
        line.add_child(label);
        row._todoBulletIndex = index;
        row.accessible_role = Atk.Role.LIST_ITEM;
        row.label_actor = label;
        row.add_child(line);
        return row;
    }

    makeTaskRow(task, categoryName, colors, snapshot, inSavedView = false) {
        const index = task.index;
        // Shell binds hover to keyboard focus by default, even under an open task menu.
        const row = new PopupMenu.PopupBaseMenuItem({hover: false});
        // The Shell hands back actors during a drag, so the row carries its identity.
        row._todoIndex = index;
        row._todoCategory = categoryName;
        row._todoRaw = task.raw;
        const details = [
            ['start', dateLabel(task, 'start')],
            ['due', dateLabel(task, 'due')],
            ['notify', getTaskReminderSummary(task.raw)],
            ['repeat', getTaskRepeatSummary(task.raw)],
        ].filter(([, text]) => text !== null);
        const categoryHint = inSavedView ? `Category: ${categoryName || 'Unnamed category'}` : '';
        const {lines, firstLine, buttons} = this.makeTagLines(row, details, task, snapshot, categoryHint);
        setListIndent(lines, task.indent);
        const label = new St.Label({
            text: task.text,
            style_class: task.done ? 'todo-text todo-done' : 'todo-text',
            // The row's icon buttons are taller than the text.
            y_align: Clutter.ActorAlign.CENTER,
        });
        // Truncate rather than widen the menu.
        this.capWidth(label);
        label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);

        // Only PopupSwitchMenuItem has checkAccessibleState.
        row.accessible_role = Atk.Role.CHECK_MENU_ITEM;
        row.label_actor = label;
        if (task.done) {
            row.add_accessible_state(Atk.StateType.CHECKED);
        }
        // Fixed-size checkbox area: checking a task must not widen the row.
        const hexColor = Storage.categoryColorHex(categoryName, colors);
        const checkBox = new St.Bin({
            style_class: task.done ? 'todo-check todo-check-done' : 'todo-check',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (task.done) {
            const mark = new St.Icon({
                icon_name: 'object-select-symbolic',
                style_class: 'todo-check-icon',
            });
            if (hexColor) {
                mark.set_style(`color: ${Storage.checkMarkColor(hexColor)};`);
            }
            checkBox.set_child(mark);
        }
        if (task.done && hexColor) {
            checkBox.set_style(
                `background-color: ${hexColor}; border-color: transparent;`);
        }
        firstLine.add_child(checkBox);

        if (task.done) {
            // St.Label does not honour CSS opacity.
            label.opacity = 190;
        }

        const overflow = new St.Button({
            style_class: 'todo-icon-button button',
            accessible_name: 'Task actions',
            can_focus: true,
            child: new St.Icon({
                icon_name: 'view-more-symbolic',
                style_class: 'system-status-icon todo-more-icon',
            }),
        });
        overflow.connect('clicked', () => this._onTaskActions(overflow,
            close => this._makeTaskActions(task, details, snapshot, close)));

        if (inSavedView) {
            label.set_x_expand(true);
            label.set_x_align(Clutter.ActorAlign.START);
            firstLine.add_child(label);
        } else {
            const title = new St.Button({
                child: label,
                accessible_name: task.text,
                can_focus: false,
                x_expand: true,
                y_expand: true,
                style_class: 'todo-task-title-target',
            });
            label.set_x_expand(true);
            this._enableReorder(row, title, task, categoryName, snapshot);
            firstLine.add_child(title);
        }
        const star = this.makeStarButton(task, snapshot);
        firstLine.add_child(star);
        firstLine.add_child(overflow);
        this._connectTaskFocus(row, [...buttons, star, overflow]);
        row._todoRestoreEditorFocus = key => {
            const position = details.findIndex(([tag]) => key === tag);
            (buttons[position] ?? overflow).grab_key_focus();
        };

        row.connect('activate', () => {
            this._onToggle(task, snapshot);
        });
        return row;
    }

    _makeTaskActions(task, details, snapshot, close) {
        const content = formColumn('todo-task-popover-content');
        const choices = formColumn('todo-task-popover-choices');
        content.add_child(choices);
        const action = (label, activate, summary = '', group = choices) => {
            const row = new St.BoxLayout({x_expand: true, style_class: 'todo-form-choice-content'});
            const name = new St.Label({text: label, x_expand: true});
            name.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
            row.add_child(name);
            if (summary) {
                row.add_child(this.makeEditorLabel(summary, 'todo-form-value'));
            }
            const button = new St.Button({
                child: row,
                accessible_name: summary ? `${label}: ${summary}` : label,
                can_focus: true,
                x_expand: true,
                style_class: 'button todo-form-choice todo-task-action',
            });
            button.connect('clicked', activate);
            group.add_child(button);
            return button;
        };
        const edit = action('Edit Task', () => {
            close();
            this._onEdit(task, snapshot);
        });
        const addSeparator = () => choices.add_child(new St.Widget({
            style_class: 'todo-task-action-divider',
            reactive: false,
            can_focus: false,
        }));
        addSeparator();
        for (const [key, label] of Object.entries(TAG_LABELS)) {
            const detail = details.find(([name]) => name === key)?.[1];
            const configured = detail !== undefined;
            const name = key === 'notify' && !configured ? 'reminder' : label.toLowerCase();
            action(`${configured ? 'Edit' : 'Add'} ${name}`, () => {
                close();
                this._onEditTag(task, snapshot, key, true);
            }, detail ?? '');
        }
        addSeparator();
        const destinations = Storage.taskMoveCategories(snapshot.raw, task.index);
        if (destinations.length > 0) {
            const destinationMenu = formColumn('todo-task-popover-choices');
            destinationMenu.hide();
            content.add_child(destinationMenu);
            const back = action('Back to task actions', () => {
                destinationMenu.hide();
                choices.show();
                move.grab_key_focus();
            }, '', destinationMenu);
            for (const destination of destinations) {
                action(destination ? `Move to “${destination}”` : 'Move to unnamed category', () => {
                    close();
                    this._onMoveCategory(task, snapshot, destination);
                }, '', destinationMenu);
            }
            const move = action('Move to category', () => {
                choices.hide();
                destinationMenu.show();
                back.grab_key_focus();
            });
        }

        action('Copy task as Markdown', () => {
            close();
            this._onCopyMarkdown(task, snapshot);
        });
        action('Paste Markdown below', () => {
            close();
            this._onPasteMarkdown(task, snapshot);
        });

        const confirmation = formColumn();
        confirmation.hide();
        confirmation.add_child(new St.Label({text: 'Delete this task?', style_class: 'todo-form-label'}));
        confirmation.add_child(this.makeEditorLabel(task.text));
        const confirmActions = new St.BoxLayout({style_class: 'todo-editor-actions'});
        const cancel = editorButton('Keep task', () => {
            confirmation.hide();
            choices.show();
            remove.grab_key_focus();
        }, 'Cancel task deletion');
        confirmActions.add_child(cancel);
        const confirm = editorButton('Delete Task', () => {
            close();
            this._onDelete(task.index, snapshot);
        }, 'Confirm delete task');
        confirm.add_style_class_name('todo-action-danger');
        confirmActions.add_child(confirm);
        confirmation.add_child(confirmActions);
        content.add_child(confirmation);
        const remove = action('Delete Task', () => {
            choices.hide();
            confirmation.show();
            cancel.grab_key_focus();
        });
        remove.add_style_class_name('todo-action-danger');
        return {content, first: edit};
    }

    _enableReorder(row, title, task, categoryName, snapshot) {
        const {index} = task;
        const toggle = () => this._onToggle(task, snapshot);
        title._delegate = {
            getDragActor: () => new Clutter.Clone({source: row}),
            getDragActorSource: () => row,
        };
        const draggable = DND.makeDraggable(title, {manualMode: true});
        const startGesture = draggable.startGesture;
        if (startGesture) {
            title.connect('clicked', toggle);
            const hold = new Clutter.LongPressGesture({required_button: 1});
            // The two gestures observe the same press. The hold starts the drag.
            hold.can_not_cancel(startGesture);
            hold.connect('recognize', () => startGesture.start_drag(hold.get_point_event(0)));
            title.add_action(hold);
        } else {
            const hold = new Clutter.ClickAction();
            // ClickAction consumes the release before St.Button can emit clicked.
            hold.connect('clicked', action => {
                if (action.get_button() <= 1) {
                    toggle();
                }
            });
            let press = null;
            title.connect('captured-event', (_actor, event) => {
                if (event.type() === Clutter.EventType.BUTTON_PRESS ||
                    event.type() === Clutter.EventType.TOUCH_BEGIN) {
                    press = [...event.get_coords(), event.get_time(),
                        event.get_event_sequence(), event.get_device()];
                }
                return Clutter.EVENT_PROPAGATE;
            });
            hold.connect('long-press', (action, _actor, state) => {
                if (state === Clutter.LongPressState.QUERY) {
                    return !!press && action.get_button() <= 1;
                }
                if (state === Clutter.LongPressState.ACTIVATE && press) {
                    action.release();
                    draggable.startDrag(...press);
                }
                return false;
            });
            title.add_action(hold);
        }
        draggable.connect('drag-begin', () => this._onDragBegin(index, categoryName, snapshot));
        draggable.connect('drag-end', () => this._onDragEnd());

        // true lets the Shell finish the drag (destroy the drag actor, pop the
        // modal grab, emit drag-end); false snaps the row back.
        row.acceptDrop = () => this._onDrop(index, categoryName) === true;

        // Alt+↑/↓; the row's own handler ignores modified presses, so they reach us.
        row.connect('key-press-event', (_actor, event) => {
            if ((event.get_state() & Clutter.ModifierType.MOD1_MASK) === 0) {
                return Clutter.EVENT_PROPAGATE;
            }
            const symbol = event.get_key_symbol();
            if (symbol !== Clutter.KEY_Up && symbol !== Clutter.KEY_Down) {
                return Clutter.EVENT_PROPAGATE;
            }
            this._onMove(index, categoryName,
                symbol === Clutter.KEY_Up ? 'up' : 'down', snapshot);
            return Clutter.EVENT_STOP;
        });
    }

    makeTagLines(row, details, task, snapshot, categoryHint) {
        const lines = new St.BoxLayout({x_expand: true, style_class: 'todo-task-details'});
        setVerticalOrientation(lines, Clutter.Orientation.VERTICAL);
        const firstLine = new St.BoxLayout({style_class: 'todo-task-first-line'});
        lines.add_child(firstLine);
        const buttons = details.map(([key, text]) => {
            const detail = this.makeEditorLabel(text);
            const button = new St.Button({
                child: detail,
                style_class: `todo-task-tag todo-tag-${key}`,
                x_align: Clutter.ActorAlign.START,
                can_focus: true,
                accessible_name: `Edit ${TAG_LABELS[key].toLowerCase()}: ${text}`,
            });
            button.connect('clicked', () => this._onEditTag(task, snapshot, key));
            return button;
        });
        for (const button of buttons) {
            lines.add_child(button);
        }
        if (categoryHint) {
            lines.add_child(this.makeEditorLabel(categoryHint, 'todo-view-row-category'));
        }
        row.add_child(lines);
        // Atk.Action exposes a different set_description on some row accessibles.
        Atk.Object.prototype.set_description.call(row.get_accessible(), [
            ...details.map(([, text]) => text), categoryHint,
        ].filter(Boolean).join('. '));
        return {lines, firstLine, buttons};
    }

    _connectTaskFocus(row, buttons) {
        // St skips the children of a widget that is itself focusable.
        const modifiers = Clutter.ModifierType.MODIFIER_MASK
            & ~(Clutter.ModifierType.LOCK_MASK | Clutter.ModifierType.MOD2_MASK);
        row.connect('key-press-event', (_actor, event) => {
            if (row.has_key_focus() && event.get_key_symbol() === Clutter.KEY_Tab
                && (event.get_state() & modifiers) === 0) {
                buttons[0].grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        for (const [index, button] of buttons.entries()) {
            button.connect('key-press-event', (_actor, event) => {
                const key = event.get_key_symbol();
                const state = event.get_state() & modifiers;
                const backwards = (key === Clutter.KEY_Tab && state === Clutter.ModifierType.SHIFT_MASK)
                    || (key === Clutter.KEY_ISO_Left_Tab
                        && (state === 0 || state === Clutter.ModifierType.SHIFT_MASK));
                if (backwards) {
                    (buttons.slice(0, index).findLast(actor => actor.mapped) ?? row).grab_key_focus();
                    return Clutter.EVENT_STOP;
                }
                const next = buttons.slice(index + 1).find(actor => actor.mapped);
                if (key === Clutter.KEY_Tab && state === 0 && next) {
                    next.grab_key_focus();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
        }
    }

    makeStarButton(task, snapshot) {
        const {status} = Storage.getTaskStarred(task.raw);
        const activate = () => this._onToggleStar(task, snapshot);
        if (status === 'duplicate' || status === 'invalid') {
            const warning = status === 'duplicate' ? 'Multiple starred tags' : 'Invalid starred tag';
            return editorButton(warning, activate, `${warning}. Set one star tag.`);
        }
        const starred = status === 'valid';
        const button = new St.Button({
            style_class: 'todo-icon-button button',
            accessible_name: starred ? 'Remove star' : 'Add star',
            can_focus: true,
            child: new St.Icon({
                icon_name: starred ? 'starred-symbolic' : 'non-starred-symbolic',
                style_class: 'system-status-icon',
            }),
        });
        button.connect('clicked', activate);
        return button;
    }

    // Cap to menu-width: typing must not widen the menu.
    capWidth(actor) {
        capWidth(actor, this._menuWidth());
    }

    makeEditorLabel(text, styleClass = 'todo-task-detail') {
        const label = new St.Label({text, style_class: styleClass});
        this.capWidth(label);
        label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        return label;
    }
}
