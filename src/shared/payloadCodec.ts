export interface EncryptedPayloadEnvelope {
  _e: 1;
  n: string;
  d: string;
}

const INTERNAL_KEY_MATERIAL = 'PrismQ::XHR::Guard::2026::9f4c2a1e';
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function randomNonce(length = 12): Uint8Array {
  const bytes = new Uint8Array(length);
  const cryptoObj = (globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } })
    .crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
    return bytes;
  }
  for (let i = 0; i < length; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

function xorWithKeystream(input: Uint8Array, nonce: Uint8Array, ts = ''): Uint8Array {
  let s0 = 0x6a09e667;
  let s1 = 0xbb67ae85;
  let s2 = 0x3c6ef372;
  let s3 = 0xa54ff53a;

  const mixByte = (b: number, idx: number) => {
    s0 = (Math.imul(s0 ^ b ^ ((idx + 1) & 0xff), 0x85ebca6b) + 0x9e3779b9) >>> 0;
    s1 = (Math.imul(s1 ^ (s0 >>> 13), 0xc2b2ae35) ^ (b << (idx % 17))) >>> 0;
    s2 = (s2 + s0 + Math.imul(s1, 0x27d4eb2f)) >>> 0;
    s3 = (s3 ^ ((s2 << 7) | (s2 >>> 25)) ^ b) >>> 0;
  };

  const saltBytes = textEncoder.encode(INTERNAL_KEY_MATERIAL);
  for (let i = 0; i < saltBytes.length; i += 1) {
    mixByte(saltBytes[i], i);
  }
  for (let i = 0; i < nonce.length; i += 1) {
    mixByte(nonce[i], i + 31);
  }
  if (ts) {
    const tsBytes = textEncoder.encode(ts);
    for (let i = 0; i < tsBytes.length; i += 1) {
      mixByte(tsBytes[i], i + 73);
    }
  }

  const out = new Uint8Array(input.length);
  let block = 0;
  for (let i = 0; i < input.length; i += 1) {
    const mod = i & 3;
    if (mod === 0) {
      let t = s3;
      const s = s0;
      s3 = s2;
      s2 = s1;
      s1 = s;
      t ^= t << 11;
      t ^= t >>> 8;
      s0 = (t ^ s ^ (s >>> 19)) >>> 0;
      block = Math.imul(s0 + s2, 0x9e3779b1) >>> 0;
    }
    const keyByte = (block >>> (mod * 8)) & 0xff;
    out[i] = input[i] ^ keyByte;
  }
  return out;
}

export function isEncryptedPayloadEnvelope(val: unknown): val is EncryptedPayloadEnvelope {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const obj = val as Record<string, unknown>;
  return obj._e === 1 && typeof obj.n === 'string' && typeof obj.d === 'string';
}

export function encodePayloadEnvelope(payload: unknown, ts = ''): EncryptedPayloadEnvelope {
  const jsonText = JSON.stringify(payload ?? null);
  const plainBytes = textEncoder.encode(jsonText);
  const nonce = randomNonce(12);
  const cipherBytes = xorWithKeystream(plainBytes, nonce, ts);
  return {
    _e: 1,
    n: bytesToBase64(nonce),
    d: bytesToBase64(cipherBytes),
  };
}

export function decodePayloadEnvelope<T = unknown>(
  envelope: EncryptedPayloadEnvelope,
  ts = ''
): T {
  const nonce = base64ToBytes(envelope.n);
  const cipherBytes = base64ToBytes(envelope.d);
  const plainBytes = xorWithKeystream(cipherBytes, nonce, ts);
  const jsonText = textDecoder.decode(plainBytes);
  return JSON.parse(jsonText) as T;
}
