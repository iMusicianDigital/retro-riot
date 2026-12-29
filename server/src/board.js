import { DurableObject } from "cloudflare:workers";
import { decode, encode } from "./frame.js";
import { limits } from "./limits.js";

const TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url
const isOpId = id => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
const SPARE = 16 * 1024; // what SQLite may need on top of a change itself
const HOUR = 3_600_000;
const EXPORT_FORMAT = 1;

const sha256 = async data =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data)).toHex();

// One board: a numbered list of encrypted changes, and the connections that follow it.
export class Board extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.max = limits(env);
    this.sql = ctx.storage.sql;
    this.turn = Promise.resolve();
    this.readMeta();
    // Answered by Cloudflare without waking this object, so idle tabs use no running time.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.conns = new Map(); // after a sleep, rebuilt from what each socket carries
    for (const ws of ctx.getWebSockets()) {
      const c = ws.deserializeAttachment();
      if (c && !c.gone) this.conns.set(ws, c);
    }
  }

  // Null while the board does not exist. Looking must not write, so the tables are made with the board.
  readMeta() {
    const made = this.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'meta'").toArray().length;
    this.meta = made ? this.sql.exec("SELECT * FROM meta").one() : null;
  }

  setMeta(name, value) {
    this.sql.exec(`UPDATE meta SET ${name} = ?`, value);
    this.meta[name] = value;
  }

  // Records the last use, at most once an hour: every write counts towards the free daily allowance.
  touch() {
    if (Date.now() - this.meta.last_used > HOUR) this.setMeta("last_used", Date.now());
  }

  // One thing at a time, in order of arrival: some steps wait for the Gate, and nothing may overtake them.
  inTurn(work) {
    const run = this.turn.then(work);
    this.turn = run.catch(() => {});
    return run;
  }

  // ---------- connections ----------

  fetch(request) {
    const [client, server] = Object.values(new WebSocketPair());
    const c = {
      id: crypto.randomUUID(),
      at: Date.now(),
      board: decodeURIComponent(new URL(request.url).pathname.split("/")[3]),
      ip: request.headers.get("CF-Connecting-IP") ?? "unknown", // dropped at hello
    };
    this.ctx.acceptWebSocket(server);
    this.keep(server, c);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, data) {
    return this.inTurn(async () => {
      const frame = typeof data === "string" ? null : decode(data);
      try {
        await this.receive(ws, frame);
      } catch (e) {
        // For example, the free daily allowance is used up. Nothing was saved, so the page may try again later.
        console.error("not done:", e.message);
        this.refuse(ws, frame?.head.t ?? "", "slow_down", frame?.head.opId);
        if (!this.conns.get(ws)?.me) this.hangUp(ws, 4000, "slow_down");
      }
    });
  }
  webSocketClose(ws) {
    return this.inTurn(() => {
      this.leave(ws);
      ws.close(); // answers the closing
    });
  }
  webSocketError(ws) {
    return this.inTurn(() => this.leave(ws));
  }

  keep(ws, c) {
    this.conns.set(ws, c);
    const { id, at, board, ip, me, gone } = c;
    ws.serializeAttachment({ id, at, board, ip, me, gone });
  }

  send(ws, frame) {
    try {
      ws.send(frame);
    } catch {
      // already closed; webSocketClose takes care of it
    }
  }

  // To everyone who has joined, except `not`.
  sendAll(frame, not) {
    for (const [ws, c] of this.conns) if (c.me && ws !== not) this.send(ws, frame);
  }

  refuse(ws, of, reason, opId) {
    this.send(ws, encode({ t: "refused", of, reason, opId }));
  }

  // Closes a connection; the others see it leave now, not when the closing is answered.
  hangUp(ws, code, reason) {
    const c = this.conns.get(ws);
    if (!c) return;
    this.keep(ws, { ...c, gone: true });
    this.leave(ws);
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  leave(ws) {
    const c = this.conns.get(ws);
    this.conns.delete(ws);
    if (c?.me) this.sendAll(encode({ t: "leave", id: c.id }));
  }

  closeSilent() {
    for (const [ws, c] of this.conns) {
      const heard = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      if (Date.now() - Math.max(c.at, heard) > this.max.STALE_MS) this.hangUp(ws, 4001, "no keepalive");
    }
  }

  // A full bucket after a sleep is right: sleeping takes 10 quiet seconds, which fills it anyway.
  allowed(c, bucket, perSecond, burst) {
    const now = Date.now(), b = (c[bucket] ??= { left: burst, at: now });
    b.left = Math.min(burst, b.left + ((now - b.at) / 1000) * perSecond);
    b.at = now;
    if (b.left < 1) return false;
    b.left--;
    return true;
  }

  // ---------- messages ----------

  async receive(ws, frame) {
    const c = this.conns.get(ws);
    if (!c) return;
    const type = frame?.head.t;
    if (type === "hello" && !c.me) {
      const reason = await this.hello(ws, c, frame.head, frame.blobs);
      if (!reason) return;
      this.refuse(ws, "hello", reason);
      return this.hangUp(ws, 4000, reason);
    }
    const handler = c.me && frame?.blobs.length === 1 && { __proto__: null, op: this.op, live: this.live, me: this.me }[type];
    if (handler) return handler.call(this, ws, c, frame.blobs[0], frame.head);
    this.refuse(ws, type ?? "", "update_page"); // not something version 1 sends
    this.hangUp(ws, 4000, "update_page");
  }

  // Returns the reason when the connection may not join.
  async hello(ws, c, { token, boardRun, since, create }, [me, first]) {
    if (typeof token !== "string" || !TOKEN.test(token)) return "wrong_key";
    if (!me?.length || (create && (!first?.length || !isOpId(create.opId)))) return "update_page";
    if (me.length > this.max.MAX_ME_BYTES) return "too_large";
    const hash = await sha256(token);
    this.closeSilent();
    if (!this.meta) {
      if (!create) return "not_found";
      if (first.length > this.max.MAX_OP_BYTES) return "too_large";
      const reason = await this.create(c, hash, create.opId, first);
      if (reason) return reason;
    }
    if (this.meta.token_hash !== hash) return "wrong_key";
    if (this.meta.frozen) return "slow_down"; // being emptied by the operator
    const others = [...this.conns.values()].filter(o => o.me);
    if (others.length >= this.max.MAX_PEOPLE) return "room_full";

    this.touch();
    const seq = this.lastSeq(), full = this.full(seq);
    const from = boardRun === this.meta.board_run && Number.isInteger(since) ? since : 0;
    this.sendAll(encode({ t: "join", id: c.id }, me));
    this.keep(ws, { ...c, ip: undefined, me });
    const people = others.map(o => o.id);
    this.send(ws, encode({ t: "welcome", boardRun: this.meta.board_run, seq, serverTime: Date.now(), full, people }, ...others.map(o => o.me)));
    for (const row of this.sql.exec("SELECT * FROM changes WHERE seq > ? ORDER BY seq", from))
      this.send(ws, encode({ t: "op", seq: row.seq, opId: row.op_id, full }, row.blob));
    this.send(ws, encode({ t: "ready" }));
  }

  async create(c, hash, opId, blob) {
    const gate = await this.askGate(g => g.newBoard(c.board, c.ip), "no_new_boards");
    if (gate.refused) return gate.refused;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.makeTables({ token_hash: hash, board_run: crypto.randomUUID(), created: now, last_used: now, reserved: gate.reserved });
      this.sql.exec("INSERT INTO changes (seq, op_id, blob) VALUES (1, ?, ?)", opId, blob);
    });
    this.readMeta();
  }

  makeTables({ token_hash, board_run, created, last_used, reserved }) {
    this.sql.exec(`
      CREATE TABLE changes (seq INTEGER PRIMARY KEY, op_id TEXT NOT NULL UNIQUE, blob BLOB NOT NULL);
      CREATE TABLE meta (
        one INTEGER PRIMARY KEY CHECK (one = 1), token_hash TEXT NOT NULL, board_run TEXT NOT NULL,
        created INTEGER NOT NULL, last_used INTEGER NOT NULL, reserved INTEGER NOT NULL, frozen INTEGER NOT NULL DEFAULT 0
      );
    `);
    this.sql.exec("INSERT INTO meta (one, token_hash, board_run, created, last_used, reserved) VALUES (1, ?, ?, ?, ?, ?)",
      token_hash, board_run, created, last_used, reserved);
  }

  async op(ws, c, blob, { opId }) {
    if (!isOpId(opId) || !blob.length) return this.refuse(ws, "op", "update_page");
    if (blob.length > this.max.MAX_OP_BYTES) return this.refuse(ws, "op", "too_large", opId);
    if (!this.allowed(c, "ops", this.max.OPS_PER_SECOND, this.max.OPS_BURST)) return this.refuse(ws, "op", "slow_down", opId);
    const [old] = this.sql.exec("SELECT * FROM changes WHERE op_id = ?", opId);
    if (old) return this.send(ws, encode({ t: "op", seq: old.seq, opId, full: this.full(this.lastSeq()) }, old.blob));

    const seq = this.lastSeq() + 1;
    if (seq > this.max.MAX_CHANGES) return this.refuse(ws, "op", "board_full", opId);
    const reason = await this.makeRoom(c.board, blob.length + SPARE);
    if (reason) return this.refuse(ws, "op", reason, opId);
    this.touch();
    this.sql.exec("INSERT INTO changes (seq, op_id, blob) VALUES (?, ?, ?)", seq, opId, blob);
    this.sendAll(encode({ t: "op", seq, opId, full: this.full(seq) }, blob));
  }

  live(ws, c, blob) {
    if (blob.length > this.max.MAX_LIVE_BYTES) return this.refuse(ws, "live", "too_large");
    if (this.allowed(c, "lives", this.max.LIVE_PER_SECOND, this.max.LIVE_PER_SECOND)) this.sendAll(encode({ t: "live" }, blob), ws);
  }

  me(ws, c, blob) {
    if (!blob.length) return this.refuse(ws, "me", "update_page");
    if (blob.length > this.max.MAX_ME_BYTES) return this.refuse(ws, "me", "too_large");
    if (!this.allowed(c, "ops", this.max.OPS_PER_SECOND, this.max.OPS_BURST)) return this.refuse(ws, "me", "slow_down");
    c.me = blob;
    this.keep(ws, c);
    this.sendAll(encode({ t: "me", id: c.id }, blob), ws);
  }

  // ---------- space ----------

  lastSeq() {
    return this.sql.exec("SELECT max(seq) AS n FROM changes").one().n ?? 0;
  }

  // How full the board is, 0 to 100: changes or storage, whichever is higher.
  full(seq) {
    return Math.min(100, Math.floor(100 * Math.max(seq / this.max.MAX_CHANGES, this.sql.databaseSize / this.max.MAX_BOARD_BYTES)));
  }

  // Returns the reason when `bytes` more do not fit in this board, or in all boards together.
  async makeRoom(board, bytes) {
    const size = this.sql.databaseSize + bytes;
    if (size > this.max.MAX_BOARD_BYTES) return "board_full";
    while (size > this.meta.reserved) {
      const gate = await this.askGate(g => g.grow(board, this.meta.reserved), "slow_down");
      if (gate.refused) return gate.refused;
      this.setMeta("reserved", gate.reserved);
    }
  }

  async askGate(question, otherwise) {
    const gate = this.env.GATE.get(this.env.GATE.idFromName("gate"), { locationHint: "weur" });
    try {
      return await question(gate);
    } catch (e) {
      console.error("no answer from the Gate:", e.message);
      return { refused: otherwise };
    }
  }

  // ---------- operator ----------

  async info() {
    if (!this.meta) return { missing: true };
    const { created, last_used, frozen } = this.meta;
    return { created, lastUsed: last_used, bytes: this.sql.databaseSize, changes: this.lastSeq(), frozen: !!frozen };
  }

  // A frozen board accepts nobody, so nothing can be confirmed and then lost.
  freeze(on) {
    return this.inTurn(() => {
      if (!this.meta) return new Response("no such board", { status: 404 });
      this.setMeta("frozen", on ? 1 : 0);
      if (on) for (const ws of [...this.conns.keys()]) this.hangUp(ws, 4002, "frozen");
      return new Response("ok");
    });
  }

  exportText() {
    const { token_hash, board_run, created, last_used } = this.meta;
    const changes = [];
    for (const r of this.sql.exec("SELECT * FROM changes ORDER BY seq")) changes.push([r.seq, r.op_id, new Uint8Array(r.blob).toBase64()]);
    return JSON.stringify({ format: EXPORT_FORMAT, tokenHash: token_hash, boardRun: board_run, created, lastUsed: last_used, changes });
  }

  dump() {
    return this.inTurn(() => (this.meta ? new Response(this.exportText()) : new Response("no such board", { status: 404 })));
  }

  // Erases only a frozen board, and only for someone who holds an exact export of it.
  empty(board, digest) {
    return this.inTurn(async () => {
      if (this.meta) {
        if (!this.meta.frozen) return new Response("freeze it first", { status: 409 });
        if ((await sha256(this.exportText())) !== digest) return new Response("the export does not match the board", { status: 409 });
        await this.ctx.storage.deleteAll();
        this.meta = null;
      }
      // Also when the board is already gone: an earlier try may have stopped right before this line.
      const gate = this.env.GATE.get(this.env.GATE.idFromName("gate"));
      await gate.release(board);
      return new Response("ok");
    });
  }

  async loadBack(board, body) {
    const text = await new Response(body).text();
    return this.inTurn(async () => {
      if (this.meta) return new Response("a board already exists there", { status: 409 });
      let saved;
      try {
        saved = JSON.parse(text);
        saved.changes = saved.changes.map(([seq, opId, blob]) => [seq, opId, Uint8Array.fromBase64(blob)]);
        if (saved.format !== EXPORT_FORMAT || !saved.changes.every(([seq], i) => seq === i + 1)) throw new Error("not a whole export");
      } catch {
        return new Response("not a whole export", { status: 400 });
      }
      const wanted = saved.changes.reduce((n, [, , blob]) => n + blob.length + 200, SPARE);
      let reserved = 0;
      do {
        const gate = await this.askGate(g => g.grow(board, reserved), "slow_down");
        if (gate.refused) return new Response(gate.refused, { status: 503 }); // what it reserved so far is used by the next try
        reserved = gate.reserved;
      } while (reserved < wanted);
      this.ctx.storage.transactionSync(() => {
        this.makeTables({ token_hash: saved.tokenHash, board_run: saved.boardRun, created: saved.created, last_used: saved.lastUsed, reserved });
        for (const change of saved.changes) this.sql.exec("INSERT INTO changes (seq, op_id, blob) VALUES (?, ?, ?)", ...change);
      });
      this.readMeta();
      return new Response("ok");
    });
  }
}
