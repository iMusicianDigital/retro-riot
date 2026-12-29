// Gives a test its server: a local one of its own, or the test deployment when RETRO_URL is set (see deployed.js).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, newBoard, newKey, sleep } from "./client.js";

export const remote = process.env.RETRO_URL;
export const folder = fileURLToPath(new URL("..", import.meta.url));
const wranglerJs = join(folder, "node_modules/wrangler/bin/wrangler.js");
const env = { ...process.env, WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false", CI: "1" };

// Runs one wrangler command to its end and returns what it printed. Always on the test Worker, never the live one.
export function wrangler(...args) {
  return new Promise((done, fail) => {
    const p = spawn(process.execPath, [wranglerJs, ...args, "--env", "test"], { cwd: folder, env });
    let out = "";
    p.stdout.on("data", d => (out += d));
    p.stderr.on("data", d => (out += d));
    p.on("close", code => (code ? fail(new Error(out)) : done(out)));
  });
}

const freePort = () => new Promise(done => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => done(port));
  });
});

// `vars` are the limits to replace, or a function that makes them from the bytes reserved so far.
export async function serve(vars = {}, { secret } = {}) {
  if (remote) return serveRemote(vars);
  if (typeof vars === "function") vars = vars(0);
  const dir = mkdtempSync(join(tmpdir(), "retro-riot-"));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const secrets = join(dir, "secrets.env");
  writeFileSync(secrets, secret ? `OPERATOR_SECRET=${secret}\n` : "");
  const args = ["dev", "--env", "test", "--port", port, "--inspector-port", await freePort(), "--persist-to", join(dir, "state"),
    "--env-file", secrets, "--show-interactive-dev-session=false", ...asVars(vars)];
  const p = spawn(process.execPath, [wranglerJs, ...args], { cwd: folder, env, detached: process.platform !== "win32" });
  let out = "";
  p.stdout.on("data", d => (out += d));
  p.stderr.on("data", d => (out += d));
  const stop = async () => {
    if (process.platform === "win32") spawn("taskkill", ["/pid", p.pid, "/T", "/F"]);
    else process.kill(-p.pid);
    await new Promise(r => p.on("close", r));
    for (let i = 0; i < 40; i++) { // Windows lets go of the files a little later
      await sleep(250);
      if (await rm(dir, { recursive: true, force: true }).then(() => true, () => false)) return;
    }
  };
  for (let i = 0; ; i++) {
    if (await fetch(`${url}/v1/status`).then(r => r.ok, () => false)) return { url, dir, stop, output: () => out };
    if (i > 240 || p.exitCode !== null) throw new Error(`wrangler dev did not start:\n${out}`);
    await sleep(250);
  }
}

const asVars = vars => Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`]);

// Puts a version with these limits on the test Worker and waits until it answers everywhere we look.
async function serveRemote(vars) {
  const stop = async () => {};
  if (typeof vars === "function") vars = vars((await (await fetch(`${remote}/v1/status`)).json()).reserved);
  if (Object.keys(vars).length) await deploy(vars);
  return { url: remote, stop };
}

// Without `vars` this is the server exactly as it would go live.
export async function deploy(vars) {
  // A size limit for names that no other version has shows which version answers.
  const mark = vars ? 1000 + (randomBytes(2).readUInt16BE() % 6000) : APPROVED_ME_BYTES;
  const out = await wrangler("deploy", ...asVars(vars ? { ...vars, MAX_ME_BYTES: mark } : {}));
  const url = out.match(/https:\/\/\S+\.workers\.dev/)[0];
  await settled(mark, url);
  deployed = { url, mark };
  return { url, version: out.match(/Version ID: (\S+)/)[1] };
}
export const APPROVED_ME_BYTES = 8 * 1024;

// Cloudflare replaces a version bit by bit, so a new board can still get the one before.
// This waits until the version deployed last answers for exactly this board. It creates nothing.
let deployed;
export async function onNewVersion(board) {
  for (let tries = 0; deployed; tries++) {
    if ((await probe(deployed.url, deployed.mark, board)) === "not_found" && (await probe(deployed.url, deployed.mark + 1, board)) === "too_large") return;
    if (tries > 30) throw new Error("the new version does not answer for this board");
    await sleep(1000);
  }
}

// Waits until the limit for names is exactly `mark` bytes on eight new boards at once, three times in a row,
// then lets objects that are still awake be replaced.
export async function settled(mark, url) {
  for (let good = 0, tries = 0; good < 3; tries++) {
    if (tries > 60) throw new Error("the new version does not answer");
    const seen = await Promise.all(Array.from({ length: 8 }, () => Promise.all([probe(url, mark), probe(url, mark + 1)])));
    good = seen.every(([fits, over]) => fits === "not_found" && over === "too_large") ? good + 1 : 0;
    await sleep(1000);
  }
  await sleep(5000);
}
async function probe(url, size, board = newBoard()) {
  try {
    const c = new Client(url, board, newKey(), { keepalive: false });
    await c.opened;
    c.send({ t: "hello", token: "A".repeat(43), since: 0 }, randomBytes(size));
    return await c.refusal();
  } catch {
    return "";
  }
}

export const status = async url => (await fetch(`${url}/v1/status`)).json();
