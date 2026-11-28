"""code-map MCP server over stdio (newline-delimited JSON-RPC 2.0). Tools read the map and write notes.

Which repository: a tool's `cwd` argument, else CODE_MAP_ROOT, else CLAUDE_PROJECT_DIR, else the server's working
directory. A repository that was never scanned is scanned on the first tool call.

An installed Codex plugin starts this server inside the plugin folder (cwd ".": Codex does not expand plugin-root
variables in MCP arguments, and its MCP client offers no roots). The server then cannot know the session's repository,
so tools/list marks `cwd` as required and the model passes its working directory on every call.
"""
import json
import os
import re
import sys

from . import scan as scan_mod
from . import store as store_mod
from . import views

SERVER_VERSION = '0.1.0'
PLUGIN_ROOT = os.path.realpath(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PROTOCOL_VERSIONS = ('2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05')
RESULT_CHARS = 12000

CWD = {'type': 'string', 'description': 'A folder inside the repository (default: the session folder).'}
KIND = {'type': 'string', 'enum': list(store_mod.NOTE_KINDS),
        'description': 'rule: must hold when editing this path. decision: why it is this way. warning: a pitfall. todo: work left. note: anything else.'}
TIME = {'type': 'string', 'enum': list(store_mod.TIME_STATES),
        'description': 'present: true of the code now. future: planned or a candidate. alt: an alternative considered. past: was true before. vision: long-term direction.'}

TOOLS = [
    {'name': 'map_overview',
     'description': 'Summary of the code map for this repository: scan state, note counts, recent and stale notes.',
     'inputSchema': {'type': 'object', 'properties': {'cwd': CWD}, 'additionalProperties': False}},
    {'name': 'map_search',
     'description': 'Find notes, files, folders and symbols whose path or text contains the words of a query (substring match, Korean included). Notes rank first.',
     'inputSchema': {'type': 'object', 'properties': {'query': {'type': 'string'}, 'limit': {'type': 'integer', 'minimum': 1, 'maximum': 25}, 'cwd': CWD},
                     'required': ['query'], 'additionalProperties': False}},
    {'name': 'map_node',
     'description': 'One path in the map: notes on it (then its symbols and folders), symbols, children, imports, importers, tests. '
                    'Paths are relative to the repository root; a symbol is file#name; "" is the repository.',
     'inputSchema': {'type': 'object', 'properties': {'path': {'type': 'string'}, 'cwd': CWD}, 'required': ['path'], 'additionalProperties': False}},
    {'name': 'map_note',
     'description': 'Add a note to a path (file, folder, symbol as file#name, or "" for the repository). Use it for what the code alone does not say: '
                    'rules to keep, decisions and their reasons, pitfalls, planned changes (time_state future). '
                    'replaces=<note id> supersedes an older note. Notes that look like secrets are refused.',
     'inputSchema': {'type': 'object', 'properties': {
         'path': {'type': 'string'}, 'text': {'type': 'string', 'maxLength': store_mod.MAX_NOTE_CHARS}, 'kind': KIND, 'time_state': TIME,
         'source': {'type': 'string', 'description': 'Evidence: a commit, a document, a URL, a conversation.'},
         'replaces': {'type': 'string', 'description': 'Id of the note this one supersedes.'}, 'cwd': CWD},
         'required': ['path', 'text'], 'additionalProperties': False}},
    {'name': 'map_note_update',
     'description': 'Change a note in place (text, kind, time_state), or confirm=true to record that a stale note still holds after its file changed.',
     'inputSchema': {'type': 'object', 'properties': {
         'id': {'type': 'string'}, 'text': {'type': 'string', 'maxLength': store_mod.MAX_NOTE_CHARS}, 'kind': KIND, 'time_state': TIME,
         'confirm': {'type': 'boolean'}, 'cwd': CWD}, 'required': ['id'], 'additionalProperties': False}},
    {'name': 'map_refresh',
     'description': 'Rescan the repository now (folders, files, symbols, imports, tests). Unchanged files are reused, so it is cheap.',
     'inputSchema': {'type': 'object', 'properties': {'cwd': CWD}, 'additionalProperties': False}},
]


class ToolError(Exception):
    pass


class Server:
    def __init__(self, cwd=None, env=None):
        self.env = env if env is not None else os.environ
        self.cwd = cwd or os.getcwd()
        self.client = {}
        self.stores = {}

    def close(self):
        for store in self.stores.values():
            store.close()
        self.stores = {}

    def author(self):
        explicit = self.env.get('CODE_MAP_AUTHOR')
        if explicit:
            return explicit[:80]
        name = re.sub(r'[^A-Za-z0-9_.\-]', '', str(self.client.get('name') or ''))[:40]
        return 'agent:' + name if name else 'agent'

    def default_start(self):
        """Where the session is when a call names no cwd, or None when this server cannot tell (it runs from the plugin folder)."""
        for key in ('CODE_MAP_ROOT', 'CLAUDE_PROJECT_DIR'):
            if self.env.get(key):
                return self.env[key]
        here = os.path.realpath(self.cwd)
        if here == PLUGIN_ROOT or here.startswith(PLUGIN_ROOT + os.sep):
            return None
        return self.cwd

    def tools(self):
        if self.default_start() is not None:
            return TOOLS
        out = []
        for tool in TOOLS:
            tool = json.loads(json.dumps(tool))
            schema = tool['inputSchema']
            schema['properties']['cwd'] = {'type': 'string', 'description': "Required: the session's working directory (an absolute path inside the repository). "
                                           'This server runs from the plugin folder and cannot see where the session is.'}
            schema['required'] = schema.get('required', []) + ['cwd']
            out.append(tool)
        return out

    def repo(self, args):
        start = args.get('cwd') or self.default_start()
        if not start:
            raise ToolError("code-map does not know this session's repository: call again with cwd set to the session's working directory")
        try:
            info = scan_mod.repo_info(start)
        except scan_mod.GitError:
            raise ToolError('%s is not inside a git repository' % start)
        path = scan_mod.db_path(info)
        store = self.stores.get(path)
        if store is None:
            store = self.stores[path] = store_mod.open_store(path)
        if store.root_info(info['root']) is None:
            scan_mod.scan(store, info['root'])
        return info, store

    def call(self, name, args):
        if not isinstance(args, dict):
            raise ToolError('arguments must be an object')
        info, store = self.repo(args)
        root = info['root']
        if name == 'map_overview':
            return views.overview(store, info)
        if name == 'map_search':
            query = args.get('query')
            if not isinstance(query, str) or not query.strip():
                raise ToolError('query is required')
            limit = max(1, min(25, int(args.get('limit') or 8)))
            return views.search_view(store.search(root, query, limit=limit), query)
        if name == 'map_node':
            return views.node_view(store, root, store_mod.norm_path(store_mod.repo_relative(args.get('path', ''), root)))
        if name == 'map_note':
            note = store.add_note(store_mod.repo_relative(args.get('path', ''), root), args.get('text'), kind=args.get('kind') or 'note',
                                  time_state=args.get('time_state') or 'present', author=self.author(), source=args.get('source'),
                                  replaces=args.get('replaces'), root=root)
            return 'Saved note %s on %s.\n%s' % (note['id'], note['path'] or '(repository)', views.note_line(note))
        if name == 'map_note_update':
            note = store.update_note(args.get('id'), text=args.get('text'), kind=args.get('kind'), time_state=args.get('time_state'),
                                     confirm=bool(args.get('confirm')), root=root)
            return 'Updated note %s.\n%s' % (note['id'], views.note_line(note))
        if name == 'map_refresh':
            result = scan_mod.scan(store, root)
            return ('Rescanned %s: %d files, %d symbols, %d edges; %d files parsed, %d reused; %d notes became stale.'
                    % (os.path.basename(root), result['files'], result['symbols'], result['edges'], result['parsed'], result['reused'], result['newly_stale']))
        raise ToolError('unknown tool ' + str(name))

    def handle(self, message):
        if not isinstance(message, dict) or message.get('jsonrpc') != '2.0':
            return error_response(message.get('id') if isinstance(message, dict) else None, -32600, 'invalid request')
        method, msg_id = message.get('method'), message.get('id')
        params = message.get('params') or {}
        if 'id' not in message:
            return None
        if method == 'initialize':
            self.client = params.get('clientInfo') or {}
            asked = params.get('protocolVersion')
            return result_response(msg_id, {
                'protocolVersion': asked if asked in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[1],
                'capabilities': {'tools': {'listChanged': False}},
                'serverInfo': {'name': 'code-map', 'version': SERVER_VERSION},
                'instructions': 'A map of this git repository (folders, files, symbols, imports, tests) with notes people and agents '
                                'left on paths. Read notes before changing unfamiliar code; add notes for rules, decisions and plans.'})
        if method == 'ping':
            return result_response(msg_id, {})
        if method == 'tools/list':
            return result_response(msg_id, {'tools': self.tools()})
        if method == 'tools/call':
            name = params.get('name')
            if name not in {t['name'] for t in TOOLS}:
                return error_response(msg_id, -32602, 'unknown tool ' + str(name))
            try:
                text, is_error = self.call(name, params.get('arguments') or {}), False
            except (ToolError, store_mod.StoreError) as problem:
                text, is_error = str(problem), True
            except Exception as problem:
                text, is_error = 'code-map failed: %s' % type(problem).__name__, True
            return result_response(msg_id, {'content': [{'type': 'text', 'text': views.clip(text, RESULT_CHARS)}], 'isError': is_error})
        return error_response(msg_id, -32601, 'method not found: ' + str(method))


def result_response(msg_id, result):
    return {'jsonrpc': '2.0', 'id': msg_id, 'result': result}


def error_response(msg_id, code, text):
    return {'jsonrpc': '2.0', 'id': msg_id, 'error': {'code': code, 'message': text}}


def serve(stdin=None, stdout=None, cwd=None):
    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout
    server = Server(cwd=cwd)
    try:
        for line in stdin:
            line = line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except ValueError:
                responses = [error_response(None, -32700, 'parse error')]
            else:
                batch = message if isinstance(message, list) else [message]
                responses = [r for r in (server.handle(m) for m in batch) if r is not None]
            for response in responses:
                stdout.write(json.dumps(response, ensure_ascii=False) + '\n')
            stdout.flush()
    finally:
        server.close()
