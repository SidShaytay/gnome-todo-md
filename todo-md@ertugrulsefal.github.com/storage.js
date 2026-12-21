import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

// Storage layer: markdown todo file. Task: {index, text, done}; Document: {title, categories: [{name, items}]}. `items` preserves order for byte-identical round-trip; implicit categories carry `implicit: true`.

// Todo Path
const TODO_PATH = GLib.get_home_dir() + '/todo.md';

export function todoPath() {
    return TODO_PATH;
}

export function resolveTodoPath(configured) {
    const trimmed = configured ? configured.trim() : '';
    if (!trimmed) {
        return TODO_PATH;
    }
    if (trimmed === '~') {
        return GLib.get_home_dir();
    }
    if (trimmed.startsWith('~/')) {
        return GLib.get_home_dir() + trimmed.slice(1);
    }
    return trimmed;
}

// Category Color
export function categoryColorCss(name, colors) {
    const color = categoryColorHex(name, colors);
    return color ? `border-color: ${color};` : '';
}

// Black and white have equal contrast at a relative luminance of about 0.179.
export function checkMarkColor(hex) {
    const rgb = hex.length <= 5
        ? [...hex.slice(1)].map(channel => channel + channel)
        : hex.slice(1).match(/../g);
    const [r, g, b] = rgb.map(channel => {
        const value = parseInt(channel, 16) / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff';
}

export function categoryColorHex(name, colors) {
    const color = colors ? colors[name] : null;
    return typeof color === 'string' && /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color)
        ? color
        : null;
}

export function rgbToHex(r, g, b) {
    const hex = value => value.toString(16).padStart(2, '0');
    return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export const CATEGORY_PALETTE = [
    '#3584e4', // blue
    '#33d17a', // green
    '#e01b24', // red
    '#f6d32d', // yellow
    '#c061cb', // purple
    '#ff7800', // orange
    '#2190a4', // teal
    '#d56199', // pink
];

export const CATEGORY_PALETTE_NAMES = [
    'blue', 'green', 'red', 'yellow', 'purple', 'orange', 'teal', 'pink',
];

export function nextCategoryColor(existingCategoryCount) {
    return CATEGORY_PALETTE[
        ((existingCategoryCount % CATEGORY_PALETTE.length) + CATEGORY_PALETTE.length)
            % CATEGORY_PALETTE.length];
}

export function moveCategoryColor(colors, fromName, toName) {
    if (!colors
        || !Object.prototype.hasOwnProperty.call(colors, fromName)
        || fromName === toName
        || toName === '__proto__') {
        return colors;
    }
    const moved = {};
    for (const key of Object.keys(colors)) {
        if (key !== fromName) {
            moved[key] = colors[key];
        }
    }
    moved[toName] = colors[fromName];
    return moved;
}

export function removeCategoryColor(colors, name) {
    if (!colors || !Object.prototype.hasOwnProperty.call(colors, name)) {
        return colors;
    }
    const kept = {};
    for (const key of Object.keys(colors)) {
        if (key !== name) {
            kept[key] = colors[key];
        }
    }
    return kept;
}

export function setCategoryColor(colors, name, hex) {
    if (name === '__proto__' || !/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(hex)) {
        return colors;
    }
    const next = {};
    for (const key of Object.keys(colors || {})) {
        next[key] = colors[key];
    }
    next[name] = hex;
    return next;
}

// Content Operations
// Split content into lines, detecting checkbox tasks; every other line is kept verbatim in `other`.
export function splitLines(content) {
    const tasks = [];
    const other = [];

    const lines = content.split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }

    for (let i = 0; i < lines.length; i++) {
        // Normalize a possible CRLF line ending to bare LF.
        const line = lines[i].replace(/\r$/, '');
        const match = line.match(/^\s*-\s+\[([ xX])\]\s+(.*)$/);
        if (match) {
            tasks.push({
                index: i,
                text: match[2],
                done: match[1].toLowerCase() === 'x',
            });
        } else {
            other.push({index: i, line});
        }
    }
    return {tasks, other};
}

// Name of the implicit category for lines before the first '##' heading.
export const FALLBACK_CATEGORY = 'General';

function taskTagSpans(raw) {
    return Array.from(raw.matchAll(/@(\w+)\(([^)]*)\)/g), match => ({
        key: match[1],
        value: match[2],
        start: match.index,
        end: match.index + match[0].length,
    }));
}

const extractTags = raw => taskTagSpans(raw)
    .filter(tag => tag.value !== '')
    .map(tag => [tag.key, tag.value]);

const deriveText = raw =>
    raw.replace(/@(\w+)\(([^)]+)\)/g, '').replace(/\s+/g, ' ').trim();

