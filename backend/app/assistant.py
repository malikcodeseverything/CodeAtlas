import re
import difflib
import json
import os
from pathlib import Path
from langchain_core.messages import SystemMessage, HumanMessage, AIMessage, ToolMessage
from langchain_core.tools import tool
from langchain_core.exceptions import ModelAPIError, ModelRateLimitError, ModelTimeoutError, ModelNotFoundError
from langchain_google_genai import ChatGoogleGenerativeAI
from .analysis import impact
from .retrieval import retrieve
from .archive import language_of

ROOT = Path(__file__).resolve().parents[2]


def historical_request(item):
    """Replay recorded scope/preferences without inventing metadata for old turns."""
    try:
        original = json.loads(item.get('user_prompt', ''))
    except (TypeError, ValueError):
        original = {}
    original_profile = original.get('profile') if isinstance(original, dict) else None
    return {'request': item['request'], 'selected_component': item.get('selected'), 'map_view': item.get('viewing'),
            'selection_recorded': 'selected' in item, 'profile': original_profile}

TOOL_ROUNDS = 6
# Errors where a different model can still answer: overload, quota, timeouts, or a model this key cannot use.
SWITCHABLE = (ModelAPIError, ModelRateLimitError, ModelTimeoutError, ModelNotFoundError)

def model_chain():
    """The configured model, then the optional fallback model on the same API key."""
    primary = os.getenv('GEMINI_MODEL', 'gemini-3.5-flash-lite').strip()
    fallback = (os.getenv('GEMINI_FALLBACK_MODEL') or '').strip()
    return [primary] + ([fallback] if fallback and fallback != primary else [])
NARROWING = re.compile(r"\b(only|shorter|brief|briefly|summari[sz]e|tl;?dr)\b", re.I)

def resolve_component(project, raw):
    """Map a model-written component ID to a real one. Returns (id, None) or (None, error dict with close matches)."""
    ids = {s['id'] for s in project['symbols']}
    text = (raw or '').strip().strip('`').strip()
    if text in ids: return text, None
    candidates = []
    if '::' not in text:
        if re.search(r'\.py:[^:]', text):
            candidates.append(re.sub(r'\.py:(?=[^:])', '.py::', text, count=1))
        match = re.match(r'(.+?\.py)\.(.+)', text)
        if match: candidates.append(match.group(1) + '::' + match.group(2))
    for candidate in candidates:
        if candidate in ids: return candidate, None
    name = text.split('::')[-1].split(':')[-1]
    by_name = [s['id'] for s in project['symbols'] if s.get('qualified_name') == name or s['name'] == name]
    if len(by_name) == 1: return by_name[0], None
    close = by_name[:8] or difflib.get_close_matches(text, sorted(ids), n=5, cutoff=0.5)
    return None, {'error': 'Unknown component. IDs look like path/to/file.py::function_name.', 'did_you_mean': close}

def omitted_dependents(answer, request, trace):
    """Dependents that inspect_component returned this turn but the answer never names."""
    if NARROWING.search(request or ''): return []
    seen, missing = set(), []
    for call in trace:
        if call['name'] != 'inspect_component': continue
        try: result = json.loads(call['result'])
        except (TypeError, ValueError): continue
        for item in result.get('affected', []):
            name = item.get('name') or item['id'].split('::')[-1]
            if item['id'] in seen: continue
            seen.add(item['id'])
            if not re.search(r'(?<![A-Za-z0-9_])' + re.escape(name) + r'(?![A-Za-z0-9_])', answer):
                missing.append(item)
    return missing

def with_dependents(answer, missing):
    if not missing: return answer
    shown = ', '.join(f"`{m['id']}` ({'direct caller' if m.get('distance') == 1 else str(m.get('distance')) + ' steps away'})" for m in missing[:12])
    more = f', and {len(missing) - 12} more' if len(missing) > 12 else ''
    return (answer.rstrip() + '\n\n---\n**Also affected, from static analysis:** the report above does not mention '
            + shown + more + '. These are confirmed call paths; review them before changing the component.')
CALLS_PER_ROUND = 8

def view_context(project, viewing):
    """Add the functions and classes inside the open folder or file, so a question about it needs fewer tool steps."""
    if not viewing: return None
    path = viewing['path']
    inside = (lambda f: f == path) if viewing['kind'] == 'file' else (lambda f: f.startswith(path + '/'))
    by_file = {}
    for symbol in project['symbols']:
        if inside(symbol['file']):
            by_file.setdefault(symbol['file'], []).append(f"{symbol.get('qualified_name') or symbol['name']} ({symbol.get('kind','function')}, line {symbol['line']}, id {symbol['id']})")
    files = [{'file': f, 'components': names[:25], 'more': max(0, len(names) - 25)} for f, names in sorted(by_file.items())[:30]]
    return {**viewing, 'components_by_file': files}

