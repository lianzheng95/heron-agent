/**
 * 表格编辑纯函数（Batch 2 创建，Batch 4 扩展合并单元格）——属性面板与画布内
 * 表格编辑器共用，无 React 依赖。
 *
 * 表格数据形状：`{ rows: string[][], colWidths?: number[], header: boolean, merges?: TableMerge[] }`。
 * 合并单元格用一个矩形条目 `{r,c,rowspan,colspan}` 表示（锚点在左上角），
 * 区域必须在 rows×cols 内且彼此不重叠；渲染 / 导出时被覆盖的格子不再输出。
 * 所有函数返回新数组 / 新对象（不可变），方便 React 状态更新与撤销栈。
 */

export const MAX_TABLE_ROWS = 60;
export const MAX_TABLE_COLS = 20;
export const MAX_TABLE_CELL = 800;
export const MAX_TABLE_MERGES = 120;
export const MIN_TABLE_ROWS = 1;
export const MIN_TABLE_COLS = 1;

/** 表格合并单元格（与服务端 model.ts 的 TableMerge 一致）。 */
export interface TableMerge {
  r: number;
  c: number;
  rowspan: number;
  colspan: number;
}

export interface TableData {
  rows: string[][];
  colWidths?: number[];
  header: boolean;
  /** Batch 4：合并单元格。 */
  merges?: TableMerge[];
}

/** 表格列数（取最长一行；空表按 1 列渲染）。 */
export function tableColumnCount(rows: string[][]): number {
  return Math.max(MIN_TABLE_COLS, ...rows.map((row) => row.length));
}

/** 行数列数是否规则（每行长度一致）。 */
export function isRectangular(rows: string[][]): boolean {
  if (!rows.length) return false;
  const columns = rows[0].length;
  return rows.every((row) => row.length === columns);
}

/** 把每行补齐到相同列数（新增列/粘贴不齐时使用）。 */
export function padRows(rows: string[][], columns?: number): string[][] {
  const width = Math.min(MAX_TABLE_COLS, Math.max(MIN_TABLE_COLS, columns ?? tableColumnCount(rows)));
  return rows.map((row) => {
    const next = row.slice(0, width);
    while (next.length < width) next.push("");
    return next;
  });
}

/** 单元格文本规范化：非字符串转字符串、截断超长内容。 */
export function normalizeCell(value: unknown): string {
  const text = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  return text.slice(0, MAX_TABLE_CELL);
}

// ------------------------------------------------------ 合并单元格（Batch 4）

function mergeCells(r: number, c: number, rowspan: number, colspan: number): string[] {
  const cells: string[] = [];
  for (let row = r; row < r + rowspan; row += 1) {
    for (let column = c; column < c + colspan; column += 1) cells.push(`${row}:${column}`);
  }
  return cells;
}

function knownMergeCount(rows: number, columns: number): { rows: number; columns: number } {
  return {
    rows: Math.max(0, Math.min(MAX_TABLE_ROWS, Math.trunc(rows))),
    columns: Math.max(0, Math.min(MAX_TABLE_COLS, Math.trunc(columns))),
  };
}

/**
 * 宽松规范化合并单元格：越界、1×1、与已接受区域重叠的条目直接丢弃；
 * 结果按 r/c 排序。无合法条目返回 undefined（不写 merges 字段）。
 */
export function normalizeTableMerges(value: unknown, rows: number, columns: number): TableMerge[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const bounds = knownMergeCount(rows, columns);
  const occupied = new Set<string>();
  const merges: TableMerge[] = [];
  for (const item of value.slice(0, MAX_TABLE_MERGES)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const r = Math.trunc(Number(raw.r));
    const c = Math.trunc(Number(raw.c));
    const rowspan = Math.trunc(Number(raw.rowspan ?? 1));
    const colspan = Math.trunc(Number(raw.colspan ?? 1));
    if (![r, c, rowspan, colspan].every((number) => Number.isFinite(number))) continue;
    if (r < 0 || c < 0 || rowspan < 1 || colspan < 1) continue;
    if (rowspan === 1 && colspan === 1) continue;
    if (r + rowspan > bounds.rows || c + colspan > bounds.columns) continue;
    const area = mergeCells(r, c, rowspan, colspan);
    if (area.some((cell) => occupied.has(cell))) continue;
    for (const cell of area) occupied.add(cell);
    merges.push({ r, c, rowspan, colspan });
  }
  merges.sort((left, right) => left.r - right.r || left.c - right.c);
  return merges.length ? merges : undefined;
}

