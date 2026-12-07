import ast
import io
import zipfile
import pytest
from fastapi.testclient import TestClient
from backend.app import file_graph, storage
from backend.app.analysis import ANALYSIS_VERSION, analyze, read_archive
from backend.app.main import app


def archive(files):
    buffer=io.BytesIO()
    with zipfile.ZipFile(buffer,'w') as z:
        for path,source in files.items(): z.writestr(path,source)
    return buffer.getvalue()


@pytest.fixture
def graph_project():
    return analyze({
        'api/routes.py':'from core.logic import run\ndef endpoint(): return run()',
        'core/logic.py':'from .util import helper, other\ndef run():\n helper()\n return helper()',
        'core/util.py':'import api.routes\ndef helper(): return 1\ndef other(): pass',
        'tools/inspect.py':'import core.util\ndef inspect(): return len([])',
        'isolated.py':'def unrelated(): pass',
    })


def test_imports_and_calls_stay_separate_and_keep_evidence(graph_project):
    links=file_graph.file_dependencies(graph_project,'core/logic.py','outgoing')['edges']['items']
    by_kind={e['kind']:e for e in links}
    assert set(by_kind)=={'import','call'}
    assert by_kind['import']['target']=='core/util.py'
    assert by_kind['import']['count']==1  # two names in one statement are one file link occurrence
    assert by_kind['import']['evidence'][0]['line']==1
    assert by_kind['call']['count']==2
    assert [e['line'] for e in by_kind['call']['evidence']]==[3,4]
    assert by_kind['call']['evidence'][0]['target_symbol']=='core/util.py::helper'


def test_local_conditional_submodule_imports_preserve_scope_and_do_not_invent_external_edges():
    p=analyze({'pkg/__init__.py':'','pkg/sub.py':'def run(): pass',
               'pkg/main.py':'import external_library\ndef main(flag):\n if flag:\n  from . import sub\n  sub.run()'})
    imports=p['file_imports']
    assert [(i['source_file'],i['target_file'],i['line']) for i in imports]==[('pkg/main.py','pkg/sub.py',4)]
    assert imports[0]['scope']=='function' and imports[0]['conditional'] is True
    assert p['unresolved_imports'][0]['module']=='external_library'
    view=file_graph.file_details(p,'pkg/main.py')
    assert view['file']['unresolved_import_count']==1
    assert view['unresolved_imports']['items'][0]['reason']=='external_or_unresolved_module'


def test_ambiguous_modules_and_out_of_package_relative_imports_remain_unresolved():
    p=analyze({'src/duplicate.py':'def run(): pass','duplicate.py':'def run(): pass',
               'main.py':'import duplicate\nfrom .. import missing'})
    assert p['file_imports']==[]
    assert {i['reason'] for i in p['unresolved_imports']}=={'ambiguous_module','invalid_relative_import'}


def test_namespace_package_without_concrete_file_does_not_fan_out_import_edges():
    p=analyze({'pkg/a.py':'pass','pkg/b.py':'pass','main.py':'import pkg'})
    assert p['file_imports']==[]
    assert p['unresolved_imports'][0]['module']=='pkg'


def test_directory_overview_collapses_groups_and_expands_without_losing_paths(graph_project):
    view=file_graph.project_map(graph_project)
    nodes={n['id']:n for n in view['nodes']['items']}
    assert set(nodes)=={'dir:api','dir:core','dir:tools','file:isolated.py'}
    assert nodes['dir:core']['file_count']==2 and nodes['dir:core']['expandable']
    assert {(e['source'],e['target'],e['kind']) for e in view['edges']['items']} >= {
        ('dir:api','dir:core','import'),('dir:api','dir:core','call')}
    assert view['collapsed_internal_file_links']==2
    expanded=file_graph.project_map(graph_project,'core')
    assert [n['path'] for n in expanded['nodes']['items']]==['core/logic.py','core/util.py']
    assert expanded['file_links_outside_page']>0
    assert all(e['source'].startswith('file:core/') and e['target'].startswith('file:core/') for e in expanded['edges']['items'])


def test_file_impact_direct_transitive_and_kind_filters_terminate_cycles(graph_project):
    direct=file_graph.file_impact(graph_project,'core/util.py',depth='direct')['affected']['items']
    assert [(row['path'],row['distance']) for row in direct]==[('core/logic.py',1),('tools/inspect.py',1)]
    calls=file_graph.file_impact(graph_project,'core/util.py',relation='calls')['affected']['items']
    assert [(row['path'],row['distance'],row['via_file']) for row in calls]==[
        ('core/logic.py',1,'core/util.py'),('api/routes.py',2,'core/logic.py')]
    all_links=file_graph.file_impact(graph_project,'core/util.py')['affected']['items']
    assert {row['path'] for row in all_links}=={'core/logic.py','tools/inspect.py','api/routes.py'}


def test_file_details_show_symbols_and_internal_calls_without_self_edges():
    p=analyze({'app.py':'class Handler:\n def invoke(self): return self.run()\n def run(self): return 1'})
    view=file_graph.file_details(p,'app.py',limit=2)
    assert view['symbols']['total']==3 and view['symbols']['next_offset']==2
    assert [s['qualified_name'] for s in view['symbols']['items']]==['Handler','Handler.invoke']
    assert 'source' not in view['symbols']['items'][0]
    assert view['file']['internal_call_count']==1
    assert file_graph.project_map(p)['edges']['items']==[]


