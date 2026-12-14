/**
 * Zero-dependency Mermaid SVG diagram renderer for Heron Online Docs & HTML Export.
 *
 * Supports Feishu Docs' core diagram types completely offline without external CDNs:
 *   - `flowchart` / `graph` (`TD`, `TB`, `LR`, `RL`, `BT`)
 *   - `sequenceDiagram`
 *   - `stateDiagram` / `stateDiagram-v2`
 *   - `mindmap`
 *
 * All text labels are strictly XML-escaped; no raw HTML or scripts are ever emitted.
 */

export type DiagramKind = "flowchart" | "sequence" | "state" | "mindmap";

export interface MermaidRenderResult {
  kind: DiagramKind;
  svg: string;
  nodeCount: number;
  edgeCount: number;
  warning?: string;
}

export const MERMAID_TEMPLATES: Record<DiagramKind, { label: string; code: string }> = {
  flowchart: {
    label: "流程图",
    code: [
      "flowchart LR",
      "  A([需求评审]) --> B{技术方案通过?}",
      "  B -->|通过| C[研发实现]",
      "  B -.->|需补充| A",
      "  C --> D[自动化测试]",
      "  D --> E([正式发布])",
    ].join("\n"),
  },
  sequence: {
    label: "时序图",
    code: [
      "sequenceDiagram",
      "  participant 用户",
      "  participant 编辑器",
      "  participant Heron服务",
      "  用户->>编辑器: 编辑在线文档",
      "  编辑器->>Heron服务: 自动保存 (PATCH)",
      "  Heron服务-->>Heron服务: 合并 30 分钟操作足迹",
      "  Heron服务-->>编辑器: 返回最新 revision",
    ].join("\n"),
  },
  state: {
    label: "状态图",
    code: [
      "stateDiagram-v2",
      "  [*] --> 待处理",
      "  待处理 --> 执行中: 调度触发",
      "  执行中 --> 已完成: 校验通过",
      "  执行中 --> 待重试: 网络抖动",
      "  待重试 --> 执行中: 指数退避",
      "  已完成 --> [*]",
    ].join("\n"),
  },
  mindmap: {
    label: "思维导图",
    code: [
      "mindmap",
      "  Heron v1.0.5",
      "    在线文档",
      "      划词悬浮工具栏",
      "      全位置斜杠命令",
      "      本地流程图与导图",
      "    在线表格",
      "      公式自动补全",
      "      点选单元格引用",
      "    在线演示",
      "      图形内嵌文字",
      "      真全屏放映画笔",
      "    工作足迹感知",
      "      日报与周报联动",
    ].join("\n"),
  },
};

function escXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function measureTextWidth(text: string, fontSize = 13): number {
  let units = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    units += code > 0x2e7f ? 1.0 : 0.58;
  }
  return Math.ceil(units * fontSize);
}

type NodeShape = "rect" | "round" | "stadium" | "diamond" | "circle";

interface FlowNode {
  id: string;
  label: string;
  shape: NodeShape;
}

interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  style: "solid" | "dotted" | "thick";
}

function parseNodeToken(raw: string): { id: string; label?: string; shape?: NodeShape } | null {
  const token = raw.trim();
  if (!token) return null;
  // Circle ((label))
  let m = /^([A-Za-z0-9_\u4e00-\u9fa5-]+)\(\((.+)\)\)$/.exec(token);
  if (m) return { id: m[1], label: stripQuotes(m[2]), shape: "circle" };
  // Stadium ([label])
  m = /^([A-Za-z0-9_\u4e00-\u9fa5-]+)\(\[(.+)\]\)$/.exec(token);
  if (m) return { id: m[1], label: stripQuotes(m[2]), shape: "stadium" };
  // Diamond {label}
  m = /^([A-Za-z0-9_\u4e00-\u9fa5-]+)\{(.+)\}$/.exec(token);
  if (m) return { id: m[1], label: stripQuotes(m[2]), shape: "diamond" };
  // Round (label)
  m = /^([A-Za-z0-9_\u4e00-\u9fa5-]+)\((.+)\)$/.exec(token);
  if (m) return { id: m[1], label: stripQuotes(m[2]), shape: "round" };
  // Rect [label]
  m = /^([A-Za-z0-9_\u4e00-\u9fa5-]+)\[(.+)\]$/.exec(token);
  if (m) return { id: m[1], label: stripQuotes(m[2]), shape: "rect" };
  // Bare id
  m = /^([A-Za-z0-9_\u4e00-\u9fa5-]+)$/.exec(token);
  if (m) return { id: m[1] };
  return null;
}

