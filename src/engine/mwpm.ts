/**
 * Exact Maximum-Weight Matching on general undirected graphs (Edmonds' primal-dual
 * blossom algorithm, Gabow 1976 / Galil 1986 formulation).
 *
 * Uses exact integer dual arithmetic (zero floating-point slack drift) with:
 * - an O(E) dual-feasible greedy warm start + O(E) LP optimality certificate for
 *   fast even-sized perfect matchings on normal weights (1,500+ players in ms), and
 * - an automatic exact BigInt fallback when weights exceed safe 53-bit integer bounds.
 */

export interface WeightedEdge {
  u: number;
  v: number;
  /** Integer weight (non-integers are rounded to nearest integer). */
  weight: number;
}

export interface MatchingOptions {
  /**
   * When true (default), finds a maximum-weight matching among all matchings of
   * maximum possible cardinality (a perfect matching whenever one exists).
   * When false, finds a maximum-weight matching of any cardinality.
   */
  maxCardinality?: boolean;
  /**
   * When true, attach verified exact LP duals (`MatchingResult.duals`) for perfect
   * matchings so callers can perform exact dual pricing / column generation.
   */
  includeDuals?: boolean;
}

export interface MatchingDuals {
  /** Verified exact integer vertex duals y_v (length n). */
  vertexDuals: Float64Array;
  /** True when at least one active odd blossom has strictly positive dual z_B > 0. */
  hasPositiveBlossoms: boolean;
  /** Top-level blossom id containing vertex v (length n). */
  topBlossom: Int32Array;
  /** Parent blossom id in the active blossom forest, or -1 for roots (length 2*n). */
  blossomParent: Int32Array;
  /** Verified exact integer blossom duals z_B >= 0 for active blossoms (length 2*n; 0 for inactive). */
  blossomDuals: Float64Array;
}

export interface MatchingResult {
  /** mate[v] = matched partner vertex index, or -1 if unmatched. */
  mate: Int32Array;
  /** List of matched unordered pairs [u, v] with u < v. */
  pairs: Array<[number, number]>;
  /** Sum of weights of matched edges (exact within IEEE-754 safe integer range; use `totalWeightBig` beyond 2^53). */
  totalWeight: number;
  /** Exact arbitrary-precision sum of weights of matched edges. */
  totalWeightBig: bigint;
  /**
   * Verified exact LP dual solution (present only when `options.includeDuals` is true,
   * a perfect matching was found, and the exact primal-dual optimality certificate passed).
   */
  duals?: MatchingDuals;
}

/**
 * Sum of blossom duals z_B over all active odd blossoms B containing both u and v.
 * Returns 0 immediately when u and v do not share a top-level blossom.
 */
export function sharedBlossomDual(duals: MatchingDuals, u: number, v: number): number {
  if (!duals.hasPositiveBlossoms || duals.topBlossom[u] !== duals.topBlossom[v]) {
    return 0;
  }
  const parent = duals.blossomParent;
  const bDual = duals.blossomDuals;
  let sum = 0;
  let bu = parent[u]!;
  while (bu !== -1) {
    const db = bDual[bu]!;
    if (db > 0) {
      let bv = parent[v]!;
      while (bv !== -1) {
        if (bv === bu) {
          sum += db;
          break;
        }
        bv = parent[bv]!;
      }
    }
    bu = parent[bu]!;
  }
  return sum;
}

function evenFloor(x: number): number {
  const f = Math.floor(x);
  return Math.abs(f % 2) === 1 ? f - 1 : f;
}

function evenCeil(x: number): number {
  const c = Math.ceil(x);
  return Math.abs(c % 2) === 1 ? c + 1 : c;
}

function evenCeilBig(x: bigint): bigint {
  return (x & 1n) !== 0n ? x + 1n : x;
}

export function solveMaxWeightMatching(
  nodeCount: number,
  rawEdges: ReadonlyArray<WeightedEdge>,
  options: MatchingOptions = {},
): MatchingResult {
  const maxCardinality = options.maxCardinality ?? true;
  const includeDuals = options.includeDuals ?? false;
  const n = nodeCount;

  if (n <= 0 || rawEdges.length === 0) {
    return { mate: new Int32Array(Math.max(0, n)).fill(-1), pairs: [], totalWeight: 0, totalWeightBig: 0n };
  }

  // Deduplicate parallel edges (keep maximum weight) and ignore self-loops.
  const dedup = new Map<number, number>();
  let maxAbsWeight = 0;
  for (let i = 0; i < rawEdges.length; i++) {
    const e = rawEdges[i]!;
    let u = e.u;
    let v = e.v;
    if (u === v || u < 0 || v < 0 || u >= n || v >= n) continue;
    if (u > v) {
      const tmp = u;
      u = v;
      v = tmp;
    }
    const w = Math.round(e.weight);
    const absW = Math.abs(w);
    if (absW > maxAbsWeight) maxAbsWeight = absW;
    const key = u * n + v;
    const prev = dedup.get(key);
    if (prev === undefined || w > prev) {
      dedup.set(key, w);
    }
  }

  const m = dedup.size;
  if (m === 0) {
    return { mate: new Int32Array(n).fill(-1), pairs: [], totalWeight: 0, totalWeightBig: 0n };
  }

  // Flat edge arrays
  const endpoint = new Int32Array(2 * m);
  const edgeWeight = new Float64Array(m);
  const degree = new Int32Array(n);

  let idx = 0;
  for (const [key, w] of dedup) {
    const u = Math.floor(key / n);
    const v = key - u * n;
    endpoint[2 * idx] = u;
    endpoint[2 * idx + 1] = v;
    edgeWeight[idx] = w;
    degree[u]!++;
    degree[v]!++;
    idx++;
  }

  // CSR adjacency list of opposite endpoint indices p (neighbor is endpoint[p],
  // edge index is p >> 1, local endpoint is p ^ 1).
  const adjOffset = new Int32Array(n + 1);
  for (let v = 0; v < n; v++) {
    adjOffset[v + 1] = adjOffset[v]! + degree[v]!;
  }
  const adjCursor = new Int32Array(adjOffset);
  const adjEnd = new Int32Array(2 * m);
  for (let k = 0; k < m; k++) {
    const u = endpoint[2 * k]!;
    const v = endpoint[2 * k + 1]!;
    adjEnd[adjCursor[u]!] = 2 * k + 1;
    adjCursor[u]!++;
    adjEnd[adjCursor[v]!] = 2 * k;
    adjCursor[v]!++;
  }

  // Guard initial 2*w / slack arithmetic; dynamic Number.isSafeInteger checks inside
  // runEdmondsNumber catch any intermediate overflow and fall back to runEdmondsBigInt.
  const safeLimit = Math.floor(Number.MAX_SAFE_INTEGER / 8);
  if (maxAbsWeight > safeLimit) {
    return runEdmondsBigInt(n, m, endpoint, edgeWeight, adjOffset, adjEnd, maxCardinality);
  }

  // Fast warm-start path for even-sized graphs seeking a perfect matching:
  // Accepted ONLY when a perfect matching is found AND passes an O(E) exact LP optimality certificate.
  if (maxCardinality && n % 2 === 0) {
    const fast = runEdmondsNumber(n, m, endpoint, edgeWeight, adjOffset, adjEnd, true, true, includeDuals);
    if (fast !== null && fast.pairs.length * 2 === n) {
      return fast;
    }
  }

  const cold = runEdmondsNumber(n, m, endpoint, edgeWeight, adjOffset, adjEnd, maxCardinality, false, includeDuals);
  if (cold !== null) return cold;

  return runEdmondsBigInt(n, m, endpoint, edgeWeight, adjOffset, adjEnd, maxCardinality);
}

