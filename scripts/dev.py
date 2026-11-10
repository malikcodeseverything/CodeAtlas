"""Start both localhost development servers; Ctrl+C stops both."""
import signal
import subprocess
import sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
python = ROOT / '.venv/bin/python'
if not python.exists() or not (ROOT/'frontend/node_modules').exists():
    sys.exit('Install Python and frontend dependencies first; see README.md.')
processes = []
def stop(*_):
    for process in processes:
        if process.poll() is None: process.terminate()
    for process in processes:
        try: process.wait(timeout=5)
        except subprocess.TimeoutExpired: process.kill()
    sys.exit(0)
signal.signal(signal.SIGINT,stop)
signal.signal(signal.SIGTERM,stop)
try:
    processes.append(subprocess.Popen([str(python),'-m','uvicorn','backend.app.main:app','--host','127.0.0.1','--port','8000'],cwd=ROOT))
    processes.append(subprocess.Popen(['npm','run','dev'],cwd=ROOT/'frontend'))
    print('CodeAtlas: http://127.0.0.1:5173 — Ctrl+C stops both servers',flush=True)
    while all(p.poll() is None for p in processes):
        try: processes[0].wait(timeout=1)
        except subprocess.TimeoutExpired: pass
finally:
    stop()
