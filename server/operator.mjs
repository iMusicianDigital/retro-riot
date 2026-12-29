#!/usr/bin/env node
// Looks after single boards on the server. It asks for the operator secret; never put it in a command.
//   node operator.mjs <server address> list
//   node operator.mjs <server address> export <board> <file>
//   node operator.mjs <server address> empty <board> <file>    exports to <file>, checks it, then erases the board
//   node operator.mjs <server address> load <board> <file>     puts an export back; refused if the board exists
//   node operator.mjs <server address> unfreeze <board>        only if an "empty" stopped halfway
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

const stop = message => {
  console.error(message);
  process.exit(1);
};

const [address, command, board, file] = process.argv.slice(2);
const needs = { list: 0, export: 2, empty: 2, load: 2, unfreeze: 1 }[command];
if (needs === undefined || [board, file].filter(Boolean).length !== needs)
  stop("node operator.mjs <server address> list | export <board> <file> | empty <board> <file> | load <board> <file> | unfreeze <board>");
const server = new URL(address);
if (server.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(server.hostname)) stop("The secret goes over https only.");

const secret = await new Promise(done => {
  if (process.stdin.isTTY) process.stdout.write("Operator secret (not shown): ");
  const nowhere = new Writable({ write: (chunk, encoding, next) => next() });
  const input = createInterface({ input: process.stdin, output: nowhere, terminal: process.stdin.isTTY });
  input.on("line", line => (input.close(), done(line.trim())));
});
if (process.stdin.isTTY) console.log();

async function call(method, path, body) {
  const url = new URL(`/v1/operator/${path}`, server);
  return fetch(url, { method, body, headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(120_000) });
}
async function ok(response) {
  if (!response.ok) throw new Error(`The server refused: ${response.status} ${await response.text()}`);
  return response;
}
const on = (action = "", more = "") => `board${action}?id=${encodeURIComponent(board)}${more}`;

// Writes the export, reads the file again and checks that it is whole. Returns its digest.
async function save() {
  writeFileSync(file, Buffer.from(await (await ok(await call("GET", on()))).arrayBuffer()), { flag: "wx" });
  const bytes = readFileSync(file);
  const saved = JSON.parse(bytes);
  if (saved.format !== 1 || !saved.tokenHash || !saved.boardRun || !saved.changes.length || !saved.changes.every(([seq], i) => seq === i + 1))
    throw new Error("The export is not whole.");
  console.log(`Saved ${saved.changes.length} changes to ${file}`);
  return createHash("sha256").update(bytes).digest("hex");
}

async function empty() {
  const frozen = await call("POST", on("/freeze"));
  if (frozen.status === 404) {
    await ok(await call("DELETE", on()));
    return console.log("No such board. If space was still reserved for it, that is released.");
  }
  await ok(frozen);
  try {
    await ok(await call("DELETE", on("", `&sha256=${await save()}`)));
  } catch (e) {
    const back = await call("POST", on("/unfreeze")).catch(() => null);
    const state = back?.ok ? "Nothing was erased and the board is open again." :
      back?.status === 404 ? "The board is erased; run this again to release its space." :
      "The board may still be frozen: check with list, then unfreeze it.";
    throw new Error(`${e.message}\n${state}`);
  }
  console.log(`Erased. Keep ${file}: it is the only way back.`);
}

async function list() {
  for (let after = "", more = true; more; ) {
    const page = await (await ok(await call("GET", `boards?after=${encodeURIComponent(after)}`))).json();
    for (const b of page.boards) {
      const day = time => new Date(time).toISOString().slice(0, 10);
      console.log(b.missing ? `${b.id}  no board, only reserved space (${b.reserved} bytes)` :
        `${b.id}  created ${day(b.created)}  last used ${day(b.lastUsed)}  ${b.bytes} bytes  ${b.changes} changes${b.frozen ? "  frozen" : ""}`);
    }
    after = page.boards.at(-1)?.id;
    more = page.more;
  }
}

try {
  if (command === "list") await list();
  if (command === "export") await save();
  if (command === "empty") await empty();
  if (command === "load") console.log((await ok(await call("PUT", on(), readFileSync(file)))) && "Loaded back.");
  if (command === "unfreeze") console.log((await ok(await call("POST", on("/unfreeze")))) && "Open again.");
} catch (e) {
  console.error(e.message);
  process.exitCode = 1; // process.exit() right after a request crashes Node on Windows
}