/**
 * Fast exact safe-integer Edmonds implementation.
 * Returns null if any intermediate dual/slack leaves safe integer range or if a warm-start
 * result fails the O(E) LP optimality certificate (triggering fallback).
 */
function runEdmondsNumber(
  n: number,
  m: number,
  endpoint: Int32Array,
  edgeWeight: Float64Array,
  adjOffset: Int32Array,
  adjEnd: Int32Array,
  maxCardinality: boolean,
  useWarmStart: boolean,
  includeDuals: boolean,
): MatchingResult | null {
  const mateEnd = new Int32Array(n).fill(-1);
  const dualvar = new Float64Array(2 * n);

  if (useWarmStart) {
    for (let v = 0; v < n; v++) {
      const start = adjOffset[v]!;
      const end = adjOffset[v + 1]!;
      if (start === end) {
        dualvar[v] = 0;
        continue;
      }
      let maxW = -Infinity;
      for (let pos = start; pos < end; pos++) {
        const w = edgeWeight[adjEnd[pos]! >> 1]!;
        if (w > maxW) maxW = w;
      }
      dualvar[v] = evenCeil(maxW);
    }
  } else {
    let globalMax = -Infinity;
    for (let k = 0; k < m; k++) {
      const w = edgeWeight[k]!;
      if (w > globalMax) globalMax = w;
    }
    let initDual = evenCeil(globalMax);
    if (!maxCardinality && initDual < 0) initDual = 0;
    for (let v = 0; v < n; v++) {
      dualvar[v] = initDual;
    }
  }

  const slack = (k: number): number => {
    const u = endpoint[2 * k]!;
    const v = endpoint[2 * k + 1]!;
    return dualvar[u]! + dualvar[v]! - 2 * edgeWeight[k]!;
  };

  if (useWarmStart) {
    for (let v = 0; v < n; v++) {
      if (mateEnd[v] !== -1) continue;
      const start = adjOffset[v]!;
      const end = adjOffset[v + 1]!;
      if (start === end) continue;

      let minSlack = Infinity;
      let tightUnmatchedP = -1;
      for (let pos = start; pos < end; pos++) {
        const p = adjEnd[pos]!;
        const k = p >> 1;
        const s = slack(k);
        if (s < minSlack) {
          minSlack = s;
          tightUnmatchedP = -1;
        }
        if (s === minSlack && mateEnd[endpoint[p]!] === -1) {
          tightUnmatchedP = p;
        }
      }

      if (minSlack >= 2 && Number.isFinite(minSlack)) {
        const drop = evenFloor(minSlack);
        if (drop > 0) {
          dualvar[v] = dualvar[v]! - drop;
          minSlack -= drop;
        }
      }

      if (minSlack === 0 && tightUnmatchedP !== -1) {
        const u = endpoint[tightUnmatchedP]!;
        if (mateEnd[u] === -1) {
          mateEnd[v] = tightUnmatchedP;
          mateEnd[u] = tightUnmatchedP ^ 1;
        }
      }
    }
  }

  const label = new Int32Array(2 * n);
  const labelend = new Int32Array(2 * n).fill(-1);
  const inblossom = new Int32Array(n);
  for (let v = 0; v < n; v++) inblossom[v] = v;

  const blossomparent = new Int32Array(2 * n).fill(-1);
  const blossomchilds: Array<number[] | null> = new Array(2 * n).fill(null);
  const blossombase = new Int32Array(2 * n).fill(-1);
  for (let v = 0; v < n; v++) blossombase[v] = v;
  const blossomendps: Array<number[] | null> = new Array(2 * n).fill(null);

  const bestedge = new Int32Array(2 * n).fill(-1);
  const blossombestedges: Array<number[] | null> = new Array(2 * n).fill(null);

  const unusedblossoms: number[] = [];
  for (let b = 2 * n - 1; b >= n; b--) {
    label[b] = -1;
    unusedblossoms.push(b);
  }

  const allowededge = new Uint8Array(m);
  const touchedAllowed: number[] = [];
  const queue: number[] = [];

  const touchedLabeled: number[] = [];
  const touchedBestEdge: number[] = [];
  const activeSBlossoms: number[] = [];
  const activeTBlossoms: number[] = [];
  const activeFreeVertices: number[] = [];
  const inActiveSBlossom = new Uint8Array(2 * n);
  const inActiveTBlossom = new Uint8Array(2 * n);
  const inActiveFree = new Uint8Array(n);
  const bestedgeto = new Int32Array(2 * n).fill(-1);

  const markBestEdge = (b: number, k: number) => {
    if (bestedge[b] === -1) touchedBestEdge.push(b);
    bestedge[b] = k;
    if (b < n && label[b] === 0 && !inActiveFree[b]) {
      inActiveFree[b] = 1;
      activeFreeVertices.push(b);
    }
  };

  const blossomLeaves = (b: number, out: number[]): void => {
    if (b < n) {
      out.push(b);
      return;
    }
    const stack = [b];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const childs = blossomchilds[cur]!;
      for (let i = 0; i < childs.length; i++) {
        const t = childs[i]!;
        if (t < n) out.push(t);
        else stack.push(t);
      }
    }
  };

  const assignLabel = (w: number, t: number, p: number): void => {
    const b = inblossom[w]!;
    if (label[w] === 0) touchedLabeled.push(w);
    if (label[b] === 0 && b !== w) touchedLabeled.push(b);
    label[w] = t;
    label[b] = t;
    labelend[w] = p;
    labelend[b] = p;
    bestedge[w] = -1;
    bestedge[b] = -1;

    if (t === 1) {
      if (!inActiveSBlossom[b]) {
        inActiveSBlossom[b] = 1;
        activeSBlossoms.push(b);
      }
      const leaves: number[] = [];
      blossomLeaves(b, leaves);
      for (let i = 0; i < leaves.length; i++) queue.push(leaves[i]!);
    } else if (t === 2) {
      if (!inActiveTBlossom[b]) {
        inActiveTBlossom[b] = 1;
        activeTBlossoms.push(b);
      }
      const base = blossombase[b]!;
      const mp = mateEnd[base]!;
      assignLabel(endpoint[mp]!, 1, mp ^ 1);
    }
  };

  const scanBlossom = (vInit: number, wInit: number): number => {
    const path: number[] = [];
    let base = -1;
    let v = vInit;
    let w = wInit;
    while (v !== -1 || w !== -1) {
      let b = inblossom[v]!;
      if ((label[b]! & 4) !== 0) {
        base = blossombase[b]!;
        break;
      }
      path.push(b);
      label[b] = 5;
      if (labelend[b] === -1) {
        v = -1;
      } else {
        v = endpoint[labelend[b]!]!;
        b = inblossom[v]!;
        v = endpoint[labelend[b]!]!;
      }
      if (w !== -1) {
        const tmp = v;
        v = w;
        w = tmp;
      }
    }
    for (let i = 0; i < path.length; i++) label[path[i]!] = 1;
    return base;
  };

  const addBlossom = (base: number, k: number): void => {
    let v = endpoint[2 * k]!;
    let w = endpoint[2 * k + 1]!;
    const bb = inblossom[base]!;
    let bv = inblossom[v]!;
    let bw = inblossom[w]!;

    const b = unusedblossoms.pop()!;
    blossombase[b] = base;
    blossomparent[b] = -1;
    blossomparent[bb] = b;

    const path: number[] = [];
    const endps: number[] = [];
    blossomchilds[b] = path;
    blossomendps[b] = endps;

    while (bv !== bb) {
      blossomparent[bv] = b;
      path.push(bv);
      endps.push(labelend[bv]!);
      v = endpoint[labelend[bv]!]!;
      bv = inblossom[v]!;
    }
    path.push(bb);
    path.reverse();
    endps.reverse();
    endps.push(2 * k);

    while (bw !== bb) {
      blossomparent[bw] = b;
      path.push(bw);
      endps.push(labelend[bw]! ^ 1);
      w = endpoint[labelend[bw]!]!;
      bw = inblossom[w]!;
    }

    touchedLabeled.push(b);
    label[b] = 1;
    labelend[b] = labelend[bb]!;
    dualvar[b] = 0;

    if (!inActiveSBlossom[b]) {
      inActiveSBlossom[b] = 1;
      activeSBlossoms.push(b);
    }

    const leaves: number[] = [];
    blossomLeaves(b, leaves);
    for (let i = 0; i < leaves.length; i++) {
      const lv = leaves[i]!;
      if (label[inblossom[lv]!] === 2) queue.push(lv);
      inblossom[lv] = b;
    }

    const touchedTargets: number[] = [];
    for (let i = 0; i < path.length; i++) {
      const sub = path[i]!;
      let nblists: number[][];
      if (blossombestedges[sub] === null) {
        nblists = [];
        const subLeaves: number[] = [];
        blossomLeaves(sub, subLeaves);
        for (let j = 0; j < subLeaves.length; j++) {
          const lv = subLeaves[j]!;
          const list: number[] = [];
          const start = adjOffset[lv]!;
          const end = adjOffset[lv + 1]!;
          for (let pos = start; pos < end; pos++) list.push(adjEnd[pos]! >> 1);
          nblists.push(list);
        }
      } else {
        nblists = [blossombestedges[sub]!];
      }

      for (let li = 0; li < nblists.length; li++) {
        const nblist = nblists[li]!;
        for (let ei = 0; ei < nblist.length; ei++) {
          const ek = nblist[ei]!;
          let eu = endpoint[2 * ek]!;
          let ev = endpoint[2 * ek + 1]!;
          if (inblossom[ev] === b) {
            const tmp = eu;
            eu = ev;
            ev = tmp;
          }
          const nb = inblossom[ev]!;
          if (nb !== b && label[nb] === 1) {
            const curBest = bestedgeto[nb]!;
            if (curBest === -1 || slack(ek) < slack(curBest)) {
              if (curBest === -1) touchedTargets.push(nb);
              bestedgeto[nb] = ek;
            }
          }
        }
      }
      blossombestedges[sub] = null;
      bestedge[sub] = -1;
    }

    const bbe: number[] = [];
    let bestK = -1;
    let bestS = Infinity;
    for (let i = 0; i < touchedTargets.length; i++) {
      const nb = touchedTargets[i]!;
      const ek = bestedgeto[nb]!;
      bestedgeto[nb] = -1;
      bbe.push(ek);
      const s = slack(ek);
      if (bestK === -1 || s < bestS) {
        bestK = ek;
        bestS = s;
      }
    }
    blossombestedges[b] = bbe;
    if (bestK !== -1) markBestEdge(b, bestK);
    else bestedge[b] = -1;
  };

  const expandBlossom = (b: number, endstage: boolean): void => {
    const childs = blossomchilds[b]!;
    const endps = blossomendps[b]!;
    for (let i = 0; i < childs.length; i++) {
      const s = childs[i]!;
      blossomparent[s] = -1;
      if (s < n) {
        inblossom[s] = s;
      } else if (endstage && dualvar[s] === 0) {
        expandBlossom(s, endstage);
      } else {
        const leaves: number[] = [];
        blossomLeaves(s, leaves);
        for (let j = 0; j < leaves.length; j++) inblossom[leaves[j]!] = s;
      }
    }

    if (!endstage && label[b] === 2) {
      const entrychild = inblossom[endpoint[labelend[b]! ^ 1]!]!;
      let j = childs.indexOf(entrychild);
      let jstep: number;
      let endptrick: number;
      if ((j & 1) !== 0) {
        j -= childs.length;
        jstep = 1;
        endptrick = 0;
      } else {
        jstep = -1;
        endptrick = 1;
      }
      let p = labelend[b]!;
      while (j !== 0) {
        const epIdx = (j - endptrick + endps.length) % endps.length;
        const ep = endps[epIdx]!;
        label[endpoint[p ^ 1]!] = 0;
        label[endpoint[ep ^ endptrick ^ 1]!] = 0;
        assignLabel(endpoint[p ^ 1]!, 2, p);
        const ek = ep >> 1;
        if (!allowededge[ek]) {
          allowededge[ek] = 1;
          touchedAllowed.push(ek);
        }
        j += jstep;
        const epIdx2 = (j - endptrick + endps.length) % endps.length;
        p = endps[epIdx2]! ^ endptrick;
        const ek2 = p >> 1;
        if (!allowededge[ek2]) {
          allowededge[ek2] = 1;
          touchedAllowed.push(ek2);
        }
        j += jstep;
      }
      const bv = childs[0]!;
      const epTarget = endpoint[p ^ 1]!;
      if (label[epTarget] === 0) touchedLabeled.push(epTarget);
      if (label[bv] === 0 && bv !== epTarget) touchedLabeled.push(bv);
      label[epTarget] = 2;
      label[bv] = 2;
      labelend[epTarget] = p;
      labelend[bv] = p;
      bestedge[bv] = -1;
      if (!inActiveTBlossom[bv]) {
        inActiveTBlossom[bv] = 1;
        activeTBlossoms.push(bv);
      }

      j += jstep;
      while (childs[(j + childs.length) % childs.length] !== entrychild) {
        const bvCur = childs[(j + childs.length) % childs.length]!;
        if (label[bvCur] === 1) {
          j += jstep;
          continue;
        }
        const leaves: number[] = [];
        blossomLeaves(bvCur, leaves);
        let lvFound = -1;
        for (let li = 0; li < leaves.length; li++) {
          if (label[leaves[li]!] !== 0) {
            lvFound = leaves[li]!;
            break;
          }
        }
        if (lvFound !== -1) {
          label[lvFound] = 0;
          label[endpoint[mateEnd[blossombase[bvCur]!]!]!] = 0;
          assignLabel(lvFound, 2, labelend[lvFound]!);
        }
        j += jstep;
      }
    }

    label[b] = -1;
    labelend[b] = -1;
    blossomchilds[b] = null;
    blossomendps[b] = null;
    blossombase[b] = -1;
    blossombestedges[b] = null;
    bestedge[b] = -1;
    unusedblossoms.push(b);
  };

  const augmentBlossom = (b: number, v: number): void => {
    let t = v;
    while (blossomparent[t] !== b) t = blossomparent[t]!;
    if (t >= n) augmentBlossom(t, v);
    const childs = blossomchilds[b]!;
    const endps = blossomendps[b]!;
    const i = childs.indexOf(t);
    let j = i;
    let jstep: number;
    let endptrick: number;
    if ((i & 1) !== 0) {
      j -= childs.length;
      jstep = 1;
      endptrick = 0;
    } else {
      jstep = -1;
      endptrick = 1;
    }
    while (j !== 0) {
      j += jstep;
      let tj = childs[(j + childs.length) % childs.length]!;
      const p = endps[(j - endptrick + endps.length) % endps.length]! ^ endptrick;
      if (tj >= n) augmentBlossom(tj, endpoint[p]!);
      j += jstep;
      tj = childs[(j + childs.length) % childs.length]!;
      if (tj >= n) augmentBlossom(tj, endpoint[p ^ 1]!);
      mateEnd[endpoint[p]!] = p ^ 1;
      mateEnd[endpoint[p ^ 1]!] = p;
    }
    if (i > 0) {
      blossomchilds[b] = childs.slice(i).concat(childs.slice(0, i));
      blossomendps[b] = endps.slice(i).concat(endps.slice(0, i));
    }
    blossombase[b] = blossombase[blossomchilds[b]![0]!]!;
  };

  const unmatched = new Set<number>();
  for (let v = 0; v < n; v++) {
    if (mateEnd[v] === -1 && adjOffset[v]! < adjOffset[v + 1]!) unmatched.add(v);
  }

  const augmentMatching = (k: number): void => {
    const v0 = endpoint[2 * k]!;
    const w0 = endpoint[2 * k + 1]!;
    const starts: Array<[number, number]> = [
      [v0, 2 * k + 1],
      [w0, 2 * k],
    ];
    for (let si = 0; si < 2; si++) {
      let [s, p] = starts[si]!;
      while (true) {
        const bs = inblossom[s]!;
        if (bs >= n) augmentBlossom(bs, s);
        mateEnd[s] = p;
        unmatched.delete(s);
        if (labelend[bs] === -1) break;
        const t = endpoint[labelend[bs]!]!;
        const bt = inblossom[t]!;
        s = endpoint[labelend[bt]!]!;
        const j = endpoint[labelend[bt]! ^ 1]!;
        if (bt >= n) augmentBlossom(bt, j);
        mateEnd[j] = labelend[bt]!;
        unmatched.delete(j);
        p = labelend[bt]! ^ 1;
      }
    }
  };

  const maxStages = Math.floor(unmatched.size / 2) + 1;
  for (let stage = 0; stage < maxStages; stage++) {
    if (unmatched.size < 2) break;

    for (let i = 0; i < touchedLabeled.length; i++) {
      const b = touchedLabeled[i]!;
      if (label[b] !== -1) {
        label[b] = 0;
        labelend[b] = -1;
      }
    }
    touchedLabeled.length = 0;

    for (let i = 0; i < touchedBestEdge.length; i++) bestedge[touchedBestEdge[i]!] = -1;
    touchedBestEdge.length = 0;

    for (let i = 0; i < activeSBlossoms.length; i++) {
      const b = activeSBlossoms[i]!;
      inActiveSBlossom[b] = 0;
      if (b >= n) blossombestedges[b] = null;
    }
    activeSBlossoms.length = 0;

    for (let i = 0; i < activeTBlossoms.length; i++) inActiveTBlossom[activeTBlossoms[i]!] = 0;
    activeTBlossoms.length = 0;

    for (let i = 0; i < activeFreeVertices.length; i++) inActiveFree[activeFreeVertices[i]!] = 0;
    activeFreeVertices.length = 0;

    for (let i = 0; i < touchedAllowed.length; i++) allowededge[touchedAllowed[i]!] = 0;
    touchedAllowed.length = 0;
    queue.length = 0;

    for (const v of unmatched) {
      if (mateEnd[v] === -1 && label[inblossom[v]!] === 0) assignLabel(v, 1, -1);
    }

    let augmented = false;
    while (true) {
      let qHead = 0;
      while (qHead < queue.length && !augmented) {
        const v = queue[qHead++]!;
        const start = adjOffset[v]!;
        const end = adjOffset[v + 1]!;
        for (let pos = start; pos < end; pos++) {
          const p = adjEnd[pos]!;
          const k = p >> 1;
          const w = endpoint[p]!;
          if (inblossom[v] === inblossom[w]) continue;

          let kslack = 0;
          if (!allowededge[k]) {
            kslack = slack(k);
            if (!Number.isSafeInteger(kslack)) return null;
            if (kslack <= 0) {
              allowededge[k] = 1;
              touchedAllowed.push(k);
            }
          }

          if (allowededge[k]) {
            const bw = inblossom[w]!;
            if (label[bw] === 0) {
              assignLabel(w, 2, p ^ 1);
            } else if (label[bw] === 1) {
              const base = scanBlossom(v, w);
              if (base >= 0) {
                addBlossom(base, k);
              } else {
                augmentMatching(k);
                augmented = true;
                break;
              }
            } else if (label[w] === 0) {
              touchedLabeled.push(w);
              label[w] = 2;
              labelend[w] = p ^ 1;
            }
          } else if (label[inblossom[w]!] === 1) {
            const bv = inblossom[v]!;
            if (bestedge[bv] === -1 || kslack < slack(bestedge[bv]!)) markBestEdge(bv, k);
          } else if (label[w] === 0) {
            if (bestedge[w] === -1 || kslack < slack(bestedge[w]!)) markBestEdge(w, k);
          }
        }
      }
      queue.length = 0;

      if (augmented) break;

      let deltatype = -1;
      let delta = Infinity;
      let deltaedge = -1;
      let deltablossom = -1;

      if (!maxCardinality) {
        deltatype = 1;
        for (let i = 0; i < activeSBlossoms.length; i++) {
          const b = activeSBlossoms[i]!;
          if (blossombase[b]! >= 0 && blossomparent[b] === -1 && label[b] === 1) {
            const leaves: number[] = [];
            blossomLeaves(b, leaves);
            for (let j = 0; j < leaves.length; j++) {
              const dv = dualvar[leaves[j]!]!;
              if (dv < delta) delta = dv;
            }
          }
        }
      }

      for (let i = 0; i < activeFreeVertices.length; i++) {
        const v = activeFreeVertices[i]!;
        if (label[inblossom[v]!] === 0 && bestedge[v] !== -1) {
          const d = slack(bestedge[v]!);
          if (deltatype === -1 || d < delta) {
            delta = d;
            deltatype = 2;
            deltaedge = bestedge[v]!;
          }
        }
      }

      for (let i = 0; i < activeSBlossoms.length; i++) {
        const b = activeSBlossoms[i]!;
        if (blossombase[b]! >= 0 && blossomparent[b] === -1 && label[b] === 1 && bestedge[b] !== -1) {
          const d = slack(bestedge[b]!) / 2;
          if (deltatype === -1 || d < delta) {
            delta = d;
            deltatype = 3;
            deltaedge = bestedge[b]!;
          }
        }
      }

      for (let i = 0; i < activeTBlossoms.length; i++) {
        const b = activeTBlossoms[i]!;
        if (b >= n && blossombase[b]! >= 0 && blossomparent[b] === -1 && label[b] === 2) {
          const d = dualvar[b]! / 2;
          if (deltatype === -1 || d < delta) {
            delta = d;
            deltatype = 4;
            deltablossom = b;
          }
        }
      }

      if (deltatype === -1) {
        if (!maxCardinality) {
          deltatype = 1;
          delta = 0;
        } else {
          break;
        }
      }

      if (!Number.isSafeInteger(delta)) return null;

      if (delta !== 0) {
        for (let i = 0; i < activeSBlossoms.length; i++) {
          const b = activeSBlossoms[i]!;
          if (blossombase[b]! >= 0 && blossomparent[b] === -1 && label[b] === 1) {
            const leaves: number[] = [];
            blossomLeaves(b, leaves);
            for (let j = 0; j < leaves.length; j++) {
              const v = leaves[j]!;
              const nv = dualvar[v]! - delta;
              if (!Number.isSafeInteger(nv)) return null;
              dualvar[v] = nv;
            }
            if (b >= n) {
              const nb = dualvar[b]! + 2 * delta;
              if (!Number.isSafeInteger(nb)) return null;
              dualvar[b] = nb;
            }
          }
        }
        for (let i = 0; i < activeTBlossoms.length; i++) {
          const b = activeTBlossoms[i]!;
          if (blossombase[b]! >= 0 && blossomparent[b] === -1 && label[b] === 2) {
            const leaves: number[] = [];
            blossomLeaves(b, leaves);
            for (let j = 0; j < leaves.length; j++) {
              const v = leaves[j]!;
              const nv = dualvar[v]! + delta;
              if (!Number.isSafeInteger(nv)) return null;
              dualvar[v] = nv;
            }
            if (b >= n) {
              const nb = dualvar[b]! - 2 * delta;
              if (!Number.isSafeInteger(nb)) return null;
              dualvar[b] = nb;
            }
          }
        }
      }

      if (deltatype === 1) {
        break;
      } else if (deltatype === 2) {
        if (!allowededge[deltaedge]) {
          allowededge[deltaedge] = 1;
          touchedAllowed.push(deltaedge);
        }
        let u = endpoint[2 * deltaedge]!;
        let v = endpoint[2 * deltaedge + 1]!;
        if (label[inblossom[u]!] === 0) {
          const tmp = u;
          u = v;
          v = tmp;
        }
        queue.push(u);
      } else if (deltatype === 3) {
        if (!allowededge[deltaedge]) {
          allowededge[deltaedge] = 1;
          touchedAllowed.push(deltaedge);
        }
        queue.push(endpoint[2 * deltaedge]!);
      } else if (deltatype === 4) {
        expandBlossom(deltablossom, false);
      }
    }

    if (!augmented) break;

    for (let i = 0; i < activeSBlossoms.length; i++) {
      const b = activeSBlossoms[i]!;
      if (b >= n && blossomparent[b] === -1 && blossombase[b]! >= 0 && label[b] === 1 && dualvar[b] === 0) {
        expandBlossom(b, true);
      }
    }
  }

  // Extract matching using exact BigInt accumulation so alternating large +/- weights
  // never lose precision before cancellation.
  const mate = new Int32Array(n).fill(-1);
  const pairs: Array<[number, number]> = [];
  let totalWeightBig = 0n;
  for (let v = 0; v < n; v++) {
    const p = mateEnd[v]!;
    if (p !== -1) {
      const u = endpoint[p]!;
      mate[v] = u;
      if (v < u) {
        pairs.push([v, u]);
        totalWeightBig += BigInt(edgeWeight[p >> 1]!);
      }
    }
  }

  // Complete O(V + E * depth) exact LP optimality certificate on warm-start perfect matchings
  // (and whenever exact LP duals are requested for column generation / pricing):
  // Verifies:
  // 1. All vertex & active blossom duals are exact safe integers, and blossom duals >= 0.
  // 2. Every positive-dual blossom (top-level or nested) is odd and full.
  // 3. Exact primal-dual equality: 2 * totalWeight === sum(dualvar[v]) + sum((|B|-1)/2 * dualvar[B]).
  // 4. Dual feasibility on EVERY edge (including edges inside nested blossoms):
  //    dualvar[u] + dualvar[v] + sum_{B contains both u and v} dualvar[B] - 2 * w(u, v) >= 0.
  let duals: MatchingDuals | undefined;
  if ((useWarmStart || includeDuals) && pairs.length * 2 === n) {
    let dualSumBig = 0n;
    for (let v = 0; v < n; v++) {
      if (!Number.isSafeInteger(dualvar[v]!)) return null;
      dualSumBig += BigInt(dualvar[v]!);
    }

    // Track positive-dual blossoms for exact nested-blossom edge slack checks
    let hasPositiveBlossoms = false;
    for (let b = n; b < 2 * n; b++) {
      if (blossombase[b]! >= 0) {
        const db = dualvar[b]!;
        if (!Number.isSafeInteger(db) || db < 0) return null;
        if (db > 0) {
          hasPositiveBlossoms = true;
          const leaves: number[] = [];
          blossomLeaves(b, leaves);
          if ((leaves.length & 1) === 0) return null;
          let internalMatched = 0;
          const leafSet = new Set(leaves);
          for (let i = 0; i < leaves.length; i++) {
            if (leafSet.has(mate[leaves[i]!]!)) internalMatched++;
          }
          if (internalMatched !== leaves.length - 1) return null;
          dualSumBig += BigInt((leaves.length - 1) / 2) * BigInt(db);
        }
      } else {
        dualvar[b] = 0;
      }
    }

    if (dualSumBig !== 2n * totalWeightBig) return null;

    // Helper: sum dualvar[B] over all blossoms B containing both u and v
    const ancestorStamp = hasPositiveBlossoms ? new Int32Array(2 * n) : null;
    let stamp = 0;
    for (let k = 0; k < m; k++) {
      const u = endpoint[2 * k]!;
      const v = endpoint[2 * k + 1]!;
      let edgeSlack = BigInt(dualvar[u]!) + BigInt(dualvar[v]!) - 2n * BigInt(edgeWeight[k]!);
      if (hasPositiveBlossoms && inblossom[u] === inblossom[v]) {
        stamp++;
        let bu = blossomparent[u]!;
        while (bu !== -1) {
          ancestorStamp![bu] = stamp;
          bu = blossomparent[bu]!;
        }
        let bv = blossomparent[v]!;
        while (bv !== -1) {
          if (ancestorStamp![bv] === stamp) {
            edgeSlack += BigInt(dualvar[bv]!);
          }
          bv = blossomparent[bv]!;
        }
      }
      if (edgeSlack < 0n) return null;
    }

    if (includeDuals) {
      const vertexDuals = dualvar.slice(0, n);
      const blossomDuals = new Float64Array(2 * n);
      if (hasPositiveBlossoms) {
        for (let b = n; b < 2 * n; b++) {
          blossomDuals[b] = dualvar[b]!;
        }
      }
      duals = {
        vertexDuals,
        hasPositiveBlossoms,
        topBlossom: inblossom,
        blossomParent: blossomparent,
        blossomDuals,
      };
    }
  }

  return duals !== undefined
    ? { mate, pairs, totalWeight: Number(totalWeightBig), totalWeightBig, duals }
    : { mate, pairs, totalWeight: Number(totalWeightBig), totalWeightBig };
}

