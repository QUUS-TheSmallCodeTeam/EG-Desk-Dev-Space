"""Hook handlers for Claude Code and Codex. Both send one JSON object on stdin and read
{"hookSpecificOutput": {"hookEventName": ..., "additionalContext": ...}} from stdout for these four events.

- SessionStart: rescan (incremental) and give a short overview of the map.
- UserPromptSubmit: notes whose text or path matches the prompt.
- PreToolUse (Claude Write|Edit|MultiEdit|NotebookEdit, Codex apply_patch): notes on the files about to change.
- PostToolUse (same tools): notes on the changed files become stale; the model is told which ones.
- Stop (off by default; `code_map.py config stop-check on` or CODE_MAP_STOP_CHECK=1): when the session edited files whose
  notes are still stale, ask once to confirm or replace them before finishing ({"decision": "block"} continues the turn in
  both Claude Code and Codex). A note is raised at most once per session, and never while a Stop continuation is running.

Only that opt-in Stop check ever holds the agent back. Any error prints nothing, exits 0 and is logged next to the map.
"""
import json
import os
import re
import stat
import traceback

from . import scan as scan_mod
from . import store as store_mod
from . import views

EDIT_TOOLS = ('Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch')
PATCH_PATH = re.compile(r'^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$', re.M)
CONTEXT_CHARS = 4000
MAX_PATHS = 6
MAX_HOOK_STDIN_BYTES = 4 * 1024 * 1024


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
    real_root = os.path.realpath(root)
    raw_cwd = payload.get('cwd')
    base = raw_cwd if isinstance(raw_cwd, str) and raw_cwd and '\0' not in raw_cwd else real_root
    out = []
    for item in raw:
        if not isinstance(item, str) or not item or '\0' in item:
            continue
        try:
            full = os.path.realpath(item if os.path.isabs(item) else os.path.join(base, item))
            rel = os.path.relpath(full, real_root).replace(os.sep, '/')
        except (OSError, ValueError):
            continue
        if rel == '.' or rel.startswith('../') or rel == '..':
            continue
        if rel not in out:
            out.append(rel)
    return out[:MAX_PATHS]


def _safe_json(obj):
    text = json.dumps(obj, ensure_ascii=False)
    try:
        text.encode('utf-8')
    except UnicodeEncodeError:
        text = json.dumps(obj, ensure_ascii=True)
    return text


def output(event, text):
    if not text:
        return None
    return _safe_json({'hookSpecificOutput': {'hookEventName': event, 'additionalContext': views.clip(text, CONTEXT_CHARS)}})


def stop_check_on(store):
    return os.environ.get('CODE_MAP_STOP_CHECK') == '1' or store.setting('stop-check') == 'on'


def stop_reason(notes):
    lines = [views.note_line(n, 200) for n in notes[:12]]
    return ('code-map: these notes are on files edited in this session and were marked stale by the edits:\n' + '\n'.join(lines) +
            '\nFor each one, map_note_update with confirm=true if it still holds, or map_note with replaces=<id> and the corrected text if it '
            'does not. Then finish the reply.')


def skip_prompt(prompt):
    return not isinstance(prompt, str) or not prompt.strip() or prompt.lstrip().startswith('<task-notification>')


