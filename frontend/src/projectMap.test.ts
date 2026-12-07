import {describe, it} from 'node:test';
import {strict as assert} from 'node:assert';
import {crumbs, urls} from './projectView';
import {fileFocusGraph, hubThreshold, impliedLinks, projectMapGraph} from './fileCanvas';
import {bowFor, nextInDirection, stagger} from './components/GraphView';
import {edgePath, weightOf} from './components/FlowEdge';
import {toneOf} from './components/AstNode';
import type {FileDependencies, FileImpact, FileMapEdge, FileMapNode, DirectoryMapNode, ProjectMap} from './types';

// Small hand-written API responses for unit tests (not shown in the UI).
const file = (path: string): FileMapNode => ({id: 'file:' + path, kind: 'file', path, label: path.split('/').pop()!, file_count: 1, symbol_count: 2,
  expandable: false, internal_call_count: 0, unresolved_call_count: 0, unresolved_import_count: 0, parse_warnings: []});
const dir = (path: string, files: number): DirectoryMapNode => ({id: 'dir:' + path, kind: 'directory', path, label: path.split('/').pop()!, file_count: files, symbol_count: 9, expandable: true});
const link = (source: string, target: string, kind: 'import' | 'call', count = 1): FileMapEdge => kind === 'import'
  ? {id: JSON.stringify([kind, source, target]), source, target, kind, count, evidence_truncated: false, evidence: []}
  : {id: JSON.stringify([kind, source, target]), source, target, kind, count, evidence_truncated: false, evidence: []};
const page = <T,>(items: T[], total = items.length) => ({items, total, next_offset: total > items.length ? items.length : null});
const map = (nodes: (FileMapNode | DirectoryMapNode)[], edges: FileMapEdge[]): ProjectMap => ({
  directory: '', level: 'directories', relation: 'all', project_file_count: 9, scope_file_count: 9,
  nodes: page(nodes), edges: page(edges), file_links_outside_page: 0, collapsed_internal_file_links: 0, limitations: '', path_note: null});

describe('navigation', () => {
  it('builds breadcrumbs from the root to a symbol, returning to its file and folders', () => {
    const trail = crumbs('requests.zip', {level: 'symbol', id: 'src/requests/cookies.py::create_cookie'}, {file: 'src/requests/cookies.py', qualified_name: 'create_cookie'});
    assert.deepEqual(trail.map(c => c.label), ['requests', 'src', 'requests', 'cookies.py', 'create_cookie']);
    assert.deepEqual(trail[3].view, {level: 'file', path: 'src/requests/cookies.py'});
    assert.deepEqual(trail[2].view, {level: 'map', directory: 'src/requests'});
    assert.equal(trail[4].view, null);
  });
  it('returns from a file to its parent folder, and from a root file to the project', () => {
    const nested = crumbs('p', {level: 'file', path: 'a/b/c.py'});
    assert.deepEqual(nested.map(c => c.label), ['p', 'a', 'b', 'c.py']);
    assert.deepEqual(nested[2].view, {level: 'map', directory: 'a/b'});
    assert.deepEqual(crumbs('p', {level: 'file', path: 'setup.py'}).map(c => c.view), [{level: 'map', directory: ''}, null]);
  });
  it('encodes paths and filters with URLSearchParams', () => {
    const url = urls.file('id 1', 'docs/a b&c.py');
    assert.equal(url, '/projects/id%201/file?path=docs%2Fa+b%26c.py&offset=0');
    assert.match(urls.map('p', 'src/x', {mapLevel: 'files', relation: 'imports', nodeOffset: 150, edgeOffset: 0}), /directory=src%2Fx&level=files&relation=imports&offset=150&edge_offset=0$/);
  });
});

describe('project map graph', () => {
  it('draws an import and a call between the same files as two separate, offset arrows', () => {
    const g = projectMapGraph(map([file('api.py'), file('auth.py')], [link('file:api.py', 'file:auth.py', 'import'), link('file:api.py', 'file:auth.py', 'call')]));
    assert.equal(g.edges.length, 1);
    assert.deepEqual([g.edges[0].id, g.edges[0].kind, g.edges[0].dashed], ['link|file:api.py|file:auth.py', 'call', false]);
    assert.match(g.edges[0].title, /imports and calls into/);
  });
  it('places importers before what they import and grids unlinked items at the end', () => {
    const lonely = Array.from({length: 10}, (_, i) => file(`x${i}.py`));
    const g = projectMapGraph(map([file('api.py'), file('auth.py'), dir('docs', 3), ...lonely], [link('file:api.py', 'file:auth.py', 'import')]));
    const col = (id: string) => g.nodes.find(n => n.id === id)!.col;
    assert.ok(col('file:api.py') < col('file:auth.py'));
    const unlinkedCols = new Set(lonely.map(f => col(f.id)).concat(col('dir:docs')));
    assert.ok([...unlinkedCols].every(c => c > col('file:auth.py')));
    assert.ok(unlinkedCols.size >= 2, 'more than eight unlinked items wrap into a second column');
  });
  it('shows a one-file project with no arrows', () => {
    const g = projectMapGraph(map([dir('scripts', 1)], []));
    assert.equal(g.nodes.length, 1); assert.equal(g.edges.length, 0);
  });
});

