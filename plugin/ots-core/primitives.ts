// src/lib/ots/primitives.ts
//
// Environment-agnostic primitives (Node build tool + browser client +
// vitest): a synchronous SHA-256 (no Web Crypto async plumbing through
// the validator/walker, which do thousands of hashes), double-SHA-256,
// OpenTimestamps base-128 varuint / varbytes, hex<->bytes, a byte
// reader. No external deps. SHA-256 is cross-checked against Node
// `crypto` and known vectors in the test suite.

/* ---------------- SHA-256 (sync, pure) ---------------- */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

/** SHA-256 of a byte array → 32-byte Uint8Array. Synchronous. */
export function sha256(msg: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a,
    h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19

  const ml = msg.length
  const bitLenHi = Math.floor((ml / 0x20000000) >>> 0)
  const bitLenLo = (ml << 3) >>> 0
  // padded length: multiple of 64, with 1 byte 0x80 + 8 byte length
  const withPad = ml + 1 + 8
  const total = withPad + ((64 - (withPad % 64)) % 64)
  const buf = new Uint8Array(total)
  buf.set(msg)
  buf[ml] = 0x80
  // big-endian 64-bit length in last 8 bytes
  const dv = new DataView(buf.buffer)
  dv.setUint32(total - 8, bitLenHi)
  dv.setUint32(total - 4, bitLenLo)

  const w = new Uint32Array(64)
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  const out = new Uint8Array(32)
  const odv = new DataView(out.buffer)
  odv.setUint32(0, h0)
  odv.setUint32(4, h1)
  odv.setUint32(8, h2)
  odv.setUint32(12, h3)
  odv.setUint32(16, h4)
  odv.setUint32(20, h5)
  odv.setUint32(24, h6)
  odv.setUint32(28, h7)
  return out
}

/** Bitcoin double-SHA-256. */
export function sha256d(msg: Uint8Array): Uint8Array {
  return sha256(sha256(msg))
}

/* ---------------- hex <-> bytes ---------------- */

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error('hex: odd length')
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    const b = parseInt(hex.substr(i * 2, 2), 16)
    if (Number.isNaN(b)) throw new Error('hex: invalid char')
    out[i] = b
  }
  return out
}

export function bytesToHex(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0')
  return s
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export function concatBytes(...arrs: Uint8Array[]): Uint8Array {
  let n = 0
  for (const a of arrs) n += a.length
  const out = new Uint8Array(n)
  let o = 0
  for (const a of arrs) {
    out.set(a, o)
    o += a.length
  }
  return out
}

/* ---------------- byte reader + OTS varints ---------------- */

export class Reader {
  readonly buf: Uint8Array
  pos = 0
  constructor(buf: Uint8Array) {
    this.buf = buf
  }
  get remaining(): number {
    return this.buf.length - this.pos
  }
  u8(): number {
    if (this.pos >= this.buf.length) throw new Error('Reader: EOF')
    return this.buf[this.pos++]
  }
  bytes(n: number): Uint8Array {
    if (this.pos + n > this.buf.length) throw new Error('Reader: EOF')
    const out = this.buf.subarray(this.pos, this.pos + n)
    this.pos += n
    return out
  }
  /** OpenTimestamps base-128 varuint (LSB-first, high bit = continue). */
  varuint(): number {
    let result = 0
    let shift = 0
    for (;;) {
      const b = this.u8()
      result += (b & 0x7f) * Math.pow(2, shift)
      if ((b & 0x80) === 0) break
      shift += 7
      if (shift > 56) throw new Error('varuint: too large')
    }
    return result
  }
  /** OTS varbytes = varuint length + that many bytes. */
  varbytes(): Uint8Array {
    return this.bytes(this.varuint())
  }
}
