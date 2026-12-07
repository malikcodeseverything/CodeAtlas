# CodeAtlas

A local-first Python codebase explorer and personalized change-impact assistant. Built for CIS4626; developer: Hamza Malik. Domain: software development.

## Features
- Safe ZIP ingestion and Python AST analysis without running uploaded code.
- Mixed-language repositories: Python gets call graphs and impact analysis; JavaScript, TypeScript, Java, Go, Rust, C/C++, Markdown and other text sources are indexed for retrieval, readable in the app, and citable in answers, but have no dependency map.
- Interactive dependency map with reverse-call impact traversal and source browser.
- Persistent developer preferences, projects, and versioned conversation history in SQLite.
- Local semantic code retrieval using Sentence Transformers and a persisted exact cosine vector index.
- Gemini reports through LangChain with model-directed component inspection, code search, and component lookup tools.
- Inspectable prompts, retrieval scores, tool results, and downloadable evaluation evidence.

## Run locally
Requires Python 3.11–3.13 and Node.js 20+. Run commands from the repository root unless indicated.

```sh
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.lock.txt
cp .env.example .env
```
Set `GOOGLE_API_KEY` in `.env`. Do not commit this file. `GEMINI_MODEL` is configurable; choose a model available in your Google AI Studio account. The default is `gemini-3.5-flash-lite`. Optionally set `GEMINI_FALLBACK_MODEL` to a second model available to the same key; a report is retried on it when the main model is overloaded, out of quota or unavailable.

```sh
uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
```
In another terminal:
```sh
cd frontend
npm install
npm run dev
```
After setup, you can also start both servers together with `python3 scripts/dev.py`. Stop with Ctrl+C.

Open http://127.0.0.1:5173. Saved projects reopen automatically; on an empty workspace use **Open example project**. Select a function, inspect its callers and source, save developer preferences, and ask about a proposed change. Follow up with “Which tests should I update?” Use **Upload ZIP** for your own Python project. Reports require your Gemini key; graph exploration does not.

### Upload limits

Defaults: **50 MB ZIP**, **20 MB expanded Python source**, **1 MB per Python file**, **1,000 Python files**, **20,000 archive entries**, and **10,000 symbols** (decimal MB). Override the `CODEATLAS_MAX_*` settings in `.env.example` through your local `.env`, then restart the API. The UI reads active limits from `/api/health`; excessive uploads return HTTP 413. Python source is checked separately from archive size. Non-Python assets and ignored environments are not persisted. Symlinks, unsafe paths, normalized duplicate paths, encrypted or unreadable source are rejected.

Source files in other languages share the byte limits but are best effort: oversized or non-UTF-8 files, minified bundles and vendored folders (`node_modules`, `vendor`, `dist`, `build`) are skipped instead of rejecting the upload.

These are application-level limits after multipart parsing, not a public-ingress or distributed denial-of-service guarantee. This app is still intended for a trusted local user. Increasing limits also increases parsing, database, embedding and browser costs. The graph draws at most 180 components, and long source previews load in 200-line increments.

### Analysis and retrieval versions

The project map API groups indexed Python files by directory and separates imports from resolved calls.

Existing projects are reanalyzed from their stored source when opened under analysis version 4; saved conversations remain intact. Existing vector indexes rebuild lazily if source, model or chunk format changes. Function-aware retrieval chunks fit the embedding tokenizer. Ranking combines semantic cosine similarity with identifier matches and a soft file-diversity penalty. Evidence `score` remains cosine similarity; `retrieval_score` is the combined ranking score. Vectors are stored as compact float32 bytes in SQLite JSON rather than lists of decimal floats.

Static edges resolve supported lexical, local-import, relative-import and same-class calls. Dynamic instance calls and ambiguous bindings remain unresolved with reason codes. Module-level calls, inherited dispatch, monkey-patching, decorator execution, re-exports and nonlocal rebinding are not fully resolved. Missing edges never establish safety.

Reproduce the milestone-two checks with:

```sh
.venv/bin/python scripts/evaluate_milestone2.py
.venv/bin/python scripts/verify_milestone2_uploads.py
```

The first command uses local embeddings on a synthetic development dataset; the second uses HTTP integration tests and a temporary database. Neither sends source to Gemini.


The first semantic request downloads the configured embedding model (approximately 90 MB for all-MiniLM-L6-v2); internet access and extra loading time are expected. Subsequent runs use its local cache. Graph exploration works without a Gemini key; AI reports require a valid key and embeddings. No fabricated fallback reports are provided.

## Verification
```sh
python -m pytest backend/tests -q
cd frontend
npm run test
npm run build
```

## Architecture
```mermaid
flowchart TD
 UI[React profile / upload / request] --> API[FastAPI]
 API --> AST[Safe ZIP parser + Python AST]
 AST --> Graph[Symbols + resolved and unresolved calls]
 API --> DB[(SQLite projects / profile / sessions / vectors)]
 API --> RAG[Local embeddings + cosine retrieval]
 RAG --> LC[LangChain messages + bounded tool loop]
 Graph --> Tools[Inspect component / search code / list components]
 LC <--> Tools
 LC <--> Gemini[Gemini API]
 LC --> Report[Markdown report + evidence + follow-up]
```
`backend/app/analysis.py` owns deterministic parsing; `retrieval.py` owns local RAG; `assistant.py` owns prompts and tool orchestration; `storage.py` owns persistence; `main.py` owns HTTP contracts; `frontend/src` owns UI. Prompt templates are in `prompts/`. See `docs/` for evaluation and submission preparation.

## Boundaries and privacy
This prototype is for one trusted user on localhost. It does not implement accounts, tenant isolation, public hosting, or authentication. Keep both servers bound to 127.0.0.1. Source and conversations are stored unencrypted in `data/codeatlas.db`; delete a project through the interface to remove its stored project, vector index, and conversations. A shared developer profile remains. Delete the database with the servers stopped to reset everything.

The API never imports or executes uploads. It limits compressed upload size, archive entries, Python source size and file count. It does not resolve arbitrary runtime dispatch, inherited methods, decorators, re-exports, or external calls. Unresolved calls remain visible; missing graph edges do not prove that a change is safe. Reports are advice requiring developer review and tests.

Relevant retrieved source and tool results are sent to Google. Free-tier data handling may allow product improvement; use sample or public code you are authorized to share. The embedding model runs locally after download. Source is treated as untrusted prompt context, though prompt-injection resistance is not guaranteed. Google API quotas and model availability vary. No billing activation is required by the application.

## Submission status
Implementation and automated checks do not replace real Gemini evaluation. Complete three profile/request cases and two to three follow-up rounds, collect screenshots, and write the 5–8-page report from actual results. Record the 15-minute presentation yourself. No real model results or evaluation screenshots have been fabricated. Commits require owner approval; no commits are made automatically.
