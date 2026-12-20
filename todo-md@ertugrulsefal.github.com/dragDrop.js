import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';

import * as Storage from './storage.js';

// Drag and drop for tasks and categories, plus the keyboard task move.
export class DragDrop {
    constructor(ext) {
        this._ext = ext;
    }

    // The insertion line lives on Main.uiGroup, so it never joins the menu's
    // layout. The monitor registers only while a drag is in flight.
    setupDragAndDrop() {
        this._ext._dragMonitor = {
            dragMotion: event => this.onDragMotion(event),
            dragDrop: () => DND.DragDropResult.CONTINUE,
        };
        this._ext._dropLine = new St.Widget({style_class: 'todo-drop-line todo-drop-line-h'});
        this._ext._dropLine.visible = false;
        Main.uiGroup.add_child(this._ext._dropLine);
        this._ext._tabDropLine = new St.Widget({style_class: 'todo-drop-line todo-drop-line-h'});
        this._ext._tabDropLine.visible = false;
        Main.uiGroup.add_child(this._ext._tabDropLine);
        this._ext._dragHint = new St.Label({style_class: 'todo-drag-hint'});
        this._ext._dragHint.visible = false;
        Main.uiGroup.add_child(this._ext._dragHint);
    }

    // The menu is raised over its uiGroup siblings, so lift the drag actors above
    // it; done here, not in dragMotion, to keep the drag clone on top.
    raiseDragActors() {
        for (const actor of [this._ext._dropLine, this._ext._tabDropLine, this._ext._dragHint]) {
            if (actor) {
                Main.uiGroup.set_child_above_sibling(actor, null);
            }
        }
    }

    onDragBegin(index, categoryName, snapshot) {
        this._ext._dragging = {kind: 'task', index, category: categoryName, snapshot,
            siblings: Storage.taskReorderGroup(snapshot.raw, index), targets: new Map()};
        DND.addDragMonitor(this._ext._dragMonitor);
        this.raiseDragActors();
    }

    // The file's heading order IS the tab order, so a drop rewrites the document.
    // blocked/anchor come from the same predicates storage refuses on, decided once.
    onCategoryDragBegin(name, index) {
        const snapshot = this._ext._file.read();
        const content = snapshot.raw;
        this._ext._dragging = {
            kind: 'category',
            snapshot,
            name,
            index,
            blocked: Storage.categoryMoveBlocker(content, name),
            anchor: Storage.firstCategoryMoveBlocker(content),
            toIndex: -1,
        };
        // Reset interactions now; the drag-end refresh re-renders them.
        DND.addDragMonitor(this._ext._dragMonitor);
        this.raiseDragActors();
        this.startAutoScroll();
    }

    // The drag is over, dropped or not — not inside acceptDrop, which still holds
    // the drag actor.
    onDragEnd() {
        this._ext._dragging = null;
        DND.removeDragMonitor(this._ext._dragMonitor);
        this.stopAutoScroll();
        this.hideDropLine();
        this.hideTabDrop();
        this.hideDragHint();
        this._ext._menu.refreshTodoMenu();
    }

    // Called by the Shell through acceptDrop; true finishes the drag. A task only
    // moves inside its own category, so another category's row returns false.
    onDrop(toIndex, toCategory) {
        if (this._ext._file.saving) {
            this._ext._menu.showNotice('Still saving changes. Try again in a moment.');
            return false;
        }
        if (this._ext._dragging?.kind === 'category') {
            return this.onCategoryDrop();
        }
        const drag = this._ext._dragging;
        if (!drag || drag.category !== toCategory || drag.index === toIndex) {
            return false;
        }
        const updated = Storage.moveTaskTo(drag.snapshot.raw, drag.index, toIndex);
        if (updated === drag.snapshot.raw) {
            return false;
        }
        this._commitMove(updated, drag.snapshot);
        return true;
    }

    // The destination slot refers to the heading order at drag start.
    onCategoryDrop() {
        const drag = this._ext._dragging;
        if (!drag || drag.kind !== 'category'
            || drag.blocked !== null || drag.toIndex < 0
            || this.categorySlotAt(this._ext._dragX, this._ext._dragY) === null) {
            return false;
        }
        const updated = Storage.moveCategoryTo(drag.snapshot.raw, drag.name, drag.toIndex);
        if (updated === drag.snapshot.raw) {
            return false;
        }
        this._commitMove(updated, drag.snapshot);
        return true;
    }

