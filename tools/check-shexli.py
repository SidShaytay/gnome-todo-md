"""Validate the pinned Shexli report against the exact ZIP it scanned."""

import json
import sys
import zipfile


def legacy_click_site(source):
    # Shexli 0.2.1 matches every constructor, including the fallback on Shell
    # without DndStartGesture. Recheck the branch if its control flow changes.
    lines = source.splitlines()
    sites = [i for i, line in enumerate(lines) if 'Clutter.ClickAction' in line]
    if len(sites) != 1 or 'Clutter.TapAction' in source:
        return None
    i = sites[0]
    if lines[i].strip() != 'const hold = new Clutter.ClickAction();':
        return None
    block = [line.strip() for line in lines[:i] if not line.strip().startswith('//')]
    guard = [
        'const draggable = DND.makeDraggable(title, {manualMode: true});',
        'const startGesture = draggable.startGesture;',
        'if (startGesture) {',
        "title.connect('clicked', toggle);",
        'const hold = new Clutter.LongPressGesture({required_button: 1});',
        'hold.can_not_cancel(startGesture);',
        "hold.connect('recognize', () => startGesture.start_drag(hold.get_point_event(0)));",
        'title.add_action(hold);',
        '} else {',
    ]
    if block[-len(guard):] != guard:
        return None
    return i + 1


def explicit_clipboard_sites(package):
    metadata = json.loads(package.read('metadata.json'))
    if ('clipboard text only when you explicitly choose Copy task as Markdown or Paste Markdown below'
            not in metadata['description']):
        return set()
    actions = package.read('taskActions.js').decode().splitlines()
    calls = {
        'St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, markdown);',
        'St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, markdown) => {',
    }
    sites = {i: line.strip() for i, line in enumerate(actions, 1) if 'St.Clipboard' in line}
    if len(sites) != len(calls) or set(sites.values()) != calls:
        return set()
    rows = package.read('rowFactory.js').decode()
    wiring = package.read('extension.js').decode()
    for label, operation in [('Copy task as Markdown', 'copy'), ('Paste Markdown below', 'paste')]:
        callback = f'_on{operation.title()}Markdown'
        if (f"action('{label}', () => {{\n            close();\n            this.{callback}(task, snapshot);" not in rows
                or rows.count(f'this.{callback}(') != 1
                or f'=> this._tasks.{operation}Markdown(task, snapshot)' not in wiring):
            return set()
    return {(f'{package.filename}:taskActions.js', line) for line in sites}


def reviewed(finding, package):
    rule = finding['rule_id']
    if rule == 'EGO-M-004':
        metadata = json.loads(package.read('metadata.json'))
        return metadata['shell-version'] == ['46', '47', '48', '49', '50', '51']
    if rule == 'EGO-A-005':
        sites = {(site['path'], site['line']) for site in finding['evidence']}
        return len(finding['evidence']) == 2 and sites == explicit_clipboard_sites(package)
    if rule != 'EGO-C49-002' or len(finding['evidence']) != 1:
        return False
    site = finding['evidence'][0]
    if site['path'] != f'{package.filename}:rowFactory.js':
        return False
    line = legacy_click_site(package.read('rowFactory.js').decode())
    return line is not None and line == site['line']


def main():
    report = json.load(sys.stdin)
    summary = report['summary']
    findings = report['findings']
    if (summary['finding_count'] != len(findings) or
            summary['status'] != ('issues_found' if findings else 'clean')):
        sys.exit('ERROR: inconsistent Shexli report')
    print('Shexli:', summary['status'], len(findings), 'findings')
    with zipfile.ZipFile(sys.argv[1]) as package:
        for finding in findings:
            print(finding['rule_id'], finding['message'])
            for evidence in finding['evidence']:
                print(' ', evidence['path'], evidence['line'])
        if not all(reviewed(finding, package) for finding in findings):
            sys.exit('ERROR: unexpected Shexli findings')


if __name__ == '__main__':
    main()
