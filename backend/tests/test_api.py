import pytest
from fastapi.testclient import TestClient
from backend.app import storage
from backend.app.main import app

@pytest.fixture
def client(tmp_path,monkeypatch):
    monkeypatch.setattr(storage,'DB',tmp_path/'test.db')
    return TestClient(app)

def test_profile_persists(client):
    assert client.put('/api/profile',json={'experience':'Beginner','detail':'Detailed','goal':'Learn','risk':'Conservative'}).status_code==200
    assert client.get('/api/profile').json()['experience']=='Beginner'

def test_project_lifecycle(client):
    p=client.post('/api/demo').json()
    assert len(p['symbols'])==5
    response=client.get(f"/api/projects/{p['id']}/impact",params={'component':'pricing.py::calculate_total'})
    assert response.status_code==200
    assert len(response.json()['affected'])==4
    assert client.get('/api/projects').json()[0]['id']==p['id']
    assert client.delete('/api/projects/'+p['id']).status_code==200
    assert client.get('/api/projects/'+p['id']).status_code==404

def test_project_can_be_renamed(client):
    p=client.post('/api/demo').json()
    assert p['name']=='Demo: checkout (Python)'
    assert client.patch('/api/projects/'+p['id'],json={'name':'  Checkout   sample '}).json()['name']=='Checkout sample'
    assert client.get('/api/projects').json()[0]['name']=='Checkout sample'
    assert client.patch('/api/projects/'+p['id'],json={'name':''}).status_code==422
    assert client.patch('/api/projects/'+p['id'],json={'name':'   '}).status_code==422
    assert client.patch('/api/projects/missing',json={'name':'x'}).status_code==404

def test_upload_rejection(client):
    assert client.post('/api/projects',files={'file':('bad.zip',b'bad')}).status_code==400

def test_invalid_session_rejected(client):
    p=client.post('/api/demo').json()
    assert client.post('/api/projects/'+p['id']+'/ask',json={'request':'help','session_id':'missing'}).status_code==404
