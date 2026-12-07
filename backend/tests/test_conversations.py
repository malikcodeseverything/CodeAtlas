"""Exercise HTTP/persistence contracts with an explicit model test double."""
from copy import deepcopy
import json

import pytest
from fastapi.testclient import TestClient
from backend.app import assistant, storage
from backend.app.main import app


@pytest.fixture
def environment(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, 'DB', tmp_path / 'conversations.db')
    calls = []

    def generated_report(project_id, project, profile, request, selected, history, viewing=None):
        calls.append(deepcopy({'project_id': project_id, 'profile': profile, 'request': request,
                               'selected': selected, 'history': history, 'viewing': viewing}))
        return {'answer': f'Test double response {len(history) + 1}: {request}',
                'evidence': [], 'tools': [], 'system_prompt': json.dumps(profile),
                'user_prompt': request, 'model': 'explicit-test-double'}

    monkeypatch.setattr(assistant, 'run', generated_report)
    with TestClient(app) as client:
        project = client.post('/api/demo').json()
        yield client, project, calls


def test_three_rounds_preserve_profile_scope_and_history_across_clients(environment):
    client, project, calls = environment
    pid = project['id']
    selected = 'pricing.py::calculate_total'
    profile = {'experience': 'Beginner', 'detail': 'Detailed',
               'goal': 'Safely change checkout', 'risk': 'Conservative'}
    assert client.put('/api/profile', json=profile).status_code == 200
    session_id = None
    requests = ['Change the return type.', 'Only list confirmed callers.', 'Which tests should I update?']
    for index, request in enumerate(requests):
        # A fresh HTTP client uses the persisted conversation, not client memory.
        with TestClient(app) as fresh_client:
            response = fresh_client.post(f'/api/projects/{pid}/ask', json={
                'request': request, 'selected': selected, 'session_id': session_id})
        assert response.status_code == 200
        body = response.json()
        session_id = session_id or body['session_id']
        assert body['session_id'] == session_id
        assert body['selected'] == selected
        assert calls[index]['profile'] == profile
        assert calls[index]['selected'] == selected
        assert [turn['request'] for turn in calls[index]['history']] == requests[:index]
    history = client.get(f'/api/projects/{pid}/sessions').json()
    assert len(history) == 1
    assert history[0]['id'] == session_id
    assert [turn['request'] for turn in history[0]['turns']] == requests
    assert all(turn['answer'].startswith('Test double response') for turn in history[0]['turns'])


def test_sessions_cannot_be_reused_across_projects(environment):
    client, first, calls = environment
    created = client.post(f"/api/projects/{first['id']}/ask", json={'request': 'Inspect checkout.'}).json()
    second = client.post('/api/demo').json()
    response = client.post(f"/api/projects/{second['id']}/ask", json={
        'request': 'Continue.', 'session_id': created['session_id']})
    assert response.status_code == 404
    assert len(calls) == 1
    assert client.get(f"/api/projects/{second['id']}/sessions").json() == []


def test_failed_refinement_does_not_overwrite_saved_turns(environment, monkeypatch):
    client, project, _ = environment
    pid = project['id']
    initial = client.post(f'/api/projects/{pid}/ask', json={'request': 'Inspect checkout.'}).json()
    before = client.get(f'/api/projects/{pid}/sessions').json()

    def unavailable(*args):
        raise ValueError('Provider quota exhausted in test double.')

    monkeypatch.setattr(assistant, 'run', unavailable)
    response = client.post(f'/api/projects/{pid}/ask', json={
        'request': 'Continue.', 'session_id': initial['session_id']})
    assert response.status_code == 400
    assert client.get(f'/api/projects/{pid}/sessions').json() == before


def test_deletion_removes_only_the_target_project_conversations_and_index(environment):
    client, first, _ = environment
    second = client.post('/api/demo').json()
    for project in (first, second):
        client.post(f"/api/projects/{project['id']}/ask", json={'request': 'Inspect checkout.'})
        storage.save('index', project['id'], {'test': True})
    assert client.delete(f"/api/projects/{first['id']}").status_code == 200
    assert storage.get('index', first['id']) is None
    assert all(s['project_id'] != first['id'] for _, s in storage.listing('session'))
    assert len(client.get(f"/api/projects/{second['id']}/sessions").json()) == 1
    assert storage.get('index', second['id']) == {'test': True}


def test_open_map_view_reaches_the_model_and_unknown_views_are_dropped(environment):
    client, project, calls = environment
    pid = project['id']
    body = client.post(f'/api/projects/{pid}/ask', json={'request': 'What does this part do?', 'viewing': 'file:pricing.py'}).json()
    assert calls[-1]['viewing'] == {'kind': 'file', 'path': 'pricing.py'}
    assert body['viewing'] == {'kind': 'file', 'path': 'pricing.py'}
    client.post(f'/api/projects/{pid}/ask', json={'request': 'And here?', 'viewing': 'folder:no/such/folder'})
    assert calls[-1]['viewing'] is None
