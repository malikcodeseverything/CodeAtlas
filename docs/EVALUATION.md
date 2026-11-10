# Evaluation protocol and submission evidence

## Run and capture actual results
Use the sample project first. For each case set preferences, start a new conversation, ask the request, inspect evidence, and export JSON. Record model, date, source revision, and any errors. The export contains full prompts, retrieved chunks, output, and tool trace. Keep private source out of submitted artifacts.

| Case | Profile | Request | Expected evidence |
|---|---|---|---|
| 1 | Beginner, detailed, conservative | What breaks if calculate_total returns a Decimal instead of a float? | pricing.py, create_invoice, checkout, test_discount; explain type risks without asserting an observed failure |
| 2 | Advanced, concise, balanced | Remove the discount parameter. Which callers and tests require inspection? | direct and transitive callers; distinguish explicit arguments from defaults |
| 3 | Intermediate, balanced, conservative | Is checkout safe to delete? | no resolved callers is insufficient proof; entry points and external usage are uncertain |

Follow-up sequence: “Only show confirmed callers”; “Which tests should I update?”; “Explain the safest migration sequence.” Verify history remains coherent after page reload by choosing the saved conversation. Check preference changes affect tone and detail without changing factual graph evidence.

Record grounded citations, correct direct/transitive impact, appropriate tool selection, retrieval relevance (relevant chunks / retrieved chunks using a documented manual label), unsupported claims, latency, and quota failures. Run at least one missing-symbol question and one source comment containing malicious prompt instructions. Do not claim strong prompt-injection guarantees from a single test.

## Report outline (5–8 pages excluding appendices)
1. Introduction: problem, developer persona, motivation.
2. Architecture: data flow, AST limits, persistence, module responsibilities.
3. Prompt engineering: copy actual full system and representative user prompt; explain profile interpolation, evidence constraints, output structure, and untrusted-source rule.
4. Advanced techniques: chunking, embeddings, exact cosine index, tool schemas, LangChain bounded loop, actual invocation examples.
5. Evaluation: three real cases with profile, generated prompt, output, metrics, successes and failures.
6. Refinement: screenshots of two to three rounds; explain persisted history and context truncation.
7. Ethics: bias across developer experience levels, hallucinations, source privacy, over-reliance, uncertainty.
8. Conclusion and future work: limitations and improvements supported by observations.

## Recording plan (15 minutes)
0–2: problem/persona. 2–4: architecture. 4–7: live profile → repository → question → report. 7–9: actual prompts. 9–11: retrieval and model-selected tool trace. 11–13: follow-up and persistence. 13–15: real failures, ethics, future work. Include screen sharing and webcam. Export as TeamName_FinalPresentation.mp4. Avoid exceeding 20 minutes.

## Sources to cite
- https://docs.python.org/3/library/ast.html
- https://www.sbert.net/docs/package_reference/sentence_transformer/model.html
- https://reference.langchain.com/python/integrations/overview
- https://ai.google.dev/gemini-api/docs/pricing
- https://ai.google.dev/gemini-api/docs/rate-limits
