import { marked, type Token } from 'marked';
import { Fragment, type ReactNode } from 'react';

function tokens(items: Token[], depth = 0): ReactNode {
  if (depth > 20) return null;
  return items.map((item, index) => {
    const children = () =>
      tokens('tokens' in item && Array.isArray(item.tokens) ? item.tokens : [], depth + 1);
    let content: ReactNode = null;
    switch (item.type) {
      case 'heading':
        content = item.depth <= 2 ? <h3>{children()}</h3> : <h4>{children()}</h4>;
        break;
      case 'paragraph':
        content = <p>{children()}</p>;
        break;
      case 'text':
        content = item.tokens ? children() : item.text;
        break;
      case 'escape':
        content = item.text;
        break;
      case 'list': {
        const entries = item.items.map((i: { tokens: Token[] }, j: number) => (
          <li key={j}>{tokens(i.tokens, depth + 1)}</li>
        ));
        content = item.ordered ? <ol>{entries}</ol> : <ul>{entries}</ul>;
        break;
      }
      case 'code':
        content = (
          <pre>
            <code>{item.text}</code>
          </pre>
        );
        break;
      case 'codespan':
        content = <code>{item.text}</code>;
        break;
      case 'strong':
        content = <strong>{children()}</strong>;
        break;
      case 'em':
        content = <em>{children()}</em>;
        break;
      case 'br':
        content = <br />;
        break;
      case 'link': {
        let url: URL | undefined;
        try {
          url = new URL(item.href);
        } catch {
          /* Plain text for relative or invalid links. */
        }
        content =
          url?.protocol === 'https:' && !url.username && !url.password ? (
            <a href={url.href} target="_blank" rel="noopener noreferrer">
              {children()}
            </a>
          ) : (
            children()
          );
        break;
      }
    }
    return <Fragment key={index}>{content}</Fragment>;
  });
}
export function ReleaseNotes({ markdown }: { markdown: string }) {
  return (
    <article className="update-notes">{tokens(marked.lexer(markdown.slice(0, 65536)))}</article>
  );
}
