"""Exercise actual upload HTTP contracts using a disposable database, without LLM calls."""
import io
import json
from pathlib import Path
import sys
import tempfile
import time
import zipfile
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from fastapi.testclient import TestClient
from backend.app import storage
from backend.app.main import app


def archive(files,compression=zipfile.ZIP_DEFLATED):
    output=io.BytesIO()
    with zipfile.ZipFile(output,'w',compression=compression) as z:
        for name,content in files.items(): z.writestr(name,content)
    return output.getvalue()


def main():
    original=storage.DB
    records=[]
    with tempfile.TemporaryDirectory() as folder:
        storage.DB=Path(folder)/'uploads.db'
        try:
            with TestClient(app, base_url='http://127.0.0.1', headers={'X-CodeAtlas-Request': '1'}) as client:
                files={'pkg/__init__.py':''}
                for i in range(500):
                    previous=f'from .module_{i-1} import calculate as previous\n' if i else ''
                    expression='helper(previous(value))' if i else 'helper(value)'
                    files[f'pkg/module_{i}.py']=previous+f'def helper(value): return value+1\ndef calculate(value): return {expression}\n'
                payload=archive(files);started=time.perf_counter()
                response=client.post('/api/projects',files={'file':('large-python-project.zip',payload)})
                elapsed=time.perf_counter()-started
                assert response.status_code==200,response.text
                project=response.json()
                assert len(project['symbols'])==1000 and len(project['edges'])==999
                records.append({'case':'501 Python files, 1000 symbols, 999 resolved call sites','passed':True,'zip_bytes':len(payload),'elapsed_seconds':round(elapsed,3)})
                # A legitimate >10 MB archive containing an ignored asset and regular source.
                payload=archive({'app.py':'def run(): return 1','assets/ignored.bin':b'x'*11_000_000},zipfile.ZIP_STORED)
                started=time.perf_counter();response=client.post('/api/projects',files={'file':('above-old-limit.zip',payload)})
                assert response.status_code==200,response.text
                assert set(response.json()['files'])=={'app.py'}
                records.append({'case':'ZIP above old 10 MB compressed-upload limit','passed':True,'zip_bytes':len(payload),'elapsed_seconds':round(time.perf_counter()-started,3),'ignored_asset_stored':False})
                # A compact ZIP bomb-like source payload still cannot bypass expanded-source limits.
                payload=archive({f'large_{i}.py':'#'+('x'*999_998) for i in range(21)})
                response=client.post('/api/projects',files={'file':('expanded-over-limit.zip',payload)})
                assert response.status_code==413,response.text
                records.append({'case':'Expanded Python source above 20 MB rejected','passed':True,'status':response.status_code,'zip_bytes':len(payload),'detail':response.json()['detail']})
                payload=archive({'a.py':'def a(): pass','b.py':'def b(): pass'})
                response=client.post('/api/projects',files={'file':('valid-after-rejection.zip',payload)})
                assert response.status_code==200
                records.append({'case':'Server accepts a valid upload after rejecting an oversized one','passed':True})
                output={'limits':client.get('/api/health').json()['upload_limits'],'cases':records,'model_calls':0,'note':'HTTP integration checks on synthetic archives and a temporary database. Timings are local observations, not performance guarantees.'}
        finally: storage.DB=original
    path=ROOT/'docs/verification/milestone-2/uploads.json';path.parent.mkdir(parents=True,exist_ok=True);path.write_text(json.dumps(output,indent=2)+'\n')
    print(json.dumps(output,indent=2))

if __name__=='__main__': main()
