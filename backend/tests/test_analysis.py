import io
import zipfile
import pytest
from backend.app.analysis import analyze, impact, read_archive

def archive(files):
    buffer=io.BytesIO()
    with zipfile.ZipFile(buffer,'w') as z:
        for name,body in files.items(): z.writestr(name,body)
    return buffer.getvalue()

def test_cross_module_and_transitive_impact():
    p=analyze({'pricing.py':'def total(): return 1', 'checkout.py':'from pricing import total\ndef invoice(): return total()\ndef checkout(): return invoice()'})
    result=impact(p,'pricing.py::total')
    assert [(s['name'],s['distance']) for s in result['affected']]==[('invoice',1),('checkout',2)]

def test_ambiguous_instance_call_is_unresolved():
    p=analyze({'a.py':'class A:\n def run(self): pass\ndef invoke(obj): obj.run()'})
    assert not p['edges']
    assert p['unresolved'][0]['expression']=='obj.run'

def test_nested_functions_do_not_leak_calls():
    p=analyze({'a.py':'def target(): pass\ndef outer():\n def inner(): target()\n return inner()'})
    assert {(e['source'],e['target']) for e in p['edges']}=={('a.py::outer','a.py::outer.inner'),('a.py::outer.inner','a.py::target')}

def test_cycles_terminate():
    p=analyze({'a.py':'def a(): b()\ndef b(): a()'})
    assert [s['name'] for s in impact(p,'a.py::a')['affected']]==['b']

def test_relative_import_and_self_method():
    p=analyze({'pkg/a.py':'from .b import run\ndef go(): run()', 'pkg/b.py':'def run(): pass', 'pkg/c.py':'class C:\n def a(self): self.b()\n def b(self): pass'})
    assert len(p['edges'])==2

def test_invalid_syntax_preserves_other_files():
    p=analyze({'bad.py':'def ???','good.py':'def good(): pass'})
    assert len(p['warnings'])==1 and len(p['symbols'])==1

@pytest.mark.parametrize('path',['../bad.py','/bad.py','x/../../bad.py'])
def test_archive_rejects_traversal(path):
    with pytest.raises(ValueError,match='unsafe'): read_archive(archive({path:'pass'}))

def test_archive_ignores_environments_and_strips_root():
    result=read_archive(archive({'repo/app.py':'pass','repo/.venv/lib.py':'pass','repo/README.md':'x'}))
    assert result=={'app.py':'pass'}

def test_no_python_and_invalid_zip():
    for content in [b'bad',archive({'x.txt':'x'})]:
        with pytest.raises(ValueError): read_archive(content)


def test_parameters_shadow_global_functions():
    p=analyze({'a.py':'def target(): pass\ndef invoke(target): target()'})
    assert not p['edges'] and p['unresolved'][0]['expression']=='target'

def test_class_scope_is_not_lexical_function_scope():
    p=analyze({'a.py':'class C:\n def target(self): pass\n def invoke(self): target()'})
    assert not p['edges']

def test_archive_preserves_python_package_root():
    files=read_archive(archive({'repo/pkg/__init__.py':'','repo/pkg/a.py':'pass'}))
    assert 'pkg/__init__.py' in files and 'pkg/a.py' in files