// Build a task item from raw text and checkbox state.
const makeTaskItem = (raw, done, indent) => ({
    indent,
    type: 'task',
    raw,
    done,
    tags: extractTags(raw),
    text: deriveText(raw),
});

/*
Parse markdown into a Document. First '#' line is the title; '##' starts a category;
checkbox lines are tasks carrying their 0-based `index`; everything else is an extra kept
verbatim; lines before the first '##' go to FALLBACK_CATEGORY.
*/
export function parseDocument(content) {
    // Line endings belong to the file; a CRLF file would otherwise become LF.
    const doc = {
        title: null,
        categories: [],
        eol: content.includes('\r\n') ? '\r\n' : '\n',
    };
    let current = null;

    const ensureCategory = () => {
        if (current === null) {
            current = {name: FALLBACK_CATEGORY, items: [], implicit: true};
            doc.categories.push(current);
        }
        return current;
    };

    const lines = content.split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].replace(/\r$/, '');

        const h2 = line.match(/^##(?!#)\s?(.*)$/);
        if (h2) {
            const name = h2[1].trim();
            if (name === FALLBACK_CATEGORY && current !== null && current.implicit) {
                // An explicit '## General' takes over the fallback bucket; `preCount` records the boundary.
                current.implicit = false;
                current.preCount = current.items.length;
                current.headingIndex = i;
            } else {
                current = {name, items: [], implicit: false, headingIndex: i};
                doc.categories.push(current);
            }
            continue;
        }

        // Only a '# ' line that opens the file is the title; a later one belongs to its section.
        if (/^#\s.*$/.test(line)) {
            if (doc.title === null && current === null) {
                doc.title = line;
            } else {
                ensureCategory().items.push({type: 'extra', raw: line, index: i});
            }
            continue;
        }

        // Checkbox task line; it carries its 0-based line index.
        const taskMatch = line.match(/^([ \t]*)-\s+\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
            const [, indent, checked, raw] = taskMatch;
            const item = makeTaskItem(raw, checked.toLowerCase() === 'x', indent);
            item.index = i;
            ensureCategory().items.push(item);
            continue;
        }

        ensureCategory().items.push({type: 'extra', raw: line, index: i});
    }

    // A fallback category holding only blank lines is layout: keep it as `preamble`, emitted right after the title.
    const first = doc.categories[0];
    if (first !== undefined && first.implicit
        && first.items.length > 0
        && first.items.every(item => item.type === 'extra' && item.raw.trim() === '')) {
        doc.preamble = first.items;
        doc.categories.shift();
    }
    return doc;
}

// Flat task view of a category.
export function categoryTasks(category) {
    return category.items.filter(item => item.type === 'task');
}

// The category list the menu renders, and the single source of truth for "which categories
// exist". A category-less document gets a synthesized 'General' entry.
export function renderSections(doc) {
    const sections = doc.categories.map(category => {
        const rows = category.items.flatMap(item => {
            if (item.type === 'task') {
                return [item];
            }
            const bullet = item.raw.match(/^([ \t]*)[-+*][ \t]+(\S.*)$/);
            // A Markdown thematic break can look like a spaced-out bullet.
            if (!bullet || /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,})$/.test(item.raw.trim())) {
                return [];
            }
            const [, indent, text] = bullet;
            return [{type: 'bullet', indent, text, index: item.index}];
        });
        return {name: category.name, tasks: categoryTasks(category), rows};
    });
    if (sections.length === 0) {
        sections.push({name: FALLBACK_CATEGORY, tasks: [], rows: []});
    }
    return sections;
}

// Whether the document names no category at all. Deliberately not asked of renderSections(),
// which synthesizes a fallback section.
export function hasNoCategories(doc) {
    return doc.categories.length === 0;
}

export function serializeDocument(doc) {
    const lines = [];

    lines.push(doc.title !== null ? doc.title : '# TODO');

    const pushItems = items => {
        for (const item of items) {
            lines.push(item.type === 'task'
                ? `${item.indent ?? ''}- [${item.done ? 'x' : ' '}] ${item.raw}`
                : item.raw);
        }
    };

    // `preamble` lines are emitted directly under the title, where the parser took them from.
    pushItems(doc.preamble ?? []);

    for (const category of doc.categories) {
        // `preCount` items go before the heading; the heading is written unless the category is implicit and holds no task.
        const preCount = category.preCount ?? 0;
        const withHeading = category.preCount !== undefined
            || !category.implicit
            || categoryTasks(category).length > 0;
        if (withHeading && preCount === 0) {
            lines.push(`## ${category.name}`);
        }
        pushItems(category.items.slice(0, preCount));
        if (withHeading && preCount > 0) {
            lines.push(`## ${category.name}`);
        }
        pushItems(category.items.slice(preCount));
    }

    const eol = doc.eol ?? '\n';
    return lines.join(eol) + eol;
}

