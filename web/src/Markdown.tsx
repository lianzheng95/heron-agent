import type { ReactNode } from "react";
import { parseInlineTokens, parseMarkdownBlocks } from "./markdown-model.js";

function inline(text: string, keyPrefix: string): ReactNode[] {
  return parseInlineTokens(text).map((token, index) => {
    if (token.type === "bold") return <strong key={`${keyPrefix}-b-${index}`}>{token.text}</strong>;
    if (token.type === "code") return <code key={`${keyPrefix}-c-${index}`}>{token.text}</code>;
    if (token.type === "link") {
      return (
        <a key={`${keyPrefix}-l-${index}`} href={token.href} target="_blank" rel="noreferrer noopener">
          {token.text}
        </a>
      );
    }
    return token.text;
  });
}

/**
 * Minimal Markdown for chat/assistant output: headings, fenced code blocks,
 * bullet and numbered lists, bold, inline code, safe http(s) links, paragraphs.
 * Anything else stays literal, which is safer than rendering arbitrary HTML.
 */
export function Markdown({ text }: { text: string }) {
  const blocks = parseMarkdownBlocks(text).map((block, blockIndex) => {
    if (block.type === "heading") {
      return <h4 key={`h-${blockIndex}`}>{inline(block.text, `h-${blockIndex}`)}</h4>;
    }
    if (block.type === "code") {
      return (
        <pre key={`pre-${blockIndex}`} className="md-code" data-lang={block.lang || undefined}>
          <code>{block.code}</code>
        </pre>
      );
    }
    if (block.type === "paragraph") {
      return <p key={`p-${blockIndex}`}>{inline(block.text, `p-${blockIndex}`)}</p>;
    }
    const items = block.items.map((item, itemIndex) => (
      <li key={`li-${blockIndex}-${itemIndex}`}>{inline(item, `li-${blockIndex}-${itemIndex}`)}</li>
    ));
    return block.ordered ? (
      <ol key={`ol-${blockIndex}`}>{items}</ol>
    ) : (
      <ul key={`ul-${blockIndex}`}>{items}</ul>
    );
  });

  return <div className="md">{blocks}</div>;
}
