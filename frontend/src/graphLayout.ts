export type LayoutNode = { id: string; width?: number; height?: number };
export type LayoutEdge = { source: string; target: string };
export type Point = { x: number; y: number };

const DEFAULT_WIDTH = 240;
const DEFAULT_HEIGHT = 140;
const COLUMN_GAP = 90;
const ROW_GAP = 40;
const MARGIN = 60;

/**
 * Left-to-right layered layout: longest-path layering, barycenter ordering to
 * reduce crossings, then each column is centred on the nodes it connects to.
 */
export function layeredLayout(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, Point> {
  const ids = new Set(nodes.map((node) => node.id));
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    parents.set(node.id, []);
    children.set(node.id, []);
  }
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target) continue;
    children.get(edge.source)!.push(edge.target);
    parents.get(edge.target)!.push(edge.source);
  }

  // Longest-path layering; nodes left in a cycle fall back to the layer after their placed parents.
  const layer = new Map<string, number>();
  const pending = new Map(nodes.map((node) => [node.id, parents.get(node.id)!.length]));
  let queue = nodes.filter((node) => pending.get(node.id) === 0).map((node) => node.id);
  const placed = new Set<string>();
  while (placed.size < nodes.length) {
    if (queue.length === 0) {
      const stuck = nodes.find((node) => !placed.has(node.id))!;
      queue = [stuck.id];
    }
    const next: string[] = [];
    for (const id of queue) {
      if (placed.has(id)) continue;
      placed.add(id);
      const known = parents.get(id)!.filter((parent) => layer.has(parent));
      layer.set(id, known.length ? Math.max(...known.map((parent) => layer.get(parent)!)) + 1 : 0);
      for (const child of children.get(id)!) {
        const left = pending.get(child)! - 1;
        pending.set(child, left);
        if (left === 0 && !placed.has(child)) next.push(child);
      }
    }
    queue = next;
  }

  const columns: string[][] = [];
  for (const node of nodes) {
    const index = layer.get(node.id)!;
    (columns[index] ||= []).push(node.id);
  }
  const rank = new Map<string, number>();
  columns[0]?.forEach((id, i) => rank.set(id, i));

  const barycenter = (id: string, neighbours: Map<string, string[]>) => {
    const known = neighbours.get(id)!.filter((other) => rank.has(other));
    return known.length ? known.reduce((sum, other) => sum + rank.get(other)!, 0) / known.length : undefined;
  };
  const reorder = (column: string[], neighbours: Map<string, string[]>) => {
    const keyed = column.map((id, i) => ({ id, i, key: barycenter(id, neighbours) ?? i }));
    keyed.sort((a, b) => a.key - b.key || a.i - b.i);
    keyed.forEach((entry, i) => {
      column[i] = entry.id;
      rank.set(entry.id, i);
    });
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let c = 1; c < columns.length; c++) reorder(columns[c], parents);
    for (let c = columns.length - 2; c >= 0; c--) reorder(columns[c], children);
  }

  const size = new Map(nodes.map((node) => [node.id, { w: node.width || DEFAULT_WIDTH, h: node.height || DEFAULT_HEIGHT }]));
  const columnHeight = (column: string[]) => column.reduce((sum, id) => sum + size.get(id)!.h, 0) + ROW_GAP * Math.max(0, column.length - 1);
  const tallest = Math.max(0, ...columns.map(columnHeight));

  const centre = new Map<string, number>();
  const positions = new Map<string, Point>();
  let x = MARGIN;
  for (let c = 0; c < columns.length; c++) {
    const column = columns[c];
    const width = Math.max(...column.map((id) => size.get(id)!.w));
    // Ideal vertical centre: mean of already-placed parents, otherwise the middle of the canvas.
    const ideal = column.map((id) => {
      const known = parents.get(id)!.filter((parent) => centre.has(parent));
      return known.length ? known.reduce((sum, parent) => sum + centre.get(parent)!, 0) / known.length : tallest / 2;
    });
    // Place top to bottom without overlap, then shift so the column is as close to its ideal as possible.
    const tops: number[] = [];
    let cursor = -Infinity;
    column.forEach((id, i) => {
      const top = Math.max(ideal[i] - size.get(id)!.h / 2, cursor);
      tops.push(top);
      cursor = top + size.get(id)!.h + ROW_GAP;
    });
    const shift = column.reduce((sum, id, i) => sum + (ideal[i] - size.get(id)!.h / 2 - tops[i]), 0) / column.length;
    column.forEach((id, i) => {
      const top = tops[i] + shift;
      centre.set(id, top + size.get(id)!.h / 2);
      positions.set(id, { x, y: top });
    });
    x += width + COLUMN_GAP;
  }

  // Normalise so the top-left sits at the margin.
  const minY = Math.min(...[...positions.values()].map((p) => p.y));
  for (const point of positions.values()) point.y = Math.round(point.y - minY + MARGIN);
  for (const point of positions.values()) point.x = Math.round(point.x);
  return positions;
}
