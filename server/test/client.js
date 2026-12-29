// A small stand-in for the page: the same key handling and messages, for tests only.
// It is also the example the page's side (issue 4) can follow for the token and the encryption.
import { hkdfSync, randomBytes, randomUUID, createCipheriv, createDecipheriv } from "node:crypto";
import { decode, encode } from "../src/frame.js";

export const ORIGIN = "https://imusiciandigital.github.io";
export const newKey = () => randomBytes(16).toString("base64url");
export const newBoard = () => `test-${randomBytes(8).toString("hex")}`;
export const sleep = ms => new Promise(r => setTimeout(r, ms));

const rawKey = key => Buffer.from(key, "base64url");
export const tokenOf = key => Buffer.from(hkdfSync("sha256", rawKey(key), "", "retro-riot/access/v1", 32)).toString("base64url");

// An encrypted part: version byte 1, 12 random bytes, AES-GCM output.
// Bound to it, as a JSON list: the board id, the type, and for a saved change its change id.
const bound = (board, type, opId) => Buffer.from(JSON.stringify(opId ? [board, type, opId] : [board, type]));
export function seal(key, board, type, value, opId) {
  const iv = randomBytes(12), c = createCipheriv("aes-128-gcm", rawKey(key), iv);
  c.setAAD(bound(board, type, opId));
  return Buffer.concat([Buffer.of(1), iv, c.update(JSON.stringify(value)), c.final(), c.getAuthTag()]);
}
export function open(key, board, type, blob, opId) {
  const b = Buffer.from(blob), d = createDecipheriv("aes-128-gcm", rawKey(key), b.subarray(1, 13));
  d.setAAD(bound(board, type, opId));
  d.setAuthTag(b.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(b.subarray(13, -16)), d.final()]));
}

export const sentBytes = []; // every byte any client sent, to check what the server can see

export class Client {
  // `raw` replaces parts of the hello, for links that are wrong on purpose.
  constructor(url, board, key, { origin = ORIGIN, keepalive = true, who = "Ada", patience = 20_000 } = {}) {
    Object.assign(this, { url, board, key, who, patience, log: [], ops: [], waiting: new Set(), closed: null });
    this.ws = new WebSocket(`${url.replace(/^http/, "ws")}/v1/board/${encodeURIComponent(board)}`, { headers: { origin } });
    this.ws.binaryType = "arraybuffer";
    this.opened = new Promise((done, fail) => {
      this.ws.onopen = done;
      this.ws.onerror = () => fail(new Error("could not connect"));
    });
    this.opened.catch(() => {});
    this.ws.onclose = e => {
      clearInterval(this.timer);
      this.closed = { code: e.code, reason: e.reason };
      this.wake();
    };
    this.ws.onmessage = e => {
      const m = typeof e.data === "string" ? { t: e.data } : (({ head, blobs }) => ({ ...head, blobs }))(decode(e.data));
      this.log.push(m);
      if (m.t === "op") this.ops.push(m);
      this.wake();
    };
    if (keepalive) this.timer = setInterval(() => this.ws.readyState === 1 && this.ws.send("ping"), 20_000);
  }
  wake() {
    for (const check of [...this.waiting]) check();
  }
  // The first thing `find` returns that is not empty.
  until(find, what = find.toString(), limit = this.patience) {
    return new Promise((done, fail) => {
      const check = () => {
        const found = find();
        if (!found) return;
        clearTimeout(timer);
        this.waiting.delete(check);
        done(found);
      };
      const timer = setTimeout(() => {
        this.waiting.delete(check);
        fail(new Error(`waited in vain for: ${what}; closed: ${JSON.stringify(this.closed)}; last: ${JSON.stringify(this.log.slice(-3).map(({ blobs, ...m }) => m))}`));
      }, limit);
      this.waiting.add(check);
      check();
    });
  }
  got(t, test = () => true) {
    return this.until(() => this.log.find(m => m.t === t && test(m)), `${t} ${test}`);
  }
  send(head, ...blobs) {
    const frame = encode(head, ...blobs);
    if (this.record !== false) sentBytes.push(frame);
    this.ws.send(frame);
  }
  async hello({ create, raw, ...more } = {}) {
    await this.opened;
    const blobs = [seal(this.key, this.board, "me", { name: this.who })];
    if (create) blobs.push(seal(this.key, this.board, "op", create.value, create.opId));
    this.send({ t: "hello", token: tokenOf(this.key), since: 0, ...more, create: create && { opId: create.opId }, ...raw }, ...blobs);
    return this;
  }
  // Joins and waits until the whole list is there.
  async join(options) {
    await this.hello(options);
    await this.got("ready");
    this.welcome = this.log.find(m => m.t === "welcome");
    return this;
  }
  // Why the hello was refused, once the server has also closed the connection.
  async refusal() {
    const { reason } = await this.got("refused", m => m.of === "hello");
    await this.until(() => this.closed, "close");
    return reason;
  }
  op(value, opId = randomUUID()) {
    this.send({ t: "op", opId }, seal(this.key, this.board, "op", value, opId));
    return opId;
  }
  // Sends a change of exactly `size` encrypted bytes.
  opOfSize(size, opId = randomUUID()) {
    this.send({ t: "op", opId }, randomBytes(size));
    return opId;
  }
  // The server's answer to a change: its number, or the reason it was refused.
  async answer(opId) {
    const m = await this.until(() => this.log.find(m => m.opId === opId), `answer to ${opId}`);
    return m.t === "op" ? m.seq : m.reason;
  }
  save(value, opId) {
    return this.answer(this.op(value, opId));
  }
  live(value) {
    this.send({ t: "live" }, seal(this.key, this.board, "live", value));
  }
  list() {
    return this.ops.map(m => [m.seq, m.opId, open(this.key, this.board, "op", m.blobs[0], m.opId)]);
  }
  async close() {
    clearInterval(this.timer);
    this.ws.close();
    await this.until(() => this.closed, "close");
  }
}

export const init = opId => ({ opId: opId ?? randomUUID(), value: { t: "init", columns: [{ id: "c1", name: "Went well" }] } });
