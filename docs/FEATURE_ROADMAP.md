# CodeAtlas delivery roadmap

Keep the current frontend design as the baseline. Deliver changes in small, verified slices. Commits require owner approval or are made by the owner; do not manufacture history or backdate commits.

## Current work and commit boundaries

Branch: `feature/adaptive-responses` (created from `feature/project-foundation`). The uncommitted provider fixes were carried onto this branch; the commands below separate them from prompt changes. No existing commits were rewritten.

### 1. Fix Gemini model compatibility and actionable provider errors

Includes the supported Flash-Lite default, safe model/auth/quota/timeout/overload errors, dependency minimum for the error classes, setup documentation, and provider regression tests. `.env` is ignored and must not be staged.

```sh
git add .env.example README.md requirements.txt backend/app/assistant.py backend/app/main.py backend/app/provider_errors.py backend/tests/test_provider_errors.py
git diff --cached --stat
git commit -m "Fix Gemini model compatibility and provider error handling"
```

### 2. Adapt responses to repository questions and follow-ups

Includes the prompt change and recorded live evaluation evidence. Review `docs/evaluations/adaptive-responses.json` before committing; successful cases contain real outputs and unsuccessful cases are explicitly marked. Synthetic source is used so evidence is shareable.

```sh
git add prompts/system.txt docs/evaluations/adaptive-responses.json
git diff --cached --stat
git commit -m "Adapt codebase answers to question intent"
```

This roadmap can be committed separately as `Document feature and evaluation roadmap`, or with the adaptive-response documentation. Do not use `git add .` to mix unrelated features.

## Next features, in priority order

| Priority | Branch | Deliverable and acceptance check |
|---|---|---|
| 1 | `feature/conversation-context` | Preserve selected component and request context per historical turn. Switching symbols must not make follow-ups silently refer to the wrong function. Verify reload and project isolation. |
| 2 | `feature/analysis-evidence` | Show unresolved-call details and distinguish missing/external calls from confirmed edges. Add realistic relative-import, alias, nested-scope and class-method cases; avoid overstating call-graph accuracy. |
| 3 | `feature/retrieval-quality` | Build labeled retrieval questions and measure relevance; improve chunks for long functions and module context. Compare before/after retrieval on the same source and queries. |
| 4 | `feature/project-refresh` | Re-upload a project as a new revision with clear identity and index invalidation. Keep old reports tied to the source revision they analyzed. |
| 5 | `feature/report-export` | Export a readable Markdown report with source citations, developer preferences, source revision and uncertainty, alongside the existing raw JSON evidence. |
| 6 | `feature/evaluation-suite` | Capture three distinct developer profiles, different requests and two to three refinement rounds on real model runs. Record failures, latency and tool traces honestly. |
| 7 | `docs/final-submission` | Produce the 5–8-page PDF from real evidence; architecture and prompt rationale; demo script and recording checklist. The student records the Zoom presentation. |

## Scope control

The course advanced-technique requirement is already addressed by RAG and actual model-directed tool calling through LangChain. Prioritize correctness, evaluation and submission evidence before adding new providers, extra languages, public hosting or GitHub OAuth.

Do not treat related test functions as passing tests or verified coverage. Uploaded source is never executed. If real test execution is added later, it needs a separate isolated-runner design rather than executing arbitrary uploads inside the API process.

## Branch workflow

Start each new feature from the agreed integrated branch after the preceding changes have been committed and reviewed. Keep fixes, feature behavior and its regression tests together. Use separate commits for independent behavior changes, with tests passing at each boundary. Small commits should explain real progress, not split files arbitrarily to inflate the count.
