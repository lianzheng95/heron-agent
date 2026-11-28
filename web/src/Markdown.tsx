import type { ReactNode } from "react";

/** Split inline `**bold**` and `` `code` `` without pulling in a parser. */
function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    if (token.startsWith("**")) {
      nodes.push(<strong key={`${keyPrefix}-b-${index}`}>{token.slice(2, -2)}</strong>);
    } else {
      nodes.push(<code key={`${keyPrefix}-c-${index}`}>{token.slice(1, -1)}</code>);
    }
    lastIndex = match.index + token.length;
    index += 1;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

/**
 * Minimal Markdown for chat/assistant output: headings, bullet and numbered
 * lists, bold, inline code, paragraphs. Anything else stays literal, which is
 * safer than rendering arbitrary HTML.
 */
export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let list: Array<{ ordered: boolean; content: string }> = [];
  let paragraph: string[] = [];

  const flushList = () => {
    if (!list.length) return;
    const ordered = list[0].ordered;
    const items = list.map((item, index) => (
      <li key={`li-${blocks.length}-${index}`}>{inline(item.content, `li-${blocks.length}-${index}`)}</li>
    ));
    blocks.push(ordered ? <ol key={`ol-${blocks.length}`}>{items}</ol> : <ul key={`ul-${blocks.length}`}>{items}</ul>);
    list = [];
  };
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const body = paragraph.join("\n");
    blocks.push(<p key={`p-${blocks.length}`}>{inline(body, `p-${blocks.length}`)}</p>);
    paragraph = [];
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const heading = line.match(/^(#{1,3})\s+(.*)$/);

    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push(
        <h4 key={`h-${blocks.length}`}>{inline(heading[2], `h-${blocks.length}`)}</h4>,
      );
      continue;
    }
    if (bullet || numbered) {
      flushParagraph();
      list.push({ ordered: Boolean(numbered), content: (bullet ?? numbered)![1] });
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushList();
  flushParagraph();

  return <div className="md">{blocks}</div>;
}
