// Check 5: tiny limits set by configuration. Locally each group has its own server, all at the same time;
// on the test deployment each group first puts its own version there, one after the other.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Client, init, newBoard, newKey, sleep } from "./client.js";
import { onNewVersion, remote, serve, status } from "./server.js";

const STEP = 100_000; // what a board reserves at a time here
const everyone = [];
const join = (url, board, key, hello) => (everyone.push(new Client(url, board, key)), everyone.at(-1).join(hello));
const start = async (url, board = newBoard(), key = newKey()) => {
  await onNewVersion(board);
  return join(url, board, key, { create: init() });
};
const refusedStart = async (url, board = newBoard(), key = newKey()) => {
  await onNewVersion(board);
  const c = new Client(url, board, key, { keepalive: false });
  await c.hello({ create: init() });
  const reason = await c.refusal();
  const again = new Client(url, board, key, { keepalive: false });
  await again.hello();
  assert.equal(await again.refusal(), "not_found", "a refused board does not exist");
  return reason;
};
after(() => everyone.forEach(c => (clearInterval(c.timer), c.ws.close())));

// Fills a board with 30 KB changes until one is refused; returns that reason.
async function fill(c) {
  for (let i = 0; i < 40; i++) {
    const answer = await c.answer(c.opOfSize(30_000));
    if (typeof answer === "string") return answer;
  }
  assert.fail("never refused");
}

// Waits for the start of a "day", so that the counters are empty and there is time to work.
const nextDay = day => sleep(day - (Date.now() % day) + 100);

function group(name, vars, tests) {
  describe(name, { concurrency: false }, () => {
    let server;
    const url = () => server.url;
    before(async () => (server = await serve(vars)));
    after(() => server.stop());
    tests(url);
  });
}

