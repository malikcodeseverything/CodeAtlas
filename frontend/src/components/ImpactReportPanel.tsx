import {useEffect, useRef, useState} from 'react';
import type {ComponentProps, ReactNode} from 'react';
import {ArrowDown, LoaderCircle} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {CodeEvidence} from './CodeEvidence';
import {QueryComposer} from './QueryComposer';
import {ConversationHistory} from './ConversationHistory';
import {useThreadScroll} from '../threadScroll';
import {usePrefersReducedMotion} from '../motion';
import {isTest} from '../types';
import type {Depth, Project, Relations, Session, SymbolInfo, Turn} from '../types';

type Props = {
  project: Project | null; selected: string; relations: Relations; depth: Depth;
  onSelect: (id: string) => void;
  turns: Turn[]; pending: string | null; sessions: Session[]; session: string | null;
  onSession: (id: string) => void; onNewConversation: () => void; onExport: () => void; busy: boolean;
  composer: ComponentProps<typeof QueryComposer>;
  /** What the project map or file level shows above the conversation; the symbol level uses its own sections. */
  context?: ReactNode;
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
  const scroller = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [historyChoice, setHistoryChoice] = useState<boolean | null>(null);
  useEffect(() => setHistoryChoice(null), [p.project?.id]);
  const historyOpen = historyChoice ?? (!p.session && !p.turns.length && !p.pending && p.sessions.length > 0);
  const thread = useThreadScroll({
    scroller, pending: p.pending, turnCount: p.turns.length, reducedMotion,
    conversationKey: `${p.project?.id || ''}|${p.session || 'new'}`,
  });
  const unresolvedNearby = p.project
    ? p.project.unresolved.filter(u => u.source === p.selected || p.relations.callers.has(u.source)).length
    : 0;

  return (
    <aside className="report-pane" aria-label="Report">
      <div className="pane-heading"><h2>Report</h2></div>
      <div className="report-body">
      <div className="report-scroll" ref={scroller} tabIndex={-1}>
        {p.context ?? (<>
        {p.project && (
          <section className="scope">
            {chosen ? <>
              <h3><code>{chosen.name}</code></h3>
              <p className="scope-location">{chosen.file}:{chosen.line}</p>
            </> : <>
              <h3>Whole project</h3>
              <p className="scope-location">Pick a function to see what depends on it.</p>
            </>}
          </section>
        )}

        {chosen && p.relations.affected.length > 0 && (
          <details className="dependents">
            <summary>{summary(p.relations, p.depth)}</summary>
            {p.relations.tests.length > 0 && (
              <label className="check"><input type="checkbox" checked={includeTests} onChange={e => setIncludeTests(e.target.checked)} />Include tests</label>
            )}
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
          </details>
        )}

        <CodeEvidence symbol={chosen} />
        </>)}

        {p.project && (
          <section className="conversation">
            <ConversationHistory project={p.project} sessions={p.sessions} session={p.session} open={historyOpen} busy={p.busy}
              canStartNew={!!(p.turns.length || p.session)} canExport={p.turns.length > 0}
              onToggle={() => setHistoryChoice(!historyOpen)}
              onSession={id => { setHistoryChoice(false); p.onSession(id); }}
              onNewConversation={() => { setHistoryChoice(false); p.onNewConversation(); }} onExport={p.onExport} />
            {!p.turns.length && !p.pending && (
              <p className="quiet-note">Describe a change below to get a report.</p>
            )}
            {p.turns.map((turn, i) => (
              <article className={'turn' + (thread.fresh === i ? ' is-fresh' : '')} key={i} ref={thread.turnRef(i)}>
                <header className="turn-header">
                  <span className="turn-label">{i === 0 ? 'First report' : `Refinement ${i}`}</span>
                  <span className="quiet">{nameOf(turn.selected) || (turn.viewing ? turn.viewing.path.split('/').pop() + (turn.viewing.kind === 'folder' ? '/' : '') : 'Whole project')}</span>
                </header>
                <p className="turn-request">{turn.request}</p>
                <div className="report-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.answer}</ReactMarkdown></div>
                <details className="execution">
                  <summary>Evidence: {plural(turn.evidence.length, 'retrieved passage')}, {plural(turn.tools.length, 'tool call')}</summary>
                  {turn.evidence.length > 0 && <h5>Retrieved passages</h5>}
                  {turn.evidence.map((e, j) => (
                    <details key={j}><summary><code>{e.file}:{e.line}</code> {e.language && e.language !== 'Python' && <span className="lang-tag">{e.language}</span>} <span className="quiet">similarity {e.score.toFixed(2)}</span></summary><pre>{e.source}</pre></details>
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
              <article className="turn pending" ref={thread.pendingRef}>
                <header className="turn-header"><span className="turn-label">{p.turns.length ? `Refinement ${p.turns.length}` : 'First report'}</span></header>
                <p className="turn-request">{p.pending}</p>
                <p className="pending-status"><LoaderCircle size={14} className="spinning" aria-hidden="true" />Retrieving source, then waiting for Gemini. This can take up to a minute.</p>
              </article>
            )}
          </section>
        )}

        {p.project && p.project.warnings.length > 0 && (
          <details className="report-footnotes"><summary>{plural(p.project.warnings.length, 'file')} couldn’t be parsed</summary>{p.project.warnings.map((w, i) => <p key={i}><code>{w}</code></p>)}</details>
        )}
      </div>
      {thread.unseen !== null && (
        <button className="jump-latest" onClick={thread.jumpToUnseen}><ArrowDown size={14} aria-hidden="true" />New response</button>
      )}
      </div>
      <p className="visually-hidden" role="status" aria-live="polite">{thread.announcement}</p>
      <QueryComposer {...p.composer} />
    </aside>
  );
}
