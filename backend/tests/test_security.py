"""Regression tests for the security fixes: hosts, cross-site writes, limits, redaction, deletion and local binding."""
import ast
import io
import json
import re
import sqlite3
import zipfile
from pathlib import Path
import numpy as np
import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage
from backend.app import assistant, retrieval, security, storage
from backend.app.main import app
from backend.app.redaction import MASK, redact_text

ROOT = Path(__file__).resolve().parents[2]
LOCAL = {security.REQUEST_HEADER: '1'}

# Fake credentials are assembled at run time with join() so that no key-shaped text exists in the repository
# or in compiled bytecode, where Python would fold a plain 'a' + 'b' into one constant.
def fake(*parts):
    return ''.join(parts)


GOOGLE_KEY = fake('AIza', 'Q' * 35)
AWS_KEY = fake('AKIA', 'Z' * 16)
PASSWORD = fake('hunter2', 'abc123')
PEM = fake('-----BEGIN ', 'RSA PRIVATE KEY', '-----\n', 'M' * 40, '\n', 'N' * 40, '\n-----END ', 'RSA PRIVATE KEY', '-----')


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, 'DB', tmp_path / 'security.db')
    return TestClient(app)


def zip_of(files):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as archive:
        for path, text in files.items():
            archive.writestr(path, text)
    return buffer.getvalue()


SECRET_PROJECT = {
    'settings.py': f'API_KEY = "{GOOGLE_KEY}"\nDB_PASSWORD = "{PASSWORD}"\nDATABASE_URL = "postgres://app:{PASSWORD}@db:5432/app"\n'
                   'def load():\n    return API_KEY\n',
    'deploy/keys.pem.sh': f'export AWS_ACCESS_KEY_ID={AWS_KEY}\ncat <<EOF\n{PEM}\nEOF\n',
    'config.yaml': f'service:\n  password: {PASSWORD}\n  token: ${{SERVICE_TOKEN}}\n',
}


# M1: DNS rebinding -------------------------------------------------------------------------------------------

def test_unknown_host_header_is_rejected(client):
    assert TestClient(app, base_url='http://attacker.example').get('/api/projects').status_code == 400
    assert TestClient(app, base_url='http://127.0.0.1.attacker.example').get('/api/health').status_code == 400


def test_local_hosts_are_accepted(client):
    assert TestClient(app, base_url='http://127.0.0.1:8000').get('/api/projects').status_code == 200
    assert TestClient(app, base_url='http://localhost:8000').get('/api/projects').status_code == 200


# L1: cross-site writes ----------------------------------------------------------------------------------------

@pytest.mark.parametrize('method,path,body', [
    ('post', '/api/demo', None), ('put', '/api/profile', {'experience': 'Beginner'}),
    ('patch', '/api/projects/x', {'name': 'x'}), ('delete', '/api/projects/x', None),
    ('post', '/api/projects/x/ask', {'request': 'hi'}),
])
def test_state_changing_requests_need_the_app_header(client, method, path, body):
    bare = TestClient(app, headers={})
    response = getattr(bare, method)(path, json=body) if body is not None else getattr(bare, method)(path)
    assert response.status_code == 403


def test_upload_without_header_is_rejected_before_parsing(client):
    bare = TestClient(app, headers={})
    assert bare.post('/api/projects', files={'file': ('x.zip', zip_of({'a.py': 'x=1'}))}).status_code == 403
    assert storage.count('project') == 0


def test_foreign_origin_and_cross_site_fetches_are_rejected(client):
    assert client.post('/api/demo', headers={'Origin': 'https://attacker.example'}).status_code == 403
    assert client.post('/api/demo', headers={'Sec-Fetch-Site': 'cross-site'}).status_code == 403
    assert client.post('/api/demo', headers={'Origin': 'http://127.0.0.1:5173', 'Sec-Fetch-Site': 'same-origin'}).status_code == 200


def test_cors_preflight_only_allows_the_local_frontend(client):
    preflight = {'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': security.REQUEST_HEADER}
    foreign = client.options('/api/demo', headers={'Origin': 'https://attacker.example', **preflight})
    assert 'access-control-allow-origin' not in foreign.headers
    local = client.options('/api/demo', headers={'Origin': 'http://localhost:5173', **preflight})
    assert local.headers['access-control-allow-origin'] == 'http://localhost:5173'
    assert security.REQUEST_HEADER.lower() in local.headers['access-control-allow-headers'].lower()


def test_reads_do_not_need_the_header(client):
    assert TestClient(app, headers={}).get('/api/health').status_code == 200


# L2: rate and resource limits ---------------------------------------------------------------------------------

def fake_run(project_id, project, profile, request, selected, history, viewing=None):
    return {'answer': 'ok', 'evidence': [], 'tools': [], 'system_prompt': '', 'user_prompt': request, 'model': 'test'}


