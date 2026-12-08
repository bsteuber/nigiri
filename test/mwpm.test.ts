import { describe, expect, test } from 'bun:test';
import { sharedBlossomDual, solveMaxWeightMatching, type WeightedEdge } from '../src/engine/mwpm.ts';

/** Exact brute-force solver for n <= 12 to prove optimality of Edmonds MWPM. */
function bruteForceMWPM(
  n: number,
  edges: WeightedEdge[],
  maxCardinality: boolean,
): { size: number; weight: number } {
  const adj: number[][] = Array.from({ length: n }, () => new Array(n).fill(Number.NEGATIVE_INFINITY));
  for (const e of edges) {
    if (e.u === e.v) continue;
    const w = Math.round(e.weight);
    if (w > adj[e.u]![e.v]!) {
      adj[e.u]![e.v] = w;
      adj[e.v]![e.u] = w;
    }
  }

  let bestSize = 0;
  let bestWeight = 0;
  const used = new Uint8Array(n);

  function dfs(firstFree: number, curSize: number, curWeight: number): void {
    // Evaluate current matching
    if (maxCardinality) {
      if (curSize > bestSize || (curSize === bestSize && curWeight > bestWeight)) {
        bestSize = curSize;
        bestWeight = curWeight;
      }
    } else {
      if (curWeight > bestWeight) {
        bestSize = curSize;
        bestWeight = curWeight;
      }
    }

    let u = firstFree;
    while (u < n && used[u]) u++;
    if (u >= n) return;

    // Option 1: leave u unmatched
    used[u] = 1;
    dfs(u + 1, curSize, curWeight);
    used[u] = 0;

    // Option 2: match u with some v > u
    used[u] = 1;
    for (let v = u + 1; v < n; v++) {
      if (!used[v] && Number.isFinite(adj[u]![v]!)) {
        used[v] = 1;
        dfs(u + 1, curSize + 1, curWeight + adj[u]![v]!);
        used[v] = 0;
      }
    }
    used[u] = 0;
  }

  dfs(0, 0, 0);
  return { size: bestSize, weight: bestWeight };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function verifyMatchingStructure(n: number, edges: WeightedEdge[], result: ReturnType<typeof solveMaxWeightMatching>): void {
  const edgeWeightMap = new Map<string, number>();
  for (const e of edges) {
    if (e.u === e.v) continue;
    const a = Math.min(e.u, e.v);
    const b = Math.max(e.u, e.v);
    const key = `${a}:${b}`;
    const w = Math.round(e.weight);
    const prev = edgeWeightMap.get(key);
    if (prev === undefined || w > prev) edgeWeightMap.set(key, w);
  }

  const seen = new Set<number>();
  let sum = 0;
  for (const [u, v] of result.pairs) {
    expect(u).toBeLessThan(v);
    expect(seen.has(u)).toBe(false);
    expect(seen.has(v)).toBe(false);
    seen.add(u);
    seen.add(v);
    expect(result.mate[u]).toBe(v);
    expect(result.mate[v]).toBe(u);
    const w = edgeWeightMap.get(`${u}:${v}`);
    expect(w).toBeDefined();
    sum += w!;
  }
  expect(sum).toBe(result.totalWeight);
}

describe('solveMaxWeightMatching (Edmonds Blossom)', () => {
  test('handles empty, single-node, and classic blossom cases', () => {
    expect(solveMaxWeightMatching(0, []).pairs).toEqual([]);
    expect(solveMaxWeightMatching(1, []).pairs).toEqual([]);

    // Classic pentagon + stem requiring nested blossom shrink & expand
    const edges: WeightedEdge[] = [
      { u: 0, v: 1, weight: 9 },
      { u: 1, v: 2, weight: 8 },
      { u: 2, v: 3, weight: 10 },
      { u: 3, v: 4, weight: 12 },
      { u: 4, v: 1, weight: 11 },
      { u: 4, v: 5, weight: 6 },
    ];
    for (const maxCard of [true, false]) {
      const res = solveMaxWeightMatching(6, edges, { maxCardinality: maxCard });
      const ref = bruteForceMWPM(6, edges, maxCard);
      verifyMatchingStructure(6, edges, res);
      expect(res.pairs.length).toBe(ref.size);
      expect(res.totalWeight).toBe(ref.weight);
    }
  });

  test('matches exact brute-force on 400 random graphs (nested blossoms, sparse, negative weights)', () => {
    const rand = mulberry32(20261206);

    for (let trial = 0; trial < 400; trial++) {
      const n = 2 + Math.floor(rand() * 9); // 2..10 vertices
      const density = 0.25 + rand() * 0.75;
      const includeNegatives = trial % 3 === 0;
      const largeWeights = trial % 5 === 0;

      const edges: WeightedEdge[] = [];
      for (let u = 0; u < n; u++) {
        for (let v = u + 1; v < n; v++) {
          if (rand() <= density) {
            let w: number;
            if (largeWeights) {
              w = Math.floor((rand() - (includeNegatives ? 0.3 : 0)) * 1_000_000_000);
            } else {
              w = Math.floor((rand() - (includeNegatives ? 0.5 : 0)) * 40);
            }
            edges.push({ u, v, weight: w });
          }
        }
      }

      for (const maxCard of [true, false]) {
        const res = solveMaxWeightMatching(n, edges, { maxCardinality: maxCard });
        const ref = bruteForceMWPM(n, edges, maxCard);
        verifyMatchingStructure(n, edges, res);
        if (maxCard) {
          expect(res.pairs.length).toBe(ref.size);
        }
        expect(res.totalWeight).toBe(ref.weight);
      }
    }
  });

  test('handles large tournament-scale weight ratios (1e12 down to 1) cleanly', () => {
    const rand = mulberry32(424242);
    const n = 10;
    const edges: WeightedEdge[] = [];
    for (let u = 0; u < n; u++) {
      for (let v = u + 1; v < n; v++) {
        const isRematch = rand() < 0.25;
        const base = isRematch ? 0 : 1_000_000_000_000;
        const score = Math.floor(rand() * 200_000_000);
        const seed = Math.floor(rand() * 10_000);
        const color = Math.floor(rand() * 3);
        edges.push({ u, v, weight: base + score + seed + color });
      }
    }
    const res = solveMaxWeightMatching(n, edges, { maxCardinality: true });
    const ref = bruteForceMWPM(n, edges, true);
    verifyMatchingStructure(n, edges, res);
    expect(res.pairs.length).toBe(5);
    expect(res.totalWeight).toBe(ref.weight);
  });

  test('stays exact when intermediate duals exceed 53-bit safe integers (BigInt fallback)', () => {
    const B = 2 ** 53 - 64;
    const A = B / 2;
    const edges: WeightedEdge[] = [
      { u: 0, v: 5, weight: -A + 3 },
      { u: 0, v: 6, weight: -7 },
      { u: 0, v: 7, weight: -B - 3 },
      { u: 1, v: 3, weight: B + 3 },
      { u: 2, v: 4, weight: -4 },
      { u: 2, v: 5, weight: A - 1 },
      { u: 2, v: 7, weight: -6 },
      { u: 3, v: 7, weight: B + 3 },
      { u: 4, v: 6, weight: A },
    ];
    const res = solveMaxWeightMatching(8, edges, { maxCardinality: true });
    expect(res.pairs).toEqual([
      [0, 5],
      [1, 3],
      [2, 7],
      [4, 6],
    ]);
    expect(res.totalWeight).toBe(B);
  });

  test('accumulates large alternating +/- matched weights without float cancellation loss', () => {
    const big = 1_000_000_000_000_000; // 1e15, safe integer individually; 10*big > MAX_SAFE_INTEGER
    const edges: WeightedEdge[] = [];
    for (let i = 0; i < 10; i++) {
      edges.push({ u: 2 * i, v: 2 * i + 1, weight: big + 1 });
    }
    for (let i = 10; i < 20; i++) {
      edges.push({ u: 2 * i, v: 2 * i + 1, weight: -big });
    }
    const res = solveMaxWeightMatching(40, edges, { maxCardinality: true });
    expect(res.pairs.length).toBe(20);
    expect(res.totalWeight).toBe(10);
    expect(res.totalWeightBig).toBe(10n);

    // Exact BigInt totalWeightBig preserves low bits even when sum exceeds 2^53
    const elevenBig: WeightedEdge[] = Array.from({ length: 11 }, (_, i) => ({
      u: 2 * i,
      v: 2 * i + 1,
      weight: 1_000_000_000_000_001,
    }));
    const resEleven = solveMaxWeightMatching(22, elevenBig, { maxCardinality: true });
    expect(resEleven.totalWeightBig).toBe(11_000_000_000_000_011n);
  });

  test('exports verified exact LP duals (including positive nested blossoms) when includeDuals is true', () => {
    const rand = mulberry32(998877);
    let sawPositiveBlossom = false;

    for (let trial = 0; trial < 150; trial++) {
      const n = 4 + 2 * Math.floor(rand() * 5); // even 4..12
      const edges: WeightedEdge[] = [];
      for (let u = 0; u < n; u++) {
        for (let v = u + 1; v < n; v++) {
          if (rand() < 0.7 || (u + 1 === v && (u & 1) === 0)) {
            edges.push({ u, v, weight: Math.floor((rand() - 0.3) * 100) });
          }
        }
      }

      const res = solveMaxWeightMatching(n, edges, { maxCardinality: true, includeDuals: true });
      expect(res.pairs.length * 2).toBe(n);
      expect(res.duals).toBeDefined();
      const duals = res.duals!;
      if (duals.hasPositiveBlossoms) sawPositiveBlossom = true;

      // Every input edge must satisfy LP dual feasibility: y[u] + y[v] + sharedBlossomDual(u,v) >= 2*w
      for (const e of edges) {
        const slack =
          duals.vertexDuals[e.u]! +
          duals.vertexDuals[e.v]! +
          sharedBlossomDual(duals, e.u, e.v) -
          2 * Math.round(e.weight);
        expect(slack).toBeGreaterThanOrEqual(0);
      }

      // Every matched edge must be tight (complementary slackness)
      const weightByPair = new Map<string, number>();
      for (const e of edges) {
        const a = Math.min(e.u, e.v);
        const b = Math.max(e.u, e.v);
        const w = Math.round(e.weight);
        const prev = weightByPair.get(`${a}:${b}`);
        if (prev === undefined || w > prev) weightByPair.set(`${a}:${b}`, w);
      }
      for (const [u, v] of res.pairs) {
        const w = weightByPair.get(`${u}:${v}`)!;
        const slack =
          duals.vertexDuals[u]! +
          duals.vertexDuals[v]! +
          sharedBlossomDual(duals, u, v) -
          2 * w;
        expect(slack).toBe(0);
      }
    }

    expect(sawPositiveBlossom).toBe(true);
  });
});
