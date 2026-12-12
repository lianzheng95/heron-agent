/**
 * 代码块语法高亮（零依赖的轻量词法扫描器）。
 *
 * 只为「在线文档代码块 + HTML 导出」服务：把代码切成 7 类 token
 * （plain / keyword / string / comment / number / function / symbol），
 * 不做语义分析，也不追求编译器级正确性——注释、字符串、数字、关键字、
 * 函数名与符号的常见形态已经足够覆盖飞书代码块的观感。
 *
 * 纯函数、不碰 DOM；服务端 HTML 导出与前端编辑器共用**同一套** token
 * 规则（前端有一份逐行等价的 `highlight.ts`，测试会断言两边 token 流一致）。
 *
 * 安全：所有 HTML 输出都先转义再包 `<span>`；token 文本永远来自输入代码，
 * 因此不会把 `<script>` 注入导出文件。
 */

export type CodeTokenType = "plain" | "keyword" | "string" | "comment" | "number" | "function" | "symbol";

export interface CodeToken {
  type: CodeTokenType;
  text: string;
}

/** 参与高亮的代码长度上限（与 model.ts 的单块文本上限一致）。 */
export const MAX_CODE_HIGHLIGHT = 20_000;

/** 支持的语言（代码块顶部下拉选项）。缺省 `text` 表示不高亮。 */
export const CODE_LANGUAGES = [
  "text",
  "typescript",
  "javascript",
  "json",
  "python",
  "bash",
  "sql",
  "html",
  "css",
  "go",
  "rust",
  "java",
  "c",
  "cpp",
  "yaml",
  "markdown",
  "xml",
] as const;

export type CodeLanguage = (typeof CODE_LANGUAGES)[number];

/** 常见别名 → 规范语言名；未知语言回退 `text`（纯文本，不高亮）。 */
const LANGUAGE_ALIASES: Record<string, CodeLanguage> = {
  text: "text",
  plain: "text",
  plaintext: "text",
  txt: "text",
  typescript: "typescript",
  ts: "typescript",
  tsx: "typescript",
  javascript: "javascript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  node: "javascript",
  json: "json",
  jsonc: "json",
  python: "python",
  py: "python",
  python3: "python",
  bash: "bash",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  sql: "sql",
  mysql: "sql",
  postgres: "sql",
  postgresql: "sql",
  sqlite: "sql",
  html: "html",
  htm: "html",
  css: "css",
  scss: "css",
  less: "css",
  go: "go",
  golang: "go",
  rust: "rust",
  rs: "rust",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  "c++": "cpp",
  cc: "cpp",
  hpp: "cpp",
  yaml: "yaml",
  yml: "yaml",
  markdown: "markdown",
  md: "markdown",
  mdx: "markdown",
  xml: "xml",
  svg: "xml",
};

/** 规范化语言名：大小写/别名收敛，未知语言回退 `text`。 */
export function normalizeCodeLanguage(value: unknown): CodeLanguage {
  if (typeof value !== "string") return "text";
  const key = value.trim().toLowerCase();
  return LANGUAGE_ALIASES[key] ?? "text";
}

/** 是否是需要语法高亮的语言（text 不高亮）。 */
export function isHighlightLanguage(value: unknown): boolean {
  return normalizeCodeLanguage(value) !== "text";
}

// ---------------------------------------------------------------- keywords

const JS_KEYWORDS = [
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "do", "switch", "case",
  "break", "continue", "new", "class", "extends", "implements", "interface", "type", "enum", "import",
  "export", "from", "default", "as", "async", "await", "try", "catch", "finally", "throw", "typeof",
  "instanceof", "in", "of", "delete", "void", "yield", "static", "public", "private", "protected",
  "readonly", "abstract", "declare", "namespace", "module", "require", "this", "super", "null",
  "undefined", "true", "false", "satisfies", "keyof", "infer", "never", "unknown", "any", "string",
  "number", "boolean", "bigint", "symbol", "object",
];