/** 合并单元格的严格校验（界面输入用）：返回中文错误，合法返回 undefined。 */
export function tableMergeError(merges: unknown, rows: number, columns: number): string | undefined {
  if (merges === undefined || merges === null) return undefined;
  if (!Array.isArray(merges)) return "合并单元格需要数组";
  const bounds = knownMergeCount(rows, columns);
  if (merges.length > MAX_TABLE_MERGES) return `合并单元格最多 ${MAX_TABLE_MERGES} 个`;
  const occupied = new Set<string>();
  for (const item of merges) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return "合并单元格格式无效";
    const raw = item as Record<string, unknown>;
    const numbers = [raw.r, raw.c, raw.rowspan ?? 1, raw.colspan ?? 1].map((entry) => Number(entry));
    if (!numbers.every((number) => Number.isInteger(number))) return "合并单元格需要整数 r/c/rowspan/colspan";
    const [r, c, rowspan, colspan] = numbers;
    if (r < 0 || c < 0) return "合并单元格的 r/c 不能为负";
    if (rowspan < 1 || colspan < 1) return "rowspan/colspan 至少为 1";
    if (rowspan === 1 && colspan === 1) return "合并区域至少跨 2 行或 2 列";
    if (r + rowspan > bounds.rows || c + colspan > bounds.columns) {
      return `合并区域超出表格范围（${bounds.rows} 行 × ${bounds.columns} 列）`;
    }
    const area = mergeCells(r, c, rowspan, colspan);
    if (area.some((cell) => occupied.has(cell))) return "合并区域不能重叠";
    for (const cell of area) occupied.add(cell);
  }
  return undefined;
}

/** 找到覆盖指定单元格的合并区域（含锚点与覆盖区）。 */
export function tableMergeAt(merges: TableMerge[] | undefined, row: number, column: number): TableMerge | undefined {
  return (merges ?? []).find(
    (merge) => merge.r <= row && row < merge.r + merge.rowspan && merge.c <= column && column < merge.c + merge.colspan,
  );
}

/** 被（非锚点）合并区域覆盖的单元格坐标集合。 */
export function tableCoveredCells(merges: TableMerge[] | undefined): Set<string> {
  const covered = new Set<string>();
  for (const merge of merges ?? []) {
    for (let row = merge.r; row < merge.r + merge.rowspan; row += 1) {
      for (let column = merge.c; column < merge.c + merge.colspan; column += 1) {
        if (row !== merge.r || column !== merge.c) covered.add(`${row}:${column}`);
      }
    }
  }
  return covered;
}

/** 渲染用单元格：rowspan/colspan > 1 的锚点会被展开成跨行跨列的 <td>。 */
export interface TableRenderCell {
  row: number;
  column: number;
  text: string;
  rowspan: number;
  colspan: number;
  header: boolean;
}

/** 渲染网格：`null` 表示被合并区域覆盖、不输出的格子。 */
export function tableRenderGrid(data: TableData): Array<Array<TableRenderCell | null>> {
  const columns = tableColumnCount(data.rows);
  const anchors = new Map<string, TableMerge>();
  const covered = tableCoveredCells(data.merges);
  for (const merge of data.merges ?? []) anchors.set(`${merge.r}:${merge.c}`, merge);
  return data.rows.map((row, rowIndex) =>
    Array.from({ length: columns }, (_, columnIndex): TableRenderCell | null => {
      const key = `${rowIndex}:${columnIndex}`;
      if (covered.has(key)) return null;
      const merge = anchors.get(key);
      return {
        row: rowIndex,
        column: columnIndex,
        text: row[columnIndex] ?? "",
        rowspan: merge?.rowspan ?? 1,
        colspan: merge?.colspan ?? 1,
        header: rowIndex === 0 && data.header,
      };
    }),
  );
}

/** 两个单元格围成的矩形区域（行列都取 min/max，自动排序）。 */
export function tableSelectionRect(
  start: { row: number; column: number },
  end: { row: number; column: number },
): { r: number; c: number; rowspan: number; colspan: number } {
  const top = Math.min(start.row, end.row);
  const left = Math.min(start.column, end.column);
  return {
    r: top,
    c: left,
    rowspan: Math.abs(start.row - end.row) + 1,
    colspan: Math.abs(start.column - end.column) + 1,
  };
}

