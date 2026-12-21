import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gdk from 'gi://Gdk';
import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences}
    from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import * as Storage from './storage.js';

// GNOME palette, matching the swatches in the preferences popover.
const PALETTE = Storage.CATEGORY_PALETTE;

// The display keeps every provider registered on it, so ours is registered once
// per process instead of on every preferences-window open.
let swatchCssRegistered = false;
function ensureSwatchCss() {
    if (swatchCssRegistered) {
        return;
    }
    swatchCssRegistered = true;
    // load_from_string needs GTK 4.12, which every supported shell is well past.
    const provider = new Gtk.CssProvider();
    provider.load_from_string(
        PALETTE.map((hex, i) => `.todo-swatch-${i} { background: ${hex}; }`)
            .join(' ')
        + ' .todo-swatch { min-width: 20px; min-height: 20px; '
        + 'border-radius: 10px; padding: 0; }');
    // GJS exposes this as a class-static: Gtk.StyleContext.add_provider_for_display; the bare C name is undefined at runtime.
    Gtk.StyleContext.add_provider_for_display(
        Gdk.Display.get_default(), provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

// Preferences for the Todo MD extension (GTK4 + libadwaita). Uses `ExtensionPreferences.fillPreferencesWindow(window)` and `this.getSettings()`, which reads `settings-schema` from metadata.json and loads `schemas/` from the extension directory.
export default class TodoMDPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        this._buildFilePage(window, settings);
        this._buildColorsPage(window, settings);
    }

    _buildFilePage(window, settings) {
        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'dialog-information-symbolic',
        });
        window.add(page);

        const group = new Adw.PreferencesGroup({
            title: 'Todo file',
            description: 'Where the extension reads and writes your markdown '
                + 'todo file. An empty value uses the default ~/todo.md.',
        });
        page.add(group);

        // EntryRow shows `title` as its placeholder; the content lives in the Gtk.Editable `text` property.
        const row = new Adw.EntryRow({
            title: 'Todo file path',
        });
        settings.bind('todo-file-path', row, 'text',
            Gio.SettingsBindFlags.DEFAULT);
        group.add(row);

        // Suffix button: reset the key to its schema default ('' means the default ~/todo.md); the bind syncs it back into the row.
        const resetButton = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Reset to default (~/todo.md)',
        });
        resetButton.connect('clicked', () => {
            settings.reset('todo-file-path');
        });
        row.add_suffix(resetButton);

        // Max menu content height (scroll area limit, in pixels).
        const heightRow = new Adw.SpinRow({
            title: 'Max menu height',
            subtitle: 'Scroll area limit in pixels (default 400)',
            adjustment: new Gtk.Adjustment({
                lower: 200,
                upper: 2000,
                step_increment: 50,
                value: settings.get_int('max-menu-height'),
            }),
        });
        settings.bind('max-menu-height', heightRow, 'value',
            Gio.SettingsBindFlags.DEFAULT);
        group.add(heightRow);

        const widthRow = new Adw.SpinRow({
            title: 'Menu width',
            subtitle: 'Menu width in pixels (minimum 500)',
            adjustment: new Gtk.Adjustment({
                lower: 500,
                upper: 2000,
                step_increment: 50,
                value: settings.get_int('menu-width'),
            }),
        });
        settings.bind('menu-width', widthRow, 'value',
            Gio.SettingsBindFlags.DEFAULT);
        group.add(widthRow);

        const developer = new Adw.PreferencesGroup({title: 'Development'});
        page.add(developer);
        const liveReload = new Adw.SwitchRow({
            title: 'Live-reload JavaScript',
            subtitle: 'Reload local Todo MD code changes after the menu closes.',
        });
        settings.bind('developer-live-reload', liveReload, 'active', Gio.SettingsBindFlags.DEFAULT);
        developer.add(liveReload);
    }

    _buildColorsPage(window, settings) {
        const page = new Adw.PreferencesPage({
            title: 'Colors',
            icon_name: 'color-select-symbolic',
        });
        window.add(page);

        const group = new Adw.PreferencesGroup({
            title: 'Category colors',
            description: 'Pick a color for each category header; changes '
                + 'apply to the panel menu immediately. Categories come from '
                + 'your todo file.',
        });
        page.add(group);

        // Categories come from the configured todo file.
        const path = Storage.resolveTodoPath(
            settings.get_string('todo-file-path'));
        // The preferences window runs in its own process, not the Shell: a
        // synchronous read here is fine. The extension's async read is what
        // keeps the Shell responsive.
        let raw = '';
        try {
            const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
            raw = bytes ? Storage.decodeTodo(bytes, {fatal: false}).raw : '';
        } catch (e) {
            raw = '';
        }
        const doc = Storage.parseDocument(raw);
        const categories = doc.categories.map(category => category.name);
        if (categories.length === 0) {
            categories.push(Storage.FALLBACK_CATEGORY);
        }

        ensureSwatchCss();

        for (const name of categories) {
            const row = new Adw.ActionRow({title: name});
            group.add(row);
            this._addRowControls(settings, row, name);
        }
    }

    _addRowControls(settings, row, name) {
        // Free colour picker (Gtk.ColorDialogButton, GTK 4.10+).
        const dialogButton = new Gtk.ColorDialogButton({
            dialog: new Gtk.ColorDialog(),
        });
        const initial = this._readColors(settings)[name];
        if (initial) {
            const rgba = new Gdk.RGBA();
            rgba.parse(initial);
            dialogButton.set_rgba(rgba);
        }
        let syncingRgba = false;
        dialogButton.connect('notify::rgba', () => {
            // set_rgba below fires this handler too; the guard keeps the palette write from clobbering itself.
            if (syncingRgba) {
                return;
            }
            const picked = dialogButton.get_rgba();
            this._writeColors(settings, {
                ...this._readColors(settings),
                [name]: Storage.rgbToHex(
                    Math.round(picked.red * 255),
                    Math.round(picked.green * 255),
                    Math.round(picked.blue * 255)),
            });
        });
        row.add_suffix(dialogButton);

        // Quick palette behind a menu button. Both pickers drive the same settings key, so a palette click also updates the dialog button.
        const swatches = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 4,
            valign: Gtk.Align.CENTER,
        });
        let popover = null;
        PALETTE.forEach((hex, i) => {
            const swatch = new Gtk.Button({
                css_classes: [`todo-swatch-${i}`, 'todo-swatch'],
                tooltip_text: hex,
            });
            swatch.connect('clicked', () => {
                const rgba = new Gdk.RGBA();
                rgba.parse(hex);
                syncingRgba = true;
                dialogButton.set_rgba(rgba);
                syncingRgba = false;
                this._writeColors(settings, {
                    ...this._readColors(settings),
                    [name]: hex,
                });
                popover.popdown();
            });
            swatches.append(swatch);
        });
        const clearButton = new Gtk.Button({label: 'None'});
        clearButton.connect('clicked', () => {
            const colors = this._readColors(settings);
            delete colors[name];
            // The dialog button keeps its last colour when the map entry is removed.
            this._writeColors(settings, colors);
            popover.popdown();
        });
        swatches.append(clearButton);
        popover = new Gtk.Popover({child: swatches});
        row.add_suffix(new Gtk.MenuButton({
            popover,
            icon_name: 'color-select-symbolic',
        }));
    }

    _readColors(settings) {
        return settings.get_value('category-colors').recursiveUnpack();
    }

    _writeColors(settings, colors) {
        settings.set_value('category-colors',
            GLib.Variant.new('a{ss}', colors));
    }
}