const GO_KEYWORDS = [
  "func", "package", "import", "const", "var", "type", "struct", "interface", "map", "chan", "go",
  "defer", "return", "if", "else", "for", "range", "switch", "case", "break", "continue", "goto",
  "fallthrough", "select", "default", "nil", "true", "false", "make", "new", "len", "cap", "append",
  "string", "int", "int64", "float64", "bool", "byte", "rune", "error",
];

const RUST_KEYWORDS = [
  "fn", "let", "mut", "const", "static", "struct", "enum", "trait", "impl", "use", "mod", "pub",
  "crate", "self", "super", "return", "if", "else", "loop", "while", "for", "match", "break",
  "continue", "move", "ref", "as", "where", "unsafe", "async", "await", "dyn", "box", "true",
  "false", "Some", "None", "Ok", "Err", "String", "str", "usize", "u8", "u32", "u64", "i32", "i64",
  "f32", "f64", "bool", "vec", "Vec",
];

const JAVA_KEYWORDS = [
  "public", "private", "protected", "class", "interface", "extends", "implements", "static", "final",
  "void", "int", "long", "double", "float", "char", "boolean", "byte", "short", "new", "return",
  "if", "else", "for", "while", "do", "switch", "case", "break", "continue", "try", "catch",
  "finally", "throw", "throws", "import", "package", "this", "super", "null", "true", "false",
  "instanceof", "abstract", "synchronized", "volatile", "transient", "native", "enum", "record", "var",
];

const C_KEYWORDS = [
  "int", "char", "float", "double", "void", "long", "short", "unsigned", "signed", "struct",
  "union", "enum", "typedef", "static", "extern", "const", "volatile", "return", "if", "else",
  "for", "while", "do", "switch", "case", "break", "continue", "goto", "sizeof", "NULL", "true",
  "false",
];

const CPP_KEYWORDS = [
  ...C_KEYWORDS,
  "class", "public", "private", "protected", "namespace", "template", "typename", "using", "new",
  "delete", "virtual", "override", "constexpr", "auto", "nullptr", "try", "catch", "throw", "std",
  "string", "vector", "bool",
];

const PYTHON_KEYWORDS = [
  "def", "class", "return", "if", "elif", "else", "for", "while", "in", "not", "and", "or", "is",
  "None", "True", "False", "lambda", "pass", "break", "continue", "import", "from", "as", "with",
  "try", "except", "finally", "raise", "yield", "global", "nonlocal", "async", "await", "del",
  "assert", "print", "self", "int", "str", "float", "bool", "list", "dict", "set", "tuple",
];

const BASH_KEYWORDS = [
  "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac",
  "function", "in", "select", "return", "break", "continue", "export", "local", "readonly",
  "shift", "exec", "trap", "set", "unset", "echo", "source", "alias", "cd", "read",
];

const SQL_KEYWORDS = [
  "select", "from", "where", "insert", "into", "values", "update", "set", "delete", "create",
  "table", "alter", "drop", "index", "view", "join", "left", "right", "inner", "outer", "on", "as",
  "group", "by", "order", "having", "limit", "offset", "distinct", "union", "all", "and", "or",
  "not", "null", "is", "in", "like", "between", "exists", "case", "when", "then", "else", "end",
  "primary", "key", "foreign", "references", "default", "unique", "check", "constraint", "asc",
  "desc", "count", "sum", "avg", "min", "max", "true", "false",
];

const JSON_KEYWORDS = ["true", "false", "null"];

const YAML_KEYWORDS = ["true", "false", "null", "yes", "no", "on", "off", "~"];

interface GenericConfig {
  keywords: Set<string>;
  caseInsensitiveKeywords?: boolean;
  lineComments: string[];
  blockComment?: [string, string];
  quotes: string[];
  tripleQuotes?: boolean;
  /** `#` 只有在行首或空白后才是注释（YAML / bash 的 `#` 在字符串外的语义）。 */
  hashComment?: boolean;
  /** YAML 风格 `key:` 的键名识别。 */
  yamlKeys?: boolean;
  /** bash 风格 `$VAR` / `${...}` 标记为函数名色。 */
  dollarVars?: boolean;
  /** CSS 风格 `prop:` 的属性名识别。 */
  cssProperties?: boolean;
  numberPattern?: RegExp;
}

