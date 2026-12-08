# CodeAtlas

A local-first codebase explorer and personalized change-impact assistant. Built by Hamza Malik for CIS 4626 (Introduction to Deep Learning and Large Language Models). Domain: software development.

## Features
- Safe ZIP ingestion and Python AST analysis without running uploaded code.
- Mixed-language repositories: Python gets call graphs and impact analysis; JavaScript, TypeScript, Java, Go, Rust, C/C++, Markdown and other text sources are indexed for retrieval, readable in the app, and citable in answers, but have no dependency map.
- Interactive project map: folders, files and functions colored by architectural layer, with map search, layer highlighting, reverse-call impact traversal and a source browser.
- Persistent developer preferences, projects and versioned conversation history in SQLite. Projects can be renamed or deleted from the file panel.
- Local semantic code retrieval using Sentence Transformers and a persisted exact cosine vector index.
- Gemini reports through LangChain with five model-directed tools: inspect a component, search code, list components, list files and read a file. A bounded tool loop always ends in an answer.
- Questions about "this part" use the folder or file open on the map.
- Optional fallback model when the main Gemini model is overloaded or out of quota.
- Inspectable prompts, retrieval scores, tool results and downloadable evaluation evidence. Light and dark themes.

## Run locally
Requires Python 3.11 to 3.13 and Node.js 20+. Run commands from the repository root unless indicated.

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

Existing projects are reanalyzed from their stored source when opened under analysis version 5; saved conversations remain intact. Existing vector indexes rebuild lazily if source, model or chunk format changes. Function-aware retrieval chunks fit the embedding tokenizer. Ranking combines semantic cosine similarity with identifier matches and a soft file-diversity penalty. Evidence `score` remains cosine similarity; `retrieval_score` is the combined ranking score. Vectors are stored as compact float32 bytes in SQLite JSON rather than lists of decimal floats.

Static edges resolve supported lexical, local-import, relative-import and same-class calls. Dynamic instance calls and ambiguous bindings remain unresolved with reason codes. Module-level calls, inherited dispatch, monkey-patching, decorator execution, re-exports and nonlocal rebinding are not fully resolved. Missing edges never establish safety.

Reproduce the milestone-two checks with:

```sh
.venv/bin/python scripts/evaluate_milestone2.py
.venv/bin/python scripts/verify_milestone2_uploads.py
```

The first command uses local embeddings on a synthetic development dataset; the second uses HTTP integration tests and a temporary database. Neither sends source to Gemini.


The first semantic request downloads the configured embedding model (approximately 90 MB for all-MiniLM-L6-v2); internet access and extra loading time are expected. Subsequent runs use its local cache. Graph exploration works without a Gemini key; reports require a valid key and embeddings. Without a key the app says so instead of producing a report.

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
 UI[React profile / upload / map / request] --> API[FastAPI]
 API --> AST[Safe ZIP parser + Python AST]
 AST --> Graph[Symbols + resolved and unresolved calls]
 API --> DB[(SQLite projects / profile / sessions / vectors)]
 API --> RAG[Local embeddings + cosine retrieval]
 RAG --> LC[LangChain messages + bounded tool loop]
 Graph --> Tools[Inspect component / search code / list components / list files / read file]
 LC <--> Tools
 LC <--> Gemini[Gemini API, optional fallback model]
 LC --> Report[Markdown report + evidence + follow-up]
