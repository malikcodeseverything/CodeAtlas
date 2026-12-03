import io
import stat
import zipfile
from dataclasses import replace
import pytest
from fastapi.testclient import TestClient
from backend.app import storage
from backend.app.main import app
from backend.app.analysis import analyze, impact, read_archive, ANALYSIS_VERSION
from backend.app.config import UploadLimits, IngestionLimitError


def archive(files, compressed=True):
    output=io.BytesIO()
    with zipfile.ZipFile(output,'w',compression=zipfile.ZIP_DEFLATED if compressed else zipfile.ZIP_STORED) as z:
        for name,source in files.items(): z.writestr(name,source)
    return output.getvalue()


def pairs(project): return {(e['source'],e['target']) for e in project['edges']}


def test_local_import_alias_resolves_without_executing_modules():
    p=analyze({'lib.py':'raise RuntimeError("must never execute")\ndef run(): pass',
               'app.py':'def main():\n from lib import run as execute\n execute()'})
    assert pairs(p)=={('app.py::main','lib.py::run')}


def test_nested_assignment_does_not_shadow_outer_import():
    p=analyze({'lib.py':'def run(): pass','app.py':'from lib import run\ndef main():\n def nested():\n  run = 42\n run()'})
    assert pairs(p)=={('app.py::main','lib.py::run')}


def test_rebound_receiver_does_not_create_false_method_edge():
    p=analyze({'a.py':'class A:\n def target(self): pass\n def call(self):\n  self = object()\n  self.target()'})
    assert not p['edges']
    assert any(u['expression']=='self.target' and u['reason']=='ambiguous_binding' for u in p['unresolved'])


def test_src_layout_and_dotted_imports():
    p=analyze({'src/pkg/lib.py':'def run(): pass','src/pkg/app.py':'import pkg.lib\ndef main(): pkg.lib.run()'})
    assert pairs(p)=={('src/pkg/app.py::main','src/pkg/lib.py::run')}


def test_static_method_and_explicit_class_method_calls():
    p=analyze({'a.py':'class A:\n @staticmethod\n def run(): pass\n @classmethod\n def invoke(cls): cls.run()\ndef main(): A.run()'})
    assert pairs(p)=={('a.py::A.invoke','a.py::A.run'),('a.py::main','a.py::A.run')}


def test_shadowing_and_duplicate_definitions_remain_unresolved():
    p=analyze({'a.py':'def run(): pass\ndef run(): return 2\ndef caller(): run()'})
    assert not p['edges'] and len(p['symbols'])==2
    assert p['warnings'] and p['unresolved'][0]['reason']=='ambiguous_target'


def test_comprehension_scope_does_not_create_false_calls_or_hide_outer_calls():
    p=analyze({'a.py':'def run(): pass\ndef main(values):\n [run() for run in values]\n run()'})
    assert [(e['source'],e['target'],e['line']) for e in p['edges']]==[('a.py::main','a.py::run',4)]


def test_exception_and_match_bindings_shadow_global_function():
    p=analyze({'a.py':'def run(): pass\ndef main(value):\n try: pass\n except Exception as run: run()\n match value:\n  case {"x": run}: run()'})
    assert not p['edges']


def test_unresolved_reasons_exclude_builtins_and_retain_external_and_dynamic_calls():
    p=analyze({'a.py':'import external\ndef main(obj):\n len([])\n external.run()\n obj.run()'})
    assert {u['reason'] for u in p['unresolved']}=={'external_or_unresolved_import','dynamic_attribute'}


def test_duplicate_call_sites_do_not_duplicate_callees():
    p=analyze({'a.py':'def run(): pass\ndef main():\n run()\n run()'})
    assert len(p['edges'])==2
    assert len(impact(p,'a.py::main')['calls'])==1