def test_questions_per_minute_are_limited(client, monkeypatch):
    monkeypatch.setenv('CODEATLAS_ASK_PER_MINUTE', '2')
    monkeypatch.setattr(assistant, 'run', fake_run)
    pid = client.post('/api/demo').json()['id']
    for _ in range(2):
        assert client.post(f'/api/projects/{pid}/ask', json={'request': 'hi'}).status_code == 200
    blocked = client.post(f'/api/projects/{pid}/ask', json={'request': 'hi'})
    assert blocked.status_code == 429 and int(blocked.headers['retry-after']) >= 1


def test_questions_per_day_are_limited(client, monkeypatch):
    monkeypatch.setenv('CODEATLAS_ASK_PER_DAY', '1')
    monkeypatch.setattr(assistant, 'run', fake_run)
    pid = client.post('/api/demo').json()['id']
    assert client.post(f'/api/projects/{pid}/ask', json={'request': 'hi'}).status_code == 200
    assert client.post(f'/api/projects/{pid}/ask', json={'request': 'hi'}).status_code == 429


def test_uploads_per_hour_are_limited(client, monkeypatch):
    monkeypatch.setenv('CODEATLAS_UPLOADS_PER_HOUR', '1')
    assert client.post('/api/demo').status_code == 200
    assert client.post('/api/projects', files={'file': ('a.zip', zip_of({'a.py': 'x=1'}))}).status_code == 429


def test_concurrent_uploads_are_limited_and_slots_are_released(client):
    assert security.upload_slots.try_acquire(1)  # an upload already in progress
    assert client.post('/api/projects', files={'file': ('a.zip', zip_of({'a.py': 'x=1'}))}).status_code == 429
    security.upload_slots.release()
    assert client.post('/api/projects', files={'file': ('bad.zip', b'not a zip')}).status_code == 400
    assert security.upload_slots.active == 0  # released after a failed upload too
    assert client.post('/api/projects', files={'file': ('a.zip', zip_of({'a.py': 'x=1'}))}).status_code == 200
    assert security.upload_slots.active == 0


def test_project_count_is_limited(client, monkeypatch):
    monkeypatch.setenv('CODEATLAS_MAX_PROJECTS', '1')
    assert client.post('/api/demo').status_code == 200
    assert client.post('/api/demo').status_code == 507


def test_total_storage_is_limited(client, monkeypatch):
    monkeypatch.setenv('CODEATLAS_MAX_STORAGE_BYTES', '2000')
    response = client.post('/api/projects', files={'file': ('big.zip', zip_of({'big.py': 'x = 1\n' * 1000}))})
    assert response.status_code == 507
    assert storage.count('project') == 0


def test_invalid_limit_configuration_is_reported(client, monkeypatch):
    monkeypatch.setenv('CODEATLAS_ASK_PER_MINUTE', 'lots')
    assert client.post('/api/demo').status_code == 503


# L3: credential redaction -------------------------------------------------------------------------------------

def test_redaction_masks_values_and_keeps_python_valid():
    source = SECRET_PROJECT['settings.py']
    cleaned, count = redact_text(source)
    assert count == 3
    for secret in (GOOGLE_KEY, PASSWORD):
        assert secret not in cleaned
    assert cleaned.count('\n') == source.count('\n')
    ast.parse(cleaned)
    assert 'postgres://app:' + MASK + '@db:5432/app' in cleaned


def test_redaction_covers_keys_pem_blocks_and_config_files():
    cleaned, count = redact_text(SECRET_PROJECT['deploy/keys.pem.sh'], config_file=True)
    assert AWS_KEY not in cleaned and 'M' * 40 not in cleaned and 'N' * 40 not in cleaned
    assert cleaned.count('\n') == SECRET_PROJECT['deploy/keys.pem.sh'].count('\n')
    yaml_clean, _ = redact_text(SECRET_PROJECT['config.yaml'], config_file=True)
    assert PASSWORD not in yaml_clean and '${SERVICE_TOKEN}' in yaml_clean


def test_redaction_leaves_ordinary_code_and_placeholders_alone():
    code = ('SECRET_KEY = secrets.token_urlsafe(32)\npassword = "changeme123"\ntoken_type = "bearer"\n'
            'api_key = os.environ["API_KEY"]\nheaders = {"Authorization": f"Bearer {token}"}\n')
    assert redact_text(code) == (code, 0)