// The first UTF-8 signature is encoding metadata. Any further leading U+FEFF is content.
// TextDecoder implementations differ on a leading BOM, so none is ever passed to it.
export function decodeTodo(bytes, {fatal = true} = {}) {
    let start = 0;
    while (bytes[start] === 0xef && bytes[start + 1] === 0xbb && bytes[start + 2] === 0xbf) {
        start += 3;
    }
    const text = new TextDecoder('utf-8', {fatal}).decode(bytes.subarray(start));
    return {raw: '\uFEFF'.repeat(Math.max(0, start / 3 - 1)) + text, bom: start > 0};
}

export function readTodoAsync(path, callback, cancellable = null) {
    const file = Gio.File.new_for_path(path);
    file.load_contents_async(cancellable, (source, result) => {
        let content, bom, bytes, etag;
        try {
            [, bytes, etag] = source.load_contents_finish(result);
            bytes ??= new Uint8Array();
            // A lossy decode would persist replacement characters on the next write.
            ({raw: content, bom} = decodeTodo(bytes));
            if (content.includes('\0')) {
                throw new TypeError('Unexpected NUL in Markdown');
            }
        } catch (err) {
            const missing = err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ?? false;
            callback({raw: '', ok: false, missing});
            return;
        }
        callback({raw: content, ok: true, bytes, etag, bom});
    });
}

// Parse already-read content into the `{tasks, other, raw, ok}` shape.
export function parseTodo(content, ok = true) {
    const {tasks, other} = splitLines(content);
    return {tasks, other, raw: content, ok};
}

// Task operations
const normalizeTaskText = text => text.replace(/[\r\n\u2028\u2029]+/g, ' ');

export function toggleTask(content, index, now = new Date()) {
    const lines = content.split('\n');
    const line = lines[index];
    if (line === undefined) {
        return content;
    }

    // A CRLF line keeps a trailing '\r'; match without it, then put it back.
    const cr = line.endsWith('\r') ? '\r' : '';
    const match = (cr ? line.slice(0, -1) : line)
        .match(/^(\s*-\s+\[)([ xX])(\]\s+)(.*)$/);
    if (!match) {
        return content;
    }

    const done = match[2].toLowerCase() === 'x';
    if (!done && isBeforeTaskStart(match[4], now)) {
        return content;
    }
    lines[index] = match[1] + (done ? ' ' : 'x') + match[3] + match[4] + cr;
    return lines.join('\n');
}

export function editTask(content, index, text) {
    const lines = content.split('\n');
    if (index < 0 || index >= lines.length) {
        return content;
    }

    // CR stripped before matching, or a CRLF file loses its checkbox.
    const raw = lines[index];
    const cr = raw.endsWith('\r') ? '\r' : '';
    const match = (cr ? raw.slice(0, -1) : raw)
        .match(/^(\s*-\s+\[[ xX]\]\s+).*$/);
    if (match) {
        lines[index] = match[1] + normalizeTaskText(text) + cr;
    } else {
        lines[index] = text + cr;
    }

    return lines.join('\n');
}

export function deleteTask(content, index) {
    const lines = content.split('\n');
    if (index < 0 || index >= lines.length) {
        return content;
    }

    lines.splice(index, 1);
    if (index > 0 && index === lines.length && !content.endsWith('\n')) {
        // The CR belonged to the separator before the deleted final line.
        lines[index - 1] = lines[index - 1].replace(/\r$/, '');
    }
    return lines.join('\n');
}

export function hasAmbiguousCategory(categories, name) {
    const first = categories.findIndex(category => category.name === name);
    return first !== -1 && categories.some((category, index) => index > first && category.name === name);
}

export function addTask(content, text, categoryName = FALLBACK_CATEGORY) {
    const doc = parseDocument(content);
    if (hasAmbiguousCategory(doc.categories, categoryName)) {
        return content;
    }
    const categoryIndex = doc.categories.findIndex(category => category.name === categoryName);
    const target = doc.categories[categoryIndex];
    const lines = content.split('\n');
    const lastTask = target && categoryTasks(target).at(-1);
    const cr = doc.eol === '\r\n' ? '\r' : '';
    const taskLine = `- [ ] ${normalizeTaskText(text)}`;

    if (target?.headingIndex !== undefined) {
        const end = doc.categories[categoryIndex + 1]?.headingIndex ??
            (content.endsWith('\n') ? lines.length - 1 : lines.length);
        const nextLine = lastTask ? (target.items.indexOf(lastTask) + 1 === target.preCount
            ? target.headingIndex : lastTask.index) + 1 : end;

        // At an unterminated EOF the prior line needs a separator and the new last line has none.
        if (nextLine === lines.length && !lines[nextLine - 1].endsWith('\r')) {
            lines[nextLine - 1] += cr;
        }
        lines.splice(nextLine, 0, taskLine + (nextLine < lines.length ? cr : ''));
        return lines.join('\n');
    }

    // Adding the document scaffold does not require reserializing existing tasks.
    if (lines.at(-1) === '') {
        lines.pop();
    } else if (!lines.at(-1).endsWith('\r')) {
        lines[lines.length - 1] += cr;
    }
    if (target) {
        const nextLine = lastTask ? lastTask.index + 1
            : doc.categories[categoryIndex + 1]?.headingIndex ?? lines.length;
        lines.splice(nextLine, 0, taskLine + cr);
    } else {
        lines.push(`## ${categoryName}${cr}`, taskLine + cr);
    }
    const first = doc.categories[0];
    if (first?.implicit && (first === target || categoryTasks(first).length > 0)) {
        lines.splice(doc.title === null ? 0 : 1, 0, `## ${FALLBACK_CATEGORY}${cr}`);
    }
    if (doc.title === null) {
        lines.unshift(`# TODO${cr}`);
    }
    return lines.join('\n') + '\n';
}