@pytest.mark.parametrize('field,files',[
 ('max_file_bytes',{'a.py':'x=1\n'*10}),
 ('max_source_bytes',{'a.py':'x=1\n'*10,'b.py':'x=1\n'*10}),
 ('max_python_files',{'a.py':'pass','b.py':'pass'}),
 ('max_archive_entries',{'a.py':'pass','b.txt':'not code'}),
])
def test_each_expanded_limit_is_enforced(field,files):
    limits=replace(UploadLimits(),**{field:1 if field.endswith('files') or field.endswith('entries') else 50 if field=='max_source_bytes' else 20})
    with pytest.raises(IngestionLimitError): read_archive(archive(files),limits)


def test_zip_limit_and_environment_are_independent(monkeypatch):
    payload=archive({'a.py':'pass'})
    with pytest.raises(IngestionLimitError): read_archive(payload,replace(UploadLimits(),max_zip_bytes=len(payload)-1))
    monkeypatch.setenv('CODEATLAS_MAX_ZIP_BYTES','100000001')
    assert UploadLimits.from_env().max_zip_bytes==100000001


@pytest.mark.parametrize('value',['0','-1','bad'])
def test_invalid_limit_configuration_fails_clearly(monkeypatch,value):
    monkeypatch.setenv('CODEATLAS_MAX_ZIP_BYTES',value)
    with pytest.raises(ValueError,match='positive integer'): UploadLimits.from_env()


def test_symlinks_and_windows_drive_paths_are_rejected():
    output=io.BytesIO()
    with zipfile.ZipFile(output,'w') as z:
        entry=zipfile.ZipInfo('link.py');entry.create_system=3;entry.external_attr=(stat.S_IFLNK|0o777)<<16
        z.writestr(entry,'../../private.py')
    with pytest.raises(ValueError,match='symbolic link'): read_archive(output.getvalue())
    with pytest.raises(ValueError,match='unsafe'): read_archive(archive({'C:/bad.py':'pass'}))


def test_normalized_duplicate_source_paths_are_rejected():
    with pytest.raises(ValueError,match='Duplicate'): read_archive(archive({'a.py':'pass','./a.py':'pass'}))


def test_symbol_limit_is_enforced():
    with pytest.raises(IngestionLimitError,match='symbol'):
        analyze({'a.py':'def a(): pass\ndef b(): pass'},replace(UploadLimits(),max_symbols=1))


def test_more_than_300_python_files_are_supported():
    files={f'module_{i}.py':'def run(): pass' for i in range(350)}
    assert len(analyze(read_archive(archive(files)))['symbols'])==350


def test_api_advertises_limits_and_returns_413_for_limit_failures(tmp_path,monkeypatch):
    monkeypatch.setattr(storage,'DB',tmp_path/'limits.db')
    monkeypatch.setenv('CODEATLAS_MAX_FILE_BYTES','20')
    with TestClient(app) as client:
        assert client.get('/api/health').json()['upload_limits']['max_file_bytes']==20
        response=client.post('/api/projects',files={'file':('source.zip',archive({'a.py':'#x\n'*30}))})
        assert response.status_code==413 and 'source-file limit' in response.json()['detail']


def test_existing_projects_are_reanalyzed_without_removing_conversations(tmp_path,monkeypatch):
    monkeypatch.setattr(storage,'DB',tmp_path/'old.db')
    files={'lib.py':'def run(): pass','app.py':'def main():\n from lib import run\n run()'}
    old=analyze(files);old.pop('analysis_version');old['name']='Old project';old['edges']=[]
    storage.save('project','old',old)
    storage.save('session','saved',{'project_id':'old','turns':[{'request':'Earlier question','answer':'Earlier output'}]})
    with TestClient(app) as client:
        migrated=client.get('/api/projects/old').json()
        assert migrated['analysis_version']==ANALYSIS_VERSION and len(migrated['edges'])==1
        assert migrated['name']=='Old project'
        assert client.get('/api/projects/old/sessions').json()[0]['turns'][0]['answer']=='Earlier output'
        assert client.get('/api/projects').json()==[{'id':'old','name':'Old project','files':2,'symbols':2}]