/**
 * Exact arbitrary-precision BigInt fallback for graphs whose weights exceed
 * safe 53-bit integer intermediate dual bounds.
 */
function runEdmondsBigInt(
  n: number,
  m: number,
  endpoint: Int32Array,
  edgeWeightNum: Float64Array,
  adjOffset: Int32Array,
  adjEnd: Int32Array,
  maxCardinality: boolean,
): MatchingResult {
  const edgeWeight: bigint[] = new Array(m);
  let globalMax = BigInt(Math.round(edgeWeightNum[0]!));
  for (let k = 0; k < m; k++) {
    const w = BigInt(Math.round(edgeWeightNum[k]!));
    edgeWeight[k] = w;
    if (w > globalMax) globalMax = w;
  }

  let initDual = evenCeilBig(globalMax);
  if (!maxCardinality && initDual < 0n) initDual = 0n;

  const mateEnd = new Int32Array(n).fill(-1);
  const dualvar: bigint[] = new Array(2 * n).fill(0n);
  for (let v = 0; v < n; v++) dualvar[v] = initDual;

  const slack = (k: number): bigint => {
    const u = endpoint[2 * k]!;
    const v = endpoint[2 * k + 1]!;
    return dualvar[u]! + dualvar[v]! - 2n * edgeWeight[k]!;
  };

  const label = new Int32Array(2 * n);
  const labelend = new Int32Array(2 * n).fill(-1);
  const inblossom = new Int32Array(n);
  for (let v = 0; v < n; v++) inblossom[v] = v;

  const blossomparent = new Int32Array(2 * n).fill(-1);
  const blossomchilds: Array<number[] | null> = new Array(2 * n).fill(null);
  const blossombase = new Int32Array(2 * n).fill(-1);
  for (let v = 0; v < n; v++) blossombase[v] = v;
  const blossomendps: Array<number[] | null> = new Array(2 * n).fill(null);

  const bestedge = new Int32Array(2 * n).fill(-1);
  const blossombestedges: Array<number[] | null> = new Array(2 * n).fill(null);

  const unusedblossoms: number[] = [];
  for (let b = 2 * n - 1; b >= n; b--) {
    label[b] = -1;
    unusedblossoms.push(b);
  }

  const allowededge = new Uint8Array(m);
  const queue: number[] = [];
  const bestedgeto = new Int32Array(2 * n).fill(-1);

  const blossomLeaves = (b: number, out: number[]): void => {
    if (b < n) {
      out.push(b);
      return;
    }
    const stack = [b];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const childs = blossomchilds[cur]!;
      for (let i = 0; i < childs.length; i++) {
        const t = childs[i]!;
        if (t < n) out.push(t);
        else stack.push(t);
      }
    }
  };

  const assignLabel = (w: number, t: number, p: number): void => {
    const b = inblossom[w]!;
    label[w] = t;
    label[b] = t;
    labelend[w] = p;
    labelend[b] = p;
    bestedge[w] = -1;
    bestedge[b] = -1;
    if (t === 1) {
      const leaves: number[] = [];
      blossomLeaves(b, leaves);
      for (let i = 0; i < leaves.length; i++) queue.push(leaves[i]!);
    } else if (t === 2) {
      const base = blossombase[b]!;
      const mp = mateEnd[base]!;
      assignLabel(endpoint[mp]!, 1, mp ^ 1);
    }
  };

  const scanBlossom = (vInit: number, wInit: number): number => {
    const path: number[] = [];
    let base = -1;
    let v = vInit;
    let w = wInit;
    while (v !== -1 || w !== -1) {
      let b = inblossom[v]!;
      if ((label[b]! & 4) !== 0) {
        base = blossombase[b]!;
        break;
      }
      path.push(b);
      label[b] = 5;
      if (labelend[b] === -1) {
        v = -1;
      } else {
        v = endpoint[labelend[b]!]!;
        b = inblossom[v]!;
        v = endpoint[labelend[b]!]!;
      }
      if (w !== -1) {
        const tmp = v;
        v = w;
        w = tmp;
      }
    }
    for (let i = 0; i < path.length; i++) label[path[i]!] = 1;
    return base;
  };

  const addBlossom = (base: number, k: number): void => {
    let v = endpoint[2 * k]!;
    let w = endpoint[2 * k + 1]!;
    const bb = inblossom[base]!;
    let bv = inblossom[v]!;
    let bw = inblossom[w]!;

    const b = unusedblossoms.pop()!;
    blossombase[b] = base;
    blossomparent[b] = -1;
    blossomparent[bb] = b;

    const path: number[] = [];
    const endps: number[] = [];
    blossomchilds[b] = path;
    blossomendps[b] = endps;

    while (bv !== bb) {
      blossomparent[bv] = b;
      path.push(bv);
      endps.push(labelend[bv]!);
      v = endpoint[labelend[bv]!]!;
      bv = inblossom[v]!;
    }
    path.push(bb);
    path.reverse();
    endps.reverse();
    endps.push(2 * k);

    while (bw !== bb) {
      blossomparent[bw] = b;
      path.push(bw);
      endps.push(labelend[bw]! ^ 1);
      w = endpoint[labelend[bw]!]!;
      bw = inblossom[w]!;
    }

    label[b] = 1;
    labelend[b] = labelend[bb]!;
    dualvar[b] = 0n;

    const leaves: number[] = [];
    blossomLeaves(b, leaves);
    for (let i = 0; i < leaves.length; i++) {
      const lv = leaves[i]!;
      if (label[inblossom[lv]!] === 2) queue.push(lv);
      inblossom[lv] = b;
    }

    const touchedTargets: number[] = [];
    for (let i = 0; i < path.length; i++) {
      const sub = path[i]!;
      let nblists: number[][];
      if (blossombestedges[sub] === null) {
        nblists = [];
        const subLeaves: number[] = [];
        blossomLeaves(sub, subLeaves);
        for (let j = 0; j < subLeaves.length; j++) {
          const lv = subLeaves[j]!;
          const list: number[] = [];
          for (let pos = adjOffset[lv]!; pos < adjOffset[lv + 1]!; pos++) list.push(adjEnd[pos]! >> 1);
          nblists.push(list);
        }
      } else {
        nblists = [blossombestedges[sub]!];
      }

      for (let li = 0; li < nblists.length; li++) {
        const nblist = nblists[li]!;
        for (let ei = 0; ei < nblist.length; ei++) {
          const ek = nblist[ei]!;
          let eu = endpoint[2 * ek]!;
          let ev = endpoint[2 * ek + 1]!;
          if (inblossom[ev] === b) {
            const tmp = eu;
            eu = ev;
            ev = tmp;
          }
          const nb = inblossom[ev]!;
          if (nb !== b && label[nb] === 1) {
            const curBest = bestedgeto[nb]!;
            if (curBest === -1 || slack(ek) < slack(curBest)) {
              if (curBest === -1) touchedTargets.push(nb);
              bestedgeto[nb] = ek;
            }
          }
        }
      }
      blossombestedges[sub] = null;
      bestedge[sub] = -1;
    }

    const bbe: number[] = [];
    let bestK = -1;
    let bestS = 0n;
    for (let i = 0; i < touchedTargets.length; i++) {
      const nb = touchedTargets[i]!;
      const ek = bestedgeto[nb]!;
      bestedgeto[nb] = -1;
      bbe.push(ek);
      const s = slack(ek);
      if (bestK === -1 || s < bestS) {
        bestK = ek;
        bestS = s;
      }
    }
    blossombestedges[b] = bbe;
    bestedge[b] = bestK;
  };

  const expandBlossom = (b: number, endstage: boolean): void => {
    const childs = blossomchilds[b]!;
    const endps = blossomendps[b]!;
    for (let i = 0; i < childs.length; i++) {
      const s = childs[i]!;
      blossomparent[s] = -1;
      if (s < n) {
        inblossom[s] = s;
      } else if (endstage && dualvar[s] === 0n) {
        expandBlossom(s, endstage);
      } else {
        const leaves: number[] = [];
        blossomLeaves(s, leaves);
        for (let j = 0; j < leaves.length; j++) inblossom[leaves[j]!] = s;
      }
    }

    if (!endstage && label[b] === 2) {
      const entrychild = inblossom[endpoint[labelend[b]! ^ 1]!]!;
      let j = childs.indexOf(entrychild);
      let jstep: number;
      let endptrick: number;
      if ((j & 1) !== 0) {
        j -= childs.length;
        jstep = 1;
        endptrick = 0;
      } else {
        jstep = -1;
        endptrick = 1;
      }
      let p = labelend[b]!;
      while (j !== 0) {
        const ep = endps[(j - endptrick + endps.length) % endps.length]!;
        label[endpoint[p ^ 1]!] = 0;
        label[endpoint[ep ^ endptrick ^ 1]!] = 0;
        assignLabel(endpoint[p ^ 1]!, 2, p);
        allowededge[ep >> 1] = 1;
        j += jstep;
        p = endps[(j - endptrick + endps.length) % endps.length]! ^ endptrick;
        allowededge[p >> 1] = 1;
        j += jstep;
      }
      const bv = childs[0]!;
      label[endpoint[p ^ 1]!] = 2;
      label[bv] = 2;
      labelend[endpoint[p ^ 1]!] = p;
      labelend[bv] = p;
      bestedge[bv] = -1;

      j += jstep;
      while (childs[(j + childs.length) % childs.length] !== entrychild) {
        const bvCur = childs[(j + childs.length) % childs.length]!;
        if (label[bvCur] === 1) {
          j += jstep;
          continue;
        }
        const leaves: number[] = [];
        blossomLeaves(bvCur, leaves);
        let lvFound = -1;
        for (let li = 0; li < leaves.length; li++) {
          if (label[leaves[li]!] !== 0) {
            lvFound = leaves[li]!;
            break;
          }
        }
        if (lvFound !== -1) {
          label[lvFound] = 0;
          label[endpoint[mateEnd[blossombase[bvCur]!]!]!] = 0;
          assignLabel(lvFound, 2, labelend[lvFound]!);
        }
        j += jstep;
      }
    }

    label[b] = -1;
    labelend[b] = -1;
    blossomchilds[b] = null;
    blossomendps[b] = null;
    blossombase[b] = -1;
    blossombestedges[b] = null;
    bestedge[b] = -1;
    unusedblossoms.push(b);
  };

  const augmentBlossom = (b: number, v: number): void => {
    let t = v;
    while (blossomparent[t] !== b) t = blossomparent[t]!;
    if (t >= n) augmentBlossom(t, v);
    const childs = blossomchilds[b]!;
    const endps = blossomendps[b]!;
    const i = childs.indexOf(t);
    let j = i;
    let jstep: number;
    let endptrick: number;
    if ((i & 1) !== 0) {
      j -= childs.length;
      jstep = 1;
      endptrick = 0;
    } else {
      jstep = -1;
      endptrick = 1;
    }
    while (j !== 0) {
      j += jstep;
      let tj = childs[(j + childs.length) % childs.length]!;
      const p = endps[(j - endptrick + endps.length) % endps.length]! ^ endptrick;
      if (tj >= n) augmentBlossom(tj, endpoint[p]!);
      j += jstep;
      tj = childs[(j + childs.length) % childs.length]!;
      if (tj >= n) augmentBlossom(tj, endpoint[p ^ 1]!);
      mateEnd[endpoint[p]!] = p ^ 1;
      mateEnd[endpoint[p ^ 1]!] = p;
    }
    if (i > 0) {
      blossomchilds[b] = childs.slice(i).concat(childs.slice(0, i));
      blossomendps[b] = endps.slice(i).concat(endps.slice(0, i));
    }
    blossombase[b] = blossombase[blossomchilds[b]![0]!]!;
  };

  const augmentMatching = (k: number): void => {
    const starts: Array<[number, number]> = [
      [endpoint[2 * k]!, 2 * k + 1],
      [endpoint[2 * k + 1]!, 2 * k],
    ];
    for (let si = 0; si < 2; si++) {
      let [s, p] = starts[si]!;
      while (true) {
        const bs = inblossom[s]!;
        if (bs >= n) augmentBlossom(bs, s);
        mateEnd[s] = p;
        if (labelend[bs] === -1) break;
        const t = endpoint[labelend[bs]!]!;
        const bt = inblossom[t]!;
        s = endpoint[labelend[bt]!]!;
        const j = endpoint[labelend[bt]! ^ 1]!;
        if (bt >= n) augmentBlossom(bt, j);
        mateEnd[j] = labelend[bt]!;
        p = labelend[bt]! ^ 1;
      }
    }
  };

  for (let stage = 0; stage < n; stage++) {
    for (let b = 0; b < 2 * n; b++) {
      if (label[b] !== -1) label[b] = 0;
      labelend[b] = -1;
      bestedge[b] = -1;
      if (b >= n) blossombestedges[b] = null;
    }
    allowededge.fill(0);
    queue.length = 0;

    for (let v = 0; v < n; v++) {
      if (mateEnd[v] === -1 && label[inblossom[v]!] === 0) assignLabel(v, 1, -1);
    }

    let augmented = false;
    while (true) {
      let qHead = 0;
      while (qHead < queue.length && !augmented) {
        const v = queue[qHead++]!;
        for (let pos = adjOffset[v]!; pos < adjOffset[v + 1]!; pos++) {
          const p = adjEnd[pos]!;
          const k = p >> 1;
          const w = endpoint[p]!;
          if (inblossom[v] === inblossom[w]) continue;

          let kslack = 0n;
          if (!allowededge[k]) {
            kslack = slack(k);
            if (kslack <= 0n) allowededge[k] = 1;
          }

          if (allowededge[k]) {
            const bw = inblossom[w]!;
            if (label[bw] === 0) {
              assignLabel(w, 2, p ^ 1);
            } else if (label[bw] === 1) {
              const base = scanBlossom(v, w);
              if (base >= 0) {
                addBlossom(base, k);
              } else {
                augmentMatching(k);
                augmented = true;
                break;
              }
            } else if (label[w] === 0) {
              label[w] = 2;
              labelend[w] = p ^ 1;
            }
          } else if (label[inblossom[w]!] === 1) {
            const bv = inblossom[v]!;
            if (bestedge[bv] === -1 || kslack < slack(bestedge[bv]!)) bestedge[bv] = k;
          } else if (label[w] === 0) {
            if (bestedge[w] === -1 || kslack < slack(bestedge[w]!)) bestedge[w] = k;
          }
        }
      }
      queue.length = 0;
      if (augmented) break;

      let deltatype = -1;
      let delta = 0n;
      let deltaedge = -1;
      let deltablossom = -1;

      if (!maxCardinality) {
        deltatype = 1;
        delta = dualvar[0]!;
        for (let v = 1; v < n; v++) {
          if (dualvar[v]! < delta) delta = dualvar[v]!;
        }
      }

      for (let v = 0; v < n; v++) {
        if (label[inblossom[v]!] === 0 && bestedge[v] !== -1) {
          const d = slack(bestedge[v]!);
          if (deltatype === -1 || d < delta) {
            delta = d;
            deltatype = 2;
            deltaedge = bestedge[v]!;
          }
        }
      }

      for (let b = 0; b < 2 * n; b++) {
        if (blossomparent[b] === -1 && label[b] === 1 && bestedge[b] !== -1) {
          const d = slack(bestedge[b]!) / 2n;
          if (deltatype === -1 || d < delta) {
            delta = d;
            deltatype = 3;
            deltaedge = bestedge[b]!;
          }
        }
      }

      for (let b = n; b < 2 * n; b++) {
        if (blossombase[b]! >= 0 && blossomparent[b] === -1 && label[b] === 2) {
          const d = dualvar[b]! / 2n;
          if (deltatype === -1 || d < delta) {
            delta = d;
            deltatype = 4;
            deltablossom = b;
          }
        }
      }

      if (deltatype === -1) {
        if (!maxCardinality) {
          deltatype = 1;
          delta = 0n;
        } else {
          break;
        }
      }

      for (let v = 0; v < n; v++) {
        const lbl = label[inblossom[v]!]!;
        if (lbl === 1) dualvar[v] = dualvar[v]! - delta;
        else if (lbl === 2) dualvar[v] = dualvar[v]! + delta;
      }
      for (let b = n; b < 2 * n; b++) {
        if (blossombase[b]! >= 0 && blossomparent[b] === -1) {
          if (label[b] === 1) dualvar[b] = dualvar[b]! + 2n * delta;
          else if (label[b] === 2) dualvar[b] = dualvar[b]! - 2n * delta;
        }
      }

      if (deltatype === 1) break;
      else if (deltatype === 2) {
        allowededge[deltaedge] = 1;
        let u = endpoint[2 * deltaedge]!;
        const v = endpoint[2 * deltaedge + 1]!;
        if (label[inblossom[u]!] === 0) u = v;
        queue.push(u);
      } else if (deltatype === 3) {
        allowededge[deltaedge] = 1;
        queue.push(endpoint[2 * deltaedge]!);
      } else if (deltatype === 4) {
        expandBlossom(deltablossom, false);
      }
    }

    if (!augmented) break;

    for (let b = n; b < 2 * n; b++) {
      if (blossomparent[b] === -1 && blossombase[b]! >= 0 && label[b] === 1 && dualvar[b] === 0n) {
        expandBlossom(b, true);
      }
    }
  }

  const mate = new Int32Array(n).fill(-1);
  const pairs: Array<[number, number]> = [];
  let totalWeightBig = 0n;
  for (let v = 0; v < n; v++) {
    const p = mateEnd[v]!;
    if (p !== -1) {
      const u = endpoint[p]!;
      mate[v] = u;
      if (v < u) {
        pairs.push([v, u]);
        totalWeightBig += edgeWeight[p >> 1]!;
      }
    }
  }

  return { mate, pairs, totalWeight: Number(totalWeightBig), totalWeightBig };
}
