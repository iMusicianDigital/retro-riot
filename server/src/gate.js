import { DurableObject } from "cloudflare:workers";
import { limits } from "./limits.js";

// The one object that counts new boards and hands out storage, so that all boards together stay on the free plan.
export class Gate extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.max = limits(env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS boards (id TEXT PRIMARY KEY, reserved INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS created (at INTEGER NOT NULL, ip TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS totals (
        one INTEGER PRIMARY KEY CHECK (one = 1), salt TEXT NOT NULL,
        reserved INTEGER NOT NULL DEFAULT 0, boards INTEGER NOT NULL DEFAULT 0,
        day INTEGER NOT NULL DEFAULT 0, day_reserved INTEGER NOT NULL DEFAULT 0
      );
    `);
    if (!this.sql.exec("SELECT 1 FROM totals").toArray().length)
      this.sql.exec("INSERT INTO totals (one, salt) VALUES (1, ?)", crypto.randomUUID());
  }

  totals() {
    const t = this.sql.exec("SELECT * FROM totals").one();
    const day = Math.floor(Date.now() / this.max.DAY_MS);
    return t.day === day ? t : { ...t, day, day_reserved: 0 };
  }

  reservedBy(id) {
    return this.sql.exec("SELECT reserved FROM boards WHERE id = ?", id).toArray()[0]?.reserved ?? 0;
  }

  // Adds one step to a board's reservation and returns the new total for that board.
  reserve(id, totals) {
    const step = this.max.RESERVE_BYTES;
    const had = this.reservedBy(id);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO boards (id, reserved) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET reserved = reserved + ?2", id, step);
      this.sql.exec("UPDATE totals SET reserved = reserved + ?, boards = boards + ?, day = ?, day_reserved = ?",
        step, had ? 0 : 1, totals.day, totals.day_reserved + step);
    });
    return had + step;
  }

  // Returns { reserved } or { refused }. Asking twice for the same board counts once.
  async newBoard(id, ip) {
    const { salt } = this.totals();
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ip));
    const who = new Uint8Array(hash).toHex();
    // No await from here on: two boards created at once cannot both take the last place.
    const had = this.reservedBy(id);
    if (had) return { reserved: had };
    const now = Date.now(), { DAY_MS } = this.max, totals = this.totals();
    this.forgetOld(now);
    const count = (where, ...values) => this.sql.exec(`SELECT count(*) AS n FROM created WHERE ${where}`, ...values).one().n;
    if (
      count("ip = ? AND at > ?", who, now - DAY_MS / 24) >= this.max.NEW_BOARDS_PER_IP ||
      count("at >= ?", totals.day * DAY_MS) >= this.max.NEW_BOARDS_PER_DAY ||
      totals.reserved + this.max.RESERVE_BYTES > this.max.NEW_BOARDS_STOP_BYTES ||
      totals.day_reserved + this.max.RESERVE_BYTES > this.max.DAILY_BYTES
    ) return { refused: "no_new_boards" };
    this.sql.exec("INSERT INTO created (at, ip) VALUES (?, ?)", now, who);
    this.wakeToForget();
    return { reserved: this.reserve(id, totals) };
  }

  // `known` is what the board thinks it has. If an earlier answer got lost, it gets that one instead of a second step.
  async grow(id, known) {
    const had = this.reservedBy(id), totals = this.totals();
    if (had > known) return { reserved: had };
    if (totals.reserved + this.max.RESERVE_BYTES > this.max.GROWTH_STOP_BYTES) return { refused: "board_full" };
    if (totals.day_reserved + this.max.RESERVE_BYTES > this.max.DAILY_BYTES) return { refused: "slow_down" };
    return { reserved: this.reserve(id, totals) };
  }

  async release(id) {
    const had = this.reservedBy(id);
    if (!had) return;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM boards WHERE id = ?", id);
      this.sql.exec("UPDATE totals SET reserved = reserved - ?, boards = boards - 1", had);
    });
  }

  async status() {
    const { reserved, boards } = this.totals();
    return { reserved, boards };
  }

  async list(after, limit) {
    return this.sql.exec("SELECT id, reserved FROM boards WHERE id > ? ORDER BY id LIMIT ?", after, limit).toArray();
  }

  // Hashed addresses are kept for a day, then removed even when nobody makes a new board.
  forgetOld(now) {
    this.sql.exec("DELETE FROM created WHERE at <= ?", now - this.max.DAY_MS);
  }
  wakeToForget() {
    const { oldest } = this.sql.exec("SELECT min(at) AS oldest FROM created").one();
    if (oldest) this.ctx.storage.setAlarm(oldest + this.max.DAY_MS);
  }
  alarm() {
    this.forgetOld(Date.now());
    this.wakeToForget();
  }
}
