import json
import os
from pathlib import Path
from langchain_core.messages import SystemMessage, HumanMessage, AIMessage, ToolMessage
from langchain_core.tools import tool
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
    return {'request': item['request'], 'selected_component': item.get('selected'),
            'selection_recorded': 'selected' in item, 'profile': original_profile}

def run(project_id, project, profile, request, selected, history):
    if not os.getenv('GOOGLE_API_KEY'):
        raise ValueError('Set GOOGLE_API_KEY in the local .env file to enable Gemini reports.')
    previous_component = history[-1].get('selected') if history else None
    retrieval_query = request + ' ' + (selected or '')
    if history:
        retrieval_query += '\nPrevious request context: ' + history[-1]['request'][:500] + ' ' + (previous_component or '')
    evidence = retrieve(project_id, project, retrieval_query)
    @tool
    def inspect_component(component_id: str) -> str:
        """Get source, confirmed callers, downstream impact and unresolved calls for a component ID."""
        result = impact(project, component_id)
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
                             'retrieved_context': evidence, 'analysis_limits': project['limitations'],
                             'languages': project.get('languages') or {'Python': len(project['files'])},
                             'static_analysis_scope': 'Python files only. Files in other languages are searchable text with no extracted callers, imports or impact.'})
    messages.append(HumanMessage(content=user_prompt))
    model = ChatGoogleGenerativeAI(model=os.getenv('GEMINI_MODEL','gemini-3.5-flash-lite'),
                                   max_tokens=2500, timeout=60, max_retries=1)
    bound = model.bind_tools(tools)
    lookup = {t.name:t for t in tools}
    trace = []
    for round_number in range(4):
        response = (bound if round_number < 3 else model).invoke(messages)
        messages.append(response)
        if not response.tool_calls:
            content = response.content
            answer = content if isinstance(content,str) else '\n'.join(p.get('text','') for p in content if isinstance(p,dict))
            if not answer.strip(): raise ValueError('Gemini returned an empty report. Please retry.')
            return {'answer': answer, 'evidence': evidence, 'tools': trace, 'system_prompt': system, 'user_prompt': user_prompt,
                    'model': os.getenv('GEMINI_MODEL','gemini-3.5-flash-lite')}
        if len(response.tool_calls) > 8: raise ValueError('Model exceeded the tool-call budget. Narrow the question.')
        for call in response.tool_calls:
            try:
                result = lookup[call['name']].invoke(call['args'])
            except Exception as exc:
                result = json.dumps({'error': str(exc)[:300]})
            trace.append({'name':call['name'],'arguments':call['args'],'result':result})
            messages.append(ToolMessage(content=result,tool_call_id=call['id']))
    raise ValueError('Analysis reached its step limit. Ask a narrower question.')
