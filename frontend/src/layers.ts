/**
 * Architectural layers, guessed from file and folder names. No model is involved, so the guess is instant,
 * repeatable and explainable: every layer comes from a naming rule listed below.
 */
export type Layer = 'api' | 'service' | 'data' | 'ui' | 'config' | 'util' | 'test';

export const LAYERS: {id: Layer; label: string; hint: string}[] = [
  {id: 'api', label: 'API & routes', hint: 'routes, api, views, endpoints, controllers, handlers, urls'},
  {id: 'service', label: 'Services & core', hint: 'services, core, domain, logic, tasks, workers'},
  {id: 'data', label: 'Data & models', hint: 'models, schemas, db, crud, repositories, migrations'},
  {id: 'ui', label: 'UI', hint: 'components, pages, templates, static, frontend'},
  {id: 'config', label: 'Config & setup', hint: 'config, settings, setup, constants, entry points'},
  {id: 'util', label: 'Utilities', hint: 'utils, helpers, common, lib, compat'},
  {id: 'test', label: 'Tests', hint: 'tests, test_*.py, *_test.py, conftest.py'},
];

// Checked in order: the first rule that matches a path part wins, so tests beat everything else.
const RULES: [Layer, RegExp][] = [
  ['test', /^(tests?|testing|__tests__|spec|specs|conftest\.py|test_.*|.*_tests?\.py|.*\.(test|spec)\.[jt]sx?)$/],
  ['api', /^(api|apis|routes?|routers?|views?|endpoints?|controllers?|handlers?|resources|urls\.py|routes?\.py|views\.py|api\.py|endpoints\.py|server\.py|app\.py|wsgi\.py|asgi\.py)$/],
  ['data', /^(models?|schemas?|db|database|migrations|alembic|crud|repositories|repository|dao|orm|entities|serializers?|models\.py|schemas?\.py|crud\.py|db\.py|database\.py|tables\.py)$/],
  ['ui', /^(ui|components?|pages|templates|static|frontend|client|widgets|layouts?|styles?|assets|cli\.py|cli)$/],
  ['config', /^(config|configs|conf|settings|setup\.py|settings\.py|config\.py|constants\.py|__main__\.py|__version__\.py|main\.py|manage\.py|env\.py)$/],
  ['util', /^(utils?|helpers?|common|lib|libs|shared|tools|compat|_compat|compat\.py|_compat\.py|utils\.py|_utils\.py|helpers\.py|exceptions\.py|errors\.py|types\.py|_types\.py|typing\.py)$/],
  ['service', /^(services?|core|domain|logic|business|managers?|workers?|tasks|jobs|engine|pipeline|services?\.py|adapters?\.py|auth\.py|security\.py)$/],
];

/** The layer for a file or folder path, or null when no naming rule says anything about it. */
export function layerOf(path: string): Layer | null {
  const parts = path.toLowerCase().split('/').filter(Boolean);
  // The file name speaks first, then its folders from the nearest outwards.
  for (const part of [...parts].reverse()) {
    for (const [layer, rule] of RULES) if (rule.test(part)) return layer;
  }
  return null;
}

/** Files per layer, in legend order, with the unclassified count last. */
export function layerCounts(paths: string[]) {
  const counts = new Map<Layer | null, number>();
  for (const path of paths) {
    const layer = layerOf(path);
    counts.set(layer, (counts.get(layer) || 0) + 1);
  }
  return {
    layers: LAYERS.filter(l => counts.has(l.id)).map(l => ({...l, count: counts.get(l.id)!})),
    other: counts.get(null) || 0,
  };
}
