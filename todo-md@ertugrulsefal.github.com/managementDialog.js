import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {setVerticalOrientation} from './compat.js';

const BLUR_NAME = 'todo-management-blur';

export class ManagementDialog {
    constructor(ext) {
        this._ext = ext;
        this.actor = null;
        this.target = null;
        this._taskFocus = [];
        this._discardFocusIdleId = 0;
    }

    open({title, form, entry, origin, target = null, isDirty, save, remove, prompt,
        saveLabel = target ? 'Save' : 'Create', formActions = null, taskDraft = null}) {
        if (this.actor) {
            form.destroy();
            formActions?.destroy();
            return false;
        }

        this._origin = origin;
        this._isDirty = isDirty;
        this._taskDraft = taskDraft;
        this.target = target;
        let focusEntry = entry;
        entry.connect('destroy', () => (focusEntry = null));
        const actor = new St.BoxLayout({style_class: 'todo-management-overlay',
            reactive: true, x_expand: true, y_expand: true});
        setVerticalOrientation(actor, Clutter.Orientation.VERTICAL);
        this.actor = actor;

        const card = new St.BoxLayout({style_class: 'todo-management-card', x_expand: true});
        setVerticalOrientation(card, Clutter.Orientation.VERTICAL);
        actor.add_child(card);

        const heading = new St.Label({text: title, style_class: 'todo-management-title'});
        heading.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        card.add_child(heading);

        const scroll = new St.ScrollView({
            style_class: 'todo-management-scroll',
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            hscrollbar_policy: St.PolicyType.NEVER,
            clip_to_allocation: true,
        });
        const body = new St.BoxLayout({style_class: 'todo-management-content', x_expand: true});
        setVerticalOrientation(body, Clutter.Orientation.VERTICAL);
        body.add_child(form);
        const confirmation = new St.Label();
        confirmation.clutter_text.set_line_wrap(true);
        confirmation.hide();
        body.add_child(confirmation);
        const error = new St.Label({style_class: 'todo-editor-message'});
        error.clutter_text.set_line_wrap(true);
        error.hide();
        scroll.add_child(body);
        card.add_child(scroll);
        card.add_child(error);

        const actions = new St.BoxLayout({style_class: 'todo-management-actions',
            x_align: Clutter.ActorAlign.END});
        card.add_child(actions);
        if (formActions) {
            formActions.set_x_align(Clutter.ActorAlign.END);
            card.add_child(formActions);
        }
        const addButton = (label, activate) => {
            const button = new St.Button({label, accessible_name: label, can_focus: true,
                style_class: 'button todo-editor-button'});
            button.connect('clicked', activate);
            actions.add_child(button);
            return button;
        };
        const apply = result => {
            if (result.error) {
                error.text = result.error;
                error.show();
                if (result.field) {
                    taskDraft?.focus(result.field);
                }
            } else {
                this.close(result.returnTo);
            }
        };
        taskDraft?.onCalendarState(label => {
            heading.text = label ?? title;
            actions.visible = !label;
            if (label) {
                card.add_style_class_name('todo-calendar-view');
                scroll.vadjustment.value = scroll.vadjustment.lower;
            } else {
                card.remove_style_class_name('todo-calendar-view');
            }
            error.hide();
        });
        const perform = async action => {
            if (this._saving) {
                return;
            }
            this._saving = true;
            try {
                const outcome = action();
                const result = outcome instanceof Promise ? await outcome : outcome;
                if (this.actor === actor) {
                    apply(result);
                }
            } catch (failure) {
                logError(failure, 'Todo MD could not save');
                if (this.actor === actor) {
                    apply({error: 'Could not save the todo file. Your draft is still here.'});
                }
            } finally {
                if (this.actor === actor) {
                    this._saving = false;
                }
            }
        };
        actor.connect('captured-event', () => this._saving ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE);
        const saveAction = () => perform(save);
        const showEditor = () => {
            const cancel = () => {
                if (taskDraft && isDirty()) {
                    showConfirmation('Discard task draft?', 'Your unsaved task changes will be lost.',
                        'Keep editing', 'Discard draft', () => {
                            taskDraft.discard();
                            this.close();
                        }, () => {
                            showEditor();
                            focusEntry?.grab_key_focus();
                        });
                    return;
                }
                taskDraft?.discard();
                this.close();
            };
            this._escape = () => {
                if (!taskDraft?.escape()) {
                    cancel();
                }
            };
            heading.text = title;
            form.show();
            confirmation.hide();
            error.hide();
            actions.destroy_all_children();
            if (save) {
                addButton('Cancel', cancel);
            }
            let deleteButton = null;
            if (remove) {
                deleteButton = addButton('Delete', () => showConfirmation('Confirm deletion',
                    prompt, 'Cancel', 'Delete', () => perform(remove), restoreDeleteFocus));
                deleteButton.add_style_class_name('todo-action-danger');
            }
            if (save) {
                addButton(saveLabel, saveAction).add_style_class_name('todo-form-primary');
            }
            actions.visible = !!save;
            formActions?.show();
            return deleteButton;
        };
        const restoreDeleteFocus = () => showEditor().grab_key_focus();
        const showConfirmation = (label, text, cancelLabel, confirmLabel, confirm, cancelAction) => {
            this._escape = cancelAction;
            heading.text = label;
            confirmation.text = text;
            form.hide();
            error.hide();
            confirmation.show();
            actions.destroy_all_children();
            actions.show();
            formActions?.hide();
            const cancel = addButton(cancelLabel, this._escape);
            addButton(confirmLabel, confirm).add_style_class_name('todo-action-danger');
            cancel.grab_key_focus();
        };
        this._confirmDiscard = proceed => {
            taskDraft?.closeCalendar();
            const previousFocus = global.stage.get_key_focus();
            showConfirmation('Discard changes?',
                'Your changes will be lost if you leave this editor.', 'Keep editing', 'Discard', () => {
                    this._taskDraft?.discard();
                    this.destroy();
                    proceed();
                    this._restoreSidebarFocusAfterDiscard();
                }, () => {
                    showEditor();
                    if (previousFocus?.mapped && form.contains(previousFocus)) {
                        previousFocus.grab_key_focus();
                    } else {
                        (focusEntry ?? formActions?.get_first_child())?.grab_key_focus();
                    }
                });
        };

        if (save) {
            entry.connect('key-release-event', (_entry, event) => {
                if (event.get_key_symbol() !== Clutter.KEY_Return) {
                    return Clutter.EVENT_PROPAGATE;
                }
                saveAction();
                return Clutter.EVENT_STOP;
            });
        }
        showEditor();

        const focusSignal = global.stage.connect('notify::key-focus', () => {
            const focused = global.stage.get_key_focus();
            if (!focused || !body.contains(focused) || !focused.has_allocation()) {
                return;
            }
            let top = 0;
            for (let child = focused; child !== scroll; child = child.get_parent()) {
                top += child.get_allocation_box().y1;
            }
            const adjustment = scroll.vadjustment;
            const bottom = top + focused.get_height();
            if (top < adjustment.value) {
                adjustment.value = top;
            } else if (bottom > adjustment.value + adjustment.page_size) {
                adjustment.value = bottom - adjustment.page_size;
            }
        });
        actor.connect('destroy', () => global.stage.disconnect(focusSignal));
        this._ext._scrollWrapper.add_effect_with_name(BLUR_NAME,
            new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR, radius: 5, brightness: 0.9}));
        this._ext._menu.showManagement(actor);
        if (!taskDraft?.focus()) {
            entry.grab_key_focus();
        }
        return true;
    }

    escape() {
        if (!this._saving) {
            this._escape();
        }
    }

    requestChange(proceed, {navigation = false} = {}) {
        if (this._saving) {
            return;
        }
        if (this.actor && this._taskDraft && navigation) {
            this._taskDraft.pause();
        } else if (this.actor && this._isDirty()) {
            this._confirmDiscard(proceed);
            return;
        }
        this.destroy();
        proceed();
    }

    _restoreSidebarFocusAfterDiscard() {
        const sidebar = this._ext._sidebar;
        const destination = sidebar.activeButton;
        const menu = this._ext._indicator.menu;
        if (this.actor || !menu.isOpen || !destination) {
            return;
        }
        // Newly revealed task rows can take key focus when the pointer is over them.
        this._discardFocusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._discardFocusIdleId = 0;
            const focused = global.stage.get_key_focus();
            if (menu.isOpen && !this.actor && sidebar.activeButton === destination
                && focused && this._ext._scrollWrapper.contains(focused)) {
                sidebar.focusSelection();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    close(context = {focus: this._origin}) {
        this.destroy();
        this._ext._menu.finishManagement(context);
    }

    lockTaskFocus() {
        if (!this.actor) {
            return;
        }
        const pending = [this._ext._scrollWrapper];
        while (pending.length) {
            const actor = pending.pop();
            if (actor instanceof St.Widget && actor.can_focus) {
                actor.set_can_focus(false);
                this._taskFocus.push(actor);
            }
            pending.push(...actor.get_children());
        }
    }

    unlockTaskFocus() {
        for (const actor of this._taskFocus) {
            actor.set_can_focus(true);
        }
        this._taskFocus = [];
    }

    destroy() {
        this._saving = false;
        if (this._discardFocusIdleId) {
            GLib.Source.remove(this._discardFocusIdleId);
            this._discardFocusIdleId = 0;
        }
        if (!this.actor) {
            return;
        }
        const actor = this.actor;
        this.actor = null;
        this.target = null;
        this._escape = null;
        this._taskDraft = null;
        this._isDirty = null;
        this._confirmDiscard = null;
        this.unlockTaskFocus();
        this._ext._scrollWrapper.remove_effect_by_name(BLUR_NAME);
        actor.destroy();
    }
}