function stripQuotes(text: string): string {
  const t = text.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function renderFlowchart(lines: string[], header: string): MermaidRenderResult {
  const dirMatch = /\b(TD|TB|LR|RL|BT)\b/i.exec(header);
  const dir = (dirMatch?.[1]?.toUpperCase() ?? "TD") as "TD" | "TB" | "LR" | "RL" | "BT";
  const horizontal = dir === "LR" || dir === "RL";
  const reverse = dir === "RL" || dir === "BT";

  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];

  const upsertNode = (tok: { id: string; label?: string; shape?: NodeShape }) => {
    const existing = nodes.get(tok.id);
    if (!existing) {
      nodes.set(tok.id, {
        id: tok.id,
        label: tok.label ?? tok.id,
        shape: tok.shape ?? "round",
      });
    } else {
      if (tok.label) existing.label = tok.label;
      if (tok.shape) existing.shape = tok.shape;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/%%.*$/, "").trim().replace(/;$/, "");
    if (!line || /^(subgraph|end|classDef|class|style|linkStyle|direction)\b/i.test(line)) continue;

    // Edge patterns: A -->|label| B, A -- label --> B, A -.->|label| B, A ==> B, A --- B
    const edgeMatch =
      /^(.+?)\s*(-\.->|==>|-->|---|-\.-|--\s+[^-]+\s+-->|-\.\s+[^.]+\s+\.->)\s*(?:\|([^|]*)\|)?\s*(.+)$/.exec(
        line,
      );
    if (edgeMatch) {
      const left = parseNodeToken(edgeMatch[1]);
      const right = parseNodeToken(edgeMatch[4]);
      if (left && right) {
        upsertNode(left);
        upsertNode(right);
        const rawArrow = edgeMatch[2];
        let inlineLabel = edgeMatch[3]?.trim();
        if (!inlineLabel && rawArrow.startsWith("-- ")) {
          inlineLabel = rawArrow.replace(/^--\s+/, "").replace(/\s+-->$/, "").trim();
        } else if (!inlineLabel && rawArrow.startsWith("-. ")) {
          inlineLabel = rawArrow.replace(/^-\.\s+/, "").replace(/\s+\.->$/, "").trim();
        }
        const style: FlowEdge["style"] = rawArrow.includes(".")
          ? "dotted"
          : rawArrow.includes("=")
            ? "thick"
            : "solid";
        edges.push({ from: left.id, to: right.id, ...(inlineLabel ? { label: stripQuotes(inlineLabel) } : {}), style });
        continue;
      }
    }
    const single = parseNodeToken(line);
    if (single) upsertNode(single);
  }

  if (nodes.size === 0) {
    upsertNode({ id: "Start", label: "输入节点定义（如 A[开始] --> B[结束]）", shape: "round" });
  }

  // Topological layer assignment (cycle-safe)
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of nodes.keys()) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const e of edges) {
    if (e.from === e.to) continue;
    adj.get(e.from)?.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }
  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) {
      rank.set(id, 0);
      queue.push(id);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curRank = rank.get(cur) ?? 0;
    for (const nxt of adj.get(cur) ?? []) {
      if ((rank.get(nxt) ?? -1) < curRank + 1 && curRank < nodes.size) {
        rank.set(nxt, curRank + 1);
      }
      const nextDeg = (inDegree.get(nxt) ?? 1) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) queue.push(nxt);
    }
  }
  for (const id of nodes.keys()) {
    if (!rank.has(id)) rank.set(id, 0);
  }

  const maxRank = Math.max(0, ...rank.values());
  const layers: FlowNode[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const node of nodes.values()) {
    const r = rank.get(node.id) ?? 0;
    const layerIdx = reverse ? maxRank - r : r;
    layers[layerIdx].push(node);
  }

  const coords = new Map<string, { x: number; y: number; w: number; h: number }>();
  const padX = 36;
  const padY = 32;
  const rankGap = horizontal ? 86 : 68;
  const siblingGap = horizontal ? 34 : 40;

  // Measure node sizes
  const sizes = new Map<string, { w: number; h: number }>();
  for (const node of nodes.values()) {
    const tw = measureTextWidth(node.label, 13);
    const w = node.shape === "diamond" ? Math.max(108, tw + 52) : node.shape === "circle" ? Math.max(66, tw + 26) : Math.max(96, tw + 34);
    const h = node.shape === "diamond" ? 56 : node.shape === "circle" ? Math.max(56, Math.min(84, w)) : 42;
    sizes.set(node.id, { w, h });
  }

  let totalW = 0;
  let totalH = 0;
  if (horizontal) {
    let cursorX = padX;
    const layerHeights = layers.map((layer) =>
      layer.reduce((sum, n, i) => sum + (sizes.get(n.id)?.h ?? 42) + (i > 0 ? siblingGap : 0), 0),
    );
    const maxColH = Math.max(80, ...layerHeights);
    layers.forEach((layer, idx) => {
      const colW = Math.max(96, ...layer.map((n) => sizes.get(n.id)?.w ?? 96));
      let cursorY = padY + (maxColH - layerHeights[idx]) / 2;
      for (const n of layer) {
        const sz = sizes.get(n.id)!;
        coords.set(n.id, { x: cursorX + (colW - sz.w) / 2, y: cursorY, w: sz.w, h: sz.h });
        cursorY += sz.h + siblingGap;
      }
      cursorX += colW + rankGap;
    });
    totalW = Math.max(260, cursorX - rankGap + padX);
    totalH = Math.max(120, maxColH + padY * 2);
  } else {
    let cursorY = padY;
    const layerWidths = layers.map((layer) =>
      layer.reduce((sum, n, i) => sum + (sizes.get(n.id)?.w ?? 96) + (i > 0 ? siblingGap : 0), 0),
    );
    const maxRowW = Math.max(180, ...layerWidths);
    layers.forEach((layer, idx) => {
      const rowH = Math.max(42, ...layer.map((n) => sizes.get(n.id)?.h ?? 42));
      let cursorX = padX + (maxRowW - layerWidths[idx]) / 2;
      for (const n of layer) {
        const sz = sizes.get(n.id)!;
        coords.set(n.id, { x: cursorX, y: cursorY + (rowH - sz.h) / 2, w: sz.w, h: sz.h });
        cursorX += sz.w + siblingGap;
      }
      cursorY += rowH + rankGap;
    });
    totalW = Math.max(260, maxRowW + padX * 2);
    totalH = Math.max(120, cursorY - rankGap + padY);
  }

  const edgeEls: string[] = [];
  for (const edge of edges) {
    const a = coords.get(edge.from);
    const b = coords.get(edge.to);
    if (!a || !b) continue;
    let x1 = a.x + a.w / 2;
    let y1 = a.y + a.h / 2;
    let x2 = b.x + b.w / 2;
    let y2 = b.y + b.h / 2;
    if (horizontal) {
      if (a.x + a.w <= b.x) {
        x1 = a.x + a.w;
        x2 = b.x - 4;
      } else if (b.x + b.w <= a.x) {
        x1 = a.x;
        x2 = b.x + b.w + 4;
      }
    } else {
      if (a.y + a.h <= b.y) {
        y1 = a.y + a.h;
        y2 = b.y - 4;
      } else if (b.y + b.h <= a.y) {
        y1 = a.y;
        y2 = b.y + b.h + 4;
      }
    }
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    const d = horizontal
      ? `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${midX.toFixed(1)} ${y1.toFixed(1)}, ${midX.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
      : `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    const dash = edge.style === "dotted" ? ' stroke-dasharray="5 4"' : "";
    const sw = edge.style === "thick" ? "2.6" : "1.75";
    edgeEls.push(
      `<path d="${d}" fill="none" stroke="#64748b" stroke-width="${sw}"${dash} marker-end="url(#mm-arrow)" />`,
    );
    if (edge.label) {
      const lw = measureTextWidth(edge.label, 11.5) + 14;
      edgeEls.push(
        `<rect x="${(midX - lw / 2).toFixed(1)}" y="${(midY - 10).toFixed(1)}" width="${lw}" height="20" rx="5" fill="#ffffff" stroke="#cbd5e1" stroke-width="1" />`,
        `<text x="${midX.toFixed(1)}" y="${(midY + 4).toFixed(1)}" text-anchor="middle" font-size="11.5" fill="#334155">${escXml(edge.label)}</text>`,
      );
    }
  }

  const nodeEls: string[] = [];
  for (const node of nodes.values()) {
    const box = coords.get(node.id)!;
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    if (node.shape === "diamond") {
      const pts = `${cx},${box.y} ${box.x + box.w},${cy} ${cx},${box.y + box.h} ${box.x},${cy}`;
      nodeEls.push(`<polygon points="${pts}" fill="#fff7ed" stroke="#f59e0b" stroke-width="1.6" />`);
    } else if (node.shape === "circle") {
      const r = Math.min(box.w, box.h) / 2;
      nodeEls.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="#eff6ff" stroke="#3b82f6" stroke-width="1.6" />`);
    } else if (node.shape === "stadium") {
      nodeEls.push(
        `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="${box.h / 2}" fill="#eef2ff" stroke="#4f46e5" stroke-width="1.6" />`,
      );
    } else {
      const rx = node.shape === "round" ? 9 : 4;
      nodeEls.push(
        `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="${rx}" fill="#f0f6ff" stroke="#3370ff" stroke-width="1.6" />`,
      );
    }
    nodeEls.push(
      `<text x="${cx}" y="${cy + 4.5}" text-anchor="middle" font-size="13" font-weight="500" fill="#0f172a">${escXml(node.label)}</text>`,
    );
  }

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(totalW)} ${Math.ceil(totalH)}" width="${Math.ceil(totalW)}" height="${Math.ceil(totalH)}" role="img" aria-label="流程图">`,
    `<defs><marker id="mm-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#64748b" /></marker></defs>`,
    ...edgeEls,
    ...nodeEls,
    `</svg>`,
  ].join("");

  return { kind: "flowchart", svg, nodeCount: nodes.size, edgeCount: edges.length };
}

