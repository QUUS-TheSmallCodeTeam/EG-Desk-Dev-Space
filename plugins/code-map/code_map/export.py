"""git compatibility for the meaning: notes as deterministic JSONL (same notes, same bytes), and back.

Structure is not exported: scan.py rebuilds it from git. The SQLite file stays the source of truth; the export is
for history, review, backup and moving notes between machines. Nobody edits the export by hand.
"""
import json

HEADER = {'code_map_notes': 1}


def export_notes(store):
    lines = [json.dumps(HEADER, sort_keys=True, separators=(',', ':'))]
    for note in store.all_notes():
        lines.append(json.dumps(note, ensure_ascii=False, sort_keys=True, separators=(',', ':')))
    return '\n'.join(lines) + '\n'


def import_notes(store, text):
    counts = {'added': 0, 'updated': 0, 'kept': 0, 'errors': []}
    for number, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except (ValueError, RecursionError):
            counts['errors'].append('line %d: not JSON' % number)
            continue
        if not isinstance(row, dict):
            counts['errors'].append('line %d: expected JSON object' % number)
            continue
        if 'code_map_notes' in row and 'id' not in row:
            if row.get('code_map_notes') != HEADER['code_map_notes']:
                counts['errors'].append('line %d: unsupported code_map_notes version %s' % (number, row.get('code_map_notes')))
            continue
        try:
            counts[store.upsert_note(row)] += 1
        except Exception as problem:
            counts['errors'].append('line %d: %s' % (number, problem))
    return counts