def run(project_id, project, profile, request, selected, history, viewing=None):
    if not os.getenv('GOOGLE_API_KEY'):
        raise ValueError('Set GOOGLE_API_KEY in the local .env file to enable Gemini reports.')
    previous_component = history[-1].get('selected') if history else None
    retrieval_query = request + ' ' + (selected or '') + ' ' + ((viewing or {}).get('path') or '')
    if history:
        retrieval_query += '\nPrevious request context: ' + history[-1]['request'][:500] + ' ' + (previous_component or '')
    evidence = retrieve(project_id, project, retrieval_query)
    @tool
    def inspect_component(component_id: str) -> str:
        """Get source, confirmed callers, downstream impact and unresolved calls for a component ID."""
        resolved, problem = resolve_component(project, component_id)
        if problem: return json.dumps(problem)
        result = impact(project, resolved)
        fields = ('id', 'name', 'file', 'line', 'end_line', 'kind', 'distance')
        def brief(symbol): return {key: symbol[key] for key in fields if key in symbol}
        component = {**brief(result['component']), 'source': result['component']['source'][:3000],
                     'source_truncated': len(result['component']['source']) > 3000}
        return json.dumps({'component': component,
                           'affected': [brief(s) for s in result['affected'][:80]],
                           'affected_total': len(result['affected']),
                           'calls': [brief(s) for s in result['calls'][:40]], 'calls_total': len(result['calls']),
                           'unresolved': result['unresolved'][:80], 'unresolved_total': len(result['unresolved']),
                           'limitations': result['limitations'],
                           'truncated': len(result['affected']) > 80 or len(result['calls']) > 40 or len(result['unresolved']) > 80})
    @tool
    def search_code(query: str) -> str:
        """Retrieve semantically relevant source chunks for a natural-language code question."""
        return json.dumps(retrieve(project_id, project, query))
    @tool
    def list_components(name: str) -> str:
        """Find component IDs by a case-insensitive name or file substring. Empty name lists the first 60."""
        return json.dumps([{k:s[k] for k in ('id','file','line','kind')} for s in project['symbols']
                           if name.lower() in s['id'].lower()][:60])
    sources = {**project.get('other_files', {}), **project['files']}
    @tool
    def list_files(name: str) -> str:
        """List source file paths containing a case-insensitive substring, in any language. Empty name lists the first 80."""
        matches = [p for p in sorted(sources) if name.lower() in p.lower()]
        return json.dumps({'files': [{'path': p, 'language': language_of(p), 'static_analysis': p in project['files']} for p in matches[:80]],
                           'total': len(matches)})
    @tool
    def read_file(path: str, start_line: int = 1, end_line: int = 120) -> str:
        """Read up to 150 numbered lines of any source file. Use it for files in languages without static analysis."""
        if path not in sources:
            return json.dumps({'error': f'No source file named {path}. Use list_files to find the exact path.'})
        lines = sources[path].splitlines()
        start = max(1, start_line)
        end = min(len(lines), end_line, start + 149)
        return json.dumps({'path': path, 'language': language_of(path), 'start_line': start, 'end_line': end, 'total_lines': len(lines),
                           'source': '\n'.join(f'{n}: {lines[n - 1]}' for n in range(start, end + 1))})
    tools = [inspect_component, search_code, list_components, list_files, read_file]
    system = (ROOT/'prompts/system.txt').read_text().replace('{profile}', json.dumps(profile))
    messages = [SystemMessage(content=system)]
    for item in history[-12:]:
        messages.append(HumanMessage(content=json.dumps(historical_request(item))))
        messages.append(AIMessage(content=item['answer']))
    user_prompt = json.dumps({'request': request, 'profile': profile, 'selected_component': selected, 'previous_component': previous_component,
                             'map_view': view_context(project, viewing),
                             'retrieved_context': evidence, 'analysis_limits': project['limitations'],
                             'languages': project.get('languages') or {'Python': len(project['files'])},
                             'static_analysis_scope': 'Python files only. Files in other languages are searchable text with no extracted callers, imports or impact.'})
    messages.append(HumanMessage(content=user_prompt))
    lookup = {t.name:t for t in tools}
    trace = []
    def text_of(response):
        content = response.content
        return content if isinstance(content,str) else '\n'.join(p.get('text','') for p in content if isinstance(p,dict))
    def attempt(model_name):
        trace.clear()
        conversation = list(messages)
        model = ChatGoogleGenerativeAI(model=model_name, max_tokens=2500, timeout=60, max_retries=1)
        bound = model.bind_tools(tools)
        def finish(answer):
            answer = with_dependents(answer, omitted_dependents(answer, request, trace))
            return {'answer': answer, 'evidence': evidence, 'tools': list(trace), 'system_prompt': system,
                    'user_prompt': user_prompt, 'model': model_name}
        for round_number in range(TOOL_ROUNDS):
            response = bound.invoke(conversation)
            conversation.append(response)
            if not response.tool_calls:
                answer = text_of(response)
                if not answer.strip(): raise ValueError('Gemini returned an empty report. Please retry.')
                return finish(answer)
            for index, call in enumerate(response.tool_calls):
                if index >= CALLS_PER_ROUND:
                    result = json.dumps({'error': 'Skipped: too many tool calls in one step. Use the evidence you already have.'})
                else:
                    try:
                        result = lookup[call['name']].invoke(call['args'])
                    except Exception as exc:
                        result = json.dumps({'error': str(exc)[:300]})
                    trace.append({'name':call['name'],'arguments':call['args'],'result':result})
                conversation.append(ToolMessage(content=result,tool_call_id=call['id']))
        # Out of tool steps: answer from what was gathered instead of failing the whole request.
        conversation.append(HumanMessage(content='You have used all of your tool steps. Write the answer now from the evidence above. '
                                                 'Do not call any tools. Say briefly which parts you could not check.'))
        answer = text_of(model.invoke(conversation))
        if not answer.strip(): raise ValueError('Gemini could not finish this report. Try asking about one file or function.')
        return finish(answer)
    names = model_chain()
    for index, name in enumerate(names):
        try:
            return attempt(name)
        except SWITCHABLE:
            if index == len(names) - 1: raise
