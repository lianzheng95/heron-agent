export interface DiffPart {
  type: "same" | "add" | "remove";
  text: string;
}

/** Tokenize into CJK characters, words, whitespace and punctuation. */
function tokenize(text: string): string[] {
  return text.match(/[\u4e00-\u9fff]|[A-Za-z0-9_]+|\s+|[^\s]/gu) ?? [];
}

const MAX_LCS_CELLS = 500_000;

/**
 * Minimal LCS diff between two intent versions. Strips matching prefix/suffix
 * tokens first and falls back to a coarse block diff when the changed core
 * exceeds MAX_LCS_CELLS so large texts can never OOM or freeze the UI.
 */
export function diffWords(previous: string, current: string): DiffPart[] {
  const before = tokenize(previous);
  const after = tokenize(current);
  if (!before.length && !after.length) return [];
  if (previous === current) return [{ type: "same", text: previous }];

  let prefix = 0;
  const maxPrefix = Math.min(before.length, after.length);
  while (prefix < maxPrefix && before[prefix] === after[prefix]) prefix += 1;

  let suffix = 0;
  const maxSuffix = Math.min(before.length - prefix, after.length - prefix);
  while (suffix < maxSuffix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) {
    suffix += 1;
  }

  const midBefore = before.slice(prefix, before.length - suffix);
  const midAfter = after.slice(prefix, after.length - suffix);

  const parts: DiffPart[] = [];
  const push = (type: DiffPart["type"], text: string) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.type === type) last.text += text;
    else parts.push({ type, text });
  };

  if (prefix > 0) push("same", before.slice(0, prefix).join(""));

  const rows = midBefore.length + 1;
  const cols = midAfter.length + 1;
  if (rows * cols > MAX_LCS_CELLS) {
    if (midBefore.length) push("remove", midBefore.join(""));
    if (midAfter.length) push("add", midAfter.join(""));
  } else {
    const table = new Int32Array(rows * cols);
    for (let i = midBefore.length - 1; i >= 0; i -= 1) {
      for (let j = midAfter.length - 1; j >= 0; j -= 1) {
        table[i * cols + j] =
          midBefore[i] === midAfter[j]
            ? table[(i + 1) * cols + j + 1] + 1
            : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
      }
    }

    let i = 0;
    let j = 0;
    while (i < midBefore.length && j < midAfter.length) {
      if (midBefore[i] === midAfter[j]) {
        push("same", midBefore[i]);
        i += 1;
        j += 1;
      } else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) {
        push("remove", midBefore[i]);
        i += 1;
      } else {
        push("add", midAfter[j]);
        j += 1;
      }
    }
    while (i < midBefore.length) {
      push("remove", midBefore[i]);
      i += 1;
    }
    while (j < midAfter.length) {
      push("add", midAfter[j]);
      j += 1;
    }
  }

  if (suffix > 0) push("same", before.slice(before.length - suffix).join(""));
  return parts;
}
