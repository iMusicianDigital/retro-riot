// Deploys the test Worker, tries tiny limits on newer versions, goes back to the first version and tests that one.
// About 7 minutes.
//   npm run test:deployed
// The operator commands and the stored files can only be tested locally (npm test).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { Client, init, newBoard, newKey } from "./client.js";
import { APPROVED_ME_BYTES, deploy, folder, settled, wrangler } from "./server.js";

function run(url, ...files) {
  return new Promise((done, fail) => {
    const args = ["--test", "--test-force-exit", "--test-timeout=300000", "--test-reporter=spec", ...files.map(f => `test/${f}.test.js`)];
    spawn(process.execPath, args, { cwd: folder, env: { ...process.env, RETRO_URL: url }, stdio: "inherit" })
      .on("close", code => (code ? fail(new Error(`failed: ${files}`)) : done()));
  });
}

console.log("Deploying to test...");
const { url, version } = await deploy();
console.log(`Version ${version}`);

const board = newBoard(), key = newKey();
const a = await new Client(url, board, key).join({ create: init() });
await a.save({ t: "card_add", text: "before" });
await a.close();

await run(url, "limits"); // puts versions with tiny limits on the test Worker

console.log("Going back...");
const during = await new Client(url, board, key).join();
await during.save({ t: "card_add", text: "saved by the newer version" });
const list = during.list();
await during.close();
const active = async () => JSON.parse(await wrangler("deployments", "status", "--json")).versions;
assert.notEqual((await active())[0].version_id, version);
await wrangler("rollback", version, "--message", "rehearsal", "--yes");
await settled(APPROVED_ME_BYTES, url);
assert.deepEqual((await active()).map(v => [v.version_id, v.percentage]), [[version, 100]]);
const back = await new Client(url, board, key).join();
assert.deepEqual(back.list(), list);
assert.equal(back.welcome.boardRun, during.welcome.boardRun);
assert.equal(await back.save({ t: "card_add", text: "after" }), 4);
await back.close();
console.log(`ok: rolled back to ${version}, and a board changed by the newer version is whole`);

await run(url, "board", "keepalive"); // with the approved limits, on the version that went back
console.log("ok: everything passed on the test deployment");
