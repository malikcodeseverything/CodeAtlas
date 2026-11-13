import {describe, it} from 'node:test';
import {strict as assert} from 'node:assert';
import {layoutImpact, layoutOverview, mostDependedOn, place, relations} from './graph';
import type {CallEdge, Project, SymbolInfo} from './types';

// A small hand-written call graph for unit tests (not shown in the UI).
const sym = (file: string, name: string, line: number): SymbolInfo =>
  ({id: `${file}::${name}`, name, qualified_name: name, file, line, end_line: line + 2, kind: 'function', source: `def ${name}():`});
const symbols = [
  sym('auth/tokens.py', 'verify', 1), sym('auth/session.py', 'authenticate', 1), sym('auth/session.py', 'current_user', 5),
  sym('auth/session.py', 'require_admin', 9), sym('api/routes.py', 'read_profile', 3), sym('api/routes.py', 'create_session', 7),
  sym('api/routes.py', 'delete_user', 11), sym('tests/test_auth.py', 'test_authenticate', 1), sym('services/health.py', 'health', 1),
];
const id = (name: string) => symbols.find(s => s.name === name)!.id;
const edge = (a: string, b: string, line = 1): CallEdge => ({source: id(a), target: id(b), line});
const project: Project = {
  id: 'p', name: 'test', files: {}, symbols, warnings: [], unresolved: [], limitations: '',
  edges: [edge('authenticate', 'verify'), edge('current_user', 'authenticate'), edge('require_admin', 'current_user'),
    edge('read_profile', 'current_user'), edge('create_session', 'authenticate'), edge('delete_user', 'require_admin'),
    edge('test_authenticate', 'authenticate'), edge('create_session', 'authenticate', 9)],
};

describe('impact traversal', () => {
  it('measures shortest call distance to each caller', () => {
    const r = relations(project, id('authenticate'), 'transitive');
    assert.deepEqual(r.direct.map(s => s.name).sort(), ['create_session', 'current_user', 'test_authenticate']);
    assert.equal(r.callers.get(id('delete_user')), 3);
    assert.equal(r.callees.get(id('verify')), 1);
    assert.equal(r.callers.has(id('authenticate')), false);
    assert.equal(r.callers.has(id('health')), false);
    assert.deepEqual(r.tests.map(s => s.name), ['test_authenticate']);
  });
  it('limits direct mode to one step', () => {
    const r = relations(project, id('authenticate'), 'direct');
    assert.equal(r.affected.length, 3);
    assert.equal(r.callers.has(id('delete_user')), false);
  });
  it('terminates cycles', () => {
    const cyclic = {...project, edges: [...project.edges, edge('authenticate', 'delete_user')]};
    const r = relations(cyclic, id('authenticate'), 'transitive');
    assert.equal(r.callers.get(id('delete_user')), 3);
    assert.equal(layoutImpact(cyclic, id('authenticate'), r).nodes.length, r.callers.size + 2); // callers + selection + its callee
  });
  it('defaults to the function with the most code depending on it', () => {
    assert.equal(mostDependedOn(project), id('verify'));
  });
});

describe('impact layout', () => {
  const r = relations(project, id('authenticate'), 'transitive');
  const layout = layoutImpact(project, id('authenticate'), r);
  const at = (name: string) => layout.nodes.find(n => n.id === id(name))!;

  it('places callers in columns by distance, the selection in the middle and callees on the right', () => {
    assert.equal(at('authenticate').col, 0);
    assert.equal(at('current_user').col, -1);
    assert.equal(at('require_admin').col, -2);
    assert.equal(at('delete_user').col, -3);
    assert.equal(at('verify').col, 1);
    assert.equal(layout.nodes.some(n => n.id === id('health')), false);
  });
  it('never overlaps two nodes in either orientation', () => {
    for (const orientation of ['horizontal', 'vertical'] as const) {
      const placed = place(layout, orientation).nodes;
      for (const a of placed) for (const b of placed) {
        if (a.id >= b.id) continue;
        assert.ok(Math.abs(a.x - b.x) >= 216 || Math.abs(a.y - b.y) >= 62, `${a.symbol.name} overlaps ${b.symbol.name}`);
      }
    }
  });
  it('fits the bands around every node', () => {
    const p = place(layout, 'vertical');
    for (const n of p.nodes) assert.ok(n.x >= p.bounds.x && n.y >= p.bounds.y && n.x + 216 <= p.bounds.x + p.bounds.width);
  });
  it('merges repeated call sites into one edge and routes impact edges forward', () => {
    const merged = layout.edges.find(e => e.source === id('create_session'))!;
    assert.deepEqual(merged.lines, [1, 9]);
    assert.ok(layout.edges.filter(e => e.kind === 'impact').every(e => e.route === 'forward'));
  });
  it('keeps a chain of single callers level so lines stay straight', () => {
    assert.equal(at('require_admin').slot, at('delete_user').slot);
  });
  it('draws one band per column', () => {
    assert.deepEqual(layout.bands.map(b => b.label), ['3 calls away', '2 calls away', 'Calls it directly', 'Selected', 'It calls']);
  });
});

describe('overview layout', () => {
  it('lays callers left of what they call and skips functions with no calls', () => {
    const o = layoutOverview(project);
    const col = (name: string) => o.nodes.find(n => n.id === id(name))!.col;
    assert.ok(col('delete_user') < col('require_admin'));
    assert.ok(col('authenticate') < col('verify'));
    assert.equal(o.nodes.some(n => n.id === id('health')), false);
    assert.equal(o.hidden, 1);
  });
  it('keeps every overview edge to a single row where the graph allows it', () => {
    const o = layoutOverview(project);
    const col = new Map(o.nodes.map(n => [n.id, n.col]));
    assert.ok(o.edges.every(e => col.get(e.target)! - col.get(e.source)! === 1));
  });
});

describe('edge cases', () => {
  it('lays out a selection with callers but nothing it calls', () => {
    const r = relations(project, id('current_user'), 'transitive');
    const onlyCallers = {...project, edges: project.edges.filter(e => e.source !== id('current_user'))};
    const layout = layoutImpact(onlyCallers, id('current_user'), relations(onlyCallers, id('current_user'), 'transitive'));
    assert.ok(r.callers.size > 0 && layout.nodes.length > 1);
    assert.equal(layout.bands.some(b => b.tone === 'callee'), false);
  });
  it('lays out a selection with nothing connected', () => {
    const layout = layoutImpact(project, id('health'), relations(project, id('health'), 'transitive'));
    assert.equal(layout.nodes.length, 1);
  });
});


describe('large graph bounds', () => {
  it('bounds high-fanout callees as well as callers', () => {
    const many = Array.from({length: 400}, (_, i) => sym('many.py', 'helper_' + i, i + 2));
    const root = sym('many.py', 'root', 1);
    const p = {...project, symbols: [root, ...many], edges: many.map(s => ({source: root.id, target: s.id, line: 1}))};
    const layout = layoutImpact(p, root.id, relations(p, root.id, 'transitive'));
    assert.equal(layout.nodes.length, 180);
    assert.equal(layout.hidden, 221);
  });
});
