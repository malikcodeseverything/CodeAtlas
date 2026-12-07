"""Evidence-backed file relationships and bounded project-map views."""
import ast
from collections import defaultdict, deque
import json

EVIDENCE_LIMIT = 8
MAP_LIMITATIONS = (
    'Arrows point from the importing or calling file to its dependency. '
    'Imports are source statements, not proof that they ran; conditional and local imports are included. '
    'File-level transitive reachability is an inspection aid, not a confirmed chain between functions. '
    'External or ambiguous imports and unresolved calls do not create edges.'
)


def source_roots(paths):
    """Folders that hold top-level packages, deepest first: `src`, or `backend` in `backend/app/__init__.py`.

    A package folder (one with __init__.py) whose parent is not a package is imported by its own name,
    so its parent is where module names start. `src` is always a root, as before.
    """
    paths = set(paths)
    roots = {'src'}
    for path in paths:
        if not path.endswith('/__init__.py'): continue
        package = path[:-len('/__init__.py')]
        parent = package.rsplit('/', 1)[0] if '/' in package else ''
        if parent and parent + '/__init__.py' not in paths: roots.add(parent)
    return sorted(roots, key=lambda root: (-root.count('/'), root))


def module_name(path, roots=('src',)):
    """Dotted module name for a file, counted from the deepest source root that contains it."""
    for root in roots:
        if root and path.startswith(root + '/'):
            path = path[len(root) + 1:]
            break
    module = path[:-3].replace('/', '.')
    return module[:-9] if module.endswith('.__init__') else module


def from_module(path, statement, roots=('src',)):
    """Absolute name for the module part of a from-import, or None if invalid."""
    base = statement.module or ''
    if not statement.level: return base
    module = module_name(path, roots)
    package = module.split('.') if path.endswith('/__init__.py') else module.split('.')[:-1]
    if statement.level > len(package): return None
    return '.'.join(package[:len(package)-statement.level+1] + ([base] if base else []))


def resolve_file_imports(files, trees):
    roots = source_roots(files)
    modules = defaultdict(list)
    for path in files: modules[module_name(path, roots)].append(path)
    resolved, unresolved = [], []

    def visit(path, node, scope='module', conditional=False):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)): scope = 'function'
        if isinstance(node, ast.ClassDef): scope = 'class'
        if isinstance(node, (ast.If, ast.Try, ast.TryStar, ast.For, ast.AsyncFor, ast.While, ast.Match)):
            conditional = True
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            base = from_module(path, node, roots) if isinstance(node, ast.ImportFrom) else None
            seen = set()
            statement = ast.unparse(node)
            evidence = {'source_file': path, 'line': node.lineno, 'column': node.col_offset,
                        'scope': scope, 'conditional': conditional, 'statement': statement[:240],
                        'statement_truncated': len(statement) > 240}
            for alias in node.names:
                if isinstance(node, ast.Import): candidates = [alias.name]
                elif base is None: candidates = []
                else:
                    # Prefer a concrete submodule; otherwise the statement imports the named base module.
                    qualified = '.'.join(filter(None, (base, alias.name)))
                    candidates = ([qualified] if alias.name != '*' else []) + ([base] if base else [])
                target_name = next((name for name in candidates if name in modules), None)
                paths = modules[target_name] if target_name else []
                if len(paths) == 1:
                    target = paths[0]
                    if target != path and target not in seen:
                        seen.add(target)
                        resolved.append({**evidence, 'target_file': target, 'module': target_name})
                else:
                    unresolved.append({**evidence, 'module': target_name or (candidates[0] if candidates else alias.name),
                                       'reason': 'ambiguous_module' if paths else 'invalid_relative_import' if not candidates else 'external_or_unresolved_module'})
            return
        for child in ast.iter_child_nodes(node): visit(path, child, scope, conditional)

    for path, tree in sorted(trees.items()): visit(path, tree)
    return resolved, unresolved


def _edge_id(source, target, kind):
    return json.dumps([kind, source, target], separators=(',', ':'))


def _add_edge(edges, source, target, kind, count, evidence):
    key = (source, target, kind)
    if key not in edges:
        edges[key] = {'id': _edge_id(*key), 'source': source, 'target': target, 'kind': kind,
                      'count': 0, 'evidence': []}
    edge = edges[key]
    edge['count'] += count
    edge['evidence'].extend(evidence[:max(0, EVIDENCE_LIMIT - len(edge['evidence']))])
    edge['evidence_truncated'] = edge['count'] > len(edge['evidence'])


def build_file_index(project):
    files = project['files']
    symbols = {s['id']: s for s in project['symbols']}
    by_file, internal, unknown_calls, unknown_imports = (defaultdict(list), defaultdict(int), defaultdict(int), defaultdict(list))
    for symbol in symbols.values(): by_file[symbol['file']].append(symbol)
    for item in project['unresolved']:
        if item['source'] in symbols: unknown_calls[symbols[item['source']]['file']] += 1
    for item in project.get('unresolved_imports', []): unknown_imports[item['source_file']].append(item)
    edges = {}
    for item in project.get('file_imports', []):
        _add_edge(edges, item['source_file'], item['target_file'], 'import', 1, [item])
    for item in project['edges']:
        source = symbols.get(item['source']); target = symbols.get(item['target'])
        if not source or not target: continue
        a,b = source['file'],target['file']
        if a == b: internal[a] += 1; continue
        evidence = {'source_file': a, 'target_file': b, 'line': item['line'],
                    'source_symbol': source['id'], 'target_symbol': target['id'],
                    'resolution': item.get('resolution', 'static')}
        _add_edge(edges, a, b, 'call', 1, [evidence])
    nodes = {}
    for path in sorted(files):
        name = path.rsplit('/', 1)[-1]
        nodes[path] = {'id': 'file:' + path, 'kind': 'file', 'path': path, 'label': name,
                       'file_count': 1, 'symbol_count': len(by_file[path]),
                       'internal_call_count': internal[path], 'unresolved_call_count': unknown_calls[path],
                       'unresolved_import_count': len(unknown_imports[path]), 'expandable': False,
                       'parse_warnings': [w for w in project['warnings'] if w.startswith(path + ':')]}
    return nodes, [edges[k] for k in sorted(edges)], by_file, unknown_imports


