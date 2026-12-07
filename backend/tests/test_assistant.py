import json
import numpy as np
import pytest
from langchain_core.messages import AIMessage, ToolMessage
from backend.app import assistant, retrieval, storage
from backend.app.analysis import analyze

@pytest.fixture
def project():
    return analyze({'pricing.py':'def total(): return 1','checkout.py':'from pricing import total\ndef checkout(): return total()'})

def test_rag_persists_vectors_and_ranks_chunks(tmp_path,monkeypatch,project):
    monkeypatch.setattr(storage,'DB',tmp_path/'rag.db')
    class Encoder:
        calls=[]
        def encode(self,texts,normalize_embeddings,**kwargs):
            self.calls.append(texts)
            return np.array([[1.,0.] if t == 'pricing' or t.startswith('pricing.py') else [0.,1.] for t in texts])
    encoder=Encoder()
    monkeypatch.setattr(retrieval,'encoder',lambda:encoder)
    first=retrieval.retrieve('p',project,'pricing',k=1)
    second=retrieval.retrieve('p',project,'pricing',k=1)
    assert first[0]['file']=='pricing.py' and second==first
    assert len(encoder.calls)==3 # one document embedding call, two query calls
    assert storage.get('index','p')['model']

def test_model_selected_tool_result_and_history_reach_final_call(monkeypatch,project):
    monkeypatch.setenv('GOOGLE_API_KEY','test-not-a-real-key')
    monkeypatch.setattr(assistant,'retrieve',lambda *args: [{'file':'pricing.py','line':1,'source':'def total(): return 1','score':1.0}])
    class Model:
        calls=[]
        def __init__(self,**kwargs): pass
        def bind_tools(self,tools):
            assert {t.name for t in tools}=={'inspect_component','search_code','list_components','list_files','read_file'}
            return self
        def invoke(self,messages):
            self.calls.append(list(messages))
            if len(self.calls)==1:
                return AIMessage(content='',tool_calls=[{'name':'inspect_component','args':{'component_id':'pricing.py::total'},'id':'call1','type':'tool_call'}])
            assert any(isinstance(m,ToolMessage) and 'checkout' in m.content for m in messages)
            return AIMessage(content='Confirmed caller: checkout.py:2. Runtime effects remain uncertain.')
    monkeypatch.setattr(assistant,'ChatGoogleGenerativeAI',Model)
    result=assistant.run('p',project,{'experience':'Beginner'},'What changes?','pricing.py::total',[{'request':'Earlier request','answer':'Earlier answer'}])
    assert result['tools'][0]['name']=='inspect_component'
    assert 'Beginner' in result['system_prompt']
    assert any(isinstance(m, assistant.HumanMessage) and json.loads(m.content).get('request') == 'Earlier request' for m in Model.calls[0])
    assert 'checkout.py:2' in result['answer']

def test_missing_key_is_actionable(monkeypatch,project):
    monkeypatch.delenv('GOOGLE_API_KEY',raising=False)
    with pytest.raises(ValueError,match='GOOGLE_API_KEY'):
        assistant.run('p',project,{},'help',None,[])


def test_followup_retains_previous_scope_when_graph_selection_changes(monkeypatch,project):
    import json
    from langchain_core.messages import HumanMessage
    monkeypatch.setenv('GOOGLE_API_KEY','explicit-test-key')
    queries=[]
    monkeypatch.setattr(assistant,'retrieve',lambda pid,p,query: queries.append(query) or [])
    history=[{'request':'Explain this function.','selected':'pricing.py::total',
              'answer':'It computes a total.',
              'user_prompt':json.dumps({'profile':{'experience':'Beginner'}})}]
    class Model:
        def __init__(self,**kwargs): pass
        def bind_tools(self,tools): return self
        def invoke(self,messages):
            user_messages=[m for m in messages if isinstance(m,HumanMessage)]
            previous=json.loads(user_messages[0].content)
            assert previous['selected_component']=='pricing.py::total'
            assert previous['profile']=={'experience':'Beginner'}
            current=json.loads(user_messages[-1].content)
            assert current['selected_component']=='checkout.py::checkout'
            assert current['previous_component']=='pricing.py::total'
            return AIMessage(content='Shorter explanation of the previously discussed total function.')
    monkeypatch.setattr(assistant,'ChatGoogleGenerativeAI',Model)
    assistant.run('p',project,{'experience':'Advanced'},'Make it shorter.','checkout.py::checkout',history)
    assert 'pricing.py::total' in queries[0]
    assert 'checkout.py::checkout' in queries[0]


