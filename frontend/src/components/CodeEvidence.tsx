import {useEffect, useState} from 'react';
import type {SymbolInfo} from '../types';

const KEYWORDS = 'def|class|return|if|elif|else|for|while|with|as|not|and|or|is|raise|try|except|finally|from|import|assert|in|async|await|yield|lambda|pass|True|False|None';
const TOKENS = new RegExp(`("[^"\\n]*"|'[^'\\n]*'|#[^\\n]*|\\b(?:${KEYWORDS})\\b|\\b\\d+\\b)`, 'g');
const KEYWORD = new RegExp(`^(?:${KEYWORDS})$`);

function highlight(line: string) {
  return line.split(TOKENS).map((text, i) => {
    const kind = /^["']/.test(text) ? 'string' : text.startsWith('#') ? 'comment' : KEYWORD.test(text) ? 'keyword' : /^\d+$/.test(text) ? 'number' : '';
    return <span key={i} className={kind ? 'syntax-' + kind : undefined}>{text}</span>;
  });
}

/** The selected function's source, exactly as parsed. Collapsed by default to keep the report short. */
export function CodeEvidence({symbol}: {symbol: SymbolInfo | undefined}) {
  const [open, setOpen] = useState(false);
  const [visibleLines, setVisibleLines] = useState(200);
  useEffect(() => setVisibleLines(200), [symbol?.id]);
  if (!symbol) return null;
  const lines = symbol.source.split('\n');
  return (
    <details className="source-block" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>Source <span className="quiet">{symbol.file}, lines {symbol.line} to {symbol.end_line}</span></summary>
      {open && <><pre className="code-evidence"><code>{lines.slice(0, visibleLines).map((line, i) => (
        <span key={i} className="code-line"><span className="line-number">{symbol.line + i}</span><span>{highlight(line.slice(0, 2000))}{line.length > 2000 && <span className="quiet"> [line truncated after 2,000 characters]</span>}</span></span>
      ))}</code></pre>{lines.length > visibleLines && <button className="link-button" onClick={() => setVisibleLines(n => n + 200)}>Show next 200 lines ({lines.length - visibleLines} remaining)</button>}</>}
    </details>
  );
}