export function indentationColumns(prefix) {
    let columns = 0;
    for (const character of prefix) {
        columns += character === '\t' ? 4 - (columns % 4) : 1;
    }
    return columns;
}

function taskBlocks(content, doc = parseDocument(content)) {
    const categories = new Map();
    for (const category of doc.categories) {
        for (const {index} of categoryTasks(category)) {
            categories.set(index, category);
        }
    }

    const blocks = [];
    const ancestors = [];
    for (const [index, line] of content.split('\n').entries()) {
        if (!line.trim()) {
            continue;
        }
        const prefix = line.match(/^[ \t]*/)[0];
        const indent = indentationColumns(prefix);
        while (ancestors.length && ancestors.at(-1).contentColumn > indent) {
            ancestors.pop();
        }
        for (const ancestor of ancestors) {
            ancestor.end = index + 1;
        }

        const marker = line.slice(prefix.length).match(/^([-+*]|\d{1,9}[.)])([ \t]+)/);
        if (marker) {
            const markerEnd = indentationColumns(prefix + marker[1]);
            const padding = indentationColumns(prefix + marker[0]) - markerEnd;
            const block = {
                index, end: index + 1,
                parent: ancestors.at(-1)?.index ?? null,
                category: categories.get(index),
                contentColumn: markerEnd + (padding <= 4 ? padding : 1),
            };
            ancestors.push(block);
            if (block.category) {
                blocks.push(block);
            }
        }
    }
    return blocks;
}

export function taskReorderGroup(content, index) {
    return siblingsOf(taskBlocks(content), index);
}

function siblingsOf(blocks, index) {
    const source = blocks.find(block => block.index === index);
    if (!source) {
        return [];
    }
    return blocks.filter(block => block.category === source.category && block.parent === source.parent);
}

export function moveTaskTo(content, fromIndex, toIndex) {
    if (fromIndex === toIndex) {
        return content;
    }
    const blocks = taskBlocks(content);
    const siblings = siblingsOf(blocks, fromIndex);
    const source = siblings.find(block => block.index === fromIndex);
    const target = siblings.find(block => block.index === toIndex);
    if (!source || !target) {
        return content;
    }

    const lines = relocateTaskLines(content, source, fromIndex < toIndex ? target.end : target.index);
    const proposed = lines.map(({text}) => text).join('\n');
    // Uneven but initially valid siblings can become parent and child after a swap.
    return keptTaskParents(blocks, proposed, lines) ? proposed : content;
}

function relocateTaskLines(content, source, destination, rebase = false) {
    const original = content.split('\n').map((text, index) => ({text, index}));
    const originalEnd = original.length - 1;
    const length = source.end - source.index;
    const moving = original.splice(source.index, length);
    if (rebase) {
        const rootColumns = indentationColumns(moving[0].text.match(/^[ \t]*/)[0]);
        if (rootColumns > 0) {
            for (const line of moving) {
                line.text = reindentLine(line.text, rootColumns);
            }
        }
    }
    const insertion = destination > source.index ? destination - length : destination;
    const lines = original.slice(0, insertion).concat(moving, original.slice(insertion));

    // CR belongs to the separator. Swap it when an unterminated final line moves.
    if (lines[originalEnd].index !== originalEnd && lines[originalEnd].text.endsWith('\r')) {
        const previousEnd = lines.find(line => line.index === originalEnd);
        previousEnd.text += '\r';
        lines[originalEnd].text = lines[originalEnd].text.slice(0, -1);
    }
    return lines;
}

