/**
 * DEMO 10 city layout — pure, deterministic world generation (no three.js,
 * no DOM), so it is unit-testable and the same seed always produces the
 * byte-identical city.
 *
 * Layout: recursive binary space partition of one large rectangle. Every
 * split reserves a road corridor between the two children; corridor width
 * comes from the split depth (arterial -> street -> alley). Because each
 * road quad spans exactly the gap between its children, roads + leaf blocks
 * form an exact partition of the root rectangle (no overlaps -> no
 * z-fighting, no gaps). Road centerlines are extended into the parent
 * corridor so the traffic/spline graph is connected by construction.
 *
 * Buildings: leaf blocks are sliced into lots (hashed widths); a lot
 * becomes a park (12%), stays empty (6%), or gets a building. Height is a
 * per-lot hashed power law (a few towers dominate) biased by a "downtown"
 * radial falloff; taller slabs get 1-3 hashed setbacks; four roof styles.
 */
import { mulberry32, type RngFn } from '../../core/rng';

export interface RoadSeg {
  /** centerline endpoints (graph edge), extended into parent corridors */
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** quad extent along the centerline axis (the exact partition boundary) */
  q0: number;
  q1: number;
  width: number;
  level: number;
}

export interface BlockSpec {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export type LotKind = 'building' | 'park' | 'empty';

export interface LotSpec extends BlockSpec {
  kind: LotKind;
}

export interface BuildingSegment {
  /** world-space y range of this stacked box */
  y0: number;
  y1: number;
  /** footprint */
  w: number;
  d: number;
}

export interface BuildingSpec {
  /** center of the footprint */
  x: number;
  z: number;
  /** base footprint */
  w: number;
  d: number;
  /** total height including setbacks */
  h: number;
  /** roof style 0=flat 1=parapet 2=crown 3=spire */
  style: number;
  /** window atlas variant 0..3 */
  variant: number;
  /** window-cell offset into the atlas (0..15 each) */
  uvOffX: number;
  uvOffY: number;
  /** facade tint multiplier */
  tint: [number, number, number];
  /** trim/accent color (roof trim, antenna tip) */
  accent: [number, number, number];
  /** window emissive brightness multiplier */
  emissive: number;
  /** stacked boxes, segment 0 starts at the ground */
  segments: BuildingSegment[];
}

export interface GraphEdge {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  width: number;
  level: number;
  length: number;
}

export interface TowerSpec {
  x: number;
  z: number;
  h: number;
}

export interface CityLayout {
  seed: number;
  /** root square side length, city is centered on the origin */
  size: number;
  roads: RoadSeg[];
  blocks: BlockSpec[];
  lots: LotSpec[];
  buildings: BuildingSpec[];
  /** traffic/spline graph (connected by construction) */
  edges: GraphEdge[];
  /** closed street-level camera tour control points (x, y, z) */
  splinePoints: [number, number, number][];
  /** tallest towers (desc), light-shaft anchors */
  towers: TowerSpec[];
}

const CITY_SIZE = 1600;
const MAX_DEPTH = 6;
/** corridor width per split depth: arterial, street, street, alley... */
const ROAD_WIDTHS = [26, 16, 12, 9, 8, 8, 8] as const;

/** per-side connector: centerline coordinate of the corridor abutting that side */
interface Conn {
  west?: number; // x of vertical corridor on the x0 side
  east?: number; // x of vertical corridor on the x1 side
  north?: number; // z of horizontal corridor on the z0 side
  south?: number; // z of horizontal corridor on the z1 side
}

interface Region {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** slice [a,b] into hashed lot widths; returns interior cut positions */
function sliceAxis(rand: RngFn, a: number, b: number): number[] {
  const cuts: number[] = [];
  let p = a;
  for (;;) {
    const w = 20 + rand() * 16;
    if (p + w > b - 24) break; // merge the tail into the last lot
    p += w;
    cuts.push(p);
  }
  return cuts;
}

const ACCENTS: readonly [number, number, number][] = [
  [0.22, 0.85, 0.9], // teal
  [0.9, 0.3, 0.62], // magenta
  [1.0, 0.66, 0.25], // amber
  [0.38, 0.55, 1.0], // sign blue
  [0.55, 0.95, 0.5], // pale green
];

function makeBuilding(rand: RngFn, lot: BlockSpec): BuildingSpec | null {
  const mW = 1.5 + rand() * 3;
  const mE = 1.5 + rand() * 3;
  const mN = 1.5 + rand() * 3;
  const mS = 1.5 + rand() * 3;
  const fw = lot.x1 - lot.x0 - mW - mE;
  const fd = lot.z1 - lot.z0 - mN - mS;
  if (fw < 8 || fd < 8) return null;

  const cx = (lot.x0 + lot.x1) / 2 + (mW - mE) / 2;
  const cz = (lot.z0 + lot.z1) / 2 + (mN - mS) / 2;

  // power-law height with a downtown radial boost -> a few towers dominate
  const r = Math.hypot(cx, cz);
  const downtown = Math.exp(-((r / 430) ** 2));
  const maxH = 42 + 175 * Math.pow(downtown, 0.8);
  const h = 8 + Math.pow(rand(), 3.2) * (maxH - 8);

  // setbacks at hashed floor intervals
  let nSet = 0;
  if (h >= 115) nSet = 1 + (rand() < 0.65 ? 1 : 0) + (rand() < 0.35 ? 1 : 0);
  else if (h >= 70) nSet = rand() < 0.55 ? 1 : rand() < 0.2 ? 2 : 0;
  else if (h >= 40) nSet = rand() < 0.22 ? 1 : 0;

  const segments: BuildingSegment[] = [];
  let y = 0;
  let w = fw;
  let d = fd;
  for (let s = 0; s < nSet; s++) {
    const remaining = h - y;
    const segH = remaining * (0.38 + rand() * 0.22);
    segments.push({ y0: y, y1: y + segH, w, d });
    y += segH;
    w = Math.max(6, w * (0.62 + rand() * 0.2));
    d = Math.max(6, d * (0.62 + rand() * 0.2));
  }
  segments.push({ y0: y, y1: h, w, d });

  let style = Math.floor(rand() * 4);
  if (style === 3 && h < 85) style = Math.floor(rand() * 3); // spires only on towers

  const g = 0.72 + rand() * 0.35;
  const tint: [number, number, number] = [
    g * (0.92 + rand() * 0.14),
    g * (0.94 + rand() * 0.1),
    g * (1.0 + rand() * 0.1),
  ];
  const accent: [number, number, number] =
    rand() < 0.35 ? [...(ACCENTS[Math.floor(rand() * ACCENTS.length)] as [number, number, number])] : [0.28, 0.24, 0.2];

  return {
    x: cx,
    z: cz,
    w: fw,
    d: fd,
    h,
    style,
    variant: Math.floor(rand() * 4),
    uvOffX: Math.floor(rand() * 16),
    uvOffY: Math.floor(rand() * 16),
    tint,
    accent,
    emissive: 0.7 + rand() * 0.6,
    segments,
  };
}

/* ------------------------------ road graph ------------------------------- */

interface Graph {
  nodes: Map<string, { x: number; z: number }>;
  edges: GraphEdge[];
  adj: Map<string, { to: string; cost: number; edge: number }[]>;
}

function nodeKey(x: number, z: number): string {
  return `${Math.round(x * 100)},${Math.round(z * 100)}`;
}

function buildGraph(roads: RoadSeg[]): Graph {
  // Split every centerline at each crossing first: corridor centerlines are
  // extended into their parent corridor, so T-junctions land mid-segment on
  // the parent. Without splitting, those endpoints dangle (degree-1 nodes
  // touching nothing) and the graph falls apart. After splitting, every
  // visual intersection is a real shared node and the graph is connected by
  // construction.
  const splits: Set<number>[] = roads.map(() => new Set<number>());
  for (let i = 0; i < roads.length; i++) {
    const a = roads[i] as RoadSeg;
    const aVert = a.x0 === a.x1;
    for (let j = i + 1; j < roads.length; j++) {
      const b = roads[j] as RoadSeg;
      const bVert = b.x0 === b.x1;
      if (aVert === bVert) continue;
      const v = aVert ? a : b;
      const h = aVert ? b : a;
      const x = v.x0;
      const z = h.z0;
      if (x < Math.min(h.x0, h.x1) || x > Math.max(h.x0, h.x1)) continue;
      if (z < Math.min(v.z0, v.z1) || z > Math.max(v.z0, v.z1)) continue;
      (aVert ? splits[i] : splits[j])?.add(z);
      (aVert ? splits[j] : splits[i])?.add(x);
    }
  }

  const nodes = new Map<string, { x: number; z: number }>();
  const edges: GraphEdge[] = [];
  const adj = new Map<string, { to: string; cost: number; edge: number }[]>();
  const seen = new Set<string>();

  const addSegment = (x0: number, z0: number, x1: number, z1: number, width: number, level: number): void => {
    const ka = nodeKey(x0, z0);
    const kb = nodeKey(x1, z1);
    if (ka === kb) return;
    const eKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    if (seen.has(eKey)) return;
    seen.add(eKey);
    if (!nodes.has(ka)) nodes.set(ka, { x: x0, z: z0 });
    if (!nodes.has(kb)) nodes.set(kb, { x: x1, z: z1 });
    const length = Math.hypot(x1 - x0, z1 - z0);
    const idx = edges.length;
    edges.push({ ax: x0, az: z0, bx: x1, bz: z1, width, level, length });
    // arterials preferred for routing: deeper levels cost more
    const cost = length * (1 + level * 0.9);
    (adj.get(ka) ?? adj.set(ka, []).get(ka)!).push({ to: kb, cost, edge: idx });
    (adj.get(kb) ?? adj.set(kb, []).get(kb)!).push({ to: ka, cost, edge: idx });
  };

  for (let i = 0; i < roads.length; i++) {
    const r = roads[i] as RoadSeg;
    const vert = r.x0 === r.x1;
    const coords = splits[i] as Set<number>;
    coords.add(vert ? r.z0 : r.x0);
    coords.add(vert ? r.z1 : r.x1);
    const sorted = [...coords].sort((p, q) => p - q);
    for (let k = 0; k + 1 < sorted.length; k++) {
      const c0 = sorted[k] as number;
      const c1 = sorted[k + 1] as number;
      if (vert) addSegment(r.x0, c0, r.x1, c1, r.width, r.level);
      else addSegment(c0, r.z0, c1, r.z1, r.width, r.level);
    }
  }
  return { nodes, edges, adj };
}

/** Dijkstra shortest path between two node keys; null when unreachable */
function route(graph: Graph, from: string, to: string): string[] | null {
  const dist = new Map<string, number>();
  const prev = new Map<string, string>();
  const done = new Set<string>();
  dist.set(from, 0);
  for (;;) {
    let best: string | null = null;
    let bestD = Infinity;
    for (const [k, d] of dist) {
      if (!done.has(k) && d < bestD) {
        bestD = d;
        best = k;
      }
    }
    if (best === null) return null;
    if (best === to) break;
    done.add(best);
    for (const e of graph.adj.get(best) ?? []) {
      const nd = bestD + e.cost;
      if (nd < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, nd);
        prev.set(e.to, best);
      }
    }
  }
  const path = [to];
  let cur = to;
  while (cur !== from) {
    const p = prev.get(cur);
    if (p === undefined) return null;
    path.push(p);
    cur = p;
  }
  path.reverse();
  return path;
}

/**
 * Street-level camera tour: anchor on the tallest towers (nearest calm
 * graph node to each, angle-ordered around their centroid), route along the
 * road graph between consecutive targets, resample the concatenated
 * polyline into closed Catmull-Rom control points. The path follows road
 * corridors, so the dolly never clips through buildings — and it always
 * glides past the biggest facades.
 */
function buildSplinePoints(
  graph: Graph,
  rand: RngFn,
  size: number,
  towers: readonly TowerSpec[],
): [number, number, number][] {
  const half = size / 2;
  const keys = [...graph.nodes.keys()];
  if (keys.length < 8) return [];

  // candidate nodes on arterial/street edges only
  const calm = new Set<string>();
  for (const e of graph.edges) {
    if (e.level <= 2) {
      calm.add(nodeKey(e.ax, e.az));
      calm.add(nodeKey(e.bx, e.bz));
    }
  }
  const pool = keys.filter((k) => calm.has(k));
  if (pool.length < 8) return [];

  // anchor the tour on the tallest towers: nearest calm node to each of the
  // top 5, ordered by angle around their centroid so the loop visits the
  // cluster without zigzagging. Two extra mid-ring nodes keep the route
  // from collapsing into a tiny circle.
  const anchors: { x: number; z: number }[] = towers.slice(0, 5).map((t) => ({ x: t.x, z: t.z }));
  const cx = anchors.reduce((s, t) => s + t.x, 0) / Math.max(1, anchors.length);
  const cz = anchors.reduce((s, t) => s + t.z, 0) / Math.max(1, anchors.length);
  for (let i = 0; i < 2; i++) {
    const a = (i / 2) * Math.PI * 2 + 0.9;
    anchors.push({ x: cx + Math.cos(a) * half * 0.3, z: cz + Math.sin(a) * half * 0.3 });
  }
  const nearest = (tx: number, tz: number): string => {
    let bestK = pool[0] as string;
    let bestD = Infinity;
    for (const k of pool) {
      const n = graph.nodes.get(k)!;
      const d = (n.x - tx) ** 2 + (n.z - tz) ** 2;
      if (d < bestD) {
        bestD = d;
        bestK = k;
      }
    }
    return bestK;
  };
  const keyed = anchors
    .map((a) => ({ k: nearest(a.x, a.z), a }))
    .filter((v, i, arr) => arr.findIndex((u) => u.k === v.k) === i);
  keyed.sort(
    (p, q) =>
      Math.atan2(graph.nodes.get(p.k)!.z - cz, graph.nodes.get(p.k)!.x - cx) -
      Math.atan2(graph.nodes.get(q.k)!.z - cz, graph.nodes.get(q.k)!.x - cx),
  );
  const targets = keyed.map((v) => v.k);
  if (targets.length < 3) return [];

  // route target[0] -> target[1] -> ... -> target[K-1] -> target[0]
  const poly: { x: number; z: number }[] = [];
  for (let i = 0; i < targets.length; i++) {
    const a = targets[i] as string;
    const b = targets[(i + 1) % targets.length] as string;
    const path = route(graph, a, b);
    if (path === null || path.length < 2) continue;
    const start = poly.length === 0 ? 0 : 1; // drop duplicated joint node
    for (let p = start; p < path.length; p++) {
      poly.push(graph.nodes.get(path[p] as string)!);
    }
  }
  if (poly.length < 8) return [];

  // resample every ~34 m so Catmull-Rom stays close to the road corridors
  const pts: [number, number, number][] = [];
  const STEP = 34;
  let acc = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    let s = acc;
    while (s < segLen) {
      const t = s / segLen;
      const y = 5.5 + rand() * 3; // down in the street canyon
      pts.push([a.x + (b.x - a.x) * t, y, a.z + (b.z - a.z) * t]);
      s += STEP;
    }
    acc = s - segLen;
  }
  return pts.length >= 4 ? pts : [];
}

