import Gio from 'gi://Gio';

import * as Storage from './storage.js';

// Cache and monitor the todo file. Validate saves with an async read before atomic replacement.
const MISSING_FILE_ETAG = 'todo-md-missing-file';

function sameBytes(first, second) {
    return first === second || (first !== null && second !== null && first.length === second.length &&
        first.every((byte, index) => byte === second[index]));
}
export class TodoFile {
    constructor(path, onCommitted = null) {
        this._path = path;
        this._onCommitted = onCommitted;
        this._bytes = null;
        this._validation = new Gio.Cancellable();
        this._pendingSaves = 0;
        this._raw = '';
        this._readOk = true;
        this._readCancellable = null;
        this._missing = false;
        this._etag = null;
        this._epoch = 0;
        this._lastWritten = null;
        this._monitor = null;
        this._monitorSignal = 0;
        this._notifyOnLoad = false;
    }

    // `ok: false` means the last read failed.
    read() {
        return {raw: this._raw, ok: this._readOk, missing: this._missing, epoch: this._epoch};
    }

    get pending() {
        return this._readCancellable !== null;
    }

    get saving() {
        return this._pendingSaves > 0;
    }

    get waitingForContent() {
        return this.pending && this._lastWritten === null;
    }

    _resolved() {
        return Storage.resolveTodoPath(this._path());
    }

    watch(onChanged) {
        this.unwatch();
        try {
            this._monitor = Gio.File.new_for_path(this._resolved())
                .monitor(Gio.FileMonitorFlags.NONE, null);
        } catch (error) {
            console.warn(`Todo MD could not monitor the todo file: ${error.message}`);
            return;
        }
        this._monitorSignal = this._monitor.connect('changed', onChanged);
    }

    unwatch() {
        if (this._monitor) {
            this._monitor.disconnect(this._monitorSignal);
            this._monitor.cancel();
            this._monitor = null;
        }
    }

    destroy() {
        this.unwatch();
        this._cancelRead();
        this._validation.cancel();
        this._onCommitted = null;
    }

    _matches(snapshot) {
        return snapshot.epoch === this._epoch && snapshot.raw === this._raw &&
            snapshot.ok === this._readOk && snapshot.missing === this._missing;
    }

    async commitDraft(updated, snapshot, {notify = true, whileRefreshing = false,
        write = replace => replace()} = {}) {
        const validation = this._validation;
        if (validation.is_cancelled() || !this._matches(snapshot)) {
            return 'conflict';
        }
        if (this.pending && !(whileRefreshing && this._etag && this._readOk &&
            updated !== this._raw)) {
            return 'pending';
        }
        if (!this._etag && !this._missing) {
            return 'failed';
        }
        this._pendingSaves++;
        try {
            return await write(() => this._validateAndReplace(updated, snapshot, validation, notify));
        } finally {
            this._pendingSaves--;
        }
    }

    async _validateAndReplace(updated, snapshot, validation, notify) {
        const path = this._resolved();
        const expected = this._bytes;
        const fresh = await new Promise(resolve => Storage.readTodoAsync(path, resolve, validation));
        if (validation.is_cancelled() || path !== this._resolved() || !this._matches(snapshot)) {
            return 'conflict';
        }
        // Local ETags alone can miss deletion and writes that preserve the mtime.
        const unchanged = fresh.ok && sameBytes(expected, fresh.bytes);
        if (snapshot.missing ? !fresh.missing : !unchanged) {
            return 'conflict';
        }
        if (updated === this._raw) {
            return 'saved';
        }
        const etag = snapshot.missing ? MISSING_FILE_ETAG : fresh.etag;
        if (!etag) {
            return 'failed';
        }
        // Keep validation and replacement close together. This is not a filesystem-wide lock.
        return this._replace(path, updated, etag, fresh.bom, notify);
    }

    _replace(path, updated, etag, bom, notify) {
        const result = Storage.replaceTodo(path, updated, etag, bom);
        if (!result.ok) {
            return result.conflict ? 'conflict' : 'failed';
        }
        this._raw = result.raw;
        this._bytes = result.bytes;
        this._readOk = true;
        this._cancelRead();
        this._missing = false;
        this._etag = result.etag;
        if (notify) {
            this._onCommitted?.(this.read(), path);
        }
        return 'saved';
    }

    // Snapshot the shown content so the monitor can drop our own writes.
    noteShown() {
        // A pending read still displays the previous snapshot.
        if (!this.pending) {
            this._lastWritten = this._readOk ? this._raw : null;
        }
    }

    clear() {
        this._validation.cancel();
        this._validation = new Gio.Cancellable();
        this._bytes = null;
        this._raw = '';
        this._readOk = true;
        this._cancelRead();
        this._missing = false;
        this._etag = null;
        this._epoch++;
        this._lastWritten = null;
        this._notifyOnLoad = false;
    }

    _cancelRead() {
        const cancellable = this._readCancellable;
        this._readCancellable = null;
        cancellable?.cancel();
    }

    load(onLoaded, {forceNotify = false} = {}) {
        this._notifyOnLoad ||= forceNotify;
        this._cancelRead();
        const cancellable = new Gio.Cancellable();
        this._readCancellable = cancellable;
        const path = this._resolved();
        Storage.readTodoAsync(path, result => {
            // Cancellation can still deliver a callback after another load starts.
            if (cancellable !== this._readCancellable) {
                return;
            }
            this._readCancellable = null;
            this._missing = result.missing ?? false;
            this._etag = result.etag ?? null;
            const bytes = result.bytes ?? null;
            const sameContent = result.ok && this._readOk && result.raw === this._raw;
            const sameEncoding = sameBytes(this._bytes, bytes);
            this._bytes = bytes;
            // A byte change can leave decoded text unchanged, for example adding a UTF-8 BOM.
            if (sameContent && !sameEncoding) {
                this._epoch++;
            }
            const forceCallback = this._notifyOnLoad;
            this._notifyOnLoad = false;
            if (!forceCallback && sameContent && sameEncoding && result.raw === this._lastWritten) {
                return;
            }
            this._raw = result.raw;
            this._readOk = result.ok;
            onLoaded(this.read(), path);
        }, cancellable);
    }
}