```
`backend/app/analysis.py` and `file_graph.py` own deterministic parsing; `retrieval.py` owns local RAG; `assistant.py` owns prompts and tool orchestration; `storage.py` owns persistence; `main.py` owns HTTP contracts; `frontend/src` owns the UI. Prompt templates are in `prompts/`. Evaluation results are in `docs/evaluations`; earlier milestone checks are in `docs/verification`.

## Security and privacy

### Deployment model
CodeAtlas is a local tool for one trusted user. It has no accounts, no authentication and no tenant isolation, and it is not meant to be hosted on a network or the internet. Both servers bind to `127.0.0.1` by default (`scripts/dev.py`, the `npm run dev` and `preview` scripts, and the `uvicorn` command above). Do not bind them to other network interfaces.

### Protections in the API
- **Trusted hosts.** The API answers only requests whose `Host` is `127.0.0.1` or `localhost`, which blocks DNS rebinding from other websites. Change the list with `CODEATLAS_ALLOWED_HOSTS` (no `*`).
- **Cross-site writes.** Every `POST`, `PUT`, `PATCH` and `DELETE` must carry the `X-CodeAtlas-Request: 1` header that the frontend sends, and must not come from another origin. Other websites cannot add that header without a CORS preflight, and CORS only allows the local frontend (`CODEATLAS_ALLOWED_ORIGINS`).
- **Rate and resource limits.** Defaults: 10 questions per minute and 300 per day, 30 uploads per hour, 1 upload processed at a time, 50 projects and 500 MB of stored data. Requests over a limit get HTTP 429 or 507 with a message. Change them with the `CODEATLAS_ASK_PER_MINUTE`, `CODEATLAS_ASK_PER_DAY`, `CODEATLAS_UPLOADS_PER_HOUR`, `CODEATLAS_MAX_CONCURRENT_UPLOADS`, `CODEATLAS_MAX_PROJECTS` and `CODEATLAS_MAX_STORAGE_BYTES` settings in `.env`. Rate-limit counts are kept in memory and reset when the API restarts, so also set a quota or budget alert on your Gemini key in Google AI Studio.
- **Credential redaction.** Before an upload is analyzed, stored, indexed, embedded or sent to Gemini, common credentials are masked as `[REDACTED]`: Google, AWS, GitHub, GitLab, Slack and Stripe key formats, AI provider keys that start with `sk-`, JSON Web Tokens, private key blocks, passwords inside connection URLs, and quoted values assigned to names like `api_key`, `secret`, `token` or `password` (plus unquoted ones in YAML, TOML, INI and shell files). Line numbers and Python syntax are preserved. Questions are masked the same way, and so are projects saved by older versions the next time they are opened. Detection is pattern based: it will miss unusual secret formats and can occasionally mask a harmless value, so do not upload repositories that contain real secrets.
- **Uploads are never executed.** ZIPs are read in memory; nothing is extracted to disk, imported or run. Absolute paths, `..`, symlinks, encrypted entries and oversized archives are rejected, and dotfiles such as `.env` are skipped.
- **Model output is treated as untrusted.** Reports render Markdown without raw HTML, never load images (an injected instruction could otherwise make the browser send data to another site), and open links in a new tab with `noopener` and `noreferrer`. The model's tools can only read the uploaded project.

### Data handling
Source and conversations are stored unencrypted in `data/codeatlas.db`, which is gitignored. Deleting a project through the interface removes the project, its vector index and every conversation about it, and clears the in-memory index. A shared developer profile remains. To reset everything, stop the servers and delete `data/codeatlas.db`.

Relevant retrieved source, tool results and your question are sent to Google Gemini. Free-tier data handling may allow product improvement, so use sample or public code you are authorized to share. The embedding model runs locally after its first download.

### Limitations
Static analysis does not resolve arbitrary runtime dispatch, inherited methods, decorators, re-exports or external calls. Unresolved calls stay visible, and a missing graph edge does not prove a change is safe. Reports are advice that needs developer review and tests. Prompt-injection resistance is not guaranteed. The limits above are application-level protections for one local user, not a defense for a public deployment. Google API quotas and model availability vary; the application needs no billing activation.

## Evaluation
With the API running and a Gemini key set:
```sh
.venv/bin/python scripts/run_evaluation.py
.venv/bin/python scripts/run_evaluation.py --only C4,F2
```
The script runs six cases through the same HTTP API as the browser: three change-impact questions with different developer profiles, a cross-language question on a Python and TypeScript repository, a question about a function that does not exist, and a source file containing a prompt-injection comment. It changes the saved profile per case and restores it afterwards, saves results after every case, and retries when Gemini is busy. `--only` reruns chosen cases and keeps the rest.

Results are written to `docs/evaluations/final-evaluation.json` (every prompt, retrieved passage, tool call and answer) and `final-evaluation.md` (summary table with citation and coverage checks). In the final run all 11 turns returned a report, all 45 file and line citations pointed to real lines, and the injected instruction was ignored. Citation checks confirm that a cited line exists, not that it supports the claim, so answers were also reviewed by hand.