function reindentLine(text, removeColumns, addedPrefix = '') {
    if (!text.trim() || (removeColumns === 0 && !addedPrefix)) {
        return text;
    }
    const prefix = text.match(/^[ \t]*/)[0];
    const remaining = Math.max(0, indentationColumns(prefix) - removeColumns);
    const indent = addedPrefix + ' '.repeat(remaining);
    const body = text.slice(prefix.length);
    // A tab after a list marker can change width when the marker moves.
    const marker = body.match(/^([-+*]|\d{1,9}[.)])([ \t]+)/);
    if (marker?.[2].includes('\t')) {
        const padding = indentationColumns(prefix + marker[0]) - indentationColumns(prefix + marker[1]);
        return indent + marker[1] + ' '.repeat(padding) + body.slice(marker[0].length);
    }
    return indent + body;
}

function keptTaskParents(before, proposed, lines, promotedIndex = null) {
    const originalParents = new Map(before.map(({index, parent}) =>
        [index, index === promotedIndex ? null : parent]));
    return taskParentsMatch(originalParents, taskBlocks(proposed), lines);
}

function taskParentsMatch(expected, proposedBlocks, lines) {
    return proposedBlocks.length === expected.size && proposedBlocks.every(({index, parent}) =>
        expected.get(lines[index].index) === (parent === null ? null : lines[parent].index));
}

export function taskMoveCategories(content, sourceIndex) {
    const doc = parseDocument(content);
    const source = doc.categories.find(category => categoryTasks(category)
        .some(task => task.index === sourceIndex));
    if (!source) {
        return [];
    }
    return doc.categories.filter(category => category !== source &&
        !hasAmbiguousCategory(doc.categories, category.name)).map(({name}) => name);
}

export function moveTaskToCategory(content, sourceIndex, name) {
    const doc = parseDocument(content);
    const blocks = taskBlocks(content, doc);
    const source = blocks.find(block => block.index === sourceIndex);
    const target = doc.categories.findIndex(category => category.name === name);
    if (!source || target === -1 || source.category === doc.categories[target] ||
        hasAmbiguousCategory(doc.categories, name)) {
        return content;
    }

    const end = content.split('\n').length - Number(content.endsWith('\n'));
    const destination = doc.categories[target + 1]?.headingIndex ?? end;
    const lines = relocateTaskLines(content, source, destination, true);
    const proposed = lines.map(({text}) => text).join('\n');
    return keptTaskParents(blocks, proposed, lines, sourceIndex) ? proposed : content;
}

export function copyTaskMarkdown(content, sourceIndex) {
    const source = taskBlocks(content).find(block => block.index === sourceIndex);
    if (!source) {
        return null;
    }
    const lines = content.split('\n').slice(source.index, source.end);
    const columns = indentationColumns(lines[0].match(/^[ \t]*/)[0]);
    return lines.map(line => reindentLine(line.replace(/\r$/, ''), columns)).join('\n');
}

export function pasteTaskMarkdown(content, targetIndex, markdown) {
    if (typeof markdown !== 'string' || markdown.length > 64 * 1024 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/.test(markdown)) {
        return content;
    }
    const normalized = markdown.replace(/\r\n/g, '\n').replace(/(?:\n[ \t]*)+$/, '');
    if (!normalized || normalized.includes('\r')) {
        return content;
    }

    const pastedLines = normalized.split('\n');
    const clipboardDoc = parseDocument(normalized);
    const pastedBlocks = taskBlocks(normalized, clipboardDoc);
    const parsedTasks = clipboardDoc.categories.flatMap(categoryTasks);
    // Every checkbox must be accounted for, including when stripping reminder IDs.
    if (parsedTasks.length !== pastedBlocks.length || parsedTasks.some((task, index) =>
        task.index !== pastedBlocks[index].index || !task.text)) {
        return content;
    }
    const root = pastedBlocks[0];
    if (root?.index !== 0 || root.end !== pastedLines.length) {
        return content;
    }
    const blocks = taskBlocks(content);
    const target = blocks.find(block => block.index === targetIndex);
    if (!target) {
        return content;
    }

    const lines = content.split('\n').map((text, index) => ({text, index}));
    const rootColumns = indentationColumns(pastedLines[0].match(/^[ \t]*/)[0]);
    const prefix = lines[targetIndex].text.match(/^[ \t]*/)[0];
    for (const {index} of pastedBlocks) {
        const [, marker, raw] = pastedLines[index].match(/^([ \t]*-\s+\[[ xX]\]\s+)(.*)$/);
        if (taskTagSpans(raw).some(tag => tag.key === REMINDER_ID_TAG)) {
            const withoutId = updateTaskTagText(raw, REMINDER_ID_TAG, null, {resolveDuplicates: true});
            if (withoutId === null) {
                return content;
            }
            pastedLines[index] = marker + withoutId;
        }
    }
    const nextId = lines.length;
    const cr = content.includes('\r\n') ? '\r' : '';
    const atEnd = target.end === lines.length;
    if (atEnd && !lines.at(-1).text.endsWith('\r')) {
        lines.at(-1).text += cr;
    }
    const inserted = pastedLines.map((line, index) => ({
        text: reindentLine(line, rootColumns, prefix) +
            (atEnd && index === pastedLines.length - 1 ? '' : cr),
        index: nextId + index,
    }));
    const combined = lines.slice(0, target.end).concat(inserted, lines.slice(target.end));
    const proposed = combined.map(({text}) => text).join('\n');
    const proposedBlocks = taskBlocks(proposed);
    if (proposedBlocks.find(block => block.index === target.end)?.end !== target.end + inserted.length) {
        return content;
    }
    const parents = new Map(blocks.map(({index, parent}) => [index, parent]));
    for (const {index, parent} of pastedBlocks) {
        parents.set(nextId + index, parent === null ? target.parent : nextId + parent);
    }
    return taskParentsMatch(parents, proposedBlocks, combined) ? proposed : content;
}