/** 合并选中区域：先移除与选区相交的旧合并，再写入一个新合并。1×1 选区返回原数据。 */
export function mergeSelection(
  data: TableData,
  start: { row: number; column: number },
  end: { row: number; column: number },
): TableData {
  const columns = tableColumnCount(data.rows);
  const rect = tableSelectionRect(start, end);
  if (rect.rowspan === 1 && rect.colspan === 1) return data;
  if (rect.r < 0 || rect.c < 0 || rect.r + rect.rowspan > data.rows.length || rect.c + rect.colspan > columns) return data;
  const kept = (data.merges ?? []).filter(
    (merge) =>
      merge.r + merge.rowspan <= rect.r ||
      merge.r >= rect.r + rect.rowspan ||
      merge.c + merge.colspan <= rect.c ||
      merge.c >= rect.c + rect.colspan,
  );
  const merges = [...kept, rect];
  const normalized = normalizeTableMerges(merges, data.rows.length, columns);
  const next: TableData = { ...data };
  if (normalized) next.merges = normalized;
  else delete next.merges;
  return next;
}

/** 取消选中区域内涉及的合并（选区可为单个单元格）。 */
export function unmergeSelection(
  data: TableData,
  start: { row: number; column: number },
  end: { row: number; column: number } = start,
): TableData {
  const rect = tableSelectionRect(start, end);
  const kept = (data.merges ?? []).filter(
    (merge) =>
      merge.r + merge.rowspan <= rect.r ||
      merge.r >= rect.r + rect.rowspan ||
      merge.c + merge.colspan <= rect.c ||
      merge.c >= rect.c + rect.colspan,
  );
  if (kept.length === (data.merges ?? []).length) return data;
  const next: TableData = { ...data };
  if (kept.length) next.merges = kept;
  else delete next.merges;
  return next;
}

/** 在指定锚点合并（属性面板简化输入用）；非法区域返回原数据。 */
export function mergeTableRect(data: TableData, r: number, c: number, rowspan: number, colspan: number): TableData {
  return mergeSelection(data, { row: r, column: c }, { row: r + rowspan - 1, column: c + colspan - 1 });
}

/** 取消指定单元格所在的合并（没有合并时返回原数据）。 */
export function unmergeTableCell(data: TableData, r: number, c: number): TableData {
  return unmergeSelection(data, { row: r, column: c });
}

/** 分节摘要：`2 行 × 3 列 · 2 处合并` / `2 行 × 3 列`。 */
export function tableMergeSummary(data: TableData): string {
  const base = `${data.rows.length} 行 × ${tableColumnCount(data.rows)} 列`;
  return data.merges?.length ? `${base} · ${data.merges.length} 处合并` : base;
}

/** 合并单元格行列增删后保持合法：按插入/删除位置平移锚点、必要时扩展/收缩跨度。 */
function reconcileMerges(
  merges: TableMerge[] | undefined,
  options: { insertRow?: number; removeRow?: number; insertColumn?: number; removeColumn?: number },
): TableMerge[] | undefined {
  if (!merges?.length) return merges;
  return merges
    .map((merge) => {
      const next: TableMerge = { ...merge };
      const { insertRow, removeRow, insertColumn, removeColumn } = options;
      if (insertRow !== undefined) {
        if (insertRow <= next.r) next.r += 1;
        else if (insertRow < next.r + next.rowspan) next.rowspan += 1;
      }
      if (removeRow !== undefined) {
        if (removeRow < next.r) next.r -= 1;
        else if (removeRow < next.r + next.rowspan) next.rowspan -= 1;
      }
      if (insertColumn !== undefined) {
        if (insertColumn <= next.c) next.c += 1;
        else if (insertColumn < next.c + next.colspan) next.colspan += 1;
      }
      if (removeColumn !== undefined) {
        if (removeColumn < next.c) next.c -= 1;
        else if (removeColumn < next.c + next.colspan) next.colspan -= 1;
      }
      return next;
    })
    .filter((merge) => merge.rowspan >= 1 && merge.colspan >= 1 && (merge.rowspan > 1 || merge.colspan > 1));
}

