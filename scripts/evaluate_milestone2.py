"""Reproducible development benchmark. Uses local embeddings, never an LLM API.

Run from the repository root: .venv/bin/python scripts/evaluate_milestone2.py
Baseline source is read from the committed milestone-one checkpoint, not uploaded code.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import types
import numpy as np

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from dotenv import load_dotenv
load_dotenv(ROOT/'.env')
from backend.app import analysis, retrieval, storage

BASELINE='31a60c1'
ANALYSIS_CASES=[
 {'name':'cross module alias','files':{'lib.py':'def run(): pass','app.py':'def main():\n from lib import run as execute\n execute()'},'expected':[['app.py::main','lib.py::run']]},
 {'name':'nested assignments are local','files':{'lib.py':'def run(): pass','app.py':'from lib import run\ndef main():\n def inner():\n  run=3\n run()'},'expected':[['app.py::main','lib.py::run']]},
 {'name':'source layout','files':{'src/pkg/lib.py':'def run(): pass','src/pkg/app.py':'import pkg.lib\ndef main(): pkg.lib.run()'},'expected':[['src/pkg/app.py::main','src/pkg/lib.py::run']]},
 {'name':'reassigned instance receiver','files':{'a.py':'class A:\n def run(self): pass\n def main(self):\n  self=object()\n  self.run()'},'expected':[]},
 {'name':'comprehension binding','files':{'a.py':'def run(): pass\ndef main(values):\n [run() for run in values]\n run()'},'expected':[['a.py::main','a.py::run']]},
 {'name':'exception binding','files':{'a.py':'def run(): pass\ndef main():\n try: pass\n except Exception as run: run()'},'expected':[]},
 {'name':'duplicate definitions','files':{'a.py':'def run(): pass\ndef run(): return 1\ndef main(): run()'},'expected':[]},
 {'name':'relative import','files':{'pkg/a.py':'from .b import run\ndef main(): run()','pkg/b.py':'def run(): pass'},'expected':[['pkg/a.py::main','pkg/b.py::run']]},
 {'name':'cycle','files':{'a.py':'def a(): b()\ndef b(): a()'},'expected':[['a.py::a','a.py::b'],['a.py::b','a.py::a']]},
 {'name':'dynamic instance','files':{'a.py':'class A:\n def run(self): pass\ndef main(obj): obj.run()'},'expected':[]},
]


def legacy_module(filename,name):
    module=types.ModuleType(name)
    module.__package__='backend.app'
    source=subprocess.check_output(['git','show',f'{BASELINE}:backend/app/{filename}'],cwd=ROOT,text=True)
    exec(compile(source,f'{BASELINE}/{filename}','exec'),module.__dict__)
    return module


def analysis_metrics(analyzer):
    tp=fp=fn=0;results=[]
    for case in ANALYSIS_CASES:
        expected={tuple(edge) for edge in case['expected']}
        result=analyzer(case['files'])
        predicted={(e['source'],e['target']) for e in result['edges']}
        a,b,c=len(predicted&expected),len(predicted-expected),len(expected-predicted)
        tp+=a;fp+=b;fn+=c
        results.append({'case':case['name'],'correct':predicted==expected,'false_positive':sorted(predicted-expected),'missed':sorted(expected-predicted)})
    return {'true_positive':tp,'false_positive':fp,'false_negative':fn,'precision':round(tp/max(1,tp+fp),4),'recall':round(tp/max(1,tp+fn),4),'cases':results}


def retrieval_corpus():
    targets=[('auth.py','verify_jwt_token','Decode a signed JSON web token and extract its subject and authorization scopes.','return {"user_id": token, "scopes": []}', 'Where is signed token verification implemented?'),
             ('auth.py','authenticate_user','Authenticate a user from verified token claims and reject missing identifiers.','return {"id": token}', 'Where does the service authenticate a user from claims?'),
             ('billing.py','calculate_total','Compute invoice subtotal from item prices and quantities before checkout.','return sum(price * quantity for price, quantity in items)', 'Which function calculates the invoice amount from line items?'),
             ('billing.py','apply_discount','Apply a promotional discount fraction to the purchase subtotal.','return subtotal * (1 - discount)', 'Where is the promotional reduction applied to a subtotal?'),
             ('notifications.py','send_receipt','Send a purchase confirmation receipt to the customer email address.','return email_client.send(address, receipt)', 'Which function emails the purchase receipt to a customer?'),
             ('health.py','health_check','Report whether the application is alive and responsive to a health probe.','return {"status": "ok"}', 'Where is application liveness reported?')]
    files={};questions=[];counter=0
    for path,name,doc,body,natural in targets:
        parts=[]
        for i in range(4):
            counter+=1
            parts.append(f'def normalize_metric_{counter}(values):\n    """Normalize monitoring counters for a telemetry dashboard."""\n    total = sum(values)\n    count = len(values)\n    average = total / max(1, count)\n    rounded = round(average, 2)\n    result = {{"average": rounded, "count": count}}\n    return result\n\n')
        args='items' if name=='calculate_total' else 'subtotal, discount' if name=='apply_discount' else 'address, receipt, email_client' if name=='send_receipt' else '' if name=='health_check' else 'token'
        parts.append(f'def {name}({args}):\n    """{doc}"""\n    {body}\n\n')
        files[path]=files.get(path,'')+''.join(parts)
        questions.extend([{'query':f'Explain {name} and show its definition.','file':path,'symbol':name,'kind':'identifier'},
                          {'query':natural,'file':path,'symbol':name,'kind':'semantic'}])
    project=analysis.analyze(files)
    for question in questions:
        symbol=next(s for s in project['symbols'] if s['file']==question['file'] and s['name']==question['symbol'])
        question['definition_line']=symbol['line']
    return project,questions


def retrieval_metrics(pieces,embeddings,questions,model,hybrid):
    results=[]
    for question in questions:
        query=question['query'];vector=model.encode([query],normalize_embeddings=True)[0]
        similarities=embeddings@vector
        if hybrid: ranked=retrieval.rank_chunks(pieces,similarities,query,min(10,len(pieces)))
        else: ranked=[pieces[int(i)] for i in np.argsort(similarities)[::-1][:10]]
        relevant=lambda c: c['file']==question['file'] and c['line']<=question['definition_line']<=c['end_line']
        first=next((i+1 for i,c in enumerate(ranked) if relevant(c)),None)
        results.append({**question,'rank_at_10':first,'hit_at_1':first==1,'hit_at_3':first is not None and first<=3})
    n=len(results)
    return {'chunk_count':len(pieces),'hit_at_1':round(sum(r['hit_at_1'] for r in results)/n,4),
            'hit_at_3':round(sum(r['hit_at_3'] for r in results)/n,4),
            'mrr_at_10':round(sum(1/r['rank_at_10'] if r['rank_at_10'] else 0 for r in results)/n,4),'queries':results}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--output',default='docs/verification/milestone-2/benchmark.json');args=parser.parse_args()
    started=time.perf_counter();old=legacy_module('analysis.py','baseline_analysis');old_rag=legacy_module('retrieval.py','baseline_retrieval')
    model=retrieval.encoder();project,questions=retrieval_corpus()
    before=old_rag.chunks(project);after=retrieval.fit_chunks(retrieval.chunks(project),model)
    old_vectors=model.encode([f"{c['file']}\n{c['source']}" for c in before],normalize_embeddings=True,batch_size=64)
    new_vectors=model.encode([retrieval.embedding_text(c) for c in after],normalize_embeddings=True,batch_size=64)
    report={'baseline_commit':BASELINE,'dataset':'Synthetic development cases, not a held-out public benchmark; definition-line retrieval labels are manually specified.',
            'embedding_model':os.getenv('EMBEDDING_MODEL','sentence-transformers/all-MiniLM-L6-v2'),
            'analysis_before':analysis_metrics(old.analyze),'analysis_after':analysis_metrics(analysis.analyze),
            'retrieval_before':retrieval_metrics(before,old_vectors,questions,model,False),
            'retrieval_after':retrieval_metrics(after,new_vectors,questions,model,True),
            'elapsed_seconds':round(time.perf_counter()-started,2),'source_files':project['files']}
    out=ROOT/args.output;out.parent.mkdir(parents=True,exist_ok=True);out.write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps({key:{k:v for k,v in report[key].items() if k not in ('queries','cases')} for key in ('analysis_before','analysis_after','retrieval_before','retrieval_after')},indent=2),flush=True)

if __name__=='__main__': main()
