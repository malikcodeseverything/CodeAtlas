import {useState} from 'react';
import type {ComponentProps} from 'react';
import {Download, LoaderCircle, Plus} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {CodeEvidence} from './CodeEvidence';
import {QueryComposer} from './QueryComposer';
import {isTest} from '../types';
import type {Depth, Project, Relations, Session, SymbolInfo, Turn} from '../types';

type Props = {
  project: Project | null; selected: string; relations: Relations; depth: Depth;
  onSelect: (id: string) => void;
  turns: Turn[]; pending: string | null; sessions: Session[]; session: string | null;
  onSession: (id: string) => void; onNewConversation: () => void; onExport: () => void; busy: boolean;
  composer: ComponentProps<typeof QueryComposer>;
};

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const distanceLabel = (d: number) => (d === 1 ? 'Calls it directly' : `${d} calls away`);

function summary(rel: Relations, depth: Depth) {
  const n = rel.affected.length;
  if (!n) return 'Nothing in this project calls it.';
  const verb = depth === 'direct' ? (n === 1 ? 'calls it directly' : 'call it directly') : (n === 1 ? 'depends on it' : 'depend on it');
  let text = `${plural(n, 'function')} in ${plural(rel.files.size, 'file')} ${verb}`;
  if (depth === 'transitive' && rel.direct.length !== n) text += `, ${rel.direct.length} of them directly`;
  text += '.';
  if (rel.tests.length) text += ` ${rel.tests.length} ${rel.tests.length === 1 ? 'is a test' : 'are tests'}.`;
  return text;
}

