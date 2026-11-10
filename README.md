# CodeAtlas

A local-first Python codebase explorer and personalized change-impact assistant. Built for CIS4626; developer: Hamza Malik. Domain: software development.

## Features
- Safe ZIP ingestion and Python AST analysis without running uploaded code.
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
Set `GOOGLE_API_KEY` in `.env`. Do not commit this file. `GEMINI_MODEL` is configurable; choose a model available in your Google AI Studio account. The default is `gemini-3.5-flash-lite`.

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

Open http://127.0.0.1:5173. The workspace opens with a labeled authentication example. Select `authenticate_user` in the explorer, switch Direct/Transitive depth, and inspect callers and source evidence. Use the preferences icon to save your developer profile. Ask what changes if the authentication return type changes, then follow up with “Which tests should I update?” The example is ZIP-indexed through the real backend before its first query; generated reports require your Gemini key. Use **Upload ZIP** for your own Python project.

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
