import json
import numpy as np
import pytest
from langchain_core.messages import AIMessage, ToolMessage
from backend.app import retrieval, storage, assistant
from backend.app.analysis import analyze


def test_function_chunks_do_not_mix_adjacent_functions_and_keep_locations():
    p=analyze({'app.py':'import os\n\ndef alpha():\n return 1\n\ndef beta():\n return 2\n'})
    pieces=retrieval.chunks(p)
    assert {c['symbol'] for c in pieces if c['symbol']}=={'alpha','beta'}
    for piece in pieces:
        expected='\n'.join(p['files'][piece['file']].splitlines()[piece['line']-1:piece['end_line']])
        assert piece['source']==expected
        if piece['symbol']=='alpha': assert 'def beta' not in piece['source']


def test_long_functions_have_bounded_overlapping_chunks():
    p=analyze({'long.py':'def calculate_total():\n'+''.join(f'    item_{i} = {i}\n' for i in range(150))})
    pieces=retrieval.chunks(p)
    assert len(pieces)>3
    assert all(len(c['source'])<=retrieval.MAX_CHARS and c['end_line']-c['line']<retrieval.MAX_LINES for c in pieces)
    assert all(c['symbol']=='calculate_total' for c in pieces)
    assert pieces[1]['line']<=pieces[0]['end_line']


def test_single_long_lines_are_split_with_column_references():
    source='x="'+'a'*2000+'"'
    pieces=retrieval.chunks(analyze({'generated.py':source}))
    assert ''.join(c['source'] for c in pieces)==source
    assert [c['column'] for c in pieces]==[0,900,1800]
    assert all(c['line']==c['end_line']==1 for c in pieces)


def test_actual_token_budget_is_respected_without_losing_source():
    class Tokenizer:
        def encode(self,text,add_special_tokens): return list(range(len(text)+2))
    class Model:
        tokenizer=Tokenizer();max_seq_length=90
    piece={'file':'a.py','line':1,'end_line':3,'source':'name = "'+('x'*120)+'"\nreturn name','symbol':'f','header':'def f():'}
    parts=retrieval.fit_chunks([piece],Model())
    assert len(parts)>1
    assert ''.join(p['source'] for p in parts)==piece['source']
    assert all(len(Model.tokenizer.encode(retrieval.embedding_text(p),True))<=90 for p in parts)
    assert parts[-1]['end_line']==2


def test_exact_identifier_breaks_semantic_ties_and_score_stays_cosine():
    pieces=[{'file':'a.py','line':1,'end_line':1,'source':'def render(): pass','symbol':'render','header':''},
            {'file':'b.py','line':1,'end_line':1,'source':'def calculate_total(): pass','symbol':'calculate_total','header':''}]
    result=retrieval.rank_chunks(pieces,np.array([.7,.7]),'What calls calculate_total?',1)
    assert result[0]['symbol']=='calculate_total'
    assert result[0]['score']==.7 and result[0]['retrieval_score']>.7


def test_index_is_invalidated_by_source_model_and_chunk_version(tmp_path,monkeypatch):
    monkeypatch.setattr(storage,'DB',tmp_path/'index.db')
    class Encoder:
        builds=0
        def encode(self,texts,normalize_embeddings,**kwargs):
            if 'batch_size' in kwargs: self.builds+=1
            return np.array([[1.,0.] for _ in texts])
    encoder=Encoder();monkeypatch.setattr(retrieval,'encoder',lambda:encoder)
    p=analyze({'a.py':'def run(): return 1'})
    retrieval.retrieve('p',p,'run')
    with monkeypatch.context() as warm:
        def unexpected(*args):
            pytest.fail('Warm retrieval must not hash source or read a persisted index.')
        warm.setattr(storage, 'get', unexpected)
        warm.setattr(retrieval, 'source_fingerprint', unexpected)
        retrieval.retrieve('p',p,'run')
    assert encoder.builds==1
    p=analyze({'a.py':'def run(): return 2'})
    retrieval.retrieve('p',p,'run');assert encoder.builds==2
    monkeypatch.setenv('EMBEDDING_MODEL','different-model')
    retrieval.retrieve('p',p,'run');assert encoder.builds==3
    index=storage.get('index','p');index['version']=0;storage.save('index','p',index)
    retrieval.clear_project_index('p')
    retrieval.retrieve('p',p,'run');assert encoder.builds==4
    index=storage.get('index','p')
    assert 'vectors_b64' in index and 'vectors' not in index


def test_empty_source_has_actionable_error_and_zero_k_needs_no_encoder(monkeypatch):
    monkeypatch.setattr(storage,'get',lambda *args:None)
    class Model: pass
    monkeypatch.setattr(retrieval,'encoder',lambda:Model())
    p=analyze({'empty.py':''})
    assert retrieval.retrieve('p',p,'anything',k=0)==[]
    with pytest.raises(ValueError,match='nonempty'): retrieval.retrieve('p',p,'anything')


def test_large_component_tool_result_is_valid_json_with_explicit_truncation(monkeypatch):
    monkeypatch.setenv('GOOGLE_API_KEY','explicit-test-key')
    monkeypatch.setattr(assistant,'retrieve',lambda *args:[])
    p=analyze({'a.py':'def target():\n'+''.join(' x=1\n' for _ in range(800))+''.join(f'\ndef caller_{i}(): target()\n' for i in range(90))})
    class Model:
        calls=0
        def __init__(self,**kwargs): pass
        def bind_tools(self,tools): return self
        def invoke(self,messages):
            self.calls+=1
            if self.calls==1: return AIMessage(content='',tool_calls=[{'name':'inspect_component','args':{'component_id':'a.py::target'},'id':'one','type':'tool_call'}])
            payload=json.loads(next(m.content for m in messages if isinstance(m,ToolMessage)))
            assert payload['affected_total']==90 and len(payload['affected'])==80
            assert payload['component']['source_truncated'] is True
            assert len(payload['component']['source'])==3000
            assert payload['truncated'] is True
            return AIMessage(content='90 confirmed callers; the tool displayed the first 80.')
    monkeypatch.setattr(assistant,'ChatGoogleGenerativeAI',Model)
    result=assistant.run('p',p,{},'Inspect target','a.py::target',[])
    assert len(result['tools'])==1