export function ImpactReportPanel(p: Props) {
  const [includeTests, setIncludeTests] = useState(true);
  const chosen = p.project?.symbols.find(s => s.id === p.selected);
  const nameOf = (id?: string | null) => p.project?.symbols.find(s => s.id === id)?.name;
  const listed = p.relations.affected.filter(s => includeTests || !isTest(s));
  const groups = new Map<number, SymbolInfo[]>();
  for (const s of listed) {
    const d = p.relations.callers.get(s.id)!;
    (groups.get(d) || groups.set(d, []).get(d)!).push(s);
  }
  const unresolvedNearby = p.project
    ? p.project.unresolved.filter(u => u.source === p.selected || p.relations.callers.has(u.source)).length
    : 0;

  return (
    <aside className="report-pane" aria-label="Report">
      <div className="pane-heading"><h2>Report</h2></div>
      <div className="report-scroll">
        {p.project && (
          <section className="scope">
            {chosen ? <>
              <h3><code>{chosen.name}</code></h3>
              <p className="scope-location">{chosen.file}, lines {chosen.line} to {chosen.end_line}</p>
              <p className="scope-summary">{summary(p.relations, p.depth)} These links come from static analysis; nothing has been run.</p>
            </> : <>
              <h3>Whole project</h3>
              <p className="scope-summary">Questions are answered from source retrieved across the project. Pick a function to see what depends on it.</p>
            </>}
          </section>
        )}

        {chosen && p.relations.affected.length > 0 && (
          <section className="dependents">
            <div className="section-heading">
              <h3>Depends on it</h3>
              {p.relations.tests.length > 0 && (
                <label className="check"><input type="checkbox" checked={includeTests} onChange={e => setIncludeTests(e.target.checked)} />Include tests</label>
              )}
            </div>
            {[...groups].map(([d, symbols]) => (
              <div key={d} className={`dependent-group d${Math.min(d, 3)}`}>
                <h4>{distanceLabel(d)} <span className="quiet">{symbols.length}</span></h4>
                {symbols.map(s => (
                  <button key={s.id} className="dependent-row" onClick={() => p.onSelect(s.id)}>
                    <span className="dependent-name">{s.qualified_name}{isTest(s) && <span className="node-tag">test</span>}</span>
                    <span className="dependent-location">{s.file}:{s.line}</span>
                  </button>
                ))}
              </div>
            ))}
            {unresolvedNearby > 0 && (
              <p className="caution">{plural(unresolvedNearby, 'call')} inside these functions couldn’t be resolved, so some callers may be missing.</p>
            )}
          </section>
        )}

        <CodeEvidence symbol={chosen} />

        {p.project && (
          <section className="conversation">
            <div className="section-heading">
              <h3>Conversation</h3>
              <div className="inline-actions">
                <button className="button small" onClick={p.onNewConversation} disabled={p.busy || (!p.turns.length && !p.session)}><Plus size={13} aria-hidden="true" />New</button>
                <button className="button small" onClick={p.onExport} disabled={!p.turns.length}><Download size={13} aria-hidden="true" />Export evidence</button>
              </div>
            </div>
            {p.sessions.length > 0 && (
              <select className="session-select" aria-label="Saved conversations" value={p.session || ''} disabled={p.busy} onChange={e => p.onSession(e.target.value)}>
                <option value="">New conversation</option>
                {p.sessions.map(s => <option key={s.id} value={s.id}>{s.turns[0]?.request.slice(0, 64) || 'Untitled'}</option>)}
              </select>
            )}
            {!p.turns.length && !p.pending && (
              <p className="quiet-note">Describe a change below. The first report uses your preferences, retrieved source and the call graph; follow-ups refine it with the conversation so far.</p>
            )}
            {p.turns.map((turn, i) => (
              <article className="turn" key={i}>
                <header className="turn-header">
                  <span className="turn-label">{i === 0 ? 'First report' : `Refinement ${i}`}</span>
                  <span className="quiet">{nameOf(turn.selected) ? `about ${nameOf(turn.selected)}, ` : ''}{turn.model}</span>
                </header>
                <p className="turn-request">{turn.request}</p>
                <div className="report-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.answer}</ReactMarkdown></div>
                <details className="execution">
                  <summary>Evidence: {plural(turn.evidence.length, 'retrieved passage')}, {plural(turn.tools.length, 'tool call')}</summary>
                  {turn.evidence.length > 0 && <h5>Retrieved passages</h5>}
                  {turn.evidence.map((e, j) => (
                    <details key={j}><summary><code>{e.file}:{e.line}</code> <span className="quiet">similarity {e.score.toFixed(2)}</span></summary><pre>{e.source}</pre></details>
                  ))}
                  {turn.tools.length > 0 && <h5>Tool calls chosen by the model</h5>}
                  {turn.tools.map((t, j) => (
                    <details key={j}><summary><code>{t.name}</code></summary><pre>{JSON.stringify(t.arguments, null, 2)}{'\n\n'}{t.result}</pre></details>
                  ))}
                  <h5>Prompts sent</h5>
                  <details><summary>System prompt</summary><pre>{turn.system_prompt}</pre></details>
                  <details><summary>User prompt</summary><pre>{turn.user_prompt}</pre></details>
                </details>
              </article>
            ))}
            {p.pending && (
              <article className="turn pending" aria-live="polite">
                <header className="turn-header"><span className="turn-label">{p.turns.length ? `Refinement ${p.turns.length}` : 'First report'}</span></header>
                <p className="turn-request">{p.pending}</p>
                <p className="pending-status"><LoaderCircle size={14} className="spinning" aria-hidden="true" />Retrieving source, then waiting for Gemini. This can take up to a minute.</p>
              </article>
            )}
          </section>
        )}

        {p.project && (
          <footer className="report-footnotes">
            <p>{p.project.limitations}</p>
            {p.project.warnings.length > 0 && (
              <details><summary>{plural(p.project.warnings.length, 'file')} couldn’t be parsed</summary>{p.project.warnings.map((w, i) => <p key={i}><code>{w}</code></p>)}</details>
            )}
          </footer>
        )}
      </div>
      <QueryComposer {...p.composer} />
    </aside>
  );
}
