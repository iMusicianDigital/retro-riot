// Every message in both directions is one binary frame:
//   version (1 byte, 1) | header length (2 bytes, big-endian) | header (JSON) | encrypted parts, one after another
// The header holds `t`, the message type, and `b`, the size of each encrypted part.
// The only exception is the keepalive: the text "ping", answered with "pong".
const VERSION = 1;

export function encode(head, ...blobs) {
  const json = new TextEncoder().encode(JSON.stringify({ ...head, b: blobs.map(b => b.byteLength) }));
  const out = new Uint8Array(3 + json.length + blobs.reduce((n, b) => n + b.byteLength, 0));
  out.set([VERSION, json.length >> 8, json.length & 255]);
  out.set(json, 3);
  let at = 3 + json.length;
  for (const b of blobs) {
    out.set(new Uint8Array(b.buffer ?? b, b.byteOffset ?? 0, b.byteLength), at);
    at += b.byteLength;
  }
  return out;
}

// Returns { head, blobs }, or null for anything that is not a whole version 1 frame.
export function decode(data) {
  try {
    const bytes = new Uint8Array(data);
    if (bytes[0] !== VERSION) return null;
    let at = 3 + (bytes[1] << 8) + bytes[2];
    const head = JSON.parse(new TextDecoder().decode(bytes.subarray(3, at)));
    const blobs = head.b.map(size => {
      if (!Number.isInteger(size) || size < 0) throw new Error("bad size");
      return bytes.slice(at, (at += size));
    });
    return at === bytes.length && typeof head.t === "string" ? { head, blobs } : null;
  } catch {
    return null;
  }
}