const DEFAULT_NUMBER = /^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/;

const GENERIC_CONFIGS: Record<string, GenericConfig> = {
  typescript: { keywords: new Set(JS_KEYWORDS), lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"', "'", "`"] },
  javascript: { keywords: new Set(JS_KEYWORDS), lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"', "'", "`"] },
  json: { keywords: new Set(JSON_KEYWORDS), lineComments: [], quotes: ['"'] },
  python: { keywords: new Set(PYTHON_KEYWORDS), lineComments: ["#"], quotes: ['"', "'"], tripleQuotes: true },
  bash: {
    keywords: new Set(BASH_KEYWORDS),
    lineComments: ["#"],
    hashComment: true,
    quotes: ['"', "'"],
    dollarVars: true,
  },
  sql: {
    keywords: new Set(SQL_KEYWORDS),
    caseInsensitiveKeywords: true,
    lineComments: ["--"],
    blockComment: ["/*", "*/"],
    quotes: ["'", '"'],
  },
  go: { keywords: new Set(GO_KEYWORDS), lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"', "'", "`"] },
  rust: { keywords: new Set(RUST_KEYWORDS), lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"'] },
  java: { keywords: new Set(JAVA_KEYWORDS), lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"', "'"] },
  c: { keywords: new Set(C_KEYWORDS), lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"', "'"] },
  cpp: { keywords: new Set(CPP_KEYWORDS), lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"', "'"] },
  yaml: {
    keywords: new Set(YAML_KEYWORDS),
    caseInsensitiveKeywords: true,
    lineComments: ["#"],
    quotes: ['"', "'"],
    hashComment: true,
    yamlKeys: true,
  },
  css: {
    keywords: new Set([
      "important", "media", "import", "keyframes", "from", "to", "root", "supports", "font-face",
      "calc", "var", "rgba", "rgb", "hsl", "hsla", "url", "display", "position", "color", "background",
      "margin", "padding", "border", "flex", "grid", "width", "height", "font", "transform",
    ]),
    lineComments: [],
    blockComment: ["/*", "*/"],
    quotes: ['"', "'"],
    cssProperties: true,
  },
};

// ---------------------------------------------------------------- scanners

const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[A-Za-z0-9_$]/;

function pushToken(tokens: CodeToken[], type: CodeTokenType, text: string): void {
  if (!text) return;
  const previous = tokens[tokens.length - 1];
  if (previous && previous.type === type) previous.text += text;
  else tokens.push({ type, text });
}

function readQuoted(code: string, start: number, quote: string, triple: boolean): number {
  const fence = triple && code.startsWith(quote.repeat(3), start) ? quote.repeat(3) : quote;
  let index = start + fence.length;
  while (index < code.length) {
    if (code[index] === "\\") {
      index += 2;
      continue;
    }
    if (code.startsWith(fence, index)) return index + fence.length;
    // 普通字符串不允许跨行（未闭合时在行尾结束，避免把后续代码全吞掉）。
    if (fence.length === 1 && code[index] === "\n") return index;
    index += 1;
  }
  return code.length;
}

function scanGeneric(code: string, language: string): CodeToken[] {
  const config = GENERIC_CONFIGS[language];
  const tokens: CodeToken[] = [];
  let index = 0;
  while (index < code.length) {
    const char = code[index];
    const lineStart = index === 0 || code[index - 1] === "\n";
    const previousIsSpace = lineStart || /\s/.test(code[index - 1] ?? "");

    // 空白原样保留在 plain token 里。
    if (/\s/.test(char)) {
      pushToken(tokens, "plain", char);
      index += 1;
      continue;
    }

    // 行注释
    const linePrefix = config.lineComments.find((prefix) => code.startsWith(prefix, index));
    if (linePrefix && (!config.hashComment || previousIsSpace)) {
      let end = code.indexOf("\n", index);
      if (end < 0) end = code.length;
      pushToken(tokens, "comment", code.slice(index, end));
      index = end;
      continue;
    }
    // 块注释
    if (config.blockComment && code.startsWith(config.blockComment[0], index)) {
      const close = code.indexOf(config.blockComment[1], index + config.blockComment[0].length);
      const end = close < 0 ? code.length : close + config.blockComment[1].length;
      pushToken(tokens, "comment", code.slice(index, end));
      index = end;
      continue;
    }
    // 字符串
    if (config.quotes.includes(char)) {
      const end = readQuoted(code, index, char, config.tripleQuotes === true);
      pushToken(tokens, "string", code.slice(index, end));
      index = end;
      continue;
    }
    // bash 变量：$VAR / ${...}
    if (config.dollarVars && char === "$") {
      const variable = /^\$(?:\{[^}\n]*\}|[A-Za-z_][A-Za-z0-9_]*|\d+|[@#?$*!-])/.exec(code.slice(index));
      if (variable) {
        pushToken(tokens, "function", variable[0]);
        index += variable[0].length;
        continue;
      }
    }
    // 数字（含 0x / 0b / 小数 / 科学计数）
    if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(code[index + 1] ?? ""))) {
      const match = (config.numberPattern ?? DEFAULT_NUMBER).exec(code.slice(index));
      if (match) {
        pushToken(tokens, "number", match[0]);
        index += match[0].length;
        continue;
      }
    }
    // 标识符：关键字 / 函数名 / YAML 键 / CSS 属性 / 普通
    if (IDENT_START.test(char)) {
      let end = index + 1;
      while (end < code.length && IDENT_PART.test(code[end])) end += 1;
      const word = code.slice(index, end);
      const lower = word.toLowerCase();
      const keyword = config.caseInsensitiveKeywords
        ? config.keywords.has(lower)
        : config.keywords.has(word);
      if (keyword) {
        pushToken(tokens, "keyword", word);
      } else {
        // 函数名：标识符后（可隔空白）紧跟 `(`；YAML 键：行首（可含缩进/列表符）后跟 `:`；
        // CSS 属性：后跟 `:`。
        let lookahead = end;
        while (lookahead < code.length && (code[lookahead] === " " || code[lookahead] === "\t")) lookahead += 1;
        const next = code[lookahead];
        const linePrefix = code.slice(code.lastIndexOf("\n", index - 1) + 1, index);
        const isCall = next === "(";
        const isYamlKey = config.yamlKeys === true && next === ":" && /^\s*(?:-\s+)?$/.test(linePrefix);
        const isCssProp = config.cssProperties === true && next === ":";
        if (isCall || isYamlKey || isCssProp) pushToken(tokens, "function", word);
        else pushToken(tokens, "plain", word);
      }
      index = end;
      continue;
    }
    // 其它一律按符号处理（保留原字符）
    pushToken(tokens, "symbol", char);
    index += 1;
  }
  return tokens;
}

function scanMarkup(code: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let index = 0;
  while (index < code.length) {
    if (code.startsWith("<!--", index)) {
      const close = code.indexOf("-->", index + 4);
      const end = close < 0 ? code.length : close + 3;
      pushToken(tokens, "comment", code.slice(index, end));
      index = end;
      continue;
    }
    const char = code[index];
    if (char === "<") {
      const tag = /^<\/?[A-Za-z][A-Za-z0-9:.-]*/.exec(code.slice(index));
      if (tag) {
        const open = tag[0];
        pushToken(tokens, "symbol", open.slice(0, open.startsWith("</") ? 2 : 1));
        pushToken(tokens, "keyword", open.slice(open.startsWith("</") ? 2 : 1));
        index += open.length;
        // 属性区：name="value" / name='value' / name
        while (index < code.length && code[index] !== ">") {
          const attr = /^[A-Za-z_:][A-Za-z0-9_.:-]*/.exec(code.slice(index));
          if (attr) {
            pushToken(tokens, "function", attr[0]);
            index += attr[0].length;
            continue;
          }
          const quote = code[index];
          if (quote === '"' || quote === "'") {
            const end = readQuoted(code, index, quote, false);
            pushToken(tokens, "string", code.slice(index, end));
            index = end;
            continue;
          }
          const trimmed = /^\s+/.exec(code.slice(index));
          if (trimmed) {
            pushToken(tokens, "plain", trimmed[0]);
            index += trimmed[0].length;
            continue;
          }
          pushToken(tokens, "symbol", code[index]);
          index += 1;
        }
        if (code[index] === ">") {
          pushToken(tokens, "symbol", ">");
          index += 1;
        }
        continue;
      }
      if (/^<!doctype/i.test(code.slice(index))) {
        const close = code.indexOf(">", index);
        const end = close < 0 ? code.length : close + 1;
        pushToken(tokens, "comment", code.slice(index, end));
        index = end;
        continue;
      }
      if (code.startsWith("<?", index)) {
        const close = code.indexOf("?>", index + 2);
        const end = close < 0 ? code.length : close + 2;
        pushToken(tokens, "comment", code.slice(index, end));
        index = end;
        continue;
      }
    }
    if (char === "&") {
      const entity = /^&[A-Za-z#0-9]+;/.exec(code.slice(index));
      if (entity) {
        pushToken(tokens, "number", entity[0]);
        index += entity[0].length;
        continue;
      }
    }
    // 标签之外的文本：遇到下一个 `<` 为止
    const nextTag = code.indexOf("<", index + 1);
    const end = nextTag < 0 ? code.length : nextTag;
    pushToken(tokens, "plain", code.slice(index, end));
    index = end;
  }
  return tokens;
}

function scanMarkdown(code: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  const lines = code.split("\n");
  lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) pushToken(tokens, "plain", "\n");
    let rest = line;
    const heading = /^(#{1,6})(\s+)/.exec(rest);
    if (heading) {
      pushToken(tokens, "keyword", heading[1]);
      pushToken(tokens, "plain", heading[2]);
      rest = rest.slice(heading[0].length);
    } else if (/^\s*```/.test(rest)) {
      const fence = /^(\s*)(`{3,})([\w+#.-]*)/.exec(rest)!;
      pushToken(tokens, "plain", fence[1]);
      pushToken(tokens, "keyword", fence[2]);
      if (fence[3]) pushToken(tokens, "string", fence[3]);
      rest = rest.slice(fence[0].length);
    } else if (/^>\s?/.test(rest)) {
      pushToken(tokens, "symbol", rest.slice(0, 2));
      rest = rest.slice(rest[1] === " " ? 2 : 1);
    } else {
      const list = /^(\s*)([-*+]|\d{1,3}[.)])(\s+)/.exec(rest);
      if (list) {
        pushToken(tokens, "plain", list[1]);
        pushToken(tokens, "keyword", list[2]);
        pushToken(tokens, "plain", list[3]);
        rest = rest.slice(list[0].length);
      }
    }
    // 行内反引号代码 / 链接 / 强调符号
    let cursor = 0;
    while (cursor < rest.length) {
      const char = rest[cursor];
      if (char === "`") {
        const run = /^`+/.exec(rest.slice(cursor))![0];
        const close = rest.indexOf(run, cursor + run.length);
        if (close >= 0) {
          pushToken(tokens, "string", rest.slice(cursor, close + run.length));
          cursor = close + run.length;
          continue;
        }
      }
      if (char === "[") {
        const link = /^\[([^\]]*)\]\(([^)\s]*)\)/.exec(rest.slice(cursor));
        if (link) {
          pushToken(tokens, "symbol", "[");
          pushToken(tokens, "plain", link[1]);
          pushToken(tokens, "symbol", "](");
          pushToken(tokens, "string", link[2]);
          pushToken(tokens, "symbol", ")");
          cursor += link[0].length;
          continue;
        }
      }
      if (char === "*" || char === "_" || char === "~") {
        const run = /^[*_~]{1,3}/.exec(rest.slice(cursor))![0];
        pushToken(tokens, "symbol", run);
        cursor += run.length;
        continue;
      }
      // 普通文本累积到下一个特殊字符
      let end = cursor + 1;
      while (end < rest.length && !"[`*_~".includes(rest[end])) end += 1;
      pushToken(tokens, "plain", rest.slice(cursor, end));
      cursor = end;
    }
  });
  return tokens;
}

/**
 * 把代码切成 token。任何输入都不会抛错：非字符串/空串返回空数组，
 * 未知语言返回单个 plain token（=纯文本），超长代码截断到
 * `MAX_CODE_HIGHLIGHT` 并追加省略号 token。
 */
export function tokenizeCode(code: unknown, language: unknown): CodeToken[] {
  if (typeof code !== "string" || !code) return [];
  const truncated = code.length > MAX_CODE_HIGHLIGHT;
  const source = truncated ? code.slice(0, MAX_CODE_HIGHLIGHT) : code;
  const normalized = normalizeCodeLanguage(language);
  let tokens: CodeToken[];
  if (normalized === "text") tokens = [{ type: "plain", text: source }];
  else if (normalized === "html" || normalized === "xml") tokens = scanMarkup(source);
  else if (normalized === "markdown") tokens = scanMarkdown(source);
  else tokens = scanGeneric(source, normalized);
  // 兜底：任何扫描器都必须做到「拼接结果 = 源码」，否则退回纯文本。
  if (tokens.map((token) => token.text).join("") !== source) return [{ type: "plain", text: source }];
  if (truncated) pushToken(tokens, "plain", "…");
  return tokens;
}

// ------------------------------------------------------------------- HTML

/** 前端编辑器 / 只读预览使用的 class 版高亮（样式在 docs.css，随主题变化）。 */
export function highlightToHtml(code: string, language: unknown): string {
  return tokenizeCode(code, language)
    .map((token) =>
      token.type === "plain" ? escapeHtml(token.text) : `<span class="doc-hl-${token.type}">${escapeHtml(token.text)}</span>`,
    )
    .join("");
}

/** HTML 导出使用的内联样式（不依赖外部 CSS；`var(--hl-*, fallback)` 支持深浅主题）。 */
export const CODE_TOKEN_FALLBACK: Record<Exclude<CodeTokenType, "plain">, string> = {
  keyword: "#cf222e",
  string: "#0a3069",
  comment: "#6e7781",
  number: "#0550ae",
  function: "#8250df",
  symbol: "#57606a",
};

/** 导出 HTML 的内联高亮：颜色走 `var(--hl-*, fallback)`，单文件离线也有颜色。 */
export function highlightToHtmlInline(code: string, language: unknown): string {
  return tokenizeCode(code, language)
    .map((token) => {
      if (token.type === "plain") return escapeHtml(token.text);
      const fallback = CODE_TOKEN_FALLBACK[token.type];
      return `<span style="color:var(--hl-${token.type},${fallback})">${escapeHtml(token.text)}</span>`;
    })
    .join("");
}

/** 拼到导出 HTML `<style>` 里的代码高亮颜色变量（含深色媒体查询）。 */
export function codeHighlightCss(): string {
  const light = Object.entries(CODE_TOKEN_FALLBACK)
    .map(([type, color]) => `  --hl-${type}: ${color};`)
    .join("\n");
  return `:root {\n${light}\n}
@media (prefers-color-scheme: dark) {
  :root {
    --hl-keyword: #ff7b72;
    --hl-string: #a5d6ff;
    --hl-comment: #8b949e;
    --hl-number: #79c0ff;
    --hl-function: #d2a8ff;
    --hl-symbol: #8b949e;
  }
}`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