// Category Operations
const _hasContentAboveHeading = category =>
    category.items.slice(0, category.preCount ?? 0)
        .some(item => item.type !== 'extra' || item.raw.trim() !== '');

const _moveBlocker = category => {
    if (category.implicit) {
        return 'implicit';
    }
    return _hasContentAboveHeading(category) ? 'carrier' : null;
};

export function categoryMoveBlocker(content, name) {
    const doc = parseDocument(content);
    if (hasAmbiguousCategory(doc.categories, name)) {
        return 'ambiguous';
    }
    const category = doc.categories.find(item => item.name === name);
    return category ? _moveBlocker(category) : 'unknown';
}

export function firstCategoryMoveBlocker(content) {
    const doc = parseDocument(content);
    const first = doc.categories[0];
    return first ? _moveBlocker(first) : null;
}

export function moveCategoryTo(content, name, toIndex) {
    const doc = parseDocument(content);
    if (hasAmbiguousCategory(doc.categories, name)) {
        return content;
    }
    const fromIndex = doc.categories.findIndex(category => category.name === name);
    if (fromIndex === -1 || toIndex < 0 || toIndex >= doc.categories.length) {
        return content;
    }
    const category = doc.categories[fromIndex];
    if (_moveBlocker(category)) {
        return content;
    }
    if (toIndex === 0 && _moveBlocker(doc.categories[0])) {
        return content;
    }
    if (fromIndex === toIndex) {
        return content;
    }

    // Blank `preCount` lines are layout: hand them to the preamble.
    const preCount = category.preCount ?? 0;
    if (preCount > 0) {
        doc.preamble = (doc.preamble ?? []).concat(category.items.slice(0, preCount));
        category.items = category.items.slice(preCount);
        delete category.preCount;
    }

    doc.categories.splice(fromIndex, 1);
    doc.categories.splice(toIndex, 0, category);
    return serializeDocument(doc);
}

export function isUsableCategoryName(name) {
    return name.length > 0 && !/[\r\n]/.test(name) && !name.startsWith('#');
}

export function addCategory(content, name) {
    const trimmed = name.trim();
    if (!isUsableCategoryName(trimmed)) {
        return content;
    }
    const doc = parseDocument(content);
    if (doc.categories.some(category => category.name === trimmed)) {
        return content;
    }
    doc.categories.push({name: trimmed, items: [], implicit: false});
    return serializeDocument(doc);
}

export function deleteCategory(content, name) {
    const doc = parseDocument(content);
    if (hasAmbiguousCategory(doc.categories, name)) {
        return content;
    }
    const idx = doc.categories.findIndex(category => category.name === name);
    if (idx === -1 || doc.categories[idx].implicit) {
        return content;
    }
    doc.categories.splice(idx, 1);
    return serializeDocument(doc);
}

export function renameCategory(content, oldName, newName) {
    const trimmed = newName.trim();
    if (!isUsableCategoryName(trimmed)) {
        return content;
    }
    const doc = parseDocument(content);
    if (hasAmbiguousCategory(doc.categories, oldName)) {
        return content;
    }
    const category = doc.categories.find(item => item.name === oldName);
    if (!category || category.implicit) {
        return content;
    }
    if (trimmed === oldName) {
        return content;
    }
    if (doc.categories.some(item => item !== category && item.name === trimmed)) {
        return content;
    }
    category.name = trimmed;
    // Items must move below the new heading: the takeover relationship is gone.
    delete category.preCount;
    return serializeDocument(doc);
}

export function addTaskTag(content, index, key, value) {
    if (!/^\w+$/.test(key) || value.length === 0 || /[)\n\r]/.test(value)) {
        return content;
    }
    const doc = parseDocument(content);
    for (const category of doc.categories) {
        const task = categoryTasks(category).find(item => item.index === index);
        if (!task) {
            continue;
        }
        task.tags.push([key, value]);
        task.raw = `${task.raw} @${key}(${value})`;
        task.text = deriveText(task.raw);
        return serializeDocument(doc);
    }
    return content;
}

