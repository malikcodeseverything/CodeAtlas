import json
import os
from pathlib import Path
from langchain_core.messages import SystemMessage, HumanMessage, AIMessage, ToolMessage
from langchain_core.tools import tool
from langchain_google_genai import ChatGoogleGenerativeAI
from .analysis import impact
from .retrieval import retrieve

ROOT = Path(__file__).resolve().parents[2]

def run(project_id, project, profile, request, selected, history):
    if not os.getenv('GOOGLE_API_KEY'):
        raise ValueError('Set GOOGLE_API_KEY in the local .env file to enable Gemini reports.')
    evidence = retrieve(project_id, project, request + ' ' + (selected or ''))
    @tool
    def inspect_component(component_id: str) -> str:
        """Get source, confirmed callers, downstream impact and unresolved calls for a component ID."""
        return json.dumps(impact(project, component_id))[:24000]
    @tool
    def search_code(query: str) -> str:
        """Retrieve semantically relevant source chunks for a natural-language code question."""
        return json.dumps(retrieve(project_id, project, query))
    @tool
    def list_components(name: str) -> str:
        """Find component IDs by a case-insensitive name or file substring. Empty name lists the first 60."""
        return json.dumps([{k:s[k] for k in ('id','file','line','kind')} for s in project['symbols']
                           if name.lower() in s['id'].lower()][:60])
    tools = [inspect_component, search_code, list_components]
    system = (ROOT/'prompts/system.txt').read_text().replace('{profile}', json.dumps(profile))
    messages = [SystemMessage(content=system)]
    for item in history[-12:]:
        messages.append(HumanMessage(content=item['request']))
        messages.append(AIMessage(content=item['answer']))
    user_prompt = json.dumps({'request': request, 'profile': profile, 'selected_component': selected,
                             'retrieved_context': evidence, 'analysis_limits': project['limitations']})
    messages.append(HumanMessage(content=user_prompt))
    model = ChatGoogleGenerativeAI(model=os.getenv('GEMINI_MODEL','gemini-2.5-flash'), temperature=0.2,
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
                    'model': os.getenv('GEMINI_MODEL','gemini-2.5-flash')}
        if len(response.tool_calls) > 8: raise ValueError('Model exceeded the tool-call budget. Narrow the question.')
        for call in response.tool_calls:
            try:
                result = lookup[call['name']].invoke(call['args'])
            except Exception as exc:
                result = json.dumps({'error': str(exc)[:300]})
            trace.append({'name':call['name'],'arguments':call['args'],'result':result})
            messages.append(ToolMessage(content=result,tool_call_id=call['id']))
    raise ValueError('Analysis reached its step limit. Ask a narrower question.')
