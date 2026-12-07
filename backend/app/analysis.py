"""Conservative lexical call resolution; no imports or execution of uploaded code."""
import ast
import builtins
import json
from hashlib import sha256
from collections import defaultdict, deque
from .archive import read_archive  # public compatibility with earlier callers
from .config import UploadLimits, IngestionLimitError
from .file_graph import module_name, from_module, resolve_file_imports, source_roots

ANALYSIS_VERSION = 5  # 5: packages under folders such as backend/ resolve by their own name
LIMITATIONS = ('Static call sites inside functions only, including lambdas and property accessor bodies. Dynamic dispatch, instance types, inheritance, '
               'decorator behavior, monkey-patching, re-exports, module-level calls, and external libraries may be unresolved. '
               'Missing edges do not prove safety; unresolved reasons describe why a target was not confirmed.')


def source_fingerprint(files):
    return sha256(json.dumps(files, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def analyze(files: dict[str, str], limits: UploadLimits | None = None) -> dict:
    limits = limits or UploadLimits.from_env()
    symbols, edges, warnings, unresolved = [], [], [], []
    nodes, bindings, globals_by_scope, nonlocals_by_scope, kinds = {}, {}, {}, {}, {}
    module_names, full, trees = {}, defaultdict(list), {}
    roots = source_roots(files)
    overload_decorators = {}
    source_lines = {path: source.splitlines() for path, source in files.items()}

    def bind(scope, name, value):
        bindings[scope].setdefault(name, []).append(value)

    def import_target(path, node, alias):
        if isinstance(node, ast.Import):
            return alias.name if alias.asname else alias.name.split('.')[0]
        base = from_module(path, node, roots)
        return None if base is None else '.'.join(filter(None, (base, alias.name)))

    def scope_body(path, body, qualified='', node=None, parents=()):
        scope = (path, id(node))
        lineage = (*parents, scope)
        properties = {}
        overload_names = set()
        typing_modules = set()
        for statement in body:
            if isinstance(statement, ast.ImportFrom) and statement.level == 0 and statement.module in {'typing', 'typing_extensions'}:
                overload_names.update(a.asname or a.name for a in statement.names if a.name == 'overload')
            if isinstance(statement, ast.Import):
                typing_modules.update(a.asname or a.name for a in statement.names if a.name in {'typing', 'typing_extensions'})

        overload_decorators[scope] = (overload_names, typing_modules)

        def is_overload(child):
            return any(
                isinstance(d, ast.Name) and d.id in overload_names
                or isinstance(d, ast.Attribute) and d.attr == 'overload'
                and isinstance(d.value, ast.Name) and d.value.id in typing_modules
                for d in child.decorator_list
                for overload_names, typing_modules in (overload_decorators[parent] for parent in lineage)
            )
        bindings[scope] = {}
        globals_by_scope[scope], nonlocals_by_scope[scope] = set(), set()
        kinds[scope] = 'module' if node is None else 'class' if isinstance(node, ast.ClassDef) else 'function'
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            args = node.args
            for a in args.posonlyargs + args.args + args.kwonlyargs:
                bind(scope, a.arg, ('parameter', a.arg))
            for a in (args.vararg, args.kwarg):
                if a: bind(scope, a.arg, ('parameter', a.arg))

        class Bindings(ast.NodeVisitor):
            def visit_FunctionDef(self, child): self.definition(child)
            visit_AsyncFunctionDef = visit_FunctionDef
            def visit_ClassDef(self, child): self.definition(child)
            def definition(self, child):
                qual = '.'.join(filter(None, (qualified, child.name)))
                sid = f'{path}::{qual}'
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) and is_overload(child):
                    return
                if kinds[scope] == 'class':
                    accessor = any(
                        isinstance(d, ast.Attribute) and d.attr in {'setter', 'deleter', 'getter'}
                        and isinstance(d.value, ast.Name) and d.value.id == child.name
                        for d in child.decorator_list
                    )
                    if accessor and child.name in properties:
                        symbol = properties[child.name]
                        nodes[id(child)] = (symbol, child, lineage + ((path, id(child)),))
                        scope_body(path, child.body, qual, child, lineage)
                        return
                    properties.pop(child.name, None)
                bind(scope, child.name, ('symbol', sid))
                if len(symbols) >= limits.max_symbols:
                    raise IngestionLimitError(f'Project exceeds the {limits.max_symbols:,}-symbol analysis limit.')
                symbol = {'id': sid, 'name': child.name, 'qualified_name': qual, 'module': module_names[path],
                          'file': path, 'line': child.lineno, 'end_line': child.end_lineno,
                          'kind': 'class' if isinstance(child, ast.ClassDef) else 'function',
                          'source': '\n'.join(source_lines[path][child.lineno-1:child.end_lineno])}
                symbols.append(symbol)
                if kinds[scope] == 'class' and any(isinstance(d, ast.Name) and d.id == 'property' for d in child.decorator_list):
                    properties[child.name] = symbol
                nodes[id(child)] = (symbol, child, lineage + ((path, id(child)),))
                full[module_names[path] + '.' + qual].append(sid)
                scope_body(path, child.body, qual, child, lineage)
            def visit_Import(self, child):
                for alias in child.names:
                    bind(scope, alias.asname or alias.name.split('.')[0], ('import', import_target(path, child, alias)))
            def visit_ImportFrom(self, child):
                for alias in child.names:
                    bind(scope, alias.asname or alias.name, ('import', import_target(path, child, alias)))
            def visit_Name(self, child):
                if isinstance(child.ctx, (ast.Store, ast.Del)): bind(scope, child.id, ('unknown', None))
            def visit_ExceptHandler(self, child):
                if child.name: bind(scope, child.name, ('unknown', None))
                self.generic_visit(child)
            def visit_MatchAs(self, child):
                if child.name: bind(scope, child.name, ('unknown', None))
                self.generic_visit(child)
            visit_MatchStar = visit_MatchAs
            def visit_MatchMapping(self, child):
                if child.rest: bind(scope, child.rest, ('unknown', None))
                self.generic_visit(child)
            def visit_Global(self, child): globals_by_scope[scope].update(child.names)
            def visit_Nonlocal(self, child): nonlocals_by_scope[scope].update(child.names)
            def visit_Lambda(self, child): pass
            def visit_ListComp(self, child):
                # Comprehension target names do not shadow the enclosing function.
                for part in ast.walk(child):
                    if isinstance(part, ast.NamedExpr): self.visit(part.target)
            visit_SetComp = visit_ListComp
            visit_DictComp = visit_ListComp
            visit_GeneratorExp = visit_ListComp
        collector = Bindings()
        for child in body: collector.visit(child)

    for path, source in sorted(files.items()):
        try: tree = ast.parse(source)
        except (SyntaxError, ValueError, RecursionError) as exc:
            warnings.append(f'{path}:{getattr(exc, "lineno", 0)}: {getattr(exc, "msg", str(exc))}')
            continue
        module_names[path] = module_name(path, roots)
        trees[path] = tree
        scope_body(path, tree.body)

    by_id = defaultdict(list)
    for symbol in symbols: by_id[symbol['id']].append(symbol)

    def unique(values):
        values = set(values)
        return next(iter(values)) if len(values) == 1 else ('ambiguous', None)

    def lookup(lineage, name):
        for scope in reversed(lineage):
            if kinds[scope] == 'class': continue
            if name in nonlocals_by_scope.get(scope, set()): return ('unknown', None)
            values = bindings.get(scope, {}).get(name)
            if name in globals_by_scope.get(scope, set()):
                # A rebinding global is not a stable reference to the original definition.
                if values: return ('unknown', None)
                return unique(bindings[lineage[0]].get(name, [('unknown', None)]))
            if values: return unique(values)
        return ('builtin', None) if hasattr(builtins, name) else ('unknown', None)

    class Calls(ast.NodeVisitor):
        def __init__(self, symbol, node, lineage):
            self.owner, self.node, self.lineage = symbol, node, lineage
            self.local_shadows = set()
        def visit_FunctionDef(self, node): pass
        visit_AsyncFunctionDef = visit_FunctionDef
        def visit_ClassDef(self, node): pass
        def visit_Lambda(self, node):
            args = node.args
            for default in [*args.defaults, *args.kw_defaults]:
                if default is not None:
                    self.visit(default)
            saved = self.local_shadows.copy()
            parameters = [*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg]
            self.local_shadows.update(arg.arg for arg in parameters if arg is not None)
            # Assignment expressions can also bind names in a lambda.
            self.local_shadows.update(
                part.target.id for part in ast.walk(node.body)
                if isinstance(part, ast.NamedExpr)
            )
            self.visit(node.body)
            self.local_shadows = saved
        def visit_ListComp(self, node):
            saved = self.local_shadows.copy()
            for generator in node.generators:
                self.visit(generator.iter)
                self.local_shadows.update(n.id for n in ast.walk(generator.target) if isinstance(n, ast.Name))
                for condition in generator.ifs: self.visit(condition)
            if isinstance(node, ast.DictComp): self.visit(node.key); self.visit(node.value)
            else: self.visit(node.elt)
            self.local_shadows = saved
        visit_SetComp = visit_ListComp
        visit_DictComp = visit_ListComp
        visit_GeneratorExp = visit_ListComp
        def visit_Call(self, node):
            owner = self.owner
            target, resolution, reason = None, None, 'unresolved_name'
            expression = ast.unparse(node.func)
            base = node.func
            attrs = []
            while isinstance(base, ast.Attribute): attrs.insert(0, base.attr); base = base.value
            if isinstance(base, ast.Name):
                binding, value = (('unknown', None) if base.id in self.local_shadows else lookup(self.lineage, base.id))
                if binding == 'import':
                    target_name = '.'.join([value] + attrs) if value else ''
                    candidates = full.get(target_name, [])
                    pieces = target_name.split('.')
                    for end in range(1, len(pieces)):
                        prefix = full.get('.'.join(pieces[:end]), [])
                        if prefix and (len(prefix) != 1 or by_id[prefix[0]][0]['kind'] != 'class'):
                            candidates = []
                            break
                    if len(candidates) == 1: target, resolution = candidates[0], 'import'
                    else: reason = 'ambiguous_target' if candidates else 'external_or_unresolved_import'
                elif binding == 'symbol':
                    sid = value + ('.' + '.'.join(attrs) if attrs else '')
                    if len(by_id[sid]) == 1 and (not attrs or (len(by_id[value]) == 1 and by_id[value][0]['kind'] == 'class')): target, resolution = sid, 'lexical'
                    else: reason = 'ambiguous_target' if by_id[sid] else 'dynamic_attribute'
                elif binding == 'parameter' and attrs:
                    parent = owner['qualified_name'].rsplit('.', 1)[0] if '.' in owner['qualified_name'] else ''
                    args = self.node.args.posonlyargs + self.node.args.args
                    static = any(isinstance(d, ast.Name) and d.id == 'staticmethod' for d in self.node.decorator_list)
                    if (len(self.lineage) > 1 and kinds[self.lineage[-2]] == 'class' and args and args[0].arg == base.id and not static):
                        sid = f"{owner['file']}::{parent}." + '.'.join(attrs)
                        if len(by_id[sid]) == 1: target, resolution = sid, 'class_method'
                    reason = 'dynamic_attribute'
                else:
                    reason = 'builtin' if binding == 'builtin' else 'ambiguous_binding' if binding == 'ambiguous' else 'dynamic_attribute' if attrs else 'unresolved_name'
            else: reason = 'dynamic_callable'
            if target: edges.append({'source': owner['id'], 'target': target, 'line': node.lineno, 'resolution': resolution})
            elif reason != 'builtin' or attrs: unresolved.append({'source': owner['id'], 'expression': expression, 'line': node.lineno, 'reason': reason})
            self.generic_visit(node)

    for symbol, node, lineage in nodes.values():
        if symbol['kind'] == 'function':
            visitor = Calls(symbol, node, lineage)
            for statement in node.body: visitor.visit(statement)
    # Duplicate definitions cannot be represented as distinct graph nodes; keep neither as a confirmed target.
    duplicates = {sid for sid, definitions in by_id.items() if len(definitions) > 1}
    if duplicates:
        warnings.append(f'{len(duplicates)} duplicated qualified symbol names; ambiguous call targets remain unresolved and outgoing calls include all definitions.')
        symbols = list({s['id']: s for s in symbols}.values())
    imports, unresolved_imports = resolve_file_imports(files, trees)
    return {'symbols': symbols, 'edges': edges, 'warnings': warnings, 'unresolved': unresolved,
            'file_imports': imports, 'unresolved_imports': unresolved_imports,
            'files': files, 'source_fingerprint': source_fingerprint(files), 'limitations': LIMITATIONS, 'analysis_version': ANALYSIS_VERSION}


def impact(project: dict, symbol_id: str) -> dict:
    symbols = {s['id']: s for s in project['symbols']}
    if symbol_id not in symbols: raise ValueError('Unknown component.')
    reverse, outgoing = defaultdict(list), []
    for edge in project['edges']:
        reverse[edge['target']].append(edge['source'])
        if edge['source'] == symbol_id and edge['target'] not in outgoing: outgoing.append(edge['target'])
    seen, queue, affected = {symbol_id}, deque([(symbol_id, 0)]), []
    while queue:
        target, depth = queue.popleft()
        for caller in reverse[target]:
            if caller in seen: continue
            seen.add(caller); queue.append((caller, depth + 1))
            affected.append({**symbols[caller], 'distance': depth + 1})
    return {'component': symbols[symbol_id], 'affected': affected, 'calls': [symbols[sid] for sid in outgoing],
            'unresolved': [u for u in project['unresolved'] if u['source'] in seen], 'limitations': project['limitations']}
