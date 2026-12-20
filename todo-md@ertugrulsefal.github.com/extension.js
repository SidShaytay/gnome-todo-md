import Clutter from 'gi://Clutter';
import St from 'gi://St';
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';

import {TodoFile} from './fileSync.js';
import {TaskActions} from './taskActions.js';
import {CategoryPanel} from './categoryPanel.js';
import {DragDrop} from './dragDrop.js';
import {ManagementDialog} from './managementDialog.js';
import {MenuView} from './menuView.js';
import {RowFactory} from './rowFactory.js';
import {SavedViewPanel} from './savedViewPanel.js';
import {SAVED_VIEWS_KEY} from './savedViews.js';
import {NotificationScheduler} from './notificationScheduler.js';
import {resolveTodoPath} from './storage.js';
import {popupArgs} from './compat.js';
import {LiveReload} from './liveReload.js';

export default class TodoExtension extends Extension {
    enable() {
        // Shell keeps this instance across reloads. Later builds own only the widget.
        this._reloadOwner = this;
        this._activeWidget = this;
        this._enableWidget();
        this._reloadSettings = this._settings;
        this._codeReload = new LiveReload(this.dir, () => this._canReload(), Widget => this._replaceWidget(Widget));
        this._reloadSettingsSignal = this._reloadSettings.connect('changed::developer-live-reload',
            () => this._updateReloadMode());
        this._updateReloadMode();
    }

    get canRequestReload() {
        return this._reloadOwner?._reloadSettings?.get_boolean('developer-live-reload') ?? false;
    }

    requestReload() {
        if (!this.canRequestReload || !this._canReplacePanel()) {
            this._menu.showNotice('Finish editing or saving before reloading Todo MD.');
            return;
        }
        const menu = this._indicator.menu;
        menu.close(popupArgs(menu, 'close', false));
        this._reloadOwner._codeReload.request();
    }

    _updateReloadMode() {
        try {
            this._codeReload.setEnabled(this._reloadSettings.get_boolean('developer-live-reload'));
        } catch (error) {
            console.warn(`Todo MD could not watch its JavaScript: ${error.message}`);
        }
        this._activeWidget._menu.updateReloadButton();
    }

    _canReplacePanel() {
        return this._indicator && this._file && this._tasks && this._management &&
            !this._tasks.hasDraft && !this._management.actor && !this._dragging &&
            !this._file.pending && !this._file.saving;
    }

    _canReload() {
        const widget = this._activeWidget;
        return widget?._canReplacePanel() && !widget._indicator.menu.isOpen && !widget._openIdleId &&
            !Main.sessionMode.isLocked;
    }

    _replaceWidget(Widget) {
        const outgoing = this._activeWidget;
        const candidate = new Widget(this.metadata);
        if (!['_enableWidget', '_disableWidget', '_canReplacePanel'].every(method =>
            typeof candidate[method] === 'function')) {
            throw new Error('The updated widget is incompatible with the running extension loader');
        }
        candidate._reloadOwner = this;
        try {
            this._stopWidget(outgoing);
            candidate._enableWidget();
            this._activeWidget = candidate;
        } catch (error) {
            try {
                this._stopWidget(candidate);
            } finally {
                outgoing._enableWidget();
            }
            throw error;
        }
    }

    _stopWidget(widget) {
        const indicator = widget._indicator;
        try {
            widget._disableWidget();
        } catch (error) {
            console.warn(`Todo MD widget teardown failed: ${error.message}`);
            if (widget._disableWidget !== this._disableWidget) {
                // A working loader can still clean up a build with a broken teardown method.
                try {
                    this._disableWidget.call(widget);
                } catch (fallbackError) {
                    console.warn(`Todo MD fallback teardown failed: ${fallbackError.message}`);
                }
            }
        } finally {
            if (indicator && Main.panel.statusArea[this.uuid] === indicator) {
                indicator.destroy();
                widget._indicator = null;
            }
        }
    }