function renderSequence(lines: string[]): MermaidRenderResult {
  const actors: Array<{ id: string; label: string }> = [];
  const actorMap = new Map<string, number>();
  const messages: Array<{ from: string; to: string; text: string; dotted: boolean }> = [];

  const ensureActor = (id: string, label?: string) => {
    const cleanId = id.trim();
    if (!cleanId) return;
    const idx = actorMap.get(cleanId);
    if (idx === undefined) {
      actorMap.set(cleanId, actors.length);
      actors.push({ id: cleanId, label: (label ?? cleanId).trim() });
    } else if (label) {
      actors[idx].label = label.trim();
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/%%.*$/, "").trim();
    if (!line) continue;
    const partMatch = /^(?:participant|actor)\s+([^\s]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (partMatch) {
      ensureActor(partMatch[1], stripQuotes(partMatch[2] ?? partMatch[1]));
      continue;
    }
    const msgMatch = /^([^-:]+?)\s*(-->>|->>|-->|->)\s*([^-:]+?)\s*:\s*(.*)$/.exec(line);
    if (msgMatch) {
      const from = msgMatch[1].trim();
      const arrow = msgMatch[2];
      const to = msgMatch[3].trim();
      ensureActor(from);
      ensureActor(to);
      messages.push({ from, to, text: msgMatch[4].trim(), dotted: arrow.startsWith("--") });
    }
  }

  if (actors.length === 0) {
    ensureActor("客户端");
    ensureActor("服务端");
  }

  const colGap = 170;
  const padX = 76;
  const topY = 26;
  const boxH = 36;
  const rowGap = 48;
  const bottomY = topY + boxH + 28 + messages.length * rowGap + 24;
  const totalW = Math.max(300, padX * 2 + (actors.length - 1) * colGap + 80);
  const totalH = bottomY + boxH + 24;

  const actorX = (id: string) => padX + 40 + (actorMap.get(id) ?? 0) * colGap;

  const els: string[] = [];
  for (const actor of actors) {
    const cx = actorX(actor.id);
    const bw = Math.max(92, measureTextWidth(actor.label, 13) + 28);
    els.push(
      `<line x1="${cx}" y1="${topY + boxH}" x2="${cx}" y2="${bottomY}" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="4 4" />`,
      `<rect x="${cx - bw / 2}" y="${topY}" width="${bw}" height="${boxH}" rx="7" fill="#f0f6ff" stroke="#3370ff" stroke-width="1.5" />`,
      `<text x="${cx}" y="${topY + 23}" text-anchor="middle" font-size="13" font-weight="600" fill="#0f172a">${escXml(actor.label)}</text>`,
      `<rect x="${cx - bw / 2}" y="${bottomY}" width="${bw}" height="${boxH}" rx="7" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.2" />`,
      `<text x="${cx}" y="${bottomY + 23}" text-anchor="middle" font-size="12.5" fill="#475569">${escXml(actor.label)}</text>`,
    );
  }

  messages.forEach((msg, idx) => {
    const y = topY + boxH + 34 + idx * rowGap;
    const x1 = actorX(msg.from);
    const x2 = actorX(msg.to);
    const dash = msg.dotted ? ' stroke-dasharray="5 4"' : "";
    if (x1 === x2) {
      els.push(
        `<path d="M ${x1} ${y - 6} L ${x1 + 42} ${y - 6} L ${x1 + 42} ${y + 14} L ${x1 + 4} ${y + 14}" fill="none" stroke="#475569" stroke-width="1.6"${dash} marker-end="url(#mm-seq-arrow)" />`,
        `<text x="${x1 + 48}" y="${y + 7}" font-size="12" fill="#1e293b">${escXml(msg.text)}</text>`,
      );
    } else {
      const dir = x2 > x1 ? 1 : -1;
      els.push(
        `<line x1="${x1}" y1="${y}" x2="${x2 - dir * 5}" y2="${y}" stroke="#475569" stroke-width="1.6"${dash} marker-end="url(#mm-seq-arrow)" />`,
        `<text x="${(x1 + x2) / 2}" y="${y - 7}" text-anchor="middle" font-size="12" fill="#1e293b">${escXml(msg.text)}</text>`,
      );
    }
  });

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" role="img" aria-label="时序图">`,
    `<defs><marker id="mm-seq-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#475569" /></marker></defs>`,
    ...els,
    `</svg>`,
  ].join("");

  return { kind: "sequence", svg, nodeCount: actors.length, edgeCount: messages.length };
}

