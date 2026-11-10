import io
import os
import threading
import uuid
import zipfile
from pathlib import Path
from dotenv import load_dotenv
from fastapi import FastAPI, UploadFile, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from . import storage
from .provider_errors import provider_failure
from .analysis import read_archive, analyze, impact

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT/'.env')
app = FastAPI(title='CodeAtlas', version='0.1.0')
app.add_middleware(CORSMiddleware, allow_origins=['http://localhost:5173','http://127.0.0.1:5173'],
                   allow_methods=['GET','POST','PUT','DELETE'], allow_headers=['Content-Type'])
analysis_lock = threading.Lock()

class Profile(BaseModel):
    experience: str = Field(default='Intermediate', max_length=80)
    detail: str = Field(default='Balanced', max_length=80)
    goal: str = Field(default='Understand change impact', max_length=300)
    risk: str = Field(default='Conservative', max_length=80)

class Question(BaseModel):
    request: str = Field(min_length=1, max_length=6000)
    selected: str | None = Field(default=None, max_length=500)
    session_id: str | None = Field(default=None, max_length=80)

def project_or_404(pid):
    project = storage.get('project',pid)
    if not project: raise HTTPException(404,'Project not found.')
    return project

def add_project(name, content):
    try: project = analyze(read_archive(content))
    except ValueError as exc: raise HTTPException(400,str(exc))
    project['name'] = name
    pid = uuid.uuid4().hex
    storage.save('project',pid,project)
    return {'id':pid, **project}

@app.get('/api/health')
def health():
    return {'status':'ok','gemini_configured':bool(os.getenv('GOOGLE_API_KEY')),
            'model':os.getenv('GEMINI_MODEL','gemini-3.5-flash-lite')}

@app.get('/api/profile')
def profile(): return storage.get('profile','default') or Profile().model_dump()

@app.put('/api/profile')
def save_profile(value: Profile):
    storage.save('profile','default',value.model_dump())
    return value

@app.get('/api/projects')
def projects():
    return [{'id':pid,'name':p['name'],'files':len(p['files']),'symbols':len(p['symbols'])}
            for pid,p in storage.listing('project')]

@app.post('/api/projects')
async def upload(file: UploadFile):
    content = await file.read(10_000_001)
    return add_project(file.filename or 'Uploaded project',content)

@app.post('/api/demo')
def demo():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer,'w') as archive:
        for path in (ROOT/'data/sample').rglob('*.py'):
            archive.write(path, str(path.relative_to(ROOT/'data/sample')))
    return add_project('Checkout demo',buffer.getvalue())

@app.get('/api/projects/{pid}')
def project(pid: str): return {'id':pid,**project_or_404(pid)}

@app.delete('/api/projects/{pid}')
def delete(pid: str):
    project_or_404(pid); storage.delete_project(pid)
    return {'deleted':True}

@app.get('/api/projects/{pid}/impact')
def component_impact(pid: str, component: str):
    try: return impact(project_or_404(pid),component)
    except ValueError as exc: raise HTTPException(404,str(exc))

@app.get('/api/projects/{pid}/sessions')
def sessions(pid: str):
    project_or_404(pid)
    return [{'id':sid,**s} for sid,s in storage.listing('session') if s['project_id']==pid]

@app.post('/api/projects/{pid}/ask')
def ask(pid: str, question: Question):
    project = project_or_404(pid)
    if not question.request.strip(): raise HTTPException(400,'Enter a question.')
    if question.selected and question.selected not in {s['id'] for s in project['symbols']}:
        raise HTTPException(400,'Selected component does not belong to this project.')
    sid = question.session_id or uuid.uuid4().hex
    session = storage.get('session',sid)
    if question.session_id and (not session or session['project_id'] != pid):
        raise HTTPException(404,'Conversation not found for this project.')
    if not analysis_lock.acquire(blocking=False): raise HTTPException(429,'Another analysis is running. Please wait.')
    try:
        from .assistant import run
        result = run(pid,project,profile(),question.request,question.selected,(session or {}).get('turns',[]))
        turn = {'request':question.request,'selected':question.selected,**result}
        session = session or {'project_id':pid,'turns':[]}
        session['turns'].append(turn)
        storage.save('session',sid,session)
        return {'session_id':sid,**turn}
    except ValueError as exc: raise HTTPException(400,str(exc))
    except Exception as exc:
        failure = provider_failure(exc)
        if failure:
            status, message = failure
            raise HTTPException(status, message) from None
        raise HTTPException(502,'Analysis unavailable. Check the local embedding model and network connection, then retry.') from None
    finally: analysis_lock.release()