    // Shows the insertion line above or below the row under the pointer; NO_DROP
    // gives the no-drop cursor.
    onDragMotion(event) {
        if (this._ext._dragging?.kind === 'category') {
            return this.onCategoryDragMotion(event);
        }
        if (!this._ext._dragging) {
            return DND.DragMotionResult.CONTINUE;
        }
        const row = this.findTaskRow(event.targetActor);
        const drag = this._ext._dragging;
        const target = drag.siblings.find(block => block.index === row?._todoIndex);
        if (target && target.index !== drag.index && !drag.targets.has(target.index)) {
            drag.targets.set(target.index,
                Storage.moveTaskTo(drag.snapshot.raw, drag.index, target.index) !== drag.snapshot.raw);
        }
        if (!target || !drag.targets.get(target.index)) {
            this.hideDropLine();
            return DND.DragMotionResult.NO_DROP;
        }
        const below = target.index > drag.index;
        const rendered = this._ext._contentSection.box.get_children();
        const anchor = below ? rendered.findLast(candidate => {
            const index = candidate._todoIndex ?? candidate._todoBulletIndex;
            return index >= target.index && index < target.end;
        }) ?? row : row;
        const [x, y] = anchor.get_transformed_position();
        this._ext._dropLine.set_width(anchor.get_width());
        this._ext._dropLine.set_position(x, below ? y + anchor.get_height() : y);
        this._ext._dropLine.visible = true;
        return DND.DragMotionResult.MOVE_DROP;
    }

    // A refused spot answers NO_DROP and says why in the hint.
    onCategoryDragMotion(event) {
        const drag = this._ext._dragging;
        drag.toIndex = -1;
        this._ext._dragX = event.x;
        this._ext._dragY = event.y;
        const slot = this.categorySlotAt(event.x, event.y);
        if (slot === null) {
            this.hideTabDrop();
            this.hideDragHint();
            return DND.DragMotionResult.NO_DROP;
        }
        if (drag.blocked !== null) {
            this.hideTabDrop();
            this.showDragHint(`"${drag.name}" can't be moved: `
                + this.blockerReason(drag.blocked));
            return DND.DragMotionResult.NO_DROP;
        }
        // Position 0 is a fixed anchor while the first category can't move.
        if (slot === 0 && drag.anchor !== null) {
            this.hideTabDrop();
            this.showDragHint(`Can't drop before "${this.firstCategoryName()}": `
                + this.blockerReason(drag.anchor));
            return DND.DragMotionResult.NO_DROP;
        }
        const toIndex = slot > drag.index ? slot - 1 : slot;
        if (toIndex === drag.index) {
            this.hideTabDrop();
            this.hideDragHint();
            return DND.DragMotionResult.NO_DROP;
        }
        drag.toIndex = toIndex;
        this.hideDragHint();
        this.positionTabDropLine(slot);
        return DND.DragMotionResult.MOVE_DROP;
    }

    // Restrict the stage position to the visible category portion of the scroller.
    categorySlotAt(x, y) {
        const sidebar = this._ext._sidebar;
        const tabs = sidebar.categoryButtons;
        if (!sidebar.bar.visible || tabs.length === 0) {
            return null;
        }
        const {categoryList, scroller} = sidebar;
        const [sx, sy] = scroller.get_transformed_position();
        const [, cy] = categoryList.get_transformed_position();
        if (x < sx || x > sx + scroller.get_width()
            || y < Math.max(sy, cy)
            || y > Math.min(sy + scroller.get_height(), cy + categoryList.get_height())) {
            return null;
        }
        let slot = 0;
        for (const tab of tabs) {
            const [, ty] = tab.get_transformed_position();
            if (y > ty + tab.get_height() / 2) {
                slot += 1;
            }
        }
        return slot;
    }

    categoryTabs() {
        return this._ext._sidebar.categoryButtons;
    }

    // The first category's name, for the refusal text.
    firstCategoryName() {
        const tabs = this.categoryTabs();
        return tabs.length > 0 ? tabs[0]._todoCategoryName : '';
    }

    positionTabDropLine(slot) {
        if (!this._ext._tabDropLine) {
            return;
        }
        const tabs = this.categoryTabs();
        const target = slot < tabs.length ? tabs[slot] : tabs[tabs.length - 1];
        const row = target.get_parent();
        const [tx, ty] = row.get_transformed_position();
        this._ext._tabDropLine.set_position(
            tx, slot < tabs.length ? ty : ty + row.get_height());
        this._ext._tabDropLine.set_width(row.get_width());
        this._ext._tabDropLine.visible = true;
    }

    hideTabDrop() {
        if (this._ext._tabDropLine) {
            this._ext._tabDropLine.visible = false;
        }
    }