function renderStateDiagram(lines: string[]): MermaidRenderResult {
  const flowLines: string[] = [];
  let startCounter = 0;
  let endCounter = 0;
  for (const rawLine of lines) {
    const line = rawLine.replace(/%%.*$/, "").trim();
    if (!line) continue;
    const m = /^(.+?)\s*-->\s*([^:]+?)(?:\s*:\s*(.+))?$/.exec(line);
    if (m) {
      let from = m[1].trim();
      let to = m[2].trim();
      const label = m[3]?.trim();
      if (from === "[*]") {
        startCounter += 1;
        from = `start_${startCounter}((●))`;
      } else {
        from = `${from.replace(/\s+/g, "_")}([${from}])`;
      }
      if (to === "[*]") {
        endCounter += 1;
        to = `end_${endCounter}((◉))`;
      } else {
        to = `${to.replace(/\s+/g, "_")}([${to}])`;
      }
      flowLines.push(label ? `${from} -->|${label}| ${to}` : `${from} --> ${to}`);
    }
  }
  const res = renderFlowchart(flowLines, "flowchart TD");
  return { ...res, kind: "state" };
}

interface MindNode {
  label: string;
  children: MindNode[];
  height: number;
}

const MIND_PALETTE = [
  { fill: "#e8f0ff", stroke: "#3370ff", text: "#1d4ed8" },
  { fill: "#e6f9f1", stroke: "#00b96b", text: "#047857" },
  { fill: "#fff4e6", stroke: "#f59e0b", text: "#b45309" },
  { fill: "#f3e8ff", stroke: "#8b5cf6", text: "#6d28d9" },
  { fill: "#ffe4e6", stroke: "#f43f5e", text: "#be123c" },
];