describe('file view graph', () => {
  const impact: FileImpact = {file: file('b.py'), relation: 'all', depth: 'transitive', direct_count: 1, limitations: '',
    affected: page([{path: 'a.py', distance: 1, via_file: 'b.py', kinds: ['call', 'import']}, {path: 'z.py', distance: 2, via_file: 'a.py', kinds: ['import']}])};
  const outgoing: FileDependencies = {file: 'b.py', direction: 'outgoing', relation: 'all', limitations: '', edges: page([link('b.py', 'c.py', 'import')])};
  it('rings files that can reach the selection by distance, with what it uses on the right', () => {
    const g = fileFocusGraph('b.py', impact, outgoing);
    const col = (p: string) => g.nodes.find(n => n.id === 'file:' + p)!.col;
    assert.deepEqual([col('z.py'), col('a.py'), col('b.py'), col('c.py')], [-2, -1, 0, 1]);
    assert.deepEqual(g.bands.map(b => b.label), ['2 steps away', 'Uses it directly', 'Selected', 'It uses']);
    assert.equal(g.edges.filter(e => e.source === 'file:a.py').length, 1); // an import and a call between one pair share an arrow
    assert.equal(g.hidden, 0);
  });
  it('drops links to files on an earlier results page', () => {
    const later: FileImpact = {...impact, affected: {items: [impact.affected.items[1]], total: 2, next_offset: null}};
    const g = fileFocusGraph('b.py', later, null);
    assert.equal(g.edges.length, 0);
    assert.equal(g.hidden, 1);
  });
});

describe('edge routing', () => {
  it('bows only links that skip a row, alternating sides, within a bound', () => {
    assert.equal(bowFor('a', 1), 0);
    const bows = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => bowFor(id, 3));
    assert.ok(bows.some(b => b > 0) && bows.some(b => b < 0));
    assert.ok(Math.abs(bowFor('a', 50)) <= 280);
  });
});

describe('canvas helpers', () => {
  it('staggers entrances by rank and never by more than 120 ms', () => {
    assert.equal(stagger(0), 0);
    assert.equal(stagger(3), 36);
    assert.equal(stagger(40), 120);
  });
  it('draws busier links heavier', () => {
    assert.deepEqual([undefined, 1, 2, 5, 6, 40].map(weightOf), [1, 1, 2, 2, 3, 3]);
  });
  it('puts an edge label on the curve', () => {
    const straight = edgePath('h-forward', 0, 0, 200, 0);
    assert.equal(straight.mid[1], 0);
    assert.ok(straight.mid[0] > 50 && straight.mid[0] < 150);
    assert.ok(edgePath('h-forward', 0, 0, 200, 0, 0, 0.36).mid[0] < straight.mid[0]);
  });
  it('moves the keyboard cursor to the nearest node in the arrow direction', () => {
    const nodes = [{id: 'a', x: 0, y: 0}, {id: 'b', x: 300, y: 10}, {id: 'c', x: 300, y: 400}, {id: 'd', x: 0, y: 120}];
    assert.equal(nextInDirection(nodes, nodes[0], 1, 0)?.id, 'b');
    assert.equal(nextInDirection(nodes, nodes[0], 0, 1)?.id, 'd');
    assert.equal(nextInDirection(nodes, nodes[0], -1, 0), null);
  });
  it('colours a card by focus, test, distance, then kind', () => {
    const base = {name: 'x', qualified: 'x', location: '', path: 'x', test: false, kind: 'function', pulse: ''};
    assert.equal(toneOf({...base, role: 'selected'}), 'focus');
    assert.equal(toneOf({...base, role: 'caller', test: true}), 'test');
    assert.equal(toneOf({...base, role: 'caller', distance: 1}), 'direct');
    assert.equal(toneOf({...base, role: 'caller', distance: 3}), 'transitive');
    assert.equal(toneOf({...base, role: 'node', kind: 'directory'}), 'dir');
    assert.equal(toneOf({...base, role: 'node', kind: 'file'}), 'file');
  });
});

