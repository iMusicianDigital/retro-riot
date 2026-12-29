// The approved limits as they are, on a local server or on the test deployment.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Client, init, newBoard, newKey, ORIGIN, seal, sentBytes, sleep, tokenOf } from "./client.js";
import { serve, status } from "./server.js";

let server, url;
before(async () => ({ url } = server = await serve()));
after(() => server.stop());

const everyone = [];
const client = (board, key, options) => (everyone.push(new Client(url, board, key, options)), everyone.at(-1));
after(() => everyone.forEach(c => (clearInterval(c.timer), c.ws.close())));
const card = text => ({ t: "card_add", id: randomUUID(), col: "c1", text });

describe("with the approved limits", { concurrency: true }, () => {
  it("1. changes sent at once arrive everywhere in one order, and a resent change is stored once", async () => {
    const board = newBoard(), key = newKey();
    const first = await client(board, key).join({ create: init() });
    const all = [first, ...(await Promise.all(Array.from({ length: 7 }, () => client(board, key).join())))];
    const ids = all.map((c, i) => Array.from({ length: 12 }, (_, n) => c.op(card(`from ${i}, number ${n}`))));
    await Promise.all(all.map(c => c.until(() => c.ops.length === 97, "97 changes")));
    for (const c of all) {
      assert.deepEqual(c.ops.map(m => m.seq), Array.from({ length: 97 }, (_, i) => i + 1));
      assert.deepEqual(c.list(), first.list());
    }
    ids.forEach((own, i) => { // and each sender's changes keep the order they were sent in
      const placed = own.map(id => first.ops.findIndex(m => m.opId === id));
      assert.deepEqual(placed, placed.toSorted((a, b) => a - b), `sender ${i}`);
    });

    // The same id again: at the same moment from its sender and from someone else, with another text.
    const again = ids[3][5], number = first.ops.find(m => m.opId === again).seq;
    const before = all.map(c => c.ops.length);
    all[3].op(card("other text"), again);
    all[5].op(card("other text"), again);
    for (const i of [3, 5]) {
      const [reply] = await all[i].until(() => all[i].ops.slice(before[i])[0] && all[i].ops.slice(before[i]), "the first number");
      assert.equal(reply.seq, number);
      assert.deepEqual(reply.blobs, first.ops[number - 1].blobs);
    }
    assert.equal(await first.save(card("next")), 98);
    assert.equal(first.ops.length, 98, "nobody else heard of the resent change");
    const late = await client(board, key).join();
    assert.deepEqual(late.list(), first.list());
  });

  it("2. everything comes back after everyone left, and a returning client gets only what it missed", async () => {
    const board = newBoard(), key = newKey();
    const a = await client(board, key).join({ create: init() }), b = await client(board, key).join();
    for (let i = 0; i < 5; i++) await a.save(card(`early ${i}`));
    await b.until(() => b.ops.length === 6);
    b.ws.close(); // drops out
    await a.got("leave");
    for (let i = 0; i < 4; i++) await a.save(card(`missed ${i}`));
    const { boardRun } = b.welcome;
    const back = await client(board, key).join({ since: 6, boardRun });
    assert.deepEqual(back.ops.map(m => m.seq), [7, 8, 9, 10]);
    assert.deepEqual([...b.list(), ...back.list()], a.list());

    const list = a.list();
    await Promise.all([a.close(), back.close()]);
    await sleep(12_000); // long enough for the server object to go to sleep
    const later = await client(board, key).join();
    assert.deepEqual(later.list(), list);
    assert.equal(later.welcome.boardRun, boardRun);
    assert.equal(later.welcome.seq, 10);
    assert.ok(Math.abs(later.welcome.serverTime - Date.now()) < 60_000);
    const nothing = await client(board, key).join({ since: 10, boardRun });
    assert.equal(nothing.ops.length, 0);
    for (const other of [{ since: 10, boardRun: randomUUID() }, { since: 10 }])
      assert.deepEqual((await client(board, key).join(other)).list(), list, "another boardRun gets the list from 0");
  });

  it("3. missing, wrong and unknown links are refused and nothing is created or changed", async () => {
    const board = newBoard(), key = newKey();
    const owner = await client(board, key).join({ create: init() });
    const unknown = newBoard();
    const refused = async (id, k, options) => (await client(id, k).hello(options)).refusal();
    const cases = await Promise.all([
      ["wrong_key", refused(board, newKey())],
      ["wrong_key", refused(board, newKey(), { create: init() })],
      ["wrong_key", refused(board, key, { raw: { token: undefined } })],
      ["wrong_key", refused(board, key, { raw: { token: "short" }, create: init() })],
      ["wrong_key", refused(board, key, { raw: { token: tokenOf(key) + "A" } })],
      ["wrong_key", refused(unknown, key, { raw: { token: undefined }, create: init() })],
      ["not_found", refused(unknown, key)],
      ["not_found", refused(unknown, key, { since: 5, boardRun: randomUUID() })],
      ["not_found", refused("a".repeat(101), key, { create: init() }).catch(() => "not_found")],
      ["update_page", refused(unknown, key, { create: { ...init(), opId: "not an id!" } })],
    ].map(async ([wanted, got]) => [wanted, await got]));
    for (const [wanted, got] of cases) assert.equal(got, wanted);
    assert.equal(await refused(unknown, key), "not_found", "still unknown");
    assert.equal(owner.log.filter(m => m.t === "join").length, 0, "nobody got in");
    assert.deepEqual((await client(board, key).join()).list(), owner.list());

    // Someone without a hello, or with an unknown message, changes nothing either.
    const early = client(board, key);
    await early.opened;
    early.op(card("before hello"));
    await early.until(() => early.closed, "close");
    const odd = await client(board, key).join();
    odd.send({ t: "constructor" }, randomBytes(9));
    await odd.until(() => odd.closed, "close");
    const old = client(board, key);
    await old.opened;
    old.ws.send(new Uint8Array([2, 0, 0]));
    assert.equal((await old.got("refused")).reason, "update_page");
    assert.equal(owner.ops.length, 1);
  });

  it("3. other sites are not accepted", async () => {
    const board = newBoard();
    for (const origin of ["https://example.com", "https://imusiciandigital.github.io.example.com", "null"])
      await assert.rejects(client(board, newKey(), { origin }).opened);
    await client(board, newKey(), { origin: "http://localhost:8000" }).opened;
    for (const path of ["", "v1/board/x", "v2/board/x", "v1/status/x"])
      assert.ok([404, 426].includes((await fetch(`${url}/${path}`)).status), path);
  });

  it("3. clients that create the same board at once share one board", async () => {
    await Promise.all([2, 2, 6].map(async n => {
      const board = newBoard(), key = newKey();
      const all = await Promise.all(Array.from({ length: n }, () => client(board, key).join({ create: init() })));
      assert.equal(new Set(all.map(c => c.welcome.boardRun)).size, 1);
      await Promise.all(all.map((c, i) => c.save(card(`hello from ${i}`))));
      await Promise.all(all.map(c => c.until(() => c.ops.length === n + 1)));
      for (const c of all) {
        assert.deepEqual(c.list(), all[0].list());
        assert.equal(c.list().filter(([, , change]) => change.t === "init").length, 1);
      }
    }));
  });

  it("live messages, names and leaving reach the others and are not saved", async () => {
    const board = newBoard(), key = newKey();
    const a = await client(board, key).join({ create: init() }), b = await client(board, key, { who: "Bo" }).join();
    assert.equal(b.welcome.people.length, 1);
    const { id } = await a.got("join");
    a.live({ t: "cursor", x: 1 });
    await b.got("live");
    b.send({ t: "me" }, seal(key, board, "me", { name: "Bea" }));
    const me = await a.got("me");
    assert.equal(me.id, id);
    const c = await client(board, key).join();
    const at = c.welcome.people.indexOf(id);
    assert.deepEqual(c.welcome.blobs[at], me.blobs[0], "a newcomer gets the new name");
    await b.close();
    assert.equal((await a.got("leave")).id, id);
    assert.equal(c.ops.length, 1);
    assert.equal(a.log.filter(m => m.t === "live").length, 0, "not sent back to its sender");
  });

  it("5. the approved size and speed limits refuse only what breaks them", async () => {
    const board = newBoard(), key = newKey();
    const a = await client(board, key).join({ create: init() }), b = await client(board, key).join();
    assert.equal(await a.answer(a.opOfSize(256 * 1024 + 1)), "too_large");
    assert.equal(await a.answer(a.opOfSize(256 * 1024)), 2);
    a.send({ t: "live" }, randomBytes(64 * 1024 + 1));
    assert.equal((await a.got("refused", m => m.of === "live")).reason, "too_large");
    a.send({ t: "live" }, randomBytes(64 * 1024));
    await b.got("live");
    a.send({ t: "me" }, randomBytes(8 * 1024 + 1));
    assert.equal((await a.got("refused", m => m.of === "me")).reason, "too_large");

    const started = Date.now();
    const ids = Array.from({ length: 160 }, () => b.opOfSize(50));
    const answers = await Promise.all(ids.map(id => b.answer(id)));
    const saved = answers.filter(Number.isInteger).length, most = 100 + Math.ceil((Date.now() - started) / 100) + 1;
    assert.ok(saved >= 100 && saved <= most && saved < 160, `${saved} saved at once, at most ${most} allowed`);
    assert.ok(answers.every(x => Number.isInteger(x) || x === "slow_down"));
    assert.equal(typeof (await a.answer(a.opOfSize(50))), "number", "someone else is not slowed down");
    await sleep(1500);
    assert.equal(typeof (await b.answer(b.opOfSize(50))), "number", "and soon it goes on");

    const before = a.log.filter(m => m.t === "live").length, from = Date.now();
    for (let i = 0; i < 200; i++) b.live({ i });
    await b.answer(b.opOfSize(50));
    await a.until(() => a.ops.length === b.ops.length);
    const passed = a.log.filter(m => m.t === "live").length - before, ceiling = 30 + Math.ceil((Date.now() - from) * 0.03) + 1;
    assert.ok(passed >= 30 && passed <= ceiling && passed < 200, `${passed} live messages passed, at most ${ceiling} allowed`);
  });

  it("6. without the operator secret on the server every operator command is refused", async () => {
    const calls = [["GET", "boards"], ["GET", "board?id=x"], ["PUT", "board?id=x"], ["DELETE", "board?id=x"], ["POST", "board/freeze?id=x"], ["POST", "board/unfreeze?id=x"]];
    for (const [method, path] of calls)
      for (const Authorization of [undefined, "Bearer ", "Bearer undefined", "Bearer guess"]) {
        const headers = Authorization ? { Authorization, Origin: ORIGIN } : {};
        const r = await fetch(`${url}/v1/operator/${path}`, { method, headers, body: method === "PUT" ? "{}" : undefined });
        assert.equal(r.status, 403, `${method} ${path} ${Authorization}`);
      }
  });

  it("the status shows only two totals", async () => {
    const before = await status(url);
    await client(newBoard(), newKey()).join({ create: init() });
    const s = await status(url);
    assert.deepEqual(Object.keys(s).sort(), ["boards", "reserved"]);
    assert.ok(s.boards > before.boards && s.reserved >= before.reserved + 1_000_000, "a new board counts, with its first MB");
  });

  it("4. nothing a client sent holds readable card text or the key", { timeout: 60_000 }, async () => {
    const board = newBoard(), key = newKey(), text = "a very recognisable sentence";
    const c = await client(board, key, { who: "Recognisable Name" }).join({ create: init() });
    await c.save(card(text));
    assert.equal(c.list()[1][2].text, text, "the holder of the key can read it");
    const sent = Buffer.concat(sentBytes);
    for (const secret of [text, "Recognisable Name", "Went well", key, Buffer.from(key, "base64url"), Buffer.from(key, "base64url").toString("hex")])
      assert.equal(sent.indexOf(secret), -1, `sent: ${secret}`);
    assert.notEqual(sent.indexOf(tokenOf(key)), -1, "the search itself works");
  });
});

// On its own: over the internet it would take the line from the others.
it("a nearly full board opens completely", async () => {
  const board = newBoard(), key = newKey(), slowLine = { patience: 100_000 }; // 10 MB each way
  const a = await client(board, key, slowLine).join({ create: init() });
  const digest = c => createHash("sha256").update(Buffer.concat(c.ops.map(m => m.blobs[0]))).digest("hex");
  const answers = await Promise.all(Array.from({ length: 40 }, () => a.answer(a.opOfSize(250_000))));
  const saved = answers.filter(Number.isInteger).length;
  assert.ok(saved >= 36 && saved < 40, `${saved} changes of 250 KB`);
  assert.ok(answers.slice(saved).every(x => x === "board_full"));
  assert.equal(typeof (await a.answer(a.opOfSize(100))), "number", "a small one still fits");
  const b = await client(board, key, slowLine).join();
  assert.equal(b.ops.length, saved + 2);
  assert.equal(digest(b), digest(a));
  assert.ok(b.welcome.full >= 90 && b.welcome.full <= 100);
});