function renderMindmap(lines: string[]): MermaidRenderResult {
  const items: Array<{ indent: number; label: string }> = [];
  for (const raw of lines) {
    const stripped = raw.replace(/%%.*$/, "").replace(/\s+$/, "");
    if (!stripped.trim()) continue;
    const indent = stripped.match(/^\s*/)?.[0].replace(/\t/g, "  ").length ?? 0;
    const cleanLabel = stripped
      .trim()
      .replace(/^root\s*\(\((.+)\)\)$/i, "$1")
      .replace(/^\(\((.+)\)\)$/, "$1")
      .replace(/^\[(.+)\]$/, "$1")
      .replace(/^\((.+)\)$/, "$1");
    items.push({ indent, label: stripQuotes(cleanLabel) });
  }
  if (items.length === 0) {
    items.push({ indent: 0, label: "中心主题" });
  }

  const root: MindNode = { label: items[0].label, children: [], height: 48 };
  const stack: Array<{ indent: number; node: MindNode }> = [{ indent: items[0].indent, node: root }];
  let nodeCount = 1;

  for (let i = 1; i < items.length; i += 1) {
    const cur = items[i];
    const node: MindNode = { label: cur.label, children: [], height: 42 };
    nodeCount += 1;
    while (stack.length > 1 && stack[stack.length - 1].indent >= cur.indent) {
      stack.pop();
    }
    stack[stack.length - 1].node.children.push(node);
    stack.push({ indent: cur.indent, node });
  }

  const computeHeight = (node: MindNode): number => {
    if (!node.children.length) {
      node.height = 46;
      return node.height;
    }
    const sum = node.children.reduce((acc, c) => acc + computeHeight(c), 0) + (node.children.length - 1) * 12;
    node.height = Math.max(46, sum);
    return node.height;
  };
  const treeH = computeHeight(root);

  const els: string[] = [];
  let maxRight = 240;

  const place = (node: MindNode, depth: number, x: number, topY: number, branchIdx: number): { rx: number; cy: number } => {
    const cy = topY + node.height / 2;
    const bw = Math.max(depth === 0 ? 118 : 92, measureTextWidth(node.label, depth === 0 ? 14 : 12.5) + 28);
    const bh = depth === 0 ? 40 : 32;
    const palette = MIND_PALETTE[branchIdx % MIND_PALETTE.length];
    if (depth === 0) {
      els.push(
        `<rect x="${x}" y="${cy - bh / 2}" width="${bw}" height="${bh}" rx="10" fill="#3370ff" />`,
        `<text x="${x + bw / 2}" y="${cy + 5}" text-anchor="middle" font-size="14" font-weight="600" fill="#ffffff">${escXml(node.label)}</text>`,
      );
    } else {
      els.push(
        `<rect x="${x}" y="${cy - bh / 2}" width="${bw}" height="${bh}" rx="8" fill="${palette.fill}" stroke="${palette.stroke}" stroke-width="1.4" />`,
        `<text x="${x + bw / 2}" y="${cy + 4.5}" text-anchor="middle" font-size="12.5" font-weight="500" fill="${palette.text}">${escXml(node.label)}</text>`,
      );
    }
    const rx = x + bw;
    maxRight = Math.max(maxRight, rx + 36);
    let childTop = topY;
    node.children.forEach((child, idx) => {
      const colorIdx = depth === 0 ? idx : branchIdx;
      const childPalette = MIND_PALETTE[colorIdx % MIND_PALETTE.length];
      const nextX = rx + 56;
      const childPos = place(child, depth + 1, nextX, childTop, colorIdx);
      const midX = (rx + nextX) / 2;
      els.push(
        `<path d="M ${rx} ${cy} C ${midX} ${cy}, ${midX} ${childPos.cy}, ${nextX} ${childPos.cy}" fill="none" stroke="${childPalette.stroke}" stroke-width="1.8" />`,
      );
      childTop += child.height + 12;
    });
    return { rx, cy };
  };

  place(root, 0, 32, 24, 0);
  const totalH = Math.max(110, treeH + 48);
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(maxRight)} ${Math.ceil(totalH)}" width="${Math.ceil(maxRight)}" height="${Math.ceil(totalH)}" role="img" aria-label="思维导图">`,
    ...els,
    `</svg>`,
  ].join("");

  return { kind: "mindmap", svg, nodeCount, edgeCount: Math.max(0, nodeCount - 1) };
}

export function renderMermaidSvg(rawCode: string): MermaidRenderResult {
  const trimmed = (rawCode ?? "").trim();
  if (!trimmed) {
    return renderFlowchart(MERMAID_TEMPLATES.flowchart.code.split("\n").slice(1), "flowchart LR");
  }
  const allLines = trimmed.split(/\r?\n/);
  const firstIdx = allLines.findIndex((l) => {
    const t = l.replace(/%%.*$/, "").trim();
    return Boolean(t);
  });
  const header = firstIdx >= 0 ? allLines[firstIdx].trim() : "flowchart TD";
  const body = firstIdx >= 0 ? allLines.slice(firstIdx + 1) : [];

  if (/^sequenceDiagram\b/i.test(header)) {
    return renderSequence(body);
  }
  if (/^stateDiagram(?:-v2)?\b/i.test(header)) {
    return renderStateDiagram(body);
  }
  if (/^mindmap\b/i.test(header)) {
    return renderMindmap(body);
  }
  if (/^(?:flowchart|graph)\b/i.test(header)) {
    return renderFlowchart(body, header);
  }
  // Implicit flowchart fallback when user writes `A --> B` without header
  return renderFlowchart(allLines, "flowchart LR");
}
