import io
import json
import os
import threading
import uuid
import zipfile
from typing import Literal
from pathlib import Path
from dotenv import load_dotenv
from fastapi import FastAPI, UploadFile, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from pydantic import BaseModel, Field
from . import storage
from .provider_errors import provider_failure
from .analysis import analyze, impact, ANALYSIS_VERSION
from .archive import read_sources, language_of
from . import file_graph
from .config import UploadLimits, RuntimeLimits, IngestionLimitError, UploadConfigurationError
from .redaction import REDACTION_VERSION, redact_files, redact_text, redact_value
from .security import REQUEST_HEADER, CrossSiteGuard, allowed_hosts, allowed_origins, limiter, upload_slots
from starlette.concurrency import run_in_threadpool

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT/'.env')
app = FastAPI(title='CodeAtlas', version='0.1.0')
# The last middleware added runs first: unknown Host headers are rejected (DNS rebinding), then CORS,
# then state-changing requests must carry the frontend's header and a local origin (cross-site requests).
app.add_middleware(CrossSiteGuard, origins=allowed_origins())
app.add_middleware(CORSMiddleware, allow_origins=allowed_origins(),
                   allow_methods=['GET','POST','PUT','PATCH','DELETE'], allow_headers=['Content-Type', REQUEST_HEADER])
app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts(), www_redirect=False)
analysis_lock = threading.Lock()

class Profile(BaseModel):
    experience: str = Field(default='Intermediate', max_length=80)
    detail: str = Field(default='Balanced', max_length=80)
    goal: str = Field(default='Understand change impact', max_length=300)
    risk: str = Field(default='Conservative', max_length=80)

class ProjectName(BaseModel):
    name: str = Field(min_length=1, max_length=80)

class Question(BaseModel):
    request: str = Field(min_length=1, max_length=6000)
    selected: str | None = Field(default=None, max_length=500)
    viewing: str | None = Field(default=None, max_length=600)
    session_id: str | None = Field(default=None, max_length=80)

def map_view(project, viewing):
    """Turn 'folder:<path>' or 'file:<path>' into the place the user is looking at, or None if it isn't in the project."""
    if not viewing or ':' not in viewing: return None
    kind, path = viewing.split(':', 1)
    path = path.strip('/')
    files = sorted(project['files'])
    if kind == 'file' and path in project['files']:
        return {'kind': 'file', 'path': path}
    if kind == 'folder' and path:
        inside = [f for f in files if f.startswith(path + '/')]
        if inside: return {'kind': 'folder', 'path': path, 'python_files': inside[:40], 'python_file_count': len(inside)}
    return None

def runtime_limits():
    try: return RuntimeLimits.from_env()
    except UploadConfigurationError as exc: raise HTTPException(503, str(exc)) from None

def rate_limit(rules):
    wait = limiter.check(rules)
    if wait:
        raise HTTPException(429, f'Too many requests. Try again in {wait} seconds.', headers={'Retry-After': str(wait)})

def redact_project(project):
    """Mask credentials in every stored source file. Returns the cleaned project and how many were masked."""
    files, python_count, python_paths = redact_files(project['files'])
    other, other_count, other_paths = redact_files(project.get('other_files') or {})
    project = {**project, 'files': files, 'redaction_version': REDACTION_VERSION,
               'redactions': {'count': python_count + other_count, 'files': sorted(python_paths + other_paths)}}
    if 'other_files' in project: project['other_files'] = other
    return project, python_count + other_count

def migrate_stored_secrets(pid, project):
    """Projects saved before redaction existed: mask their sources, drop their index and clean their conversations."""
    project, masked = redact_project(project)
    if masked:
        project['analysis_version'] = None  # symbol source copies must be rebuilt from the masked files
        storage.delete('index', pid)
        from .retrieval import clear_project_index
        clear_project_index(pid)
    for sid, session in storage.listing('session'):
        if session.get('project_id') == pid:
            cleaned, count = redact_value(session)
            if count: storage.save('session', sid, cleaned)
    return project

