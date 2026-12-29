// Check 4, the server's side: reads the files the local runtime stores. The deployment's storage cannot be read like this.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Client, init, newBoard, newKey, sleep, tokenOf } from "./client.js";
import { serve, status } from "./server.js";

test("4. storage holds no card text, name, key or token, and unknown links leave nothing", async () => {
  const server = await serve();
  try {
    const board = newBoard(), key = newKey(), text = "a very recognisable sentence";
    const c = await new Client(server.url, board, key, { who: "Recognisable Name" }).join({ create: init() });
    const opId = c.op({ t: "card_add", text });
    await c.answer(opId);
    const unknown = newBoard();
    for (let i = 0; i < 3; i++) {
      const lost = new Client(server.url, unknown, newKey(), { keepalive: false });
      await lost.hello();
      assert.equal(await lost.refusal(), "not_found");
    }
    await sleep(1000);
    const files = readdirSync(join(server.dir, "state"), { recursive: true, withFileTypes: true })
      .filter(f => f.isFile() && f.parentPath.includes("retro-riot-server"))
      .map(f => ({ name: f.name, path: join(f.parentPath, f.name) }));
    const bytes = Buffer.concat(files.map(f => readFileSync(f.path)));
    const databases = files.filter(f => f.name.endsWith(".sqlite") && f.name !== "metadata.sqlite");
    const raw = Buffer.from(key, "base64url"), token = tokenOf(key);
    const secrets = [text, "Recognisable Name", "Went well", key, raw, raw.toString("hex"), token, Buffer.from(token, "base64url")];
    for (const secret of secrets) for (const form of [Buffer.from(secret), Buffer.from(String(secret), "utf16le")]) assert.equal(bytes.indexOf(form), -1, `stored: ${secret}`);
    assert.notEqual(bytes.indexOf(opId), -1, "the search itself works");
    assert.notEqual(bytes.indexOf(board), -1);

    // The local runtime itself notes the name of every object asked for, in a table of its own. The server adds nothing.
    const tables = databases.filter(f => f.path.includes("-Board")).map(f => {
      const db = new DatabaseSync(f.path, { readOnly: true });
      const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(t => t.name);
      db.close();
      return names.filter(name => !/^(__miniflare|_cf_)/.test(name)).join();
    });
    assert.deepEqual(tables.sort(), ["", "changes,meta"], "only the real board has tables");
    assert.equal((await status(server.url)).boards, 1);
    await c.close();
  } finally {
    await server.stop();
  }
});