/** 宽松规范化任意输入为 TableData（行/列上限、矩形补齐、表头默认 true、合并校验）。 */
export function normalizeTableData(value: unknown): TableData {
  const raw = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const sourceRows = Array.isArray(raw.rows) ? raw.rows.filter((row): row is unknown[] => Array.isArray(row)) : [];
  const rows = sourceRows.slice(0, MAX_TABLE_ROWS).map((row) => row.slice(0, MAX_TABLE_COLS).map(normalizeCell));
  const data: TableData = {
    rows: rows.length ? padRows(rows) : [[""]],
    header: typeof raw.header === "boolean" ? raw.header : true,
  };
  const colWidths = sanitizeColWidths(raw.colWidths, tableColumnCount(data.rows));
  if (colWidths) data.colWidths = colWidths;
  const merges = normalizeTableMerges(raw.merges, data.rows.length, tableColumnCount(data.rows));
  if (merges) data.merges = merges;
  return data;
}

/** 列宽规范化：只保留正数、补齐/截断到列数；全为 0 时返回 undefined。 */
export function sanitizeColWidths(value: unknown, columns: number): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const widths: number[] = [];
  for (let index = 0; index < columns; index += 1) {
    const parsed = Math.round(Number(value[index]));
    widths.push(Number.isFinite(parsed) && parsed > 0 ? Math.min(10_000, parsed) : 0);
  }
  if (widths.every((width) => width <= 0)) return undefined;
  // 未给出的列按已有正数均值补齐，保证导出时列宽比例稳定。
  const known = widths.filter((width) => width > 0);
  const average = known.reduce((sum, width) => sum + width, 0) / known.length;
  return widths.map((width) => (width > 0 ? width : Math.round(average)));
}

/** 在指定行前插入一行（默认追加到末尾），合并区域随位置平移/扩展。 */
export function insertTableRow(data: TableData, index = data.rows.length): TableData {
  if (data.rows.length >= MAX_TABLE_ROWS) return data;
  const rows = data.rows.map((row) => [...row]);
  const columns = tableColumnCount(rows);
  const at = Math.max(0, Math.min(rows.length, index));
  rows.splice(at, 0, Array.from({ length: columns }, () => ""));
  const shifted = reconcileMerges(data.merges, { insertRow: at });
  const padded = padRows(rows);
  const next: TableData = { ...data, rows: padded };
  const merges = normalizeTableMerges(shifted, padded.length, columns);
  if (merges) next.merges = merges;
  else delete next.merges;
  return next;
}

/** 删除指定行；只剩一行时返回原数据（表格至少保留 1 行）。 */
export function removeTableRow(data: TableData, index: number): TableData {
  if (data.rows.length <= MIN_TABLE_ROWS) return data;
  const rows = data.rows.filter((_, rowIndex) => rowIndex !== index).map((row) => [...row]);
  const shifted = reconcileMerges(data.merges, { removeRow: index });
  const padded = padRows(rows);
  const next: TableData = { ...data, rows: padded };
  const merges = normalizeTableMerges(shifted, padded.length, tableColumnCount(padded));
  if (merges) next.merges = merges;
  else delete next.merges;
  return next;
}

/** 在指定列前插入一列（默认追加到末尾），合并区域随位置平移/扩展。 */
export function insertTableColumn(data: TableData, index = tableColumnCount(data.rows)): TableData {
  const columns = tableColumnCount(data.rows);
  if (columns >= MAX_TABLE_COLS) return data;
  const at = Math.max(0, Math.min(columns, index));
  const rows = padRows(data.rows).map((row) => {
    const next = [...row];
    next.splice(at, 0, "");
    return next;
  });
  const colWidths = data.colWidths ? [...data.colWidths] : undefined;
  if (colWidths) {
    const average = Math.round(colWidths.reduce((sum, width) => sum + width, 0) / Math.max(1, colWidths.length));
    colWidths.splice(at, 0, average);
  }
  const shifted = reconcileMerges(data.merges, { insertColumn: at });
  const next: TableData = { ...data, rows, ...(colWidths ? { colWidths } : {}) };
  const merges = normalizeTableMerges(shifted, rows.length, tableColumnCount(rows));
  if (merges) next.merges = merges;
  else delete next.merges;
  return next;
}

