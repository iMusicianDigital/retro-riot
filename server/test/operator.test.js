// Check 6. Local only: no deployed Worker has the operator secret. The secret here is made up for each run.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Client, init, newBoard, newKey, open } from "./client.js";
import { folder, serve, status } from "./server.js";

const secret = randomBytes(24).toString("base64url");
let server;
before(async () => (server = await serve({ RESERVE_BYTES: 100_000 }, { secret })));
after(() => server.stop());

// The operator tool, with the secret typed in, never as an argument.
function tool(args, typed = secret) {
  return new Promise(done => {
    const p = spawn(process.execPath, [join(folder, "operator.mjs"), server.url, ...args]);
    let out = "";
    p.stdout.on("data", d => (out += d));
    p.stderr.on("data", d => (out += d));
    p.on("close", code => done({ code, out }));
    p.stdin.end(`${typed}\n`);
  });
}
const call = (method, path, body) => fetch(`${server.url}/v1/operator/${path}`, { method, body, headers: { Authorization: `Bearer ${secret}` } });
const client = (board, key, options) => new Client(server.url, board, key, options);
const file = name => join(server.dir, name);

test("6. freeze, export, empty and load back one board", async () => {
  const board = newBoard(), key = newKey(), a = await client(board, key).join({ create: init() });
  const other = newBoard(), otherKey = newKey(), o = await client(other, otherKey).join({ create: init() });
  for (let i = 0; i < 8; i++) assert.equal(typeof (await a.answer(a.opOfSize(30_000))), "number");
  const saved = a.ops.map(m => [m.seq, m.opId, Buffer.from(m.blobs[0]).toString("base64")]);
  const { boardRun } = a.welcome, before = await status(server.url);

  // Wrong secret: refused, and the board stays open.
  for (const args of [["list"], ["export", board, file("no")], ["empty", board, file("no")], ["load", board, file("no.json")], ["unfreeze", board]]) {
    if (args[0] === "load") writeFileSync(args[2], "{}");
    const { code, out } = await tool(args, "not the secret");
    assert.equal(code, 1);
    assert.match(out, /403/);
  }
  assert.equal(existsSync(file("no")), false);
  assert.equal(a.closed, null);

  const listed = await tool(["list"]);
  assert.match(listed.out, new RegExp(`${board}  created \\d{4}-\\d\\d-\\d\\d  last used \\d{4}-\\d\\d-\\d\\d  \\d+ bytes  9 changes`));
  assert.match(listed.out, new RegExp(other));

  // Erasing needs a frozen board and its exact export.
  assert.equal((await call("DELETE", `board?id=${board}&sha256=${"0".repeat(64)}`)).status, 409);
  assert.equal((await call("POST", `board/freeze?id=${board}`)).status, 200);
  await a.until(() => a.closed, "closed by the freeze");
  assert.equal((await call("DELETE", `board?id=${board}&sha256=${"0".repeat(64)}`)).status, 409);
  const cold = client(board, key, { keepalive: false });
  await cold.hello();
  assert.equal(await cold.refusal(), "slow_down", "a frozen board lets nobody in");
  assert.equal((await tool(["unfreeze", board])).code, 0);
  const b = await client(board, key).join();
  assert.deepEqual(b.ops.map(m => m.seq), saved.map(([seq]) => seq));

  // Empty while a client is saving: what was confirmed is in the export, what comes later is not confirmed.
  const flood = Array.from({ length: 60 }, () => b.opOfSize(200));
  const emptied = await tool(["empty", board, file("one.export.json")]);
  assert.equal(emptied.code, 0, emptied.out);
  await b.until(() => b.closed, "closed by the freeze");
  const confirmed = b.ops.map(m => m.opId);
  const kept = JSON.parse(readFileSync(file("one.export.json")));
  const exported = new Set(kept.changes.map(([, opId]) => opId));
  assert.ok(confirmed.every(id => exported.has(id)), "nothing confirmed is missing from the export");
  assert.ok(flood.length === 60 && kept.boardRun === boardRun && /^[0-9a-f]{64}$/.test(kept.tokenHash));
  assert.ok(kept.created && kept.lastUsed);
  assert.deepEqual(kept.changes.slice(0, 9), saved);
  assert.equal((await status(server.url)).boards, before.boards - 1, "its space is released");

  // The link is unknown now. Someone starts again: a client from before gets the new list from 0.
  const gone = client(board, key, { keepalive: false });
  await gone.hello({ since: 9, boardRun });
  assert.equal(await gone.refusal(), "not_found");
  const fresh = await client(board, key).join({ create: init(), since: 9, boardRun });
  assert.notEqual(fresh.welcome.boardRun, boardRun);
  assert.deepEqual(fresh.ops.map(m => m.seq), [1]);
  const old = await client(board, key).join({ since: 9, boardRun });
  assert.deepEqual(old.ops.map(m => m.seq), [1]);

  // Loading back is refused while a board exists, and works once it is emptied.
  const refused = await tool(["load", board, file("one.export.json")]);
  assert.match(refused.out, /409/);
  assert.equal((await client(board, key).join()).ops.length, 1);
  assert.equal((await tool(["empty", board, file("one.export.json")])).code, 1, "never overwrites an export");
  assert.equal((await client(board, key).join()).ops.length, 1, "and then leaves the board open");
  assert.equal((await tool(["empty", board, file("two.export.json")])).code, 0);
  assert.equal((await call("PUT", `board?id=${board}`, JSON.stringify({ ...kept, changes: kept.changes.slice(1) }))).status, 400);
  assert.equal((await tool(["load", board, file("one.export.json")])).code, 0);
  const back = await client(board, key).join();
  assert.equal(back.welcome.boardRun, boardRun);
  assert.deepEqual(back.ops.map(m => [m.seq, m.opId, Buffer.from(m.blobs[0]).toString("base64")]), kept.changes);
  assert.equal(await back.save({ t: "vote" }), kept.changes.length + 1);
  const last = back.ops.at(-1);
  assert.equal(open(key, board, "op", last.blobs[0], last.opId).t, "vote", "the original link still reads it");
  assert.deepEqual((await client(board, key).join({ since: 9, boardRun })).ops.map(m => m.seq), kept.changes.slice(9).map(([seq]) => seq).concat(kept.changes.length + 1));
  const wrong = client(board, newKey(), { keepalive: false });
  await wrong.hello();
  assert.equal(await wrong.refusal(), "wrong_key", "the token hash came back too");

  // The other board never noticed.
  assert.equal(o.closed, null);
  assert.equal(await o.save({ t: "vote" }), 2);
  assert.deepEqual((await client(other, otherKey).join()).list(), o.list());
  assert.equal((await status(server.url)).boards, before.boards);
  assert.equal(server.output().includes(secret), false, "the secret is in no log");
});

test("commands for a board that does not exist create nothing", async () => {
  const before = await status(server.url), board = newBoard();
  for (const [method, path] of [["GET", "board"], ["POST", "board/freeze"], ["POST", "board/unfreeze"]])
    assert.equal((await call(method, `${path}?id=${board}`)).status, 404);
  assert.match((await tool(["empty", board, file("none.export.json")])).out, /No such board/);
  assert.deepEqual(await status(server.url), before);
});
