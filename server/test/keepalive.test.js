// Check 7 with the real 150 seconds, so this one takes almost three minutes.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client, init, newBoard, newKey, sleep } from "./client.js";
import { serve } from "./server.js";

let server;
before(async () => (server = await serve()));
after(() => server.stop());

test("7. idle clients get only keepalives, and a silent one is closed at the next hello after 150 s", async () => {
  const board = newBoard(), key = newKey();
  const join = (options, hello) => new Client(server.url, board, key, options).join(hello);
  const a = await join({}, { create: init() });
  const silent = await join({ keepalive: false }), started = Date.now();
  await a.got("join");
  const b = await join();
  await a.until(() => a.log.filter(m => m.t === "join").length === 2);
  const before = [a, b, silent].map(c => c.log.length);

  await sleep(140_000 - (Date.now() - started));
  const idle = [a, b, silent].map((c, i) => c.log.slice(before[i]).map(m => m.t));
  assert.deepEqual([...new Set(idle.flat())], ["pong"], "only keepalives while idle");
  assert.ok(idle[0].length >= 6 && idle[1].length >= 6 && idle[2].length === 0, JSON.stringify(idle.map(x => x.length)));
  const early = await join();
  assert.equal(early.welcome.people.length, 3, "140 s of silence is not enough");
  assert.equal(silent.closed, null);

  await sleep(153_000 - (Date.now() - started));
  assert.equal(silent.closed, null, "nothing happens before the next hello");
  const late = await join();
  assert.equal(late.welcome.people.length, 3, "a, b and early, without the silent one");
  await silent.until(() => silent.closed, "close");
  assert.equal(silent.closed.code, 4001);
  assert.equal(a.log.filter(m => m.t === "leave").length, 1, "the others were told once");
  assert.equal(typeof (await a.save({ t: "vote" })), "number", "those with keepalives go on");
  for (const c of [a, b, early, late]) await c.close();
});
