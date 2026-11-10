import {describe, it} from 'node:test';
import {strict as assert} from 'node:assert';
import {requestAnalysis} from './conversation';
import type {api} from './api';
import type {SavedTurn} from './conversation';

const question = {request: 'Which tests should I update?', selected: 'auth.py::login', session_id: 'existing'};
const turn: SavedTurn = {session_id: 'existing', request: question.request, selected: question.selected,
  answer: 'Inspect test_auth.py:4.', evidence: [], tools: [], system_prompt: 'profile', user_prompt: 'request', model: 'test-double'};

describe('report submission', () => {
  it('preserves a saved report when refreshing the conversation list fails', async () => {
    const calls: string[] = [];
    const transport: typeof api = async <T>(path: string, options?: RequestInit): Promise<T> => {
      calls.push(path);
      if (options?.method === 'POST') {
        assert.deepEqual(JSON.parse(String(options.body)), question);
        return turn as T;
      }
      throw new Error('Temporary list failure');
    };
    const result = await requestAnalysis('project', question, transport);
    assert.equal(result.turn, turn);
    assert.equal(result.turn.session_id, 'existing');
    assert.equal(result.historyRefreshFailed, true);
    assert.equal(result.sessions, null);
    assert.deepEqual(calls, ['/projects/project/ask', '/projects/project/sessions']);
  });
  it('keeps submission errors actionable without fetching history or retrying the model', async () => {
    let calls = 0;
    const transport: typeof api = async () => {calls++; throw new Error('Quota exhausted');};
    await assert.rejects(requestAnalysis('project', question, transport), /Quota exhausted/);
    assert.equal(calls, 1);
  });
  it('returns fresh history after a successful report and list refresh', async () => {
    const sessions = [{id: 'existing', turns: [turn]}];
    const transport: typeof api = async <T>(_path: string, options?: RequestInit): Promise<T> =>
      (options?.method === 'POST' ? turn : sessions) as T;
    const result = await requestAnalysis('project', question, transport);
    assert.equal(result.turn, turn);
    assert.deepEqual(result.sessions, sessions);
    assert.equal(result.historyRefreshFailed, false);
  });
});