describe('simplifying a dense map', () => {
  // 30 files that all import core.py, chained a0 -> a1 -> ... so there are plenty of links.
  const names = Array.from({length: 30}, (_, i) => `a${i}.py`);
  const links = [
    ...names.map(n => link('file:' + n, 'file:core.py', 'import')),
    ...names.slice(1).map((n, i) => link('file:' + names[i], 'file:' + n, 'call')),
    link('file:a0.py', 'file:a2.py', 'call'),
  ];
  const dense = map([file('core.py'), ...names.map(n => file(n))], links);

  it('folds links into a hub and says how many files use it', () => {
    const g = projectMapGraph(dense);
    assert.equal(g.nodes.find(n => n.id === 'file:core.py')!.data.hub, 30);
    assert.equal(g.folded.hub, 30);
    assert.ok(g.edges.filter(e => e.target === 'file:core.py').every(e => e.folded === 'hub'));
    assert.equal(g.edges.length, g.pairs); // folded links stay in the graph, to show on focus
    assert.equal(g.folded.implied, 0);
  });
  it('leaves a small map alone', () => {
    const g = projectMapGraph(map([file('a.py'), file('b.py'), file('c.py')], [link('file:a.py', 'file:c.py', 'import'), link('file:b.py', 'file:c.py', 'import')]));
    assert.ok(g.edges.every(e => !e.folded));
    assert.ok(g.nodes.every(n => n.data.hub === undefined));
  });
  it('only folds implied links when asked to simplify', () => {
    const g = projectMapGraph(dense, true);
    assert.equal(g.edges.find(e => e.id === 'link|file:a0.py|file:a2.py')!.folded, 'implied');
    assert.equal(g.edges.find(e => e.id === 'link|file:a0.py|file:a1.py')!.folded, undefined);
  });
  it('never treats the two halves of a cycle as implying each other', () => {
    const col = new Map([['a', 0], ['b', 1], ['c', 2]]);
    assert.deepEqual([...impliedLinks([['a', 'b'], ['b', 'c'], ['a', 'c'], ['c', 'a']], col)], ['a>c']);
  });
  it('scales the hub threshold with the map, within limits', () => {
    assert.deepEqual([4, 19, 30, 200].map(hubThreshold), [6, 6, 8, 12]);
  });
});

describe('language labels', () => {
  it('names a file by its extension', async () => {
    const {languageOf} = await import('./components/SymbolTree');
    assert.deepEqual(['web/App.tsx', 'a/b.go', 'Dockerfile', 'x/README.md', 'lib.rs'].map(languageOf), ['TSX', 'Go', 'Docker', 'Markdown', 'Rust']);
  });
});

describe('architectural layers', () => {
  it('reads the layer from the file name first, then the nearest folder', async () => {
    const {layerOf} = await import('./layers');
    const cases: [string, string | null][] = [
      ['backend/app/api/routes/users.py', 'api'], ['backend/app/models.py', 'data'], ['backend/app/crud.py', 'data'],
      ['backend/app/core/config.py', 'config'], ['backend/app/core/security.py', 'service'], ['backend/app/core/db.py', 'data'],
      ['backend/tests/api/routes/test_users.py', 'test'], ['app/utils.py', 'util'], ['src/pkg/thing.py', null],
      ['web/components/Button.py', 'ui'],
    ];
    for (const [path, layer] of cases) assert.equal(layerOf(path), layer, path);
  });
  it('lights nodes that match the search and the chosen layer together', async () => {
    const {spotlightMatches} = await import('./components/GraphView');
    const node = (id: string, layer: string | null, test = false) => ({id, col: 0, slot: 0, wave: 0,
      data: {name: id.split('/').pop()!, qualified: id, path: id, location: '', role: 'node' as const, test, kind: 'file', pulse: '', layer: layer as never}});
    const nodes = [node('api/users.py', 'api'), node('api/items.py', 'api'), node('models.py', 'data'), node('tests/test_users.py', 'test', true)];
    assert.equal(spotlightMatches(nodes, {query: '', layer: null, seek: 0}), null);
    assert.deepEqual(spotlightMatches(nodes, {query: 'USERS', layer: null, seek: 0})!.map(n => n.id), ['api/users.py', 'tests/test_users.py']);
    assert.deepEqual(spotlightMatches(nodes, {query: 'users', layer: 'api', seek: 0})!.map(n => n.id), ['api/users.py']);
    assert.deepEqual(spotlightMatches(nodes, {query: '', layer: 'test', seek: 0})!.map(n => n.id), ['tests/test_users.py']);
  });
});