describe("5. tiny limits", { concurrency: !remote }, () => {
  // First the groups with short days: on the deployment they also clear the hourly count of earlier runs.
  const DAY = 24_000;
  group("the daily budget", { RESERVE_BYTES: STEP, DAILY_BYTES: 2 * STEP, DAY_MS: DAY }, url => {
    it("growth over it is refused as temporary and works the next day", async () => {
      await nextDay(DAY);
      const a = await start(url()), b = await start(url());
      assert.equal(await refusedStart(url()), "no_new_boards");
      assert.equal(await fill(a), "slow_down");
      assert.equal(await b.save({ t: "vote" }), 2, "small changes still fit in what is reserved");
      const late = a.opOfSize(30_000);
      assert.equal(await a.answer(late), "slow_down");
      await nextDay(DAY);
      a.log.length = 0;
      a.opOfSize(30_000, late); // the same change, sent again
      assert.equal(typeof (await a.answer(late)), "number");
      await start(url());
    });
  });

  const LONG_DAY = 72_000, HOUR = LONG_DAY / 24;
  group("new boards", { NEW_BOARDS_PER_IP: 2, NEW_BOARDS_PER_DAY: 3, DAY_MS: LONG_DAY }, url => {
    it("are limited per address and hour, and per day for everyone", async () => {
      // The deployment has counted other tests' boards today; a new local server starts empty.
      if (remote || LONG_DAY - (Date.now() % LONG_DAY) < 15_000) await nextDay(LONG_DAY);
      const board = newBoard(), key = newKey();
      const [a] = await Promise.all([start(url(), board, key), start(url())]);
      assert.equal(await refusedStart(url()), "no_new_boards");
      assert.equal((await join(url(), board, key, { create: init() })).ops.length, 1, "opening an existing board is not a new one");
      assert.equal(await a.save({ t: "vote" }), 2);
      await sleep(HOUR + 200);
      await start(url());
      await sleep(HOUR + 200);
      assert.equal(await refusedStart(url()), "no_new_boards", "the third was the last of the day");
    });
  });

  group("one board", { MAX_PEOPLE: 2, MAX_CHANGES: 12, MAX_BOARD_BYTES: 250_000, MAX_OP_BYTES: 40_000, MAX_LIVE_BYTES: 500, RESERVE_BYTES: STEP }, url => {
    it("a change or live message that is too large is refused, the next one goes through", async () => {
      const board = newBoard(), key = newKey(), a = await start(url(), board, key), b = await join(url(), board, key);
      const answers = [40_001, 40_000, 41_000, 10].map(size => a.answer(a.opOfSize(size)));
      assert.deepEqual(await Promise.all(answers), ["too_large", 2, "too_large", 3]);
      a.send({ t: "live" }, randomBytes(501));
      a.send({ t: "live" }, randomBytes(500));
      assert.equal((await b.got("live")).blobs[0].length, 500);
      assert.equal((await a.got("refused", m => m.of === "live")).reason, "too_large");
      const unmade = newBoard();
      await onNewVersion(unmade);
      const fresh = new Client(url(), unmade, newKey(), { keepalive: false });
      await fresh.opened;
      fresh.send({ t: "hello", token: "A".repeat(43), since: 0, create: { opId: "x" } }, randomBytes(9), randomBytes(40_001));
      assert.equal(await fresh.refusal(), "too_large");
    });

    it("one person too many is refused, the others go on, and a free place can be taken", async () => {
      const board = newBoard(), key = newKey(), a = await start(url(), board, key), b = await join(url(), board, key);
      const third = new Client(url(), board, key, { keepalive: false });
      await third.hello();
      assert.equal(await third.refusal(), "room_full");
      assert.equal(await b.save({ t: "vote" }), 2);
      await b.close();
      await a.got("leave");
      assert.equal((await join(url(), board, key)).ops.length, 2);
    });

    it("too many changes: `full` counts up and only new changes are refused", async () => {
      const board = newBoard(), key = newKey(), a = await start(url(), board, key), other = await start(url());
      const ids = [];
      for (let i = 2; i <= 12; i++) ids.push(a.opOfSize(10)), assert.equal(await a.answer(ids.at(-1)), i);
      assert.equal(await a.answer(a.opOfSize(10)), "board_full");
      const wanted = Array.from({ length: 12 }, (_, i) => Math.floor((100 * (i + 1)) / 12)); // 8, 16, 25, ... 91, 100
      assert.deepEqual(a.ops.slice(2).map(m => m.full), wanted.slice(2), "rounded down, for every change");
      a.op({ t: "again" }, ids[0]);
      await a.until(() => a.ops.length === 13);
      assert.equal(a.ops.at(-1).seq, 2, "a resent change still gets its first number");
      const b = await join(url(), board, key);
      assert.equal(b.welcome.full, 100);
      assert.deepEqual(b.ops.map(m => m.full), Array(12).fill(100), "old changes carry the current value");
      a.live({ t: "cursor" });
      await b.got("live");
      assert.equal(await other.save({ t: "vote" }), 2);
    });

    it("too much storage: the large change is refused, a small one after it still fits", async () => {
      const board = newBoard(), key = newKey(), a = await start(url(), board, key), other = await start(url());
      assert.equal(await fill(a), "board_full");
      const { full } = a.ops.at(-1);
      assert.ok(full >= 70 && full < 100, `full: ${full}`);
      assert.ok(full > (100 * a.ops.length) / 12, "it is the storage, not the number of changes, that counts here");
      assert.equal(typeof (await a.answer(a.opOfSize(10))), "number");
      assert.equal(await other.save({ t: "vote" }), 2);
      assert.equal((await join(url(), board, key)).ops.length, a.ops.length);
    });
  });

  group("all boards together", reserved => ({ RESERVE_BYTES: STEP, NEW_BOARDS_STOP_BYTES: reserved + 2 * STEP, GROWTH_STOP_BYTES: reserved + 3 * STEP }), url => {
    it("new boards stop at the cap while existing ones still save and grow up to theirs", async () => {
      const board = newBoard(), key = newKey(), a = await start(url(), board, key), b = await start(url());
      const before = await status(url());
      assert.equal(await refusedStart(url()), "no_new_boards");
      assert.deepEqual(await status(url()), before, "nothing was reserved or created");
      assert.equal(await b.save({ t: "vote" }), 2);
      assert.equal(await fill(a), "board_full", "growth stops");
      assert.equal((await status(url())).reserved, before.reserved + STEP, "after one more step");
      assert.equal(await b.save({ t: "vote" }), 3, "what is reserved can still be used");
      assert.equal(await fill(b), "board_full");
      assert.equal((await join(url(), board, key)).ops.length, a.ops.length);
    });
  });
});
