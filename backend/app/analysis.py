"""Parse source without importing or executing uploaded code."""
import ast
import io
import posixpath
import zipfile
from pathlib import PurePosixPath

IGNORED = {'.git', '.venv', 'venv', 'node_modules', '__pycache__', 'site-packages'}

def read_archive(content: bytes) -> dict[str, str]:
    if len(content) > 10_000_000:
        raise ValueError('ZIP exceeds the 10 MB upload limit.')
    try:
        archive = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc:
        raise ValueError('Upload a valid ZIP archive.') from exc
    files, total = {}, 0
    with archive:
        entries = archive.infolist()
        if len(entries) > 5000:
            raise ValueError('Archive contains too many entries (maximum 5,000).')
        for entry in entries:
            path = PurePosixPath(entry.filename)
            if path.is_absolute() or '..' in path.parts or '\\' in entry.filename:
                raise ValueError('Archive contains an unsafe path.')
            if entry.is_dir() or any(p in IGNORED or p.startswith('.') for p in path.parts):
                continue
            if path.suffix != '.py':
                continue
            if entry.file_size > 300_000:
                raise ValueError(f'{path} exceeds the 300 KB source-file limit.')
            total += entry.file_size
            if total > 5_000_000 or len(files) >= 300:
                raise ValueError('Limit: 300 Python files and 5 MB of Python source.')
            try:
                files[str(path)] = archive.read(entry).decode('utf-8-sig')
            except (UnicodeDecodeError, RuntimeError, zipfile.BadZipFile) as exc:
                raise ValueError(f'Cannot read {path}; use unencrypted UTF-8 source.') from exc
    if not files:
        raise ValueError('No Python source files found in this ZIP.')
    # Strip a common wrapping directory without changing module relationships.
    while (all('/' in p for p in files) and len({p.split('/')[0] for p in files}) == 1
           and next(iter(files)).split('/')[0] + '/__init__.py' not in files):
        files = {p.split('/', 1)[1]: s for p, s in files.items()}
    return files

def analyze(files: dict[str, str]) -> dict:
    symbols, edges, warnings, trees, imports = [], [], [], {}, {}
    for path, source in sorted(files.items()):
        try:
            trees[path] = ast.parse(source)
        except SyntaxError as exc:
            warnings.append(f'{path}:{exc.lineno}: {exc.msg}')
            continue
        imports[path] = {}
        module = path[:-3].replace('/', '.')
        if module.endswith('.__init__'):
            module = module[:-9]
        for node in trees[path].body:
            if isinstance(node, ast.Import):
                for alias in node.names:
                    imports[path][alias.asname or alias.name.split('.')[0]] = alias.name if alias.asname else alias.name.split('.')[0]
            elif isinstance(node, ast.ImportFrom):
                base = node.module or ''
                if node.level:
                    package = module.split('.') if path.endswith('__init__.py') else module.split('.')[:-1]
                    package = package[:len(package) - node.level + 1]
                    base = '.'.join(package + ([base] if base else []))
                for alias in node.names:
                    imports[path][alias.asname or alias.name] = '.'.join(filter(None, [base, alias.name]))
        def collect(body, parents):
            for node in body:
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    qual = '.'.join(parents + [node.name])
                    symbols.append({'id': f'{path}::{qual}', 'name': node.name, 'qualified_name': qual,
                        'module': module, 'file': path, 'line': node.lineno, 'end_line': node.end_lineno,
                        'kind': 'class' if isinstance(node, ast.ClassDef) else 'function',
                        'source': '\n'.join(source.splitlines()[node.lineno-1:node.end_lineno]), '_node': node})
                    collect(node.body, parents + [node.name])
        collect(trees[path].body, [])
    by_full = {f"{s['module']}.{s['qualified_name']}": s['id'] for s in symbols}
    by_local = {(s['file'], s['qualified_name']): s['id'] for s in symbols}
    class_scopes = {(s['file'], s['qualified_name']) for s in symbols if s['kind'] == 'class'}
    unresolved = []
    class Calls(ast.NodeVisitor):
        def __init__(self, owner, node):
            self.owner = owner
            args = node.args
            self.shadowed = {a.arg for a in args.posonlyargs + args.args + args.kwonlyargs}
            if args.vararg: self.shadowed.add(args.vararg.arg)
            if args.kwarg: self.shadowed.add(args.kwarg.arg)
            # Avoid resolving variable calls to unrelated functions with the same name.
            for statement in node.body:
                for child in ast.walk(statement):
                    if isinstance(child, ast.Name) and isinstance(child.ctx, ast.Store):
                        self.shadowed.add(child.id)
        def visit_FunctionDef(self, node): pass
        visit_AsyncFunctionDef = visit_FunctionDef
        def visit_ClassDef(self, node): pass
        def visit_Call(self, node):
            owner = self.owner
            try: name = ast.unparse(node.func)
            except Exception: name = '?'
            target = None
            parts = name.split('.')
            scope = owner['qualified_name'].split('.')[:-1]
            shadowed = parts[0] in self.shadowed
            if len(parts) == 1 and not shadowed:
                for depth in range(len(scope) + 1, -1, -1):
                    prefix = owner['qualified_name'].split('.')[:depth]
                    if (owner['file'], '.'.join(prefix)) in class_scopes: continue
                    target = by_local.get((owner['file'], '.'.join(prefix + parts)))
                    if target: break
            elif parts[0] in ('self', 'cls') and scope:
                target = by_local.get((owner['file'], '.'.join(scope + parts[1:])))
            if not target and not shadowed:
                imported = imports[owner['file']].get(parts[0])
                if imported:
                    target = by_full.get('.'.join([imported] + parts[1:]))
            if target:
                edges.append({'source': owner['id'], 'target': target, 'line': node.lineno})
            else:
                unresolved.append({'source': owner['id'], 'expression': name, 'line': node.lineno})
            self.generic_visit(node)
    for symbol in symbols:
        node = symbol.pop('_node')
        if symbol['kind'] == 'function':
            visitor = Calls(symbol, node)
            for statement in node.body: visitor.visit(statement)
    return {'symbols': symbols, 'edges': edges, 'warnings': warnings, 'unresolved': unresolved,
            'files': files, 'limitations': 'Static calls only. Dynamic dispatch, instance types, decorators, inheritance, re-exports, and external libraries may be unresolved. Missing edges do not prove safety.'}

def impact(project: dict, symbol_id: str) -> dict:
    symbols = {s['id']: s for s in project['symbols']}
    if symbol_id not in symbols: raise ValueError('Unknown component.')
    seen, frontier = {symbol_id}, [symbol_id]
    affected = []
    depth = 0
    while frontier:
        depth += 1
        nxt = []
        for edge in project['edges']:
            if edge['target'] in frontier and edge['source'] not in seen:
                seen.add(edge['source']); nxt.append(edge['source'])
                affected.append({**symbols[edge['source']], 'distance': depth})
        frontier = nxt
    return {'component': symbols[symbol_id], 'affected': affected,
            'calls': [symbols[e['target']] for e in project['edges'] if e['source'] == symbol_id],
            'unresolved': [u for u in project['unresolved'] if u['source'] in seen],
            'limitations': project['limitations']}
