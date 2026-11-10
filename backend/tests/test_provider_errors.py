import pytest
from fastapi.testclient import TestClient
from langchain_core.exceptions import (
    ModelAuthenticationError, ModelPermissionDeniedError, ModelNotFoundError,
    ModelRateLimitError, ModelTimeoutError, ModelConnectionError, ModelAPIError,
)
from backend.app import assistant, storage
from backend.app.main import app


@pytest.mark.parametrize('error_type,status,expected', [
    (ModelNotFoundError,503,'GEMINI_MODEL'),
    (ModelAuthenticationError,503,'GOOGLE_API_KEY'),
    (ModelPermissionDeniedError,503,'permissions'),
    (ModelRateLimitError,429,'quota'),
    (ModelTimeoutError,504,'too long'),
    (ModelConnectionError,503,'internet connection'),
    (ModelAPIError,503,'high demand'),
])
def test_provider_failure_is_actionable_and_does_not_leak_sdk_payload(tmp_path,monkeypatch,error_type,status,expected):
    monkeypatch.setattr(storage,'DB',tmp_path/'provider.db')
    def fail(*args):
        raise error_type('Sensitive provider payload: fake-secret-key')
    monkeypatch.setattr(assistant,'run',fail)
    with TestClient(app) as client:
        project=client.post('/api/demo').json()
        response=client.post(f"/api/projects/{project['id']}/ask",json={'request':'Inspect checkout.'})
        assert response.status_code==status
        assert expected in response.json()['detail']
        assert 'fake-secret-key' not in response.text
        assert client.get(f"/api/projects/{project['id']}/sessions").json()==[]
        # The analysis lock is released even when the provider fails.
        assert client.post(f"/api/projects/{project['id']}/ask",json={'request':'Retry.'}).status_code==status
