export interface DiffPart {
  type: "same" | "add" | "remove";
  text: string;
}

/** Tokenize into CJK characters, words, whitespace and punctuation. */
function tokenize(text: string): string[] {
  return text.match(/[\u4e00-\u9fff]|[A-Za-z0-9_]+|\s+|[^\s]/gu) ?? [];
}

/**
 * Minimal LCS diff between two intent versions. Intents are bookkeeping text
 * (hundreds of tokens), so the quadratic table is fine and keeps the result
 * precise enough for a highlighted inline comparison.
 */
export function diffWords(previous: string, current: string): DiffPart[] {
  const before = tokenize(previous);
  const after = tokenize(current);
  if (!before.length && !after.length) return [];
  if (previous === current) return [{ type: "same", text: previous }];

  const rows = before.length + 1;
  const cols = after.length + 1;
  const table = new Int32Array(rows * cols);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i * cols + j] =
        before[i] === after[j]
          ? table[(i + 1) * cols + j + 1] + 1
          : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
    }
  }

  const parts: DiffPart[] = [];
  const push = (type: DiffPart["type"], text: string) => {
    const last = parts[parts.length - 1];
    if (last && last.type === type) last.text += text;
    else parts.push({ type, text });
  };

  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      push("same", before[i]);
      i += 1;
      j += 1;
    } else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) {
      push("remove", before[i]);
      i += 1;
    } else {
      push("add", after[j]);
      j += 1;
    }
  }
  while (i < before.length) {
    push("remove", before[i]);
    i += 1;
  }
  while (j < after.length) {
    push("add", after[j]);
    j += 1;
  }
  return parts;
}
