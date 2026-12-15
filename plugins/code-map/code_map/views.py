"""Plain-text views shared by the hooks (context for the model) and the MCP tools (tool results).

Written as factual statements, not instructions: both Claude Code and Codex treat hook text as context, and
Claude Code's docs warn that imperative, system-style text can trip prompt-injection defenses.
"""
import os
import time

from . import store as store_mod

NOTE_TEXT_CHARS = 300


def short(sha):
    return sha[:7] if sha else 'no commit'


def when(ms):
    if not ms:
        return 'never'
    try:
        return time.strftime('%Y-%m-%d %H:%M', time.localtime(ms / 1000.0))
    except (OverflowError, OSError, ValueError, TypeError):
        return 'unknown'


def note_line(note, text_chars=NOTE_TEXT_CHARS):
    text = ' '.join(note['text'].split())
    if text_chars <= 0:
        text = ''
    elif len(text) > text_chars:
        text = text[:text_chars - 1] + '…'
    flags = note['kind'] + ', ' + note['time_state'] + (', stale' if note['stale'] else '')
    return '- %s [%s] %s: %s' % (note['path'] or '(repository)', flags, note['id'], text)


def repo_line(info, root_info):
    name = os.path.basename(info['root'])
    head = '%s @ %s' % (info.get('branch') or 'detached', short(info.get('head')))
    if not root_info:
        return '%s (%s), not scanned yet' % (name, head)
    return '%s (%s), scanned %s: %d files, %d symbols' % (name, head, when(root_info['scanned_at']), root_info['files'], root_info['symbols'])


def overview(store, info, recent=5, stale=8):
    root_info = store.root_info(info['root'])
    counts = store.counts()
    lines = ['code-map: ' + repo_line(info, root_info) + '.',
             'Notes: %d live, %d stale (stale = the file changed after the note was written).' % (counts['notes'], counts['stale'])]
    by_top = store.notes_by_top_folder()
    if by_top:
        lines.append('Notes by top folder: ' + ', '.join('%s %d' % (k or '(repository)', v) for k, v in sorted(by_top.items(), key=lambda kv: (-kv[1], kv[0]))[:10]) + '.')
    notes = store.recent_notes(recent)
    if notes:
        lines.append('Recent notes:')
        lines += [note_line(n, 200) for n in notes]
    stale_notes = [n for n in store.stale_notes(stale) if n['id'] not in {x['id'] for x in notes}]
    if stale_notes:
        lines.append('Stale notes:')
        lines += [note_line(n, 160) for n in stale_notes]
    return '\n'.join(lines)


def session_context(store, info, scan_result=None):
    text = overview(store, info, recent=5, stale=5)
    tail = ('The code-map MCP tools (map_search, map_node, map_note, map_note_update, map_overview, map_refresh) read and write this map. '
            'Notes carry a kind (rule, decision, warning, todo, note) and a time state (present, future, alt, past, vision).')
    if scan_result and scan_result.get('newly_stale'):
        tail = '%d notes became stale in this scan because their files changed.\n' % scan_result['newly_stale'] + tail
    return text + '\n' + tail


def notes_block(title, notes, text_chars=NOTE_TEXT_CHARS):
    if not notes:
        return ''
    return '\n'.join([title] + [note_line(n, text_chars) for n in notes])


def node_view(store, root, path):
    node = store.node(root, path) if path else None
    lines = []
    if path and node is None:
        lines.append('%s is not in the map (no such file, folder or symbol in this checkout, or not scanned since it was added).' % path)
    elif node:
        bits = [node['kind']]
        if node.get('lang'):
            bits.append(node['lang'])
        if node.get('blob'):
            bits.append('blob ' + node['blob'][:7])
        if node.get('size') is not None:
            bits.append('%d bytes' % node['size'])
        if node.get('line'):
            bits.append('lines %d-%d' % (node['line'], node.get('end_line') or node['line']) if node.get('end_line') and node['end_line'] != node['line'] else 'line %d' % node['line'])
        if not node.get('tracked', 1):
            bits.append('untracked')
        lines.append('%s (%s)' % (path, ', '.join(bits)))
    else:
        lines.append('(repository root)')
    notes = store.notes_for(path or '', with_ancestors=True, with_symbols=True)
    lines.append(notes_block('Notes (%d, this path first, then its symbols and folders):' % len(notes), notes) or 'Notes: none.')
    if node is None or node['kind'] == 'folder':
        kids, more = store.children(root, path or '')
        if kids:
            lines.append('Children: ' + ', '.join(k['name'] + ('/' if k['kind'] == 'folder' else '') for k in kids) + (' …' if more else ''))
    if node and node['kind'] == 'symbol':
        kids, more = store.children(root, path, limit=80)
        if kids:
            lines.append('Members: ' + ', '.join('%s (L%d)' % (k['name'].split('.')[-1], k['line'] or 0) for k in kids) + (' …' if more else ''))
    if node and node['kind'] == 'file':
        kids, more = store.children(root, path, limit=80)
        symbols = [k for k in kids if k['kind'] == 'symbol']
        if symbols:
            methods = store.con.execute("SELECT COUNT(*) FROM nodes WHERE root = ? AND kind = 'symbol' AND parent LIKE ? ESCAPE '\\'",
                                        (root, store_mod.like_escape(path) + '#%')).fetchone()[0]
            lines.append('Symbols: ' + ', '.join('%s (L%d)' % (s['name'], s['line'] or 0) for s in symbols) + (' …' if more else '') +
                         (' (+%d methods; map_node on a class lists them)' % methods if methods else ''))
        out, inc = store.edges_of(root, path)
        for label, rows, kind in (('Imports', out, 'imports'), ('Imported by', inc, 'imports'), ('Tests', out, 'tests'), ('Tested by', inc, 'tests')):
            picked = [r['path'] for r in rows if r['kind'] == kind]
            if picked:
                lines.append('%s: %s%s' % (label, ', '.join(picked[:25]), ' …' if len(picked) > 25 else ''))
    return '\n'.join(lines)


def search_view(results, query):
    if not results:
        return 'No notes or paths match "%s".' % query
    lines = ['Matches for "%s":' % query]
    for item in results:
        if item['type'] == 'note':
            lines.append(note_line(item['note']))
        else:
            lines.append('- %s (%s%s)' % (item['path'], item['type'], ', line %d' % item['line'] if item.get('line') else ''))
    return '\n'.join(lines)


def clip(text, limit):
    if limit <= 0:
        return ''
    if len(text) <= limit:
        return text
    if limit <= 40:
        return text[:limit]
    return text[:limit - 40].rstrip() + '\n… (cut; map_node or map_search show the rest)'