def test_legacy_history_does_not_invent_a_previous_selection(monkeypatch,project):
    import json
    from langchain_core.messages import HumanMessage
    monkeypatch.setenv('GOOGLE_API_KEY','explicit-test-key')
    monkeypatch.setattr(assistant,'retrieve',lambda *args: [])
    class Model:
        def __init__(self,**kwargs): pass
        def bind_tools(self,tools): return self
        def invoke(self,messages):
            previous=json.loads(next(m.content for m in messages if isinstance(m,HumanMessage)))
            assert previous['selection_recorded'] is False
            assert previous['selected_component'] is None
            assert previous['profile'] is None
            return AIMessage(content='Please clarify which component you mean.')
    monkeypatch.setattr(assistant,'ChatGoogleGenerativeAI',Model)
    assistant.run('p',project,{},'What about it?',None,[{'request':'Earlier','answer':'Earlier answer','user_prompt':'legacy plain text'}])


def test_tool_hungry_model_still_answers_from_gathered_evidence(monkeypatch,project):
    monkeypatch.setenv('GOOGLE_API_KEY','test-not-a-real-key')
    monkeypatch.setattr(assistant,'retrieve',lambda *args: [])
    class Model:
        calls=[]
        def __init__(self,**kwargs): pass
        def bind_tools(self,tools): return Bound()
        def invoke(self,messages):
            assert 'Do not call any tools' in messages[-1].content
            return AIMessage(content='checkout.py:2 calls total. Could not check runtime config.')
    class Bound:
        def invoke(self,messages):
            Model.calls.append(1)
            return AIMessage(content='',tool_calls=[{'name':'list_components','args':{},'id':f'c{len(Model.calls)}-{i}','type':'tool_call'} for i in range(10)])
    monkeypatch.setattr(assistant,'ChatGoogleGenerativeAI',Model)
    result=assistant.run('p',project,{},'What does this part do?',None,[],{'kind':'file','path':'checkout.py'})
    assert len(Model.calls)==assistant.TOOL_ROUNDS
    assert len(result['tools'])==assistant.TOOL_ROUNDS*assistant.CALLS_PER_ROUND
    assert 'checkout.py:2' in result['answer']
    view=json.loads(result['user_prompt'])['map_view']
    assert view['path']=='checkout.py' and 'checkout' in view['components_by_file'][0]['components'][0]


def test_component_ids_written_loosely_still_resolve(project):
    assert assistant.resolve_component(project, 'pricing.py::total') == ('pricing.py::total', None)
    assert assistant.resolve_component(project, 'pricing.py:total')[0] == 'pricing.py::total'
    assert assistant.resolve_component(project, 'pricing.py.total')[0] == 'pricing.py::total'
    assert assistant.resolve_component(project, '`total`')[0] == 'pricing.py::total'
    missing, problem = assistant.resolve_component(project, 'pricing.py::totl')
    assert missing is None and 'pricing.py::total' in problem['did_you_mean']


def test_dependents_the_answer_skipped_are_appended(project):
    result = json.dumps({'affected': [{'id': 'checkout.py::checkout', 'name': 'checkout', 'distance': 1},
                                      {'id': 'web.py::page', 'name': 'page', 'distance': 2}]})
    trace = [{'name': 'inspect_component', 'arguments': {}, 'result': result}]
    missing = assistant.omitted_dependents('Only checkout calls it.', 'What breaks?', trace)
    assert [m['id'] for m in missing] == ['web.py::page']
    answer = assistant.with_dependents('Only checkout calls it.', missing)
    assert '`web.py::page` (2 steps away)' in answer
    assert assistant.omitted_dependents('Short.', 'Make that shorter.', trace) == []
    assert assistant.with_dependents('Complete.', []) == 'Complete.'


def test_overloaded_primary_model_falls_back_to_the_backup_model(monkeypatch,project):
    from langchain_core.exceptions import ModelAPIError
    monkeypatch.setenv('GOOGLE_API_KEY','test-not-a-real-key')
    monkeypatch.setenv('GEMINI_MODEL','primary-model')
    monkeypatch.setenv('GEMINI_FALLBACK_MODEL','backup-model')
    monkeypatch.setattr(assistant,'retrieve',lambda *args: [])
    used=[]
    class Model:
        def __init__(self,**kwargs): self.name=kwargs['model']; used.append(self.name)
        def bind_tools(self,tools): return self
        def invoke(self,messages):
            if self.name=='primary-model': raise ModelAPIError('503 UNAVAILABLE')
            return AIMessage(content='Answer from checkout.py:2.')
    monkeypatch.setattr(assistant,'ChatGoogleGenerativeAI',Model)
    result=assistant.run('p',project,{},'What calls total?',None,[])
    assert used==['primary-model','backup-model'] and result['model']=='backup-model'
    monkeypatch.delenv('GEMINI_FALLBACK_MODEL')
    try:
        assistant.run('p',project,{},'What calls total?',None,[])
        raise AssertionError('expected the provider error without a fallback')
    except ModelAPIError:
        pass
