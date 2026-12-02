export type InlineToken =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; text: string; href: string };

export type MarkdownBlock =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "code"; lang?: string; code: string };

/**
 * Split inline `` `code` ``, `[label](https://...)` (strictly http/https only),
 * and `**bold**` without pulling in a full parser or allowing unsafe protocols.
 */
export function parseInlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  // Match inline code first, then safe http(s) links, then bold.
  const pattern = /(`[^`]+`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "text", text: text.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith("`")) {
      tokens.push({ type: "code", text: raw.slice(1, -1) });
    } else if (match[2] !== undefined && match[3] !== undefined) {
      tokens.push({ type: "link", text: match[2], href: match[3] });
    } else {
      tokens.push({ type: "bold", text: raw.slice(2, -2) });
    }
    lastIndex = match.index + raw.length;
  }
  if (lastIndex < text.length) {
    tokens.push({ type: "text", text: text.slice(lastIndex) });
  }
  return tokens;
}

/**
 * Minimal Markdown block parser for chat/assistant output: headings, fenced
 * code blocks, ordered and unordered lists, and paragraphs.
 */
export function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let paragraph: string[] = [];
  let fence: { lang?: string; lines: string[] } | null = null;

  const flushList = () => {
    if (!list || !list.items.length) return;
    blocks.push({ type: "list", ordered: list.ordered, items: list.items });
    list = null;
  };
  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push({ type: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };
  const flushFence = () => {
    if (!fence) return;
    blocks.push({ type: "code", lang: fence.lang, code: fence.lines.join("\n") });
    fence = null;
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_+-]*)\s*$/);
    if (fence) {
      if (fenceMatch) {
        flushFence();
      } else {
        fence.lines.push(raw);
      }
      continue;
    }
    if (fenceMatch) {
      flushParagraph();
      flushList();
      fence = { lang: fenceMatch[1] || undefined, lines: [] };
      continue;
    }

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
      blocks.push({ type: "heading", text: heading[2] });
      continue;
    }
    if (bullet || numbered) {
      flushParagraph();
      const ordered = Boolean(numbered);
      if (list && list.ordered !== ordered) flushList();
      if (!list) list = { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]);
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushFence();
  flushList();
  flushParagraph();
  return blocks;
}
