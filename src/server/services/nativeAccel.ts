import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export interface NativeCoreStatus {
  loaded: boolean;
  version: string;
  path: string | null;
}

export interface NativeTopKItem {
  index: number;
  score: number;
}

export interface NativeOptionScreenshotMeta {
  optionCount: number;
  answer: string;
}

export interface NativeCompareZojResult {
  status: 'AC' | 'PE' | 'WA';
  resultCode: number;
  detail: string;
}

interface KsbCoreNativeBinding {
  version: () => string;
  normalizeVectorL2: (input: Float32Array | number[]) => Float32Array;
  cosineSimilarityNormalized: (a: Float32Array, b: Float32Array) => number;
  batchCosineTopK: (
    query: Float32Array,
    candidatesB64: string[],
    minScore: number,
    topK: number
  ) => NativeTopKItem[];
  clusterVectorsGreedy: (vectorsB64: string[], threshold: number) => number[][];
  detectOptionScreenshotFromRgba: (
    rgba: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number
  ) => NativeOptionScreenshotMeta | null;
  neutralizeOptionScreenshotRgba: (
    rgba: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number
  ) => Uint8Array;
  encodeRgbaToPng: (
    rgba: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number
  ) => Buffer;
  compareZoj: (stdOut: string, userOut: string) => NativeCompareZojResult;
}

const require = createRequire(import.meta.url);
const currentDir = path.dirname(fileURLToPath(import.meta.url));

let loadedBinding: KsbCoreNativeBinding | null = null;
let loadedPath: string | null = null;
let loadedVersion = 'ts-fallback';

function tryLoadNativeBinding(): void {
  if (process.env.KSB_DISABLE_NATIVE === '1') return;

  const candidates = [
    path.resolve(process.cwd(), 'dist/native/ksb_core.node'),
    path.resolve(currentDir, '../../native/ksb_core.node'),
    path.resolve(currentDir, '../../../dist/native/ksb_core.node'),
  ];

  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const mod = require(candidate) as KsbCoreNativeBinding;
      if (mod && typeof mod.version === 'function' && typeof mod.batchCosineTopK === 'function') {
        loadedBinding = mod;
        loadedPath = candidate;
        loadedVersion = mod.version();
        return;
      }
    } catch {
      // 静默降级至纯 TS 后备实现
    }
  }
}

tryLoadNativeBinding();

export function getNativeCoreStatus(): NativeCoreStatus {
  return {
    loaded: loadedBinding !== null,
    version: loadedVersion,
    path: loadedPath,
  };
}

function decodeVecTs(b64: string): Float32Array | null {
  if (!b64) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.byteLength === 0 || buf.byteLength % 4 !== 0) return null;
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

function normalizeVectorL2Ts(vec: Float32Array | number[]): Float32Array {
  const arr = new Float32Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = Number.isFinite(vec[i]) ? vec[i] : 0;
    arr[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 1e-12) {
    const inv = 1 / norm;
    for (let i = 0; i < arr.length; i += 1) {
      arr[i] *= inv;
    }
  }
  return arr;
}

function cosineSimilarityNormalizedTs(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
  }
  if (!Number.isFinite(dot)) return 0;
  return Math.max(-1, Math.min(1, dot));
}

export function nativeNormalizeVectorL2(input: Float32Array | number[]): Float32Array {
  if (loadedBinding) {
    return loadedBinding.normalizeVectorL2(input);
  }
  return normalizeVectorL2Ts(input);
}

export function nativeCosineSimilarityNormalized(a: Float32Array, b: Float32Array): number {
  if (loadedBinding) {
    return loadedBinding.cosineSimilarityNormalized(a, b);
  }
  return cosineSimilarityNormalizedTs(a, b);
}

export function nativeBatchCosineTopK(
  query: Float32Array,
  candidatesB64: string[],
  minScore: number,
  topK: number
): NativeTopKItem[] {
  if (loadedBinding) {
    return loadedBinding.batchCosineTopK(query, candidatesB64, minScore, topK);
  }
  const hits: NativeTopKItem[] = [];
  if (query.length === 0) return hits;
  for (let i = 0; i < candidatesB64.length; i += 1) {
    const vec = decodeVecTs(candidatesB64[i]);
    if (!vec || vec.length !== query.length) continue;
    const score = cosineSimilarityNormalizedTs(query, vec);
    if (score >= minScore) {
      hits.push({ index: i, score });
    }
  }
  hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return topK > 0 ? hits.slice(0, topK) : hits;
}

export function nativeClusterVectorsGreedy(vectorsB64: string[], threshold: number): number[][] {
  if (loadedBinding) {
    return loadedBinding.clusterVectorsGreedy(vectorsB64, threshold);
  }
  const clusters: Array<{ centroid: Float32Array; sum: Float32Array; members: number[] }> = [];
  for (let i = 0; i < vectorsB64.length; i += 1) {
    const vec = decodeVecTs(vectorsB64[i]);
    if (!vec || vec.length === 0) continue;
    let bestIdx = -1;
    let bestSim = threshold;
    for (let c = 0; c < clusters.length; c += 1) {
      if (clusters[c].centroid.length !== vec.length) continue;
      const sim = cosineSimilarityNormalizedTs(vec, clusters[c].centroid);
      if (sim >= bestSim) {
        bestSim = sim;
        bestIdx = c;
      }
    }
    if (bestIdx >= 0) {
      const cl = clusters[bestIdx];
      cl.members.push(i);
      for (let d = 0; d < cl.sum.length; d += 1) {
        cl.sum[d] += vec[d];
      }
      cl.centroid = normalizeVectorL2Ts(cl.sum);
    } else {
      clusters.push({
        centroid: new Float32Array(vec),
        sum: new Float32Array(vec),
        members: [i],
      });
    }
  }
  return clusters.map((c) => c.members);
}

export function nativeDetectOptionScreenshotFromRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  fallback: () => NativeOptionScreenshotMeta | null
): NativeOptionScreenshotMeta | null {
  if (loadedBinding) {
    const view =
      rgba instanceof Uint8Array
        ? rgba
        : new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    return loadedBinding.detectOptionScreenshotFromRgba(view, width, height);
  }
  return fallback();
}

export function nativeNeutralizeOptionScreenshotRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  fallback: () => Uint8Array
): Uint8Array {
  if (loadedBinding) {
    const view =
      rgba instanceof Uint8Array
        ? rgba
        : new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    return loadedBinding.neutralizeOptionScreenshotRgba(view, width, height);
  }
  return fallback();
}

export function nativeEncodeRgbaToPng(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  fallback: () => Buffer
): Buffer {
  if (loadedBinding) {
    const view =
      rgba instanceof Uint8Array
        ? rgba
        : new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    return loadedBinding.encodeRgbaToPng(view, width, height);
  }
  return fallback();
}

export function nativeCompareZoj(
  stdOut: string,
  userOut: string,
  fallback: () => NativeCompareZojResult
): NativeCompareZojResult {
  if (loadedBinding) {
    return loadedBinding.compareZoj(stdOut, userOut);
  }
  return fallback();
}