def _matches(edge, relation):
    return relation == 'all' or edge['kind'] == ('import' if relation == 'imports' else 'call')


def _page(items, limit, offset):
    return {'items': items[offset:offset+limit], 'total': len(items),
            'next_offset': offset+limit if offset+limit < len(items) else None}


def project_map(project, directory='', level='directories', relation='all', limit=150, offset=0, edge_limit=500, edge_offset=0):
    nodes, edges, _, _ = build_file_index(project)
    prefix = directory + '/' if directory else ''
    members = [path for path in nodes if path.startswith(prefix)]
    if directory and not members: raise ValueError('Directory not found.')
    groups, membership = {}, {}
    for path in members:
        relative = path[len(prefix):]
        if level == 'directories' and '/' in relative:
            child = prefix + relative.split('/', 1)[0]
            node_id = 'dir:' + child
            group = groups.setdefault(node_id, {'id': node_id, 'kind': 'directory', 'path': child,
                'label': child.rsplit('/', 1)[-1], 'file_count': 0, 'symbol_count': 0, 'expandable': True})
            group['file_count'] += 1
            group['symbol_count'] += nodes[path]['symbol_count']
        else:
            node_id = nodes[path]['id']; groups[node_id] = nodes[path]
        membership[path] = node_id
    ordered = sorted(groups.values(), key=lambda n: (n['kind'] != 'directory', n['path']))
    node_page = _page(ordered, limit, offset)
    visible = {n['id'] for n in node_page['items']}
    grouped, outside, collapsed = {}, 0, 0
    for edge in edges:
        if not _matches(edge, relation): continue
        source, target = membership.get(edge['source']), membership.get(edge['target'])
        if not source and not target: continue
        if source == target:
            collapsed += 1
            continue
        if source not in visible or target not in visible:
            outside += 1; continue
        _add_edge(grouped, source, target, edge['kind'], edge['count'], edge['evidence'])
    return {'directory': directory, 'level': level, 'relation': relation, 'project_file_count': len(nodes),
            'scope_file_count': len(members), 'nodes': node_page,
            'edges': _page([grouped[k] for k in sorted(grouped)], edge_limit, edge_offset),
            'file_links_outside_page': outside, 'collapsed_internal_file_links': collapsed, 'limitations': MAP_LIMITATIONS,
            'path_note': None if project.get('path_version') == 2 else
                'Older uploads may have shortened paths. Re-upload the original ZIP to preserve its repository directories.'}


def file_details(project, path, limit=100, offset=0):
    nodes, edges, by_file, unknown_imports = build_file_index(project)
    if path not in nodes: raise ValueError('File not found.')
    fields = ('id', 'name', 'qualified_name', 'file', 'line', 'end_line', 'kind')
    symbols = [{key: s[key] for key in fields} for s in by_file[path]]
    return {'file': nodes[path], 'symbols': _page(symbols, limit, offset),
            'incoming_count': sum(e['target'] == path for e in edges),
            'outgoing_count': sum(e['source'] == path for e in edges),
            'unresolved_imports': _page(unknown_imports[path], limit, offset), 'limitations': MAP_LIMITATIONS}


def file_dependencies(project, path, direction='incoming', relation='all', limit=100, offset=0):
    nodes, edges, _, _ = build_file_index(project)
    if path not in nodes: raise ValueError('File not found.')
    endpoint = 'target' if direction == 'incoming' else 'source'
    return {'file': path, 'direction': direction, 'relation': relation,
            'edges': _page([e for e in edges if e[endpoint] == path and _matches(e, relation)], limit, offset),
            'limitations': MAP_LIMITATIONS}


def file_impact(project, path, relation='all', depth='transitive', limit=100, offset=0):
    nodes, edges, _, _ = build_file_index(project)
    if path not in nodes: raise ValueError('File not found.')
    incoming = defaultdict(lambda: defaultdict(set))
    for edge in edges:
        if _matches(edge, relation): incoming[edge['target']][edge['source']].add(edge['kind'])
    seen, queue, affected = {path}, deque([(path, 0)]), []
    while queue:
        target, distance = queue.popleft()
        if depth == 'direct' and distance: continue
        for caller, kinds in sorted(incoming[target].items()):
            if caller in seen: continue
            seen.add(caller); queue.append((caller, distance+1))
            affected.append({'path': caller, 'distance': distance+1, 'via_file': target, 'kinds': sorted(kinds)})
    return {'file': nodes[path], 'relation': relation, 'depth': depth,
            'direct_count': sum(x['distance'] == 1 for x in affected),
            'affected': _page(affected, limit, offset), 'limitations': MAP_LIMITATIONS}
