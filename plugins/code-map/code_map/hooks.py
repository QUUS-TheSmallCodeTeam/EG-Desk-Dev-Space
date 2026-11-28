"""Hook handlers for Claude Code and Codex. Both send one JSON object on stdin and read
{"hookSpecificOutput": {"hookEventName": ..., "additionalContext": ...}} from stdout for these four events.

- SessionStart: rescan (incremental) and give a short overview of the map.
- UserPromptSubmit: notes whose text or path matches the prompt.
- PreToolUse (Claude Write|Edit|MultiEdit|NotebookEdit, Codex apply_patch): notes on the files about to change.
- PostToolUse (same tools): notes on the changed files become stale; the model is told which ones.

A hook never blocks the agent and never fails it: any error prints nothing, exits 0 and is logged next to the map.
"""
import json
import os
import re
import traceback

from . import scan as scan_mod
from . import store as store_mod
from . import views

EDIT_TOOLS = ('Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch')
PATCH_PATH = re.compile(r'^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$', re.M)
CONTEXT_CHARS = 4000
MAX_PATHS = 6


def patch_paths(command):
    return [m.group(1).strip() for m in PATCH_PATH.finditer(command or '')]


def target_paths(payload, root):
    tool = payload.get('tool_name') or ''
    data = payload.get('tool_input')
    raw = []
    if isinstance(data, dict):
        for key in ('file_path', 'notebook_path'):
            if isinstance(data.get(key), str):
                raw.append(data[key])
        if tool == 'apply_patch' and isinstance(data.get('command'), str):
            raw += patch_paths(data['command'])
    elif tool == 'apply_patch' and isinstance(data, str):
        raw += patch_paths(data)
    base = payload.get('cwd') or root
    out = []
    for item in raw:
        full = os.path.realpath(item if os.path.isabs(item) else os.path.join(base, item))
        rel = os.path.relpath(full, root).replace(os.sep, '/')
        if rel == '.' or rel.startswith('../') or rel == '..':
            continue
        if rel not in out:
            out.append(rel)
    return out[:MAX_PATHS]


def output(event, text):
    if not text:
        return None
    return json.dumps({'hookSpecificOutput': {'hookEventName': event, 'additionalContext': views.clip(text, CONTEXT_CHARS)}}, ensure_ascii=False)


def skip_prompt(prompt):
    return not isinstance(prompt, str) or not prompt.strip() or prompt.lstrip().startswith('<task-notification>')


def handle(event, payload):
    """Returns the JSON text to print, or None to print nothing."""
    if not isinstance(payload, dict):
        return None
    try:
        info = scan_mod.repo_info(payload.get('cwd') or os.getcwd())
    except scan_mod.GitError:
        return None
    path = scan_mod.db_path(info)
    if event != 'SessionStart' and not os.path.exists(path):
        return None
    store = store_mod.open_store(path)
    try:
        root = info['root']
        if event == 'SessionStart':
            result = scan_mod.scan(store, root)
            store.prune_events()
            return output(event, views.session_context(store, info, result))
        if event == 'UserPromptSubmit':
            prompt = payload.get('prompt')
            if skip_prompt(prompt):
                return None
            hits = [h for h in store.search(root, prompt, limit=12) if h['type'] == 'note'][:6]
            store.record_event(root, 'hook:UserPromptSubmit', None, 'notes=%d' % len(hits))
            if not hits:
                return None
            return output(event, views.notes_block('code-map notes that match this request:', [h['note'] for h in hits]))
        if event in ('PreToolUse', 'PostToolUse'):
            if (payload.get('tool_name') or '') not in EDIT_TOOLS:
                return None
            paths = target_paths(payload, root)
            if not paths:
                return None
            parts = []
            for rel in paths:
                if event == 'PreToolUse':
                    notes = store.notes_for(rel)
                    store.record_event(root, 'hook:PreToolUse', rel, 'notes=%d' % len(notes))
                    if notes:
                        new = '' if store.node(root, rel) else ' (a new file; the notes come from its folders)'
                        parts.append(views.notes_block('code-map notes on %s%s:' % (rel, new), notes))
                else:
                    ids = store.mark_stale(root, rel)
                    if ids:
                        parts.append('code-map: %d note(s) on %s were written before this edit and are now marked stale: %s. '
                                     'map_note_update with confirm=true keeps a note that still holds; map_note with replaces=<id> '
                                     'supersedes one that does not.' % (len(ids), rel, ', '.join(ids)))
            return output(event, '\n'.join(p for p in parts if p))
        return None
    finally:
        store.close()


def log_error(payload, error):
    try:
        info = scan_mod.repo_info((payload or {}).get('cwd') or os.getcwd())
        folder = os.path.dirname(scan_mod.db_path(info))
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, 'hook-errors.log'), 'a', encoding='utf-8') as handle:
            handle.write('%s %s\n' % (store_mod.now_ms(), ''.join(traceback.format_exception_only(type(error), error)).strip()[:500]))
    except Exception:
        pass


def main(event, stdin_text):
    payload = None
    try:
        payload = json.loads(stdin_text) if stdin_text and stdin_text.strip() else {}
        return handle(event, payload)
    except Exception as error:
        log_error(payload if isinstance(payload, dict) else None, error)
        return None