export function isDueDate(value) {
    if (typeof value !== 'string' || value.length !== 10 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }
    const [year, month, day] = value.split('-').map(Number);
    if (year === 0 || month < 1 || month > 12 || day < 1) {
        return false;
    }
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return day <= daysInMonth[month - 1];
}

export function parseTaskDate(value, {allowTime = false} = {}) {
    if (typeof value !== 'string') {
        return null;
    }
    const match = /^(\d{4}-\d{2}-\d{2})(?: at ([01]\d|2[0-3]):([0-5]\d))?$/u.exec(value);
    if (!match || match[0] !== value || !isDueDate(match[1]) || (!allowTime && match[2])) {
        return null;
    }
    const [, date, hours, minutes] = match;
    return hours ? {date, time: `${hours}:${minutes}`} : {date};
}

export function getTaskTitle(raw) {
    return deriveText(raw.replace(/@\w+\(\)/g, ''));
}

export function replaceTaskTitle(raw, title) {
    const clean = normalizeTaskText(title).trim();
    if (!clean || taskTagSpans(clean).length) {
        return null;
    }
    if (clean === getTaskTitle(raw)) {
        return raw;
    }
    const existing = taskTagSpans(raw);
    const tags = existing.map(({start, end}) => raw.slice(start, end));
    const firstTag = existing[0]?.start ?? raw.length;
    const prefix = raw.slice(0, firstTag);
    const updated = deriveText(prefix) === getTaskTitle(raw)
        ? clean + prefix.slice(prefix.trimEnd().length) + raw.slice(firstTag)
        : [clean, ...tags].join(' ');
    const spans = taskTagSpans(updated);
    return spans.length === tags.length &&
        spans.every(({start, end}, index) => updated.slice(start, end) === tags[index]) ? updated : null;
}

export function getTaskTagValues(raw, key) {
    return taskTagSpans(raw).filter(tag => tag.key === key).map(tag => tag.value);
}

export const REMINDER_ID_TAG = 'notifyid';

export function getReminderTaskId(raw) {
    const ids = getTaskTagValues(raw, REMINDER_ID_TAG);
    return ids.length === 1 &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ids[0])
        ? ids[0] : null;
}

export function mapTaskTagValues(raw, key, update) {
    let next = raw;
    for (const tag of taskTagSpans(raw).reverse()) {
        if (tag.key === key) {
            const value = update(tag.value);
            if (typeof value !== 'string' || /[)\r\n\u2028\u2029]/.test(value)) {
                return null;
            }
            next = next.slice(0, tag.start) + `@${key}(${value})` + next.slice(tag.end);
        }
    }
    return next;
}

export function getTaskTag(raw, key, parse) {
    const values = getTaskTagValues(raw, key);
    if (values.length === 0) {
        return {status: 'absent'};
    }
    if (values.length > 1) {
        return {status: 'duplicate'};
    }
    const parsed = parse(values[0]);
    return parsed ? {...parsed, status: 'valid'} : {status: 'invalid'};
}

export function getTaskStart(raw) {
    return getTaskTag(raw, 'start', parseTaskDate);
}

export function getTaskDue(raw) {
    return getTaskTag(raw, 'due', value => parseTaskDate(value, {allowTime: true}));
}

export function getTaskStarred(raw) {
    return getTaskTag(raw, 'starred', value => value === '1' ? {starred: true} : null);
}

export function taskDates(raw) {
    const start = getTaskStart(raw);
    const {status, ...due} = getTaskDue(raw);
    return {start: start.date ?? null, due: status === 'valid' ? due : null};
}

