import {api, jsonBody} from './api';
import type {Session, Turn} from './types';

export type AnalysisRequest = {request: string; selected: string | null; viewing?: string | null; session_id: string | null};
export type SavedTurn = Turn & {session_id: string};

// Saving a report and refreshing the navigation list have different failure semantics.
// Once /ask succeeds, a failed list refresh must never invite resubmitting that turn.
export async function requestAnalysis(projectId: string, question: AnalysisRequest, transport: typeof api = api) {
  const path = '/projects/' + encodeURIComponent(projectId);
  const turn = await transport<SavedTurn>(path + '/ask', {method: 'POST', ...jsonBody(question)});
  try {
    const sessions = await transport<Session[]>(path + '/sessions');
    return {turn, sessions, historyRefreshFailed: false};
  } catch {
    return {turn, sessions: null, historyRefreshFailed: true};
  }
}
