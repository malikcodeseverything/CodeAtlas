import json
import sqlite3
from pathlib import Path

DB = Path(__file__).resolve().parents[2] / 'data' / 'codeatlas.db'

def connect():
    DB.parent.mkdir(exist_ok=True)
    connection = sqlite3.connect(DB)
    connection.execute('CREATE TABLE IF NOT EXISTS records (kind TEXT, id TEXT, body TEXT, PRIMARY KEY(kind,id))')
    return connection

def save(kind, key, value):
    with connect() as db:
        db.execute('INSERT OR REPLACE INTO records VALUES (?,?,?)', (kind, key, json.dumps(value)))

def get(kind, key):
    with connect() as db:
        row = db.execute('SELECT body FROM records WHERE kind=? AND id=?', (kind, key)).fetchone()
    return json.loads(row[0]) if row else None

def listing(kind):
    with connect() as db:
        rows = db.execute('SELECT id,body FROM records WHERE kind=? ORDER BY rowid DESC', (kind,)).fetchall()
    return [(key, json.loads(body)) for key, body in rows]

def delete_project(key):
    with connect() as db:
        db.execute("DELETE FROM records WHERE id=? AND kind IN ('project','index')", (key,))
        rows = db.execute("SELECT id,body FROM records WHERE kind='session'").fetchall()
        for sid, body in rows:
            if json.loads(body)['project_id'] == key:
                db.execute("DELETE FROM records WHERE kind='session' AND id=?", (sid,))


def project_summaries():
    # Project listing need not deserialize every repository's complete source text.
    with connect() as db:
        rows = db.execute("""SELECT id, json_extract(body, '$.name'),
            (SELECT COUNT(*) FROM json_each(records.body, '$.files')) + (SELECT COUNT(*) FROM json_each(records.body, '$.other_files')),
            json_array_length(body, '$.symbols')
            FROM records WHERE kind='project' ORDER BY rowid DESC""").fetchall()
    return [{'id':pid,'name':name,'files':count,'symbols':symbols} for pid,name,count,symbols in rows]


def delete(kind, key):
    with connect() as db:
        db.execute('DELETE FROM records WHERE kind=? AND id=?', (kind, key))


def count(kind):
    with connect() as db:
        return db.execute('SELECT COUNT(*) FROM records WHERE kind=?', (kind,)).fetchone()[0]


def total_bytes():
    """Size of everything stored: projects, indexes, sessions and the profile."""
    with connect() as db:
        return db.execute('SELECT COALESCE(SUM(LENGTH(body)), 0) FROM records').fetchone()[0]
