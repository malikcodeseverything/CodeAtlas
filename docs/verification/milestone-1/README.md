# Milestone 1: context and UI verification

Completed November 10, 2026, against baseline commit `72ad7dc`. No application source changes were needed in this milestone.

## Result

- 34 backend tests passed; 20 frontend tests passed; TypeScript and Vite production build passed.
- Five real Gemini requests succeeded using `gemini-3.5-flash-lite`: one four-turn conversation and an independent one-turn conversation.
- The initial token-verification answer used a real `inspect_component` tool call and retrieved five source passages.
- After changing graph focus from `verify_jwt_token` to `health_check`, a two-sentence refinement preserved the previous token-verification topic. An explicitly named direct-caller follow-up listed only `authenticate_user` at `auth/session.py:5`.
- Narrow-screen completion while Report was hidden showed a notification; reopening Report revealed the new answer. Pressing Home while waiting preserved the reader’s position and offered New response; clicking it revealed the answer.
- Both conversations survived browser reload and a backend restart. History selection restored the correct turn list and saved graph focus. Switching to the health conversation showed only its single answer.
- Beginner/Detailed preferences survived reload. UI evidence export downloaded the actual four-turn JSON. No browser console errors were recorded in the final desktop check.

## Evidence

- `checks.json`: check results and scope limits.
- `exported-conversation.json`: actual browser-downloaded four-turn evidence, including prompts, retrieval and tool output.
- `live-sessions.json`: both actual saved conversations from the isolated verification database.
- `sample-source.json`: synthetic source analyzed during the checks.
- `desktop-history.jpg`, `mobile-history.jpg`, `new-response.jpg`: browser screenshots.

The run used a separate temporary SQLite database. The owner’s normal database, saved profiles and conversations were untouched. API credentials are not included. All model requests used the synthetic authentication example; its tests were not executed.

## Owner verification before committing

1. Start the normal app with `python3 scripts/dev.py` from the repository root.
2. Open the example and start a new conversation about `verify_jwt_token`.
3. Select `health_check`, then ask “Make your previous explanation shorter.” Check that it retains the previous topic.
4. On a narrow screen, submit a follow-up, switch to Map, then return after completion. Check the notification and reveal.
5. Scroll back during a response, then use New response. Reload and switch between saved conversations.

## Remaining scope

These checks validate the recent context and UI behavior; they do not demonstrate universal LLM correctness. The original fixture is incomplete as a runnable service, and library/runtime assumptions still require developer review. Larger uploads, better static-analysis evidence and retrieval quality are milestone 2. The three-profile evaluation is milestone 3. Vite’s bundle-size advisory remains non-blocking.

## Commit

From the repository root:

```sh
git add docs/verification/milestone-1
git diff --cached --stat
git commit -m "Record end-to-end context and UI verification"
```

