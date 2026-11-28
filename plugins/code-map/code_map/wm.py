"""Bring notes from a WM file map (.claude/wm/file-map.json) into code-map, on request only.

Two shapes exist (see ~/.claude/hooks/filemap_tree.py):
- old flat: {"directories": {"dir/": "note"}, "key_files": {"path": "note"}, "files": {...}}; values may also be {"note": ...};
- nested mirror: {"name/": {"t": ..., "note": ..., "children": {...}}, "file": {"t": ..., "note": ...}}, at the top or under "tree".
WM's time states (past, present, alt, future, vision) are code-map's, so they carry over as they are.
Re-importing is idempotent: the same text on the same path is skipped; a changed WM note supersedes the earlier WM note there.
"""
import json

from . import store as store_mod

FLAT_SECTIONS = ('directories', 'key_files', 'files')


def wm_entries(data):
    """[(path, note, time_state)] with a non-empty note, in a stable order."""
    out = {}

    def put(path, note, t):
        if not isinstance(note, str) or not note.strip():
            return
        path = path.strip().rstrip('/')
        out[path] = (note.strip(), t if t in store_mod.TIME_STATES else 'present')

    if not isinstance(data, dict):
        return []
    if any(isinstance(data.get(s), dict) for s in FLAT_SECTIONS):
        for section in FLAT_SECTIONS:
            for path, value in (data.get(section) or {}).items():
                if isinstance(value, dict):
                    put(path, value.get('note'), value.get('t'))
                else:
                    put(path, value, None)
    else:
        def walk(node, prefix):
            for key, value in node.items():
                if not isinstance(value, dict) or not ('note' in value or 't' in value or 'children' in value):
                    continue
                path = prefix + key
                put(path, value.get('note'), value.get('t'))
                if isinstance(value.get('children'), dict):
                    walk(value['children'], path if path.endswith('/') else path + '/')
        walk(data['tree'] if isinstance(data.get('tree'), dict) else data, '')
    return sorted((path, note, t) for path, (note, t) in out.items())


def import_wm(store, data, root=None, source=None):
    counts = {'added': 0, 'replaced': 0, 'same': 0, 'cut': 0, 'refused': []}
    for path, note, time_state in wm_entries(data):
        if len(note) > store_mod.MAX_NOTE_CHARS:
            note = note[:store_mod.MAX_NOTE_CHARS - 2].rstrip() + ' …'
            counts['cut'] += 1
        try:
            norm = store_mod.norm_path(path)
        except store_mod.StoreError as problem:
            counts['refused'].append('%s: %s' % (path, problem))
            continue
        current = [n for n in store.notes_for(norm, with_ancestors=False, with_symbols=False) if n['path'] == norm and n['author'] == 'wm']
        if any(n['text'] == note for n in current):
            counts['same'] += 1
            continue
        try:
            store.add_note(norm, note, kind='note', time_state=time_state, author='wm', source=source,
                           replaces=current[-1]['id'] if current else None, root=root)
        except store_mod.StoreError as problem:
            counts['refused'].append('%s: %s' % (path, problem))
            continue
        counts['replaced' if current else 'added'] += 1
    return counts


def load(path):
    with open(path, encoding='utf-8') as handle:
        data = json.load(handle)
    label = 'wm file-map'
    if isinstance(data, dict) and (data.get('version') or data.get('updated')):
        label += ' v%s %s' % (data.get('version', '?'), data.get('updated', ''))
    return data, label.strip()
