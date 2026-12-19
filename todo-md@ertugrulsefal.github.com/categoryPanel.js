import GLib from 'gi://GLib';
import St from 'gi://St';

import {formColumn, formField} from './panelForm.js';
import {renameSavedViewCategory} from './savedViews.js';
import * as Storage from './storage.js';

const AMBIGUOUS_CATEGORY = 'Rename the duplicate headings in the Markdown file before editing this category.';

export class CategoryPanel {
    constructor(ext) {
        this._ext = ext;
    }

    open(categoryName = null, origin = 'category-action') {
        const ext = this._ext;
        const base = ext._file.read();
        const creating = categoryName === null;
        if (ext._file.waitingForContent || (!base.ok && !(creating && base.missing))) {
            return;
        }
        const categories = Storage.parseDocument(base.raw).categories;
        if (!creating && Storage.hasAmbiguousCategory(categories, categoryName)) {
            ext._menu.refreshTodoMenu();
            ext._menu.showNotice(AMBIGUOUS_CATEGORY);
            return;
        }
        const category = categories.find(({name}) => name === categoryName);
        if (!creating && !category) {
            return;
        }
        const oldColor = creating ? null : Storage.categoryColorHex(categoryName, this._colors());
        let color = creating ? Storage.nextCategoryColor(categories.length) : oldColor;
        const initialColor = color;
        const form = formColumn();
        const entry = new St.Entry({
            text: categoryName ?? '',
            hint_text: 'Category name',
            accessible_name: 'Category name',
            style_class: 'todo-edit-entry',
            x_expand: true,
        });
        if (category?.implicit) {
            entry.clutter_text.set_editable(false);
        }
        form.add_child(formField('Name', entry));
        form.add_child(formField('Color', this._makePalette(color, next => (color = next))));

        ext._management.open({
            title: creating ? 'New category' : `Edit category · ${categoryName}`,
            form, entry, origin,
            target: creating ? null : {category: categoryName},
            isDirty: () => entry.get_text() !== (categoryName ?? '') || color !== initialColor,
            save: () => this._save(base, categoryName, entry.get_text().trim(), color, oldColor),
            remove: category && !category.implicit ? () => this._delete(base, categoryName) : null,
            prompt: creating ? null : `Delete “${categoryName}” and all its tasks and notes?`,
        });
    }

    _makePalette(selected, setColor) {
        const row = new St.BoxLayout({style_class: 'todo-color-row'});
        const values = [...Storage.CATEGORY_PALETTE, null];
        const swatches = values.map((color, index) => {
            const button = new St.Button({
                accessible_name: color === null ? 'Remove category colour'
                    : `Set category colour to ${Storage.CATEGORY_PALETTE_NAMES[index]}`,
                style_class: color === null ? 'todo-swatch todo-swatch-none' : 'todo-swatch',
                can_focus: true,
                toggle_mode: true,
            });
            if (color === null) {
                button.set_child(new St.Icon({icon_name: 'action-unavailable-symbolic'}));
            } else {
                button.set_style(`background-color: ${color};`);
            }
            button.set_checked(color === selected);
            button.connect('clicked', () => {
                setColor(color);
                swatches.forEach((choice, i) => choice.set_checked(values[i] === color));
            });
            row.add_child(button);
            return button;
        });
        return row;
    }

    _colors() {
        return this._ext._settings.get_value('category-colors').recursiveUnpack();
    }

    _setColors(colors, next) {
        return next === colors || this._ext._settings.set_value('category-colors',
            GLib.Variant.new('a{ss}', next));
    }

    async _save(base, categoryName, name, color, oldColor) {
        const creating = categoryName === null;
        const renamed = !creating && name !== categoryName;
        if (!Storage.isUsableCategoryName(name)) {
            return {error: 'Enter a valid category name.'};
        }
        const updated = creating ? Storage.addCategory(base.raw, name)
            : Storage.renameCategory(base.raw, categoryName, name);
        if ((creating || renamed) && updated === base.raw) {
            return {error: 'That category name is unavailable.'};
        }
        const colorsBeforeSave = this._colors();
        if (!creating && Storage.categoryColorHex(categoryName, colorsBeforeSave) !== oldColor) {
            return {error: 'The category color changed. Reopen the editor and try again.'};
        }
        const error = await this._write(base, updated);
        if (error) {
            return {error};
        }

        const colors = this._colors();
        const latestColor = creating ? oldColor : Storage.categoryColorHex(categoryName, colors);
        if (!creating && !renamed && latestColor !== oldColor) {
            return {error: 'The category color changed. Reopen the editor and try again.'};
        }
        const savedColor = latestColor === oldColor ? color : latestColor;
        let next = renamed ? Storage.removeCategoryColor(colors, categoryName) : colors;
        next = savedColor === null ? Storage.removeCategoryColor(next, name)
            : Storage.setCategoryColor(next, name, savedColor);
        this._ext._activeCategory = name;
        this._ext._activeViewId = null;
        this._setColors(colors, next);
        if (renamed) {
            renameSavedViewCategory(this._ext._settings, categoryName, name);
        }
        return {returnTo: {category: name, filter: null, focus: creating ? 'selection' : 'category-action'}};
    }

    async _delete(base, name) {
        const updated = Storage.deleteCategory(base.raw, name);
        if (updated === base.raw) {
            return {error: 'This category cannot be deleted.'};
        }
        const error = await this._write(base, updated);
        if (error) {
            return {error};
        }
        const colors = this._colors();
        this._setColors(colors, Storage.removeCategoryColor(colors, name));
        return {returnTo: {category: null, filter: null, focus: 'selection'}};
    }

    async _write(base, updated) {
        const file = this._ext._file;
        const result = await file.commitDraft(updated, base);
        if (this._ext._file !== file) {
            return 'The todo file is no longer open.';
        }
        if (result === 'conflict') {
            this._ext._loadTodo();
        }
        if (result === 'saved') {
            return null;
        }
        if (result === 'pending') {
            return 'The file is loading. Try again.';
        }
        return result === 'conflict' ? 'The file changed. Reopen the editor and try again.'
            : 'Could not save the todo file.';
    }
}