def project_or_404(pid):
    project = storage.get('project',pid)
    if not project: raise HTTPException(404,'Project not found.')
    changed = False
    if project.get('redaction_version') != REDACTION_VERSION:
        project, changed = migrate_stored_secrets(pid, project), True
    if project.get('analysis_version') != ANALYSIS_VERSION:
        try:
            try:
                limits = UploadLimits.from_env()
            except UploadConfigurationError:
                # Existing projects can still be viewed while upload settings are repaired.
                limits = UploadLimits()
            project = {**project, **analyze(project['files'], limits)}
        except IngestionLimitError as exc: raise HTTPException(413,str(exc)) from None
        changed = True
    if changed: storage.save('project',pid,project)
    return project

def languages(python, other):
    counts = {}
    for path in [*python, *other]:
        language = language_of(path)
        counts[language] = counts.get(language, 0) + 1
    return dict(sorted(counts.items(), key=lambda item: (-item[1], item[0])))

def check_storage(project, runtime):
    if storage.count('project') >= runtime.max_projects:
        raise HTTPException(507, f'Project limit reached ({runtime.max_projects}). Delete a project before adding another.')
    if storage.total_bytes() + len(json.dumps(project)) > runtime.max_storage_bytes:
        raise HTTPException(507, f'Storage limit reached ({runtime.max_storage_bytes:,} bytes). Delete a project before adding another.')

def add_project(name, content, limits=None, runtime=None):
    runtime = runtime or runtime_limits()
    try:
        limits = limits or UploadLimits.from_env()
        python, other = read_sources(content, limits, name)
        # Secrets are masked before anything is analyzed, stored, indexed, embedded or sent to Gemini.
        python, python_count, python_paths = redact_files(python)
        other, other_count, other_paths = redact_files(other)
        project = analyze(python, limits)
        project['path_version'] = 2
        # Other languages are searchable text only: no symbols, calls or imports are extracted from them.
        project['other_files'] = other
        project['languages'] = languages(python, other)
        project['redaction_version'] = REDACTION_VERSION
        project['redactions'] = {'count': python_count + other_count, 'files': sorted(python_paths + other_paths)}
    except IngestionLimitError as exc: raise HTTPException(413,str(exc))
    except UploadConfigurationError as exc: raise HTTPException(503,str(exc)) from None
    except ValueError as exc: raise HTTPException(400,str(exc))
    project['name'] = name
    check_storage(project, runtime)
    pid = uuid.uuid4().hex
    storage.save('project',pid,project)
    return {'id':pid, **project}

def start_upload(runtime):
    rate_limit([('upload:hour', runtime.uploads_per_hour, 3600)])
    if not upload_slots.try_acquire(runtime.max_concurrent_uploads):
        raise HTTPException(429, 'Another upload is still being processed. Try again when it finishes.', headers={'Retry-After': '5'})

@app.get('/api/health')
def health():
    result = {'status': 'ok', 'gemini_configured': bool(os.getenv('GOOGLE_API_KEY')),
              'model': os.getenv('GEMINI_MODEL', 'gemini-3.5-flash-lite')}
    try:
        result['upload_limits'] = UploadLimits.from_env().public()
        result['runtime_limits'] = RuntimeLimits.from_env().public()
    except UploadConfigurationError as exc:
        result['upload_configuration_error'] = str(exc)
    return result

@app.get('/api/profile')
def profile(): return storage.get('profile','default') or Profile().model_dump()

@app.put('/api/profile')
def save_profile(value: Profile):
    storage.save('profile','default',value.model_dump())
    return value

@app.get('/api/projects')
def projects():
    return storage.project_summaries()

@app.post('/api/projects')
async def upload(file: UploadFile):
    runtime = runtime_limits()
    try:
        start_upload(runtime)
    except HTTPException:
        await file.close()
        raise
    try:
        try:
            limits = UploadLimits.from_env()
            content = await file.read(limits.max_zip_bytes + 1)
        except UploadConfigurationError as exc:
            raise HTTPException(503, str(exc)) from None
        finally:
            await file.close()
        return await run_in_threadpool(add_project, file.filename or 'Uploaded project', content, limits, runtime)
    finally:
        upload_slots.release()

@app.post('/api/demo')
def demo():
    runtime = runtime_limits()
    start_upload(runtime)
    try:
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer,'w') as archive:
            for path in (ROOT/'data/sample').rglob('*.py'):
                archive.write(path, str(path.relative_to(ROOT/'data/sample')))
        return add_project('Demo: checkout (Python)',buffer.getvalue(),runtime=runtime)
    finally:
        upload_slots.release()

