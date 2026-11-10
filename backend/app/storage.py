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
