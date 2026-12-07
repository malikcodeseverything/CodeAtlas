import {useEffect, useRef} from 'react';
import {Download, History, Plus} from 'lucide-react';
import type {Project, Session} from '../types';

type Props = {
  project: Project; sessions: Session[]; session: string | null; open: boolean; busy: boolean; canStartNew: boolean; canExport: boolean;
  onToggle: () => void; onSession: (id: string) => void; onNewConversation: () => void; onExport: () => void;
};

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`;

/** Saved conversations for the open project, newest first. Titles come from each conversation's first request. */
export function ConversationHistory(p: Props) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!p.open) return;
    (list.current?.querySelector('[aria-current="true"]') as HTMLElement | null)?.scrollIntoView({block: 'nearest'});
  }, [p.open]);
  const nameOf = (id?: string | null) => p.project.symbols.find(s => s.id === id)?.name;

  return (
    <>
      <div className="section-heading">
        <h3>Conversation</h3>
        <div className="inline-actions">
          {p.sessions.length > 0 && (
            <button className="icon-button history-toggle" onClick={p.onToggle} aria-expanded={p.open} aria-controls="conversation-history"
              aria-label={`${p.open ? 'Hide' : 'Show'} saved conversations (${p.sessions.length})`} title="Saved conversations">
              <History size={15} /><span className="history-count">{p.sessions.length}</span>
            </button>
          )}
          <button className="icon-button" onClick={p.onNewConversation} disabled={p.busy || !p.canStartNew} aria-label="New conversation" title="New conversation"><Plus size={15} /></button>
          <button className="icon-button" onClick={p.onExport} disabled={!p.canExport} aria-label="Export evidence" title="Export evidence"><Download size={15} /></button>
        </div>
      </div>
      <div className={'history-drawer' + (p.open ? ' is-open' : '')} id="conversation-history" aria-hidden={!p.open}>
        <div className="history-inner">
          <div className="history-list" ref={list} role="list" aria-label="Saved conversations"
            onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); p.onToggle(); } }}>
            {p.sessions.map(s => {
              const first = s.turns[0];
              const active = s.id === p.session;
              const scope = nameOf(first?.selected) || (first?.viewing ? first.viewing.path.split('/').pop() + (first.viewing.kind === 'folder' ? '/' : '') : 'Whole project');
              return (
                <button key={s.id} role="listitem" className="history-item" aria-current={active ? 'true' : undefined}
                  tabIndex={p.open ? 0 : -1} disabled={p.busy} onClick={() => p.onSession(s.id)} title={first?.request}>
                  <span className="history-title">{first?.request || 'Untitled conversation'}</span>
                  <span className="history-meta">{plural(s.turns.length, 'report')}, {scope}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
