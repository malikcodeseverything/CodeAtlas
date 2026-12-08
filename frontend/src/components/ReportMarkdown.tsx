import ReactMarkdown from 'react-markdown';
import type {Components} from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Answers are model output and may be shaped by injected text in an uploaded repository.
// Images would load automatically and could carry data to another site, so they are shown as text.
// Links open in a new tab without sending the page address. Raw HTML is shown as text, never rendered.
const components: Components = {
  img: ({alt}) => <span className="blocked-image">{alt ? `[image not loaded: ${alt}]` : '[image not loaded]'}</span>,
  a: ({node: _node, children, href, title}) => href
    ? <a href={href} title={title} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer">{children}</a>
    : <span>{children}</span>,
};

export function ReportMarkdown({text}: {text: string}) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>;
}
