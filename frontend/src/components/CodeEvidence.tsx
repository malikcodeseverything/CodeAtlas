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
  if (!symbol) return null;
  const lines = symbol.source.split('\n');
  return (
    <details className="source-block">
      <summary>Source <span className="quiet">{symbol.file}, lines {symbol.line} to {symbol.end_line}</span></summary>
      <pre className="code-evidence"><code>{lines.map((line, i) => (
        <span key={i} className="code-line"><span className="line-number">{symbol.line + i}</span><span>{highlight(line)}</span></span>
      ))}</code></pre>
    </details>
  );
}
