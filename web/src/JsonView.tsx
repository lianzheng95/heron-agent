import type { ReactNode } from "react";

const TOKEN_RE = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

function tokenize(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  TOKEN_RE.lastIndex = 0;

  for (let match = TOKEN_RE.exec(text); match; match = TOKEN_RE.exec(text)) {
    if (match.index > last) {
      nodes.push(<span key={key++}>{text.slice(last, match.index)}</span>);
    }
    if (match[1]) {
      if (match[2]) {
        nodes.push(
          <span key={key++} className="json-key">
            {match[1]}
          </span>,
        );
        nodes.push(
          <span key={key++} className="json-punct">
            {match[2]}
          </span>,
        );
      } else {
        nodes.push(
          <span key={key++} className="json-string">
            {match[1]}
          </span>,
        );
      }
    } else if (match[3]) {
      nodes.push(
        <span key={key++} className="json-literal">
          {match[3]}
        </span>,
      );
    } else if (match[4]) {
      nodes.push(
        <span key={key++} className="json-number">
          {match[4]}
        </span>,
      );
    }
    last = TOKEN_RE.lastIndex;
  }

  if (last < text.length) nodes.push(<span key={key++}>{text.slice(last)}</span>);
  return nodes;
}

export function JsonView({ value, className = "" }: { value: unknown; className?: string }) {
  const text = JSON.stringify(value, null, 2) ?? "undefined";
  return <pre className={`json-view ${className}`.trim()}>{tokenize(text)}</pre>;
}
