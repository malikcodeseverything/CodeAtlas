"""Repositories with more than one language: Python is analyzed, everything else is searchable text."""
import io
import json
import zipfile
from dataclasses import replace
import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage
from backend.app import retrieval, storage
from backend.app.analysis import analyze
from backend.app.archive import language_of, read_archive, read_sources
from backend.app.config import UploadLimits
from backend.app.main import app


def archive(files):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as z:
        for name, body in files.items():
            z.writestr(name, body)
    return buffer.getvalue()


MIXED = {
    'shop/README.md': '# Shop\nA small store.',
    'shop/api/app.py': 'def total(items):\n    return sum(items)\n',
    'shop/web/cart.ts': 'export function addItem(cart: string[], item: string) {\n  return [...cart, item];\n}\n',
    'shop/web/vendor.min.js': 'var a=1;',
    'shop/web/node_modules/lib/index.js': 'module.exports = 1;',
    'shop/server/Main.java': 'class Main {\n  public static void main(String[] args) {}\n}\n',
    'shop/logo.png': b'\x89PNG\r\n',
}


def test_language_detection():
    assert language_of('a/b.py') == 'Python'
    assert language_of('web/App.TSX') == 'TypeScript'
    assert language_of('Dockerfile') == 'Dockerfile'
    assert language_of('dist/app.min.js') is None
    assert language_of('logo.png') is None


def test_mixed_repository_keeps_python_for_analysis_and_other_languages_as_text():
    python, other = read_sources(archive(MIXED), archive_name='shop.zip')
    assert list(python) == ['api/app.py']  # the wrapper folder is stripped from every language
    assert sorted(other) == ['README.md', 'server/Main.java', 'web/cart.ts']  # generated, vendored and binary files are skipped
    assert read_archive(archive(MIXED), archive_name='shop.zip') == python


def test_repository_without_python_is_accepted_for_questions_only():
    python, other = read_sources(archive({'app/index.js': 'console.log(1)'}), archive_name='renamed.zip')
    assert python == {} and list(other) == ['app/index.js']  # a real folder is kept when nothing shows it is a wrapper
    with pytest.raises(ValueError, match='No Python'):
        read_archive(archive({'app/index.js': 'console.log(1)'}))
    with pytest.raises(ValueError, match='No supported source'):
        read_sources(archive({'logo.png': b'\x89PNG'}))


def test_oversized_or_unreadable_other_files_are_skipped_not_fatal():
    limits = replace(UploadLimits(), max_file_bytes=50, max_source_bytes=1000)
    python, other = read_sources(archive({'a.py': 'pass', 'big.js': 'x' * 60, 'bad.ts': b'\xff\xfe\x00bad', 'ok.go': 'package main'}), limits)
    assert list(python) == ['a.py'] and list(other) == ['ok.go']


def test_other_languages_are_chunked_with_their_language_and_change_the_index_fingerprint():
    project = analyze({'app.py': 'def total(items):\n    return sum(items)\n'})
    before = retrieval.index_fingerprint(project)
    project['other_files'] = {'web/cart.ts': '\n'.join(f'const line{i} = {i};' for i in range(60))}
    pieces = retrieval.chunks(project)
    ts = [p for p in pieces if p['file'] == 'web/cart.ts']
    assert len(ts) > 1 and all(p['language'] == 'TypeScript' and p['symbol'] == '' for p in ts)
    assert ts[1]['line'] <= ts[0]['end_line']  # windows overlap so a statement is never cut off unseen
    assert next(p for p in pieces if p['file'] == 'app.py')['language'] == 'Python'
    assert retrieval.index_fingerprint(project) != before


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, 'DB', tmp_path / 'test.db')
    return TestClient(app)


def test_upload_reports_languages_and_counts_every_file(client):
    response = client.post('/api/projects', files={'file': ('shop.zip', archive(MIXED), 'application/zip')})
    assert response.status_code == 200, response.text
    project = response.json()
    assert project['languages'] == {'Java': 1, 'Markdown': 1, 'Python': 1, 'TypeScript': 1}
    assert sorted(project['other_files']) == ['README.md', 'server/Main.java', 'web/cart.ts']
    assert [s['name'] for s in project['symbols']] == ['total']
    assert client.get('/api/projects').json()[0]['files'] == 4
    # Reopening reanalyzes Python without dropping the other files.
    assert sorted(client.get('/api/projects/' + project['id']).json()['other_files']) == sorted(project['other_files'])


def test_javascript_only_upload_opens_with_an_empty_map(client):
    project = client.post('/api/projects', files={'file': ('web.zip', archive({'src/index.js': 'export const a = 1;'}), 'application/zip')}).json()
    assert project['symbols'] == [] and list(project['other_files']) == ['src/index.js']
    graph = client.get(f"/api/projects/{project['id']}/map").json()
    assert graph['nodes']['total'] == 0


def test_file_tools_read_any_language(monkeypatch):
    from backend.app import assistant
    project = analyze({'app.py': 'def total(items):\n    return sum(items)\n'})
    project['other_files'] = {'web/cart.ts': '\n'.join(f'const line{i} = {i};' for i in range(1, 301))}
    seen = {}

    class Model:
        def __init__(self, **kwargs): pass
        def bind_tools(self, tools):
            seen.update({t.name: t for t in tools})
            return self
        def invoke(self, messages):
            return AIMessage(content='done')

    monkeypatch.setenv('GOOGLE_API_KEY', 'test')
    monkeypatch.setattr(assistant, 'ChatGoogleGenerativeAI', Model)
    monkeypatch.setattr(assistant, 'retrieve', lambda *args, **kwargs: [])
    result = assistant.run('p', project, {}, 'What does the cart do?', None, [])
    listed = json.loads(seen['list_files'].invoke({'name': 'cart'}))
    assert listed == {'files': [{'path': 'web/cart.ts', 'language': 'TypeScript', 'static_analysis': False}], 'total': 1}
    page = json.loads(seen['read_file'].invoke({'path': 'web/cart.ts', 'start_line': 290, 'end_line': 900}))
    assert (page['start_line'], page['end_line'], page['total_lines']) == (290, 300, 300)
    assert page['source'].splitlines()[0] == '290: const line290 = 290;'
    assert json.loads(seen['read_file'].invoke({'path': 'web/cart.ts', 'start_line': 1, 'end_line': 900}))['end_line'] == 150
    assert 'error' in json.loads(seen['read_file'].invoke({'path': 'missing.ts'}))
    prompt = json.loads(result['user_prompt'])
    assert prompt['languages'] == {'Python': 1} and 'Python files only' in prompt['static_analysis_scope']