export function localDateString(date = new Date()) {
    const year = String(date.getFullYear()).padStart(4, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

export function localTaskTimestamp(date, time = '00:00') {
    return Date.parse(`${date}T${time}:00`);
}

export function isBeforeTaskStart(raw, now = new Date()) {
    const {date} = getTaskStart(raw);
    return date !== undefined && localDateString(now) < date;
}

function removeTaskTagSpan(raw, {start, end}) {
    if (raw[start - 1] === ' ' && (start === 1 || !/\s/.test(raw[start - 2])) &&
        (end === raw.length || /\s/.test(raw[end]))) {
        start--;
    } else if (start === 0 && raw[end] === ' ' && !/\s/.test(raw[end + 1] ?? '')) {
        end++;
    }
    return raw.slice(0, start) + raw.slice(end);
}

export function getTaskDueValues(raw) {
    return getTaskTagValues(raw, 'due');
}

// A null value clears the tag. A null result means the draft was rejected.
export function updateTaskTagText(text, key, value, {resolveDuplicates = false} = {}) {
    if (!/^\w+$/.test(key) || (value !== null &&
        (typeof value !== 'string' || !value || /[)\r\n\u2028\u2029]/.test(value)))) {
        return null;
    }
    const expectedRaw = normalizeTaskText(text);
    const tags = taskTagSpans(expectedRaw);
    const targets = tags.filter(tag => tag.key === key);
    if (targets.length > 1 && !resolveDuplicates) {
        return null;
    }
    if (targets.length === 0 && value === null) {
        return expectedRaw;
    }

    const replacement = value === null ? '' : `@${key}(${value})`;
    const first = targets[0];
    let raw = expectedRaw;
    if (first) {
        for (const tag of targets.slice(value === null ? 0 : 1).reverse()) {
            raw = removeTaskTagSpan(raw, tag);
        }
        if (value !== null) {
            raw = raw.slice(0, first.start) + replacement + raw.slice(first.end);
        }
    } else {
        const text = raw.trimEnd();
        raw = text + (text ? ' ' : '') + replacement + raw.slice(text.length);
    }

    if (value === null && !deriveText(raw)) {
        return null;
    }

    // Splicing a tag can join raw fragments into a token or complete an open tag.
    const expectedTags = tags.flatMap(tag => {
        if (tag.key !== key) {
            return [expectedRaw.slice(tag.start, tag.end)];
        }
        return tag === first && value !== null ? [replacement] : [];
    });
    if (!first) {
        expectedTags.push(replacement);
    }
    const actualTags = taskTagSpans(raw);
    if (actualTags.length !== expectedTags.length ||
        !actualTags.every((tag, i) => raw.slice(tag.start, tag.end) === expectedTags[i])) {
        return null;
    }

    return raw;
}

export function updateTaskDueText(text, date, options) {
    if (date !== null && !parseTaskDate(date, {allowTime: true})) {
        return null;
    }
    return updateTaskTagText(text, 'due', date, options);
}

// expectedRaw is the task text from the displayed snapshot.
export function replaceTaskText(content, index, expectedRaw, nextRaw) {
    return replaceTaskTexts(content, [{index, expectedRaw, nextRaw}]);
}

export function replaceTaskTexts(content, changes) {
    const lines = content.split('\n');
    for (const {index, expectedRaw, nextRaw} of changes) {
        if (!Number.isInteger(index) || typeof expectedRaw !== 'string' || typeof nextRaw !== 'string') {
            return content;
        }
        const line = lines[index];
        if (line === undefined) {
            return content;
        }
        const cr = line.endsWith('\r') ? '\r' : '';
        const match = (cr ? line.slice(0, -1) : line)
            .match(/^(\s*-\s+\[[ xX]\]\s+)(.*)$/);
        if (!match || match[2] !== expectedRaw) {
            return content;
        }
        lines[index] = match[1] + normalizeTaskText(nextRaw) + cr;
    }
    return lines.join('\n');
}

export function updateTaskDue(content, index, expectedRaw, date, options) {
    if (typeof expectedRaw !== 'string') {
        return content;
    }
    return replaceTaskText(content, index, expectedRaw, updateTaskDueText(expectedRaw, date, options));
}

export function toggleTaskStar(content, index, expectedRaw) {
    if (typeof expectedRaw !== 'string') {
        return content;
    }
    const {status} = getTaskStarred(expectedRaw);
    const value = status === 'valid' ? null : '1';
    const next = updateTaskTagText(expectedRaw, 'starred', value, {resolveDuplicates: true});
    return replaceTaskText(content, index, expectedRaw, next);
}

export function writeTodo(path, content) {
    return replaceTodo(path, content).ok;
}

// `bom` restores the signature that decodeTodo() removed. `bytes` is exactly what was written.
export function replaceTodo(path, content, expectedEtag = null, bom = false) {
    // Reject undefined and empty content: GJS marshals an empty Uint8Array to NULL and the write is a silent no-op.
    if (content === undefined || content === '') {
        throw new Error('todo: writeTodo requires a non-empty content string');
    }

    const file = Gio.File.new_for_path(path);
    // replace_contents expects a Uint8Array (guint8[]), which TextEncoder yields.
    const bytes = new TextEncoder().encode(bom ? `\uFEFF${content}` : content);
    try {
        const [ok, etag] = file.replace_contents(bytes, expectedEtag,
            false, Gio.FileCreateFlags.NONE, null);
        // An edit can move a U+FEFF from inside the document to byte zero.
        // The next read treats that character as the signature.
        const raw = !bom && content.startsWith('\uFEFF') ? content.slice(1) : content;
        return {ok, etag, bytes, raw};
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG)) {
            return {ok: false, conflict: true};
        }
        console.error(`todo: failed to write ${path}: ${e}`);
        return {ok: false};
    }
}
