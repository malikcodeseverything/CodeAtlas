# Implementation status

Branch: feature/project-foundation. Changes are uncommitted pending owner approval.

Implemented: local Python ZIP ingestion, AST symbol/call analysis, conservative unresolved-call reporting, reverse-call traversal, interactive map, source browser, saved profiles/projects/conversations, semantic code chunk retrieval and persisted vector index, Gemini through LangChain, bounded model-directed tool calls, readable Markdown reports, prompt/retrieval/tool inspection, evidence export, deletion, sample repository, automated tests, responsive UI.

Pending external input: a local GOOGLE_API_KEY for real Gemini end-to-end verification and actual course evaluation evidence. No real model output is claimed until this is performed.

Known scope: one trusted local user; no hosted authentication; static analysis is partial and reports uncertainty. First retrieval downloads local model weights. Exact vector similarity is appropriate for the bounded repository size. Context retains the last six request/answer pairs; full conversation remains stored. Tool traces are persisted as evidence but prior tool messages are not replayed into later turns.

Submission preparation: README and evaluation/recording guidance exist. The final PDF must be written using real output and screenshots; the presentation recording requires the student. Evaluation cases and test doubles are not represented as real Gemini runs.