/* --------------------------------- main ---------------------------------- */

export function generateCity(seed: number): CityLayout {
  const rand = mulberry32(seed >>> 0);
  const half = CITY_SIZE / 2;
  const roads: RoadSeg[] = [];
  const blocks: BlockSpec[] = [];

  const split = (r: Region, depth: number, conn: Conn): void => {
    const w = r.x1 - r.x0;
    const h = r.z1 - r.z0;
    const stopEarly = depth >= 2 && rand() < 0.05; // a few oversized blocks
    if (depth >= MAX_DEPTH || (w <= 100 && h <= 100) || Math.min(w, h) < 52 || stopEarly) {
      blocks.push(r);
      return;
    }
    const level = Math.min(depth, ROAD_WIDTHS.length - 1);
    const rw = ROAD_WIDTHS[level] as number;
    if (w >= h) {
      // vertical corridor: splits the width
      const xs = (r.x0 + r.x1) / 2 + (rand() - 0.5) * 0.3 * (w - rw);
      roads.push({
        x0: xs,
        z0: conn.north ?? r.z0,
        x1: xs,
        z1: conn.south ?? r.z1,
        q0: r.z0,
        q1: r.z1,
        width: rw,
        level,
      });
      split({ x0: r.x0, z0: r.z0, x1: xs - rw / 2, z1: r.z1 }, depth + 1, {
        west: conn.west,
        east: xs,
        north: conn.north,
        south: conn.south,
      });
      split({ x0: xs + rw / 2, z0: r.z0, x1: r.x1, z1: r.z1 }, depth + 1, {
        west: xs,
        east: conn.east,
        north: conn.north,
        south: conn.south,
      });
    } else {
      // horizontal corridor: splits the depth
      const zs = (r.z0 + r.z1) / 2 + (rand() - 0.5) * 0.3 * (h - rw);
      roads.push({
        x0: conn.west ?? r.x0,
        z0: zs,
        x1: conn.east ?? r.x1,
        z1: zs,
        q0: r.x0,
        q1: r.x1,
        width: rw,
        level,
      });
      split({ x0: r.x0, z0: r.z0, x1: r.x1, z1: zs - rw / 2 }, depth + 1, {
        west: conn.west,
        east: conn.east,
        north: conn.north,
        south: zs,
      });
      split({ x0: r.x0, z0: zs + rw / 2, x1: r.x1, z1: r.z1 }, depth + 1, {
        west: conn.west,
        east: conn.east,
        north: zs,
        south: conn.south,
      });
    }
  };

  split({ x0: -half, z0: -half, x1: half, z1: half }, 0, {});

  // blocks -> lots -> buildings
  const lots: LotSpec[] = [];
  const buildings: BuildingSpec[] = [];
  for (const b of blocks) {
    const xc = [b.x0, ...sliceAxis(rand, b.x0, b.x1), b.x1];
    const zc = [b.z0, ...sliceAxis(rand, b.z0, b.z1), b.z1];
    for (let i = 0; i < xc.length - 1; i++) {
      for (let j = 0; j < zc.length - 1; j++) {
        const lot: Region = { x0: xc[i] as number, z0: zc[j] as number, x1: xc[i + 1] as number, z1: zc[j + 1] as number };
        const roll = rand();
        const kind: LotSpec['kind'] = roll < 0.12 ? 'park' : roll < 0.18 ? 'empty' : 'building';
        lots.push({ ...lot, kind });
        if (kind !== 'building') continue;
        const spec = makeBuilding(rand, lot);
        if (spec !== null) buildings.push(spec);
        else lots[lots.length - 1]!.kind = 'empty';
      }
    }
  }

  const graph = buildGraph(roads);
  const towers = [...buildings]
    .sort((a, b) => b.h - a.h)
    .slice(0, 8)
    .map((b) => ({ x: b.x, z: b.z, h: b.h }));
  const splinePoints = buildSplinePoints(graph, rand, CITY_SIZE, towers);

  return {
    seed: seed >>> 0,
    size: CITY_SIZE,
    roads,
    blocks,
    lots,
    buildings,
    edges: graph.edges,
    splinePoints,
    towers,
  };
}
