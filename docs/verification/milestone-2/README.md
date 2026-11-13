# Milestone 2: analysis, retrieval and larger uploads

Branch: `feature/analysis-retrieval-uploads`. Baseline: committed milestone-one checkpoint `31a60c1`. Candidate changes are uncommitted pending owner review. No frontend redesign was performed.

## What changed

- Configurable bounds: 50 MB ZIP, 20 MB Python source, 1 MB per Python file, 1,000 Python files, 20,000 entries and 10,000 symbols. Values are decimal bytes/counts, exposed in `/api/health` and documented in `.env.example`. Limits produce HTTP 413; malformed inputs produce HTTP 400. No keys were changed or exported.
- Python source is read in bounded streams without extracting or running it. Unsafe paths, symlinks and normalized duplicate source paths are rejected. Ignored assets do not become persisted source.
- Lexical resolution now supports function-local import aliases and conventional src layouts. Nested-scope assignments, comprehension targets, exception/match bindings, duplicate definitions and reassigned receivers are treated conservatively. Unresolved calls carry reason codes; resolved edges record how they were resolved.
- Existing stored projects reanalyze lazily from their source; saved conversations remain intact. Project summaries no longer deserialize every full repository body. Impact traversal uses reverse adjacency and deduplicates direct callees.
- Retrieval chunks respect function boundaries, bounded source windows, and the actual embedding tokenizer. Identifier signals supplement cosine similarity with a soft diversity penalty. `score` is still cosine similarity; `retrieval_score` is the combined ranking score.
- Vector indexes store compact float32 bytes and invalidate on source hash, embedding-model name or chunk-format version changes. Empty source produces an actionable message.
- Component inspection returns valid bounded JSON with total counts and explicit truncation flags instead of slicing arbitrary JSON text.
- Existing UI displays server limits. Large graph fan-out is bounded at 180 components, including callees. Collapsed code evidence is not rendered; opened previews show 200-line pages. Very long individual displayed lines disclose truncation after 2,000 characters.

## Verification results

### Synthetic development benchmark

Ten hand-labeled analysis cases: baseline 3 true edges, 3 false edges and 4 missed edges; candidate 7 true edges, no false edges and no missed edges. Precision/recall increased from 0.50/0.4286 to 1.0/1.0 **on this small targeted development dataset only**.

Twelve retrieval questions (six identifier and six semantic): first-result definition hits increased from 10/12 to 12/12; top-three hits stayed 12/12; MRR@10 increased from 0.9167 to 1.0. The label is whether the retrieved passage contains the target function definition line; it does not prove that every body passage needed for an answer is present. Baseline had 10 mixed source windows; candidate had 30 function-aware passages. These are synthetic development measurements, not a held-out benchmark or general accuracy claim.

### Upload integration

`uploads.json` records actual HTTP tests using a disposable SQLite database:
- 501 Python files, 1,000 symbols and 999 resolved call sites accepted.
- An 11,000,241-byte ZIP accepted while its ignored binary asset was not stored.
- A compact archive expanding above 20 MB of Python source rejected with HTTP 413.
- A valid upload succeeded after that rejection.

Recorded timings measure localhost TestClient execution on this machine, not browser/network latency or throughput guarantees. They do not benchmark embedding a 20 MB repository.

### Browser and live model

`browser-checks.json` and screenshots record: active limits in the UI; a 1,000-symbol upload with graph limited to 180 nodes and omitted-count disclosure; a 422-line function rendering 0 lines while collapsed, 200 on open and 400 after requesting another page; no browser console errors in the final check.

`live-integration.json` records a real Gemini request on synthetic two-file source. Retrieval returned two passages, the model chose `inspect_component`, and its report correctly identified `app.py::authenticate` calling `lib.py::validate` through a function-local alias. The saved report was reopened in the browser and matched the graph. No uploaded sample code was executed and no passing-test claim was inferred from model output.

`token-budget.json` verifies the real embedding tokenizer on generated source with a long line. Every produced embedding input fits the model context.

## Final checks and owner acceptance

68 backend tests and 21 frontend tests pass; production build and whitespace checks pass. Test servers used only a temporary database on ports 8001/5190. The normal app database was not used by the test run.

Restart the normal app, then upload the included fixtures through the existing Upload ZIP button:

1. `fixtures/local-import-example.zip`: select `validate`; the graph should show `authenticate` as its caller. Ask how the local alias calls it.
2. `fixtures/large-project.zip`: 501 Python files and 1,000 symbols should load; the map discloses omitted components instead of drawing the entire graph.
3. `fixtures/long-source.zip`: open Source to see the first 200 lines, then Show next 200 lines.
4. `fixtures/over-source-limit.zip`: a small ZIP of synthetic comments expands above the Python-source limit. Expect a clear 413 error, then confirm a valid upload still succeeds. It does not contain executable malicious code.

The >10 MB ZIP check is reproduced by the upload script rather than committing an 11 MB ignored-asset fixture.

## Reproduce

From the repository root:

```sh
.venv/bin/python -m pytest backend/tests -q
npm run test --prefix frontend
npm run build --prefix frontend
.venv/bin/python scripts/evaluate_milestone2.py
.venv/bin/python scripts/verify_milestone2_uploads.py
```

The benchmark uses local embeddings, not Gemini, and needs the baseline commit in Git history. The upload checks use a temporary database. First model loading may download public weights if not cached.

For manual verification, restart the normal API, upload a repository with a function-local alias, and inspect callers. Change a `CODEATLAS_MAX_*` setting in `.env`, restart, and confirm the UI/API limit. Existing projects retain their old conversation outputs; newly generated reports use updated analysis and retrieval.

## Practical limits

This remains a trusted single-user localhost prototype. Multipart parsing occurs before route-level upload validation; these bounds are not a hardened public-ingress limit. Larger source increases CPU, memory, database and initial embedding costs. Runtime dispatch, inheritance, decorator behavior, monkey-patching, re-exports, nonlocal rebinding and module-level calls remain incomplete. The graph is bounded and not all connected components are drawn at once. Library/runtime claims in model prose still need review. The three-profile evaluation is milestone 3.

Vite retains its non-blocking large-bundle advisory. No commits or pushes were made.

## Suggested commits (repository root)

Review each staged file list. These commands do not include `.env` and do not push. The order keeps dependent code together.

### 1. Ingestion and static analysis

```sh
git add .env.example backend/app/archive.py backend/app/config.py backend/app/analysis.py backend/app/main.py backend/app/storage.py backend/tests/test_analysis_v2.py scripts/verify_milestone2_uploads.py
git diff --cached --stat
git commit -m "Expand bounded uploads and improve static call resolution"
```

### 2. Retrieval and tool evidence

```sh
git add backend/app/retrieval.py backend/app/assistant.py backend/tests/test_assistant.py backend/tests/test_retrieval_v2.py scripts/evaluate_milestone2.py
git diff --cached --stat
git commit -m "Improve source retrieval and bound component evidence"
```

### 3. Large-project frontend handling

```sh
git add frontend/src/App.tsx frontend/src/types.ts frontend/src/graph.ts frontend/src/graph.test.ts frontend/src/components/DependencyCanvas.tsx frontend/src/components/CodeEvidence.tsx
git diff --cached --stat
git commit -m "Bound large-project graphs and source previews"
```

### 4. Setup and measured verification evidence

```sh
git add README.md docs/verification/milestone-2
git diff --cached --stat
git commit -m "Document upload settings and measured analysis improvements"
git status
```

After review and a clean working tree, milestone 3 can start on `feature/evaluation-suite`.