    // Say why a category drop is refused, near the header.
    showDragHint(text) {
        if (!this._ext._dragHint) {
            return;
        }
        this._ext._dragHint.set_text(text);
        const header = this._ext._menu.header;
        const [bx, by] = header.get_transformed_position();
        this._ext._dragHint.set_position(bx, by + header.get_height() + 4);
        this._ext._dragHint.visible = true;
    }

    hideDragHint() {
        if (this._ext._dragHint) {
            this._ext._dragHint.visible = false;
        }
    }

    // The shared half of both refusal texts.
    blockerReason(reason) {
        if (reason === 'ambiguous') {
            return 'more than one section has that name. Rename the duplicate headings in the Markdown file.';
        }
        return reason === 'implicit'
            ? 'it has no heading of its own.'
            : 'it holds content above the first heading.';
    }

    // A Shell drag does not move a ScrollView's adjustment.
    startAutoScroll() {
        this._ext._dragX = null;
        this._ext._dragY = null;
        this._ext._autoscrollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
            this.autoScrollStep();
            return GLib.SOURCE_CONTINUE;
        });
    }

    stopAutoScroll() {
        if (this._ext._autoscrollId) {
            GLib.Source.remove(this._ext._autoscrollId);
            this._ext._autoscrollId = 0;
        }
        this._ext._dragX = null;
        this._ext._dragY = null;
    }

    autoScrollStep() {
        if (this._ext._dragging?.kind !== 'category' || this._ext._dragX === null) {
            return;
        }
        const scroller = this._ext._sidebar.scroller;
        const adjustment = scroller.vadjustment;
        if (!adjustment) {
            return;
        }
        const [sx, sy] = scroller.get_transformed_position();
        const height = scroller.get_height();
        if (this._ext._dragX < sx || this._ext._dragX > sx + scroller.get_width()
            || this._ext._dragY < sy || this._ext._dragY > sy + height) {
            return;
        }
        const EDGE = 24;
        const STEP = 8;
        let delta = 0;
        if (this._ext._dragY < sy + EDGE) {
            delta = -STEP;
        } else if (this._ext._dragY > sy + height - EDGE) {
            delta = STEP;
        }
        if (delta !== 0) {
            const previous = adjustment.value;
            adjustment.value = Math.max(adjustment.lower,
                Math.min(adjustment.upper - adjustment.page_size,
                    adjustment.value + delta));
            if (adjustment.value !== previous) {
                this.onCategoryDragMotion({x: this._ext._dragX, y: this._ext._dragY});
            }
        }
    }

    findTaskRow(actor) {
        let current = actor;
        while (current) {
            if (current._delegate instanceof PopupMenu.PopupBaseMenuItem
                && current._todoCategory !== undefined) {
                return current;
            }
            current = current.get_parent();
        }
        return null;
    }

    hideDropLine() {
        if (this._ext._dropLine) {
            this._ext._dropLine.visible = false;
        }
    }

    // Alt+Up and Alt+Down move the same blocks as pointer dragging.
    async moveTask(index, categoryName, direction, snapshot) {
        const siblings = Storage.taskReorderGroup(snapshot.raw, index);
        const position = siblings.findIndex(block => block.index === index);
        const source = siblings[position];
        const target = siblings[position + (direction === 'up' ? -1 : 1)];
        if (!source || !target) {
            return;
        }
        const updated = Storage.moveTaskTo(snapshot.raw, index, target.index);
        if (updated === snapshot.raw || !await this._commitMove(updated, snapshot, false)) {
            return;
        }
        this._ext._focusIndex = direction === 'up' ? target.index : target.end - (source.end - index);
        this._ext._menu.refreshTodoMenu();
    }

    async _commitMove(updated, snapshot, refresh = true) {
        const file = this._ext._file;
        if (file.saving) {
            this._ext._menu.showNotice('Still saving changes. Try again in a moment.');
            return false;
        }
        const result = await file.commitDraft(updated, snapshot, {whileRefreshing: true});
        if (this._ext._file !== file) {
            return false;
        }
        if (result === 'saved') {
            this._ext._menu.showNotice('');
            if (refresh) {
                this._ext._menu.refreshTodoMenu();
            }
            return true;
        }
        if (result === 'conflict') {
            this._ext._menu.showNotice('The file changed. Check the updated list and try again.');
            this._ext._loadTodo();
        } else {
            this._ext._menu.showNotice(result === 'pending' ? 'Still loading tasks. Try again.'
                : 'Could not move the item. Try again.');
        }
        return false;
    }
}
