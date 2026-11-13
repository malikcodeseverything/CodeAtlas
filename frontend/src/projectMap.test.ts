import {describe, it} from 'node:test';
import {strict as assert} from 'node:assert';
import {crumbs, urls} from './projectView';
import {fileFocusGraph, projectMapGraph} from './fileCanvas';
import {bowFor} from './components/GraphView';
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
    assert.equal(g.edges.length, 2);
    assert.deepEqual(g.edges.map(e => [e.kind, e.dashed, e.offset]).sort(), [['call', false, 5], ['import', true, -5]]);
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
    assert.equal(g.edges.filter(e => e.source === 'file:a.py').length, 2);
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