/** 删除指定列；只剩一列时返回原数据（表格至少保留 1 列）。 */
export function removeTableColumn(data: TableData, index: number): TableData {
  const columns = tableColumnCount(data.rows);
  if (columns <= MIN_TABLE_COLS) return data;
  const rows = padRows(data.rows).map((row) => row.filter((_, columnIndex) => columnIndex !== index));
  const colWidths = data.colWidths ? data.colWidths.filter((_, columnIndex) => columnIndex !== index) : undefined;
  const shifted = reconcileMerges(data.merges, { removeColumn: index });
  const next: TableData = {
    ...data,
    rows,
    ...(colWidths && colWidths.length ? { colWidths } : {}),
  };
  const merges = normalizeTableMerges(shifted, rows.length, tableColumnCount(rows));
  if (merges) next.merges = merges;
  else delete next.merges;
  return next;
}

/** 设置单元格内容（越界返回原数据；内容按 800 字截断）。 */
export function setTableCell(data: TableData, row: number, column: number, value: string): TableData {
  if (row < 0 || row >= data.rows.length) return data;
  const columns = tableColumnCount(data.rows);
  if (column < 0 || column >= columns) return data;
  const rows = padRows(data.rows).map((current, rowIndex) =>
    rowIndex === row ? current.map((cell, columnIndex) => (columnIndex === column ? normalizeCell(value) : cell)) : current,
  );
  return { ...data, rows };
}

/** 设置某列宽度权重（其它列保持不变；非正数表示恢复平均分配）。 */
export function setTableColumnWidth(data: TableData, column: number, width: number): TableData {
  const columns = tableColumnCount(data.rows);
  if (column < 0 || column >= columns) return data;
  const current = data.colWidths?.length ? [...data.colWidths] : Array.from({ length: columns }, () => 0);
  while (current.length < columns) current.push(0);
  const parsed = Math.round(width);
  current[column] = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  const sanitized = sanitizeColWidths(current, columns);
  const next: TableData = { ...data };
  if (sanitized) next.colWidths = sanitized;
  else delete next.colWidths;
  return next;
}

/** 切换首行表头。 */
export function toggleTableHeader(data: TableData): TableData {
  return { ...data, header: !data.header };
}

/** 从表格元素上取出可编辑数据（兼容 rows 直接在元素上 / 数据在 data 里的旧写法）。 */
export function tableDataOf(element: {
  rows?: string[][];
  header?: boolean;
  colWidths?: number[];
  merges?: TableMerge[];
  data?: unknown;
}): TableData {
  const nested = (typeof element.data === "object" && element.data !== null ? element.data : {}) as Record<string, unknown>;
  return normalizeTableData({
    rows: element.rows ?? nested.rows,
    header: element.header ?? nested.header,
    colWidths: element.colWidths ?? nested.colWidths,
    merges: element.merges ?? nested.merges,
  });
}

/** 把 TableData 转成元素的 PATCH 字段（rows/header/colWidths/merges；空列宽/合传 null 清除）。 */
export function tableDataPatch(data: TableData): Record<string, unknown> {
  const patch: Record<string, unknown> = { rows: data.rows, header: data.header };
  if (data.colWidths?.length) patch.colWidths = data.colWidths;
  else patch.colWidths = null;
  if (data.merges?.length) patch.merges = data.merges;
  else patch.merges = null;
  return patch;
}

export interface TableCellRef {
  row: number;
  column: number;
}

/**
 * 计算 Tab / Shift+Tab 之后的单元格位置：横向移动，行尾换到下一行行首，
 * 最后一格再前进时新增一行（返回 `{ cell, appendRow }`）。
 */
export function nextTableCell(
  data: TableData,
  current: TableCellRef,
  direction: 1 | -1,
): { cell: TableCellRef; appendRow: boolean } {
  const columns = tableColumnCount(data.rows);
  const index = current.row * columns + current.column + direction;
  if (index < 0) return { cell: { row: 0, column: 0 }, appendRow: false };
  if (index >= data.rows.length * columns) {
    return { cell: { row: data.rows.length, column: 0 }, appendRow: true };
  }
  return { cell: { row: Math.floor(index / columns), column: index % columns }, appendRow: false };
}

/** 计算 Enter 之后的单元格位置（新增行时返回下一行行首）。 */
export function enterTableCell(data: TableData, current: TableCellRef): { cell: TableCellRef; appendRow: boolean } {
  const rows = data.rows.length;
  if (current.row + 1 < rows) return { cell: { row: current.row + 1, column: current.column }, appendRow: false };
  return { cell: { row: rows, column: current.column }, appendRow: true };
}