def test_secrets_never_reach_storage_index_embeddings_or_gemini(client, monkeypatch):
    embedded = []

    class Encoder:
        def encode(self, texts, normalize_embeddings, **kwargs):
            embedded.extend(texts)
            return np.ones((len(texts), 4))

    sent = []

    class Model:
        def __init__(self, **kwargs): pass
        def bind_tools(self, tools): return self
        def invoke(self, messages):
            sent.append([m.content for m in messages])
            if len(sent) == 1:
                return AIMessage(content='', tool_calls=[{'name': 'read_file', 'args': {'path': 'config.yaml'}, 'id': 'c1', 'type': 'tool_call'}])
            return AIMessage(content='Settings are read in settings.py:4.')

    monkeypatch.setattr(retrieval, 'encoder', lambda: Encoder())
    monkeypatch.setattr(assistant, 'ChatGoogleGenerativeAI', Model)
    monkeypatch.setenv('GOOGLE_API_KEY', 'test-not-a-real-key')
    project = client.post('/api/projects', files={'file': ('secrets.zip', zip_of(SECRET_PROJECT))}).json()
    assert project['redactions']['count'] >= 6
    assert set(project['redactions']['files']) == set(SECRET_PROJECT)
    answer = client.post(f"/api/projects/{project['id']}/ask", json={'request': f'Is {GOOGLE_KEY} still valid?'})
    assert answer.status_code == 200, answer.text
    secrets = (GOOGLE_KEY, AWS_KEY, PASSWORD, 'M' * 40, 'N' * 40)
    with sqlite3.connect(storage.DB) as db:
        stored = '\n'.join(body for (body,) in db.execute('SELECT body FROM records'))
    gemini = json.dumps(sent)
    for secret in secrets:
        assert secret not in stored, 'stored in the database'
        assert secret not in '\n'.join(embedded), 'embedded'
        assert secret not in gemini, 'sent to Gemini'
        assert secret not in answer.text, 'returned to the browser'
    assert storage.get('index', project['id'])  # the index was built, from masked text


def test_projects_saved_before_redaction_are_cleaned_on_open(client):
    pid = client.post('/api/projects', files={'file': ('plain.zip', zip_of({'app.py': 'def run():\n    return 1\n'}))}).json()['id']
    legacy = storage.get('project', pid)
    legacy['files'] = {'app.py': f'TOKEN = "{GOOGLE_KEY}"\ndef run():\n    return 1\n'}
    legacy.pop('redaction_version')
    storage.save('project', pid, legacy)
    storage.save('index', pid, {'chunks': [{'source': GOOGLE_KEY}]})
    storage.save('session', 's1', {'project_id': pid, 'turns': [{'request': GOOGLE_KEY, 'answer': 'x'}]})
    opened = client.get(f'/api/projects/{pid}').json()
    assert GOOGLE_KEY not in json.dumps(opened)
    assert storage.get('index', pid) is None
    assert GOOGLE_KEY not in json.dumps(storage.get('session', 's1'))
    assert all(GOOGLE_KEY not in json.dumps(s) for s in opened['symbols'])


# Deletion and cache cleanup ------------------------------------------------------------------------------------

def test_delete_removes_project_index_sessions_and_cached_index(client, monkeypatch):
    monkeypatch.setattr(assistant, 'run', fake_run)
    keep = client.post('/api/demo').json()['id']
    pid = client.post('/api/demo').json()['id']
    session = client.post(f'/api/projects/{pid}/ask', json={'request': 'hi'}).json()['session_id']
    storage.save('index', pid, {'chunks': []})
    retrieval._cached_index = ((storage.DB, pid, 'model', 0, 0, 'digest'), [], None)
    assert client.delete(f'/api/projects/{pid}').status_code == 200
    with sqlite3.connect(storage.DB) as db:
        left = db.execute('SELECT kind, id, body FROM records').fetchall()
    assert all(pid not in key and pid not in body for _, key, body in left)
    assert storage.get('session', session) is None and storage.get('index', pid) is None
    assert retrieval._cached_index is None
    assert storage.get('project', keep) is not None


# Local-only binding --------------------------------------------------------------------------------------------

def test_servers_bind_to_localhost_by_default():
    dev = (ROOT / 'scripts/dev.py').read_text()
    assert "'--host','127.0.0.1'" in dev
    scripts = json.loads((ROOT / 'frontend/package.json').read_text())['scripts']
    assert '--host 127.0.0.1' in scripts['dev'] and '--host 127.0.0.1' in scripts['preview']
    vite = (ROOT / 'frontend/vite.config.ts').read_text()
    assert '0.0.0.0' not in vite and not re.search(r'host\s*:\s*true', vite)
    readme = (ROOT / 'README.md').read_text()
    assert 'uvicorn backend.app.main:app --host 127.0.0.1' in readme and '0.0.0.0' not in readme


# L4: dependency advisories -------------------------------------------------------------------------------------

def test_filelock_is_at_the_patched_version():
    pins = dict(line.split('==') for line in (ROOT / 'requirements.lock.txt').read_text().split() if '==' in line)
    assert tuple(int(p) for p in pins['filelock'].split('.')) >= (4, 3, 0)