def test_imported_function_nested_def_is_not_an_attribute():
    p=analyze({'lib.py':'def outer():\n def inner(): pass\n return inner', 'app.py':'from lib import outer\ndef main(): outer.inner()'})
    assert not p['edges']


def test_duplicate_classes_do_not_expose_methods_from_discarded_definition():
    p=analyze({'a.py':'class A:\n def run(self): pass\nclass A: pass\ndef main(): A.run()'})
    assert not p['edges']


def test_overloads_do_not_hide_runtime_implementation_or_its_outgoing_calls():
    project = analyze({
        'lib.py': '''from typing import overload as signature
import typing_extensions as te
def helper(): pass
@signature
def run(x: int): ...
@te.overload
def run(x: str): ...
def run(x): helper()
def local(): run(1)
class Runner:
    @signature
    def run(self, x: int): ...
    def run(self, x): helper()
def invoke(): Runner.run(None, 1)
''',
        'app.py': 'from lib import run\ndef remote(): run(2)',
    })
    assert pairs(project) == {
        ('lib.py::run', 'lib.py::helper'), ('lib.py::local', 'lib.py::run'),
        ('app.py::remote', 'lib.py::run'),
        ('lib.py::Runner.run', 'lib.py::helper'), ('lib.py::invoke', 'lib.py::Runner.run'),
    }
    assert [s['line'] for s in project['symbols'] if s['qualified_name'] == 'run'] == [8]


def test_property_setter_and_duplicate_bodies_keep_their_own_bindings():
    project = analyze({'app.py': '''def validate(value): pass
def read(): pass
class Config:
    @property
    def value(self):
        return read()
    @value.setter
    def value(self, read):
        validate(read)
def duplicate():
    read()
def duplicate(read):
    read()
'''})
    assert pairs(project) == {
        ('app.py::Config.value', 'app.py::read'),
        ('app.py::Config.value', 'app.py::validate'),
        ('app.py::duplicate', 'app.py::read'),
    }
    assert sum(s['id'] == 'app.py::Config.value' for s in project['symbols']) == 1
    assert any(u['source'] == 'app.py::duplicate' and u['line'] == 13 for u in project['unresolved'])


def test_lambda_calls_and_defaults_preserve_lexical_shadowing():
    project = analyze({'app.py': '''def helper(value): pass
def run(xs):
    sorted(xs, key=lambda item: helper(item))
    sorted(xs, key=lambda helper=helper(0): helper(1))
'''})
    assert [(e['target'], e['line']) for e in project['edges']] == [
        ('app.py::helper', 3), ('app.py::helper', 4),
    ]
    assert [(u['expression'], u['line']) for u in project['unresolved']] == [('helper', 4)]


def test_renamed_python_only_wrapper_prefers_more_local_imports():
    data = archive({
        'original/app.py': 'from lib import run\ndef main(): run()',
        'original/lib.py': 'def run(): pass',
    })
    project = analyze(read_archive(data, archive_name='renamed.zip'))
    assert pairs(project) == {('app.py::main', 'lib.py::run')}
    assert len(project['file_imports']) == 1


def test_invalid_upload_configuration_is_reported_without_taking_api_offline(monkeypatch):
    monkeypatch.setenv('CODEATLAS_MAX_ZIP_BYTES', 'bad')
    with TestClient(app) as client:
        health = client.get('/api/health')
        assert health.status_code == 200
        assert health.json()['status'] == 'ok'
        expected = 'CODEATLAS_MAX_ZIP_BYTES must be a positive integer.'
        assert health.json()['upload_configuration_error'] == expected
        upload = client.post('/api/projects', files={'file': ('source.zip', b'example')})
        assert upload.status_code == 503
        assert upload.json()['detail'] == expected
