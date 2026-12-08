const OFFLINE = 'Can’t reach the CodeAtlas API on localhost:8000. Start it with “uvicorn backend.app.main:app --port 8000”, then reload.';

export const REQUEST_HEADER = 'X-CodeAtlas-Request';

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  // The backend rejects state-changing requests without this header, which other websites cannot send.
  const headers = new Headers(options?.headers);
  headers.set(REQUEST_HEADER, '1');
  try { response = await fetch('/api' + path, {...options, headers}); } catch { throw new Error(OFFLINE); }
  let value: {detail?: unknown} | undefined;
  try { value = await response.json(); } catch {
    throw new Error(response.ok ? 'The API sent a response CodeAtlas couldn’t read. Retry, and check the backend log if it repeats.'
      : response.status >= 500 && response.status !== 502 ? OFFLINE : `The API returned ${response.status}. Check the backend log.`);
  }
  if (!response.ok) throw new Error(typeof value?.detail === 'string' ? value.detail : 'The request was rejected. Check the input and retry.');
  return value as T;
}

export const jsonBody = (value: unknown) => ({headers: {'Content-Type': 'application/json'}, body: JSON.stringify(value)});
