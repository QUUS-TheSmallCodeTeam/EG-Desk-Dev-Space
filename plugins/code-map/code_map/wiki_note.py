"""Write an agent's file memo using the same transaction and FTS as code-map import."""
import json

from . import scan, store


def write_wiki_note(cwd, raw):
    try:
        request = json.loads(raw)
        memo = request['memo']
        expected = request['localRev']
        if memo['author'] != 'agent' or memo['kind'] != 'note' or memo['time_state'] != 'present':
            raise ValueError('invalid file memo author, kind or time state')
        if expected is not None and (type(expected) is not int or expected < 1):
            raise ValueError('invalid file memo revision')
        info = scan.repo_info(cwd)
        db = store.open_store(scan.db_path(info))
        try:
            result = db.upsert_note(memo, expected_updated_at=expected)
        finally:
            db.con.close()
        print(json.dumps({'result': result}))
        return 0
    except (KeyError, OSError, TypeError, ValueError):
        return 1
