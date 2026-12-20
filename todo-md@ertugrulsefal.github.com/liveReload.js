import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DEBOUNCE_MS = 350;

function removeSnapshot(dir) {
    const files = dir.enumerate_children('standard::name',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    try {
        for (let file = files.next_file(null); file; file = files.next_file(null)) {
            dir.get_child(file.get_name()).delete(null);
        }
    } finally {
        files.close(null);
    }
    dir.delete(null);
}

function snapshotModules(source, dir) {
    const files = source.enumerate_children('standard::name,standard::type',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    try {
        for (let file = files.next_file(null); file; file = files.next_file(null)) {
            const name = file.get_name();
            if (!name.endsWith('.js') || name === 'prefs.js') {
                continue;
            }
            if (file.get_file_type() !== Gio.FileType.REGULAR) {
                throw new Error('Reload requires regular JavaScript files in the extension directory');
            }
            const copy = dir.get_child(name);
            source.get_child(name).copy(copy, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, null, null);
            if (copy.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) !== Gio.FileType.REGULAR) {
                throw new Error('An extension module changed into a link while reloading');
            }
        }
    } finally {
        files.close(null);
    }
}

export class LiveReload {
    constructor(source, ready, apply) {
        this._source = source;
        this._ready = ready;
        this._apply = apply;
        this._monitor = null;
        this._monitorSignal = 0;
        this._enabled = false;
        this._timer = 0;
        this._generation = 0;
        this._loading = false;
        this._activeDir = null;
        this.failed = false;
    }

    setEnabled(enabled) {
        this._enabled = enabled;
        if (!enabled) {
            if (this._monitor) {
                this._monitor.disconnect(this._monitorSignal);
                this._monitor.cancel();
                this._monitor = null;
                this._monitorSignal = 0;
            }
            this._generation++;
            this.failed = false;
            this._clearTimer();
        } else if (!this._monitor) {
            this._monitor = this._source.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._monitorSignal = this._monitor.connect('changed', (_monitor, file, other) => {
                const changedCode = candidate => {
                    const name = candidate?.get_basename();
                    return name?.endsWith('.js') && name !== 'prefs.js';
                };
                if (changedCode(file) || changedCode(other)) {
                    this.request();
                }
            });
            this.request();
        }
    }

    request() {
        if (!this._enabled) {
            return;
        }
        const generation = ++this._generation;
        this._clearTimer();
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, DEBOUNCE_MS, () => {
            try {
                if (this._loading || !this._ready()) {
                    return GLib.SOURCE_CONTINUE;
                }
            } catch (error) {
                this._timer = 0;
                this._reportFailure(error);
                return GLib.SOURCE_REMOVE;
            }
            this._timer = 0;
            this._reload(generation);
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearTimer() {
        if (this._timer) {
            GLib.Source.remove(this._timer);
            this._timer = 0;
        }
    }

    async _reload(generation) {
        this._loading = true;
        let dir = null;
        try {
            dir = Gio.File.new_for_path(GLib.dir_make_tmp('todo-md-code-XXXXXX'));
            snapshotModules(this._source, dir);
            // GJS caches modules by URI. A fresh directory also refreshes every relative import.
            const module = await import(dir.get_child('extension.js').get_uri());
            if (generation !== this._generation) {
                return;
            }
            if (!this._ready()) {
                this.request();
                return;
            }
            this._apply(module.default);
            const previous = this._activeDir;
            this._activeDir = dir;
            dir = previous;
            this.failed = false;
        } catch (error) {
            if (generation === this._generation) {
                this._reportFailure(error);
            }
        } finally {
            this._loading = false;
            if (dir) {
                try {
                    removeSnapshot(dir);
                } catch (error) {
                    console.warn(`Todo MD could not remove a reload snapshot: ${error.message}`);
                }
            }
        }
    }

    _reportFailure(error) {
        this.failed = true;
        console.warn(`Todo MD could not reload its JavaScript: ${error.message}`);
    }

    destroy() {
        this.setEnabled(false);
        if (this._activeDir) {
            try {
                removeSnapshot(this._activeDir);
            } catch (error) {
                console.warn(`Todo MD could not remove a reload snapshot: ${error.message}`);
            }
            this._activeDir = null;
        }
    }
}