    _enableWidget() {
        this._openIdleId = 0;

        // The schema id comes from metadata.json.
        this._settings = this.getSettings();
        this._notifications = new NotificationScheduler(this._settings);
        this._file = new TodoFile(
            () => this._settings.get_string('todo-file-path'),
            (snapshot, path) => this._refreshNotifications(snapshot, path));
        this._tasks = new TaskActions(this);
        this._panel = new CategoryPanel(this);
        this._management = new ManagementDialog(this);
        this._dnd = new DragDrop(this);
        this._menu = new MenuView(this, () => this.openPreferences());
        this._savedViewPanel = new SavedViewPanel(this);
        this._activeViewId = null;
        // Live-rewire: when the configured path changes, watch the new file.
        this._settingsSignal = this._settings.connect('changed::todo-file-path',
            () => {
                // The new path is not in the cache: clear and read.
                this._file.clear();
                this._notifications.refresh({raw: '', ok: false},
                    resolveTodoPath(this._settings.get_string('todo-file-path')));
                this._loadTodo({rewatch: true});
                this._menu.refreshTodoMenu();
            });
        // prefs writes the colour map live.
        this._colorSignal = this._settings.connect('changed::category-colors',
            () => {
                this._menu.refreshTodoMenu();
            });
        this._viewsSignal = this._settings.connect(`changed::${SAVED_VIEWS_KEY}`,
            () => this._menu.refreshTodoMenu());
        // Both panes use the same height limit.
        this._heightSignal = this._settings.connect('changed::max-menu-height',
            () => this._menu.resize());
        this._widthSignal = this._settings.connect('changed::menu-width',
            () => {
                this._menu.resize();
                this._menu.refreshTodoMenu();
            });

        this._indicator = new PanelMenu.Button(0.0, this.metadata.name, false);

        const icon = new St.Icon({
            icon_name: 'checkbox-checked-symbolic',
            style_class: 'system-status-icon',
        });
        this._indicator.add_child(icon);

        const escape = () => {
            if (this._menu.taskActionsOpen) {
                this._menu.closeTaskActions(true);
            } else if (this._management?.actor) {
                this._management.escape();
            } else {
                return Clutter.EVENT_PROPAGATE;
            }
            return Clutter.EVENT_STOP;
        };
        // Shell's capture controller handles Escape before captured-event.
        // Install ours on the menu before the panel manager attaches its own.
        if (Clutter.KeyController) {
            const keys = new Clutter.KeyController();
            keys.connect('key-press', () => {
                const [, symbol] = keys.get_key();
                return symbol === Clutter.KEY_Escape ? escape() : Clutter.EVENT_PROPAGATE;
            });
            this._indicator.menu.actor.add_action_full('todo-md-escape', Clutter.EventPhase.CAPTURE, keys);
        }
        this._captureSignal = this._indicator.menu.actor.connect('captured-event', (_actor, event) => {
            if (!Clutter.KeyController && event.type() === Clutter.EventType.KEY_PRESS &&
                event.get_key_symbol() === Clutter.KEY_Escape) {
                return escape();
            }
            return this._menu.handlePanelEvent(event) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        });

        // Refresh on open; the idle lets the open transition finish first —
        // clearing items during it breaks the layout.
        this._openSignal = this._indicator.menu.connect('open-state-changed',
            (_menu, open) => {
                if (open) {
                    // Re-read in the background; the callback refreshes, and an
                    // interaction just opened survives it.
                    this._loadTodo();
                    if (this._reloadOwner._codeReload?.failed) {
                        this._menu.showNotice('Reload failed. Todo MD is still running the previous code.');
                    }
                    // GLib.idle_add takes (priority, func); the id is kept so
                    // disable() can cancel a pending idle.
                    if (this._openIdleId) {
                        GLib.Source.remove(this._openIdleId);
                    }
                    this._openIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        this._openIdleId = 0;
                        if (!this._menu.taskActionsOpen) {
                            this._menu.refreshTodoMenu();
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                } else {
                    this._menu.showNotice('');
                    this._tasks.pauseDraft();
                    this._management?.destroy();
                    this._menu.closeTaskActions();
                    this._focusIndex = -1;
                }
            });

        // The actions are injected so rowFactory.js keeps no extension state.
        this._rowFactory = new RowFactory({
            menuWidth: () => this._menu.width,
            onToggle: (task, snapshot) => this._tasks.toggleTask(task, snapshot),
            onToggleStar: (task, snapshot) => this._tasks.toggleTaskStar(task, snapshot),
            onEdit: (task, snapshot) => this._tasks.startEditing(task, snapshot),
            onEditTag: (task, snapshot, key, fromMenu) =>
                this._tasks.startTagEditing(task, snapshot, key, fromMenu),
            onTaskActions: (anchor, create) => this._menu.toggleTaskActions(anchor, create),
            onDelete: (index, snapshot) => this._tasks.deleteTask(index, snapshot),
            onMoveCategory: (task, snapshot, name) => this._tasks.moveToCategory(task, snapshot, name),
            onCopyMarkdown: (task, snapshot) => this._tasks.copyMarkdown(task, snapshot),
            onPasteMarkdown: (task, snapshot) => this._tasks.pasteMarkdown(task, snapshot),
            onMove: (index, categoryName, direction, snapshot) =>
                this._dnd.moveTask(index, categoryName, direction, snapshot),
            onDragBegin: (index, categoryName, snapshot) =>
                this._dnd.onDragBegin(index, categoryName, snapshot),
            onDragEnd: () => this._dnd.onDragEnd(),
            onDrop: (toIndex, toCategory) => this._dnd.onDrop(toIndex, toCategory),
        });

        Main.panel.addToStatusArea(this.uuid, this._indicator);

        // The insertion line must exist before _applyColorScheme() tags it.
        this._dragging = null;
        this._focusIndex = -1;
        this._autoscrollId = 0;
        this._dnd.setupDragAndDrop();

        // Theme-dependent colours follow the shell's colour scheme.
        this._applyColorScheme();
        this._colorSchemeSignal = St.Settings.get().connect(
            'notify::color-scheme', () => this._applyColorScheme());

        // Read first so the pre-fill shows the loading state.
        this._loadTodo({rewatch: true});

        // GNOME Shell does not show an empty popup menu, so pre-fill it.
        this._menu.refreshTodoMenu();
    }

    // St has no `currentColor`, so a hard-coded colour is invisible in one
    // theme; stylesheet.css scopes every theme colour under `.todo-dark` /
    // `.todo-light`, and the scheme decides which class the menu box carries.
    _applyColorScheme() {
        if (!this._indicator) {
            return;
        }
        const box = this._indicator.menu.box;
        const dark = St.Settings.get().color_scheme
            === St.SystemColorScheme.PREFER_DARK;
        box.remove_style_class_name('todo-light');
        box.remove_style_class_name('todo-dark');
        box.add_style_class_name(dark ? 'todo-dark' : 'todo-light');
        // The drag actors live on Main.uiGroup, not menu.box, so they carry the
        // scheme class directly.
        for (const actor of [this._dropLine, this._tabDropLine, this._dragHint]) {
            if (!actor) {
                continue;
            }
            actor.remove_style_class_name('todo-light');
            actor.remove_style_class_name('todo-dark');
            actor.add_style_class_name(dark ? 'todo-dark' : 'todo-light');
        }
    }

    disable() {
        if (this._reloadSettingsSignal) {
            this._reloadSettings.disconnect(this._reloadSettingsSignal);
            this._reloadSettingsSignal = null;
        }
        this._reloadSettings = null;
        this._codeReload?.setEnabled(false);
        try {
            if (this._activeWidget && this._activeWidget !== this) {
                this._stopWidget(this._activeWidget);
            }
            this._disableWidget();
        } finally {
            this._codeReload?.destroy();
            this._codeReload = null;
            this._activeWidget = null;
            this._reloadOwner = null;
        }
    }

    _disableWidget() {
        if (!this._settings && !this._indicator) {
            return;
        }
        this._file?.destroy();
        this._file = null;
        this._notifications?.destroy();
        this._notifications = null;
        // Every main loop source must go, even one already returning SOURCE_REMOVE.
        if (this._openIdleId) {
            GLib.Source.remove(this._openIdleId);
            this._openIdleId = 0;
        }
        if (this._settingsSignal) {
            this._settings.disconnect(this._settingsSignal);
            this._settingsSignal = null;
        }
        if (this._colorSignal) {
            this._settings.disconnect(this._colorSignal);
            this._colorSignal = null;
        }
        if (this._heightSignal) {
            this._settings.disconnect(this._heightSignal);
            this._heightSignal = null;
        }
        if (this._widthSignal) {
            this._settings.disconnect(this._widthSignal);
            this._widthSignal = null;
        }
        if (this._viewsSignal) {
            this._settings.disconnect(this._viewsSignal);
        }
        this._viewsSignal = null;
        this._menu?.closeTaskActions();
        if (this._management) {
            this._management.destroy();
        }
        this._management = null;
        this._savedViewPanel = null;
        this._activeViewId = null;
        // St.Settings is a shell singleton; our handler must go with us.
        if (this._colorSchemeSignal) {
            St.Settings.get().disconnect(this._colorSchemeSignal);
            this._colorSchemeSignal = null;
        }
        // The drag monitor is a Shell-global list; the insertion lines and the
        // hint are our own actors on Main.uiGroup.
        if (this._dragMonitor) {
            DND.removeDragMonitor(this._dragMonitor);
            this._dragMonitor = null;
        }
        this._dragging = null;
        this._dnd?.stopAutoScroll();
        if (this._dropLine) {
            this._dropLine.destroy();
            this._dropLine = null;
        }
        if (this._tabDropLine) {
            this._tabDropLine.destroy();
            this._tabDropLine = null;
        }
        if (this._dragHint) {
            this._dragHint.destroy();
            this._dragHint = null;
        }
        if (this._contentSection) {
            this._contentSection.destroy();
            this._contentSection = null;
        }
        if (this._scrollWrapper) {
            this._scrollWrapper.destroy();
            this._scrollWrapper = null;
        }
        if (this._indicator) {
            if (this._captureSignal) {
                this._indicator.menu.actor.disconnect(this._captureSignal);
            }
            this._captureSignal = null;
            if (this._openSignal) {
                this._indicator.menu.disconnect(this._openSignal);
            }
            this._openSignal = null;
            this._indicator.destroy();
            this._indicator = null;
        }
        this._sidebar = null;
        this._menu = null;
        this._tasks = null;
        this._rowFactory = null;
        this._panel = null;
        this._dnd = null;
        this._settings = null;
    }

    _loadTodo({rewatch = false, forceNotify = false} = {}) {
        if (rewatch) {
            this._file.watch(() => this._loadTodo());
        }
        this._file.load((snapshot, path) => {
            if (!this._indicator) {
                return;
            }
            this._refreshNotifications(snapshot, path);
            this._menu.refreshTodoMenu();
        }, {forceNotify});
    }

    _refreshNotifications(snapshot, path) {
        const file = this._file;
        this._notifications.refresh(snapshot, path, async (raw, write) => {
            const result = await file.commitDraft(raw, snapshot, {notify: false, write});
            if (this._file === file && result === 'saved') {
                const row = this._dnd.findTaskRow(global.stage.get_key_focus());
                if (row && !this._management.actor) {
                    this._focusIndex = row._todoIndex;
                }
                this._menu.refreshTodoMenu();
            } else if (this._file === file && (result === 'conflict' || result === 'pending')) {
                this._loadTodo({forceNotify: true});
            }
            return result;
        }).catch(logError);
    }

}