@app.get('/api/projects/{pid}')
def project(pid: str): return {'id':pid,**project_or_404(pid)}

@app.patch('/api/projects/{pid}')
def rename(pid: str, value: ProjectName):
    project = project_or_404(pid)
    name = ' '.join(value.name.split())
    if not name: raise HTTPException(422,'Project name cannot be empty.')
    project['name'] = name
    storage.save('project',pid,project)
    return {'id':pid,'name':name}

@app.delete('/api/projects/{pid}')
def delete(pid: str):
    if not storage.get('project',pid): raise HTTPException(404,'Project not found.')
    # Removes the project, its search index and every conversation about it, then the in-memory index.
    storage.delete_project(pid)
    from .retrieval import clear_project_index
    clear_project_index(pid)
    return {'deleted':True}

@app.get('/api/projects/{pid}/impact')
def component_impact(pid: str, component: str):
    try: return impact(project_or_404(pid),component)
    except ValueError as exc: raise HTTPException(404,str(exc))

Relation = Literal['all', 'imports', 'calls']


@app.get('/api/projects/{pid}/map')
def project_map(pid: str, directory: str = '', level: Literal['directories', 'files'] = 'directories',
                relation: Relation = 'all', limit: int = Query(150, ge=1, le=200), offset: int = Query(0, ge=0),
                edge_limit: int = Query(500, ge=1, le=1000), edge_offset: int = Query(0, ge=0)):
    project = project_or_404(pid)
    try: return file_graph.project_map(project, directory, level, relation, limit, offset, edge_limit, edge_offset)
    except ValueError as exc: raise HTTPException(404, str(exc)) from None


@app.get('/api/projects/{pid}/file')
def file_details(pid: str, path: str, limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0)):
    project = project_or_404(pid)
    try: return file_graph.file_details(project, path, limit, offset)
    except ValueError as exc: raise HTTPException(404, str(exc)) from None


@app.get('/api/projects/{pid}/file/dependencies')
def file_dependencies(pid: str, path: str, direction: Literal['incoming', 'outgoing'] = 'incoming',
                      relation: Relation = 'all', limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0)):
    project = project_or_404(pid)
    try: return file_graph.file_dependencies(project, path, direction, relation, limit, offset)
    except ValueError as exc: raise HTTPException(404, str(exc)) from None


@app.get('/api/projects/{pid}/file/impact')
def file_impact(pid: str, path: str, relation: Relation = 'all', depth: Literal['direct', 'transitive'] = 'transitive',
                limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0)):
    project = project_or_404(pid)
    try: return file_graph.file_impact(project, path, relation, depth, limit, offset)
    except ValueError as exc: raise HTTPException(404, str(exc)) from None


@app.get('/api/projects/{pid}/sessions')
def sessions(pid: str):
    project_or_404(pid)
    return [{'id':sid,**s} for sid,s in storage.listing('session') if s['project_id']==pid]

@app.post('/api/projects/{pid}/ask')
def ask(pid: str, question: Question):
    runtime = runtime_limits()
    project = project_or_404(pid)
    if not question.request.strip(): raise HTTPException(400,'Enter a question.')
    request, _ = redact_text(question.request)  # a pasted key never reaches Gemini or the database
    if question.selected and question.selected not in {s['id'] for s in project['symbols']}:
        raise HTTPException(400,'Selected component does not belong to this project.')
    sid = question.session_id or uuid.uuid4().hex
    session = storage.get('session',sid)
    if question.session_id and (not session or session['project_id'] != pid):
        raise HTTPException(404,'Conversation not found for this project.')
    rate_limit([('ask:minute', runtime.ask_per_minute, 60), ('ask:day', runtime.ask_per_day, 86400)])
    if not analysis_lock.acquire(blocking=False): raise HTTPException(429,'Another analysis is running. Please wait.')
    try:
        from .assistant import run
        viewing = map_view(project, question.viewing)
        result = run(pid,project,profile(),request,question.selected,(session or {}).get('turns',[]),viewing)
        result, _ = redact_value(result)  # in case the model repeats something secret-shaped
        turn = {'request':request,'selected':question.selected,'viewing':viewing,**result}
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