def handle(event, payload):
    """Returns the JSON text to print, or None to print nothing."""
    if not isinstance(payload, dict):
        return None
    raw_cwd = payload.get('cwd')
    cwd = raw_cwd if isinstance(raw_cwd, str) and raw_cwd and '\0' not in raw_cwd else os.getcwd()
    try:
        info = scan_mod.repo_info(cwd)
    except scan_mod.GitError:
        return None
    path = scan_mod.db_path(info)
    if event != 'SessionStart' and not os.path.exists(path):
        return None
    store = store_mod.open_store(path)
    try:
        root = info['root']
        raw_session = payload.get('session_id')
        session = raw_session if isinstance(raw_session, str) else None
        if event == 'SessionStart':
            result = scan_mod.scan(store, root)
            if not result.get('skipped_foreign_extractor'):
                store.prune_events()
            return output(event, views.session_context(store, info, result))
        if event == 'UserPromptSubmit':
            prompt = payload.get('prompt')
            if skip_prompt(prompt):
                return None
            hits = store.search(root, prompt, limit=6, notes_only=True, specific_only=True)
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
                    touched = scan_mod.touched_symbols(store, root, rel, payload)
                    store.record_event(root, 'hook:PreToolUse', rel, 'notes=%d touched=%s' % (len(notes), ','.join(t.split('#', 1)[1] for t in touched)[:200]))
                    if notes:
                        new = '' if store.node(root, rel) else ' (a new file; the notes come from its folders)'
                        head = 'code-map notes on %s%s' % (rel, new)
                        if touched:
                            near = set(touched)
                            for touched_path in touched:
                                near.update(a for a in store_mod.ancestors(touched_path) if '#' in a)
                            notes = sorted(notes, key=lambda n: 0 if n['path'] in near else 1 if '#' not in n['path'] and n['path'] == rel else 2 if '#' in n['path'] else 3)
                            head += ' (this edit touches %s; notes on it come first)' % ', '.join(t.split('#', 1)[1] for t in touched)
                        parts.append(views.notes_block(head + ':', notes))
                else:
                    result = scan_mod.refresh_file(store, root, rel, session=session)
                    ids = result['ids']
                    if ids:
                        what = ', '.join(c.split('#', 1)[1] for c in result['changed'][:8])
                        parts.append('code-map: %d note(s) on %s were written before this edit and are now marked stale: %s%s. '
                                     'Notes on parts this edit did not change stay as they were. map_note_update with confirm=true keeps a note '
                                     'that still holds; map_note with replaces=<id> supersedes one that does not.'
                                     % (len(ids), rel, ', '.join(ids), ' (changed: %s)' % what if what else ''))
            return output(event, '\n'.join(p for p in parts if p))
        if event == 'Stop':
            if not stop_check_on(store) or payload.get('stop_hook_active'):
                return None
            notes = store.session_stale_notes(session)
            if not notes:
                return None
            store.record_event(root, 'hook:Stop', None, ' '.join(n['id'] for n in notes), session=session)
            return _safe_json({'decision': 'block', 'reason': views.clip(stop_reason(notes), CONTEXT_CHARS)})
        return None
    finally:
        store.close()


def _open_append_nofollow(log_path):
    if os.path.lexists(log_path):
        st = os.lstat(log_path)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            raise OSError('refusing to append to symlink or non-regular file')
    flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, 'O_NOFOLLOW', 0)
    fd = os.open(log_path, flags, 0o600)
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode):
            raise OSError('refusing to append to non-regular file')
        return os.fdopen(fd, 'a', encoding='utf-8')
    except Exception:
        try:
            os.close(fd)
        except OSError:
            pass
        raise


def log_error(payload, error):
    try:
        raw_cwd = (payload or {}).get('cwd')
        cwd = raw_cwd if isinstance(raw_cwd, str) and raw_cwd and '\0' not in raw_cwd else os.getcwd()
        info = scan_mod.repo_info(cwd)
        folder = os.path.dirname(scan_mod.db_path(info))
        if not folder or not os.path.lexists(folder):
            return  # only next to an existing map: a repository that never used code-map gets no code-map folder from a hook
        fst = os.lstat(folder)
        if stat.S_ISLNK(fst.st_mode) or not stat.S_ISDIR(fst.st_mode):
            return
        with _open_append_nofollow(os.path.join(folder, 'hook-errors.log')) as handle:
            handle.write('%s %s\n' % (store_mod.now_ms(), ''.join(traceback.format_exception_only(type(error), error)).strip()[:500]))
    except Exception:
        pass


def main(event, stdin_text):
    payload = None
    try:
        if stdin_text is not None:
            if not isinstance(stdin_text, str):
                raise ValueError('hook stdin must be text')
            if len(stdin_text) > MAX_HOOK_STDIN_BYTES or len(stdin_text.encode('utf-8', 'replace')) > MAX_HOOK_STDIN_BYTES:
                raise ValueError('hook stdin exceeds maximum size (%d bytes)' % MAX_HOOK_STDIN_BYTES)
        payload = json.loads(stdin_text) if stdin_text and stdin_text.strip() else {}
        return handle(event, payload)
    except Exception as error:
        log_error(payload if isinstance(payload, dict) else None, error)
        return None