def test_1000_file_project_is_collapsed_and_file_pages_are_bounded():
    p=analyze({f'pkg/module_{i:04}.py':'pass' for i in range(1000)})
    overview=file_graph.project_map(p)
    assert overview['nodes']['total']==1 and overview['nodes']['items'][0]['file_count']==1000
    page=file_graph.project_map(p,'pkg',level='files',limit=150)
    assert page['nodes']['total']==1000 and len(page['nodes']['items'])==150
    next_page=file_graph.project_map(p,'pkg',level='files',limit=150,offset=page['nodes']['next_offset'])
    assert next_page['nodes']['items'][0]['path']=='pkg/module_0150.py'


def test_edges_paginate_independently_and_evidence_samples_are_bounded():
    p=analyze({'app.py':'from lib import run\ndef main():\n'+' run()\n'*20,'lib.py':'def run(): pass'})
    first=file_graph.project_map(p,edge_limit=1)
    assert first['edges']['total']==2 and first['edges']['next_offset']==1
    second=file_graph.project_map(p,edge_limit=1,edge_offset=1)
    assert {first['edges']['items'][0]['kind'],second['edges']['items'][0]['kind']}=={'call','import'}
    call=next(e for e in file_graph.file_dependencies(p,'lib.py')['edges']['items'] if e['kind']=='call')
    assert call['count']==20 and len(call['evidence'])==file_graph.EVIDENCE_LIMIT and call['evidence_truncated']


def test_repository_wrapper_is_removed_once_and_mac_metadata_is_ignored():
    payload=archive({'repo-main/README.md':'# Repo','repo-main/scripts/check_readme.py':'def check(): pass',
                     '__MACOSX/repo-main/scripts/._check_readme.py':b'\xff'})
    assert list(read_archive(payload,archive_name='repo-main.zip'))==['scripts/check_readme.py']
    unwrapped=archive({'scripts/check_readme.py':'def check(): pass'})
    assert list(read_archive(unwrapped,archive_name='different.zip'))==['scripts/check_readme.py']


def test_map_http_contract_and_existing_component_endpoint(tmp_path,monkeypatch):
    monkeypatch.setattr(storage,'DB',tmp_path/'map.db')
    with TestClient(app) as client:
        payload=archive({'repo/README.md':'# Repo','repo/src/pkg/lib.py':'def run(): pass',
                         'repo/src/pkg/app.py':'from .lib import run\ndef main(): run()'})
        response=client.post('/api/projects',files={'file':('repo.zip',payload)})
        assert response.status_code==200
        p=response.json();root=f"/api/projects/{p['id']}"
        assert p['analysis_version']==ANALYSIS_VERSION and p['path_version']==2
        assert client.get(root+'/map').json()['nodes']['items'][0]['path']=='src'
        assert client.get(root+'/map',params={'directory':'src/pkg','level':'files','relation':'imports'}).json()['edges']['total']==1
        path='src/pkg/lib.py'
        assert client.get(root+'/file',params={'path':path}).json()['symbols']['items'][0]['id']==path+'::run'
        assert client.get(root+'/file/dependencies',params={'path':path,'relation':'calls'}).json()['edges']['items'][0]['source']=='src/pkg/app.py'
        assert client.get(root+'/file/impact',params={'path':path,'depth':'direct'}).json()['direct_count']==1
        assert client.get(root+'/impact',params={'component':path+'::run'}).json()['affected'][0]['id']=='src/pkg/app.py::main'
        assert client.get(root+'/map',params={'limit':201}).status_code==422
        assert client.get(root+'/map',params={'directory':'missing'}).status_code==404
        assert client.get(root+'/file',params={'path':'../other.py'}).status_code==404


def test_old_upload_gets_map_without_guessing_missing_directories_or_losing_chats(tmp_path,monkeypatch):
    monkeypatch.setattr(storage,'DB',tmp_path/'old.db')
    p=analyze({'check_readme.py':'def run(): pass'});p['analysis_version']=2;p['name']='Older upload'
    storage.save('project','old',p)
    storage.save('session','chat',{'project_id':'old','turns':[{'request':'Explain run','answer':'Original answer'}]})
    with TestClient(app) as client:
        result=client.get('/api/projects/old/map').json()
        assert result['nodes']['items'][0]['path']=='check_readme.py'
        assert 'Re-upload' in result['path_note']
        assert client.get('/api/projects/old/sessions').json()[0]['turns'][0]['answer']=='Original answer'


def test_packages_inside_a_plain_folder_resolve_by_their_own_name():
    from backend.app.file_graph import source_roots, module_name
    files = {
        'backend/app/__init__.py': '',
        'backend/app/models.py': 'class User: pass\n',
        'backend/app/api/__init__.py': '',
        'backend/app/api/users.py': 'from app.models import User\nfrom app import models\n',
        'backend/tests/test_users.py': 'from app.api.users import User\n',
        'src/pkg/__init__.py': '',
    }
    assert source_roots(files) == ['backend', 'src']
    assert module_name('backend/app/api/users.py', source_roots(files)) == 'app.api.users'
    assert module_name('src/pkg/__init__.py', source_roots(files)) == 'pkg'
    trees = {path: ast.parse(source) for path, source in files.items()}
    resolved, _ = file_graph.resolve_file_imports(files, trees)
    assert {(r['source_file'], r['target_file']) for r in resolved} == {
        ('backend/app/api/users.py', 'backend/app/models.py'),
        ('backend/tests/test_users.py', 'backend/app/api/users.py'),
    }
