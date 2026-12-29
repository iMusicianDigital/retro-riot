// How many messages the free plan takes in a day. Sends live messages, which are never stored, to the test Worker:
//   node test/allowance.js <address of the test Worker> <number of messages>
// WARNING: a full run (110000) can stop every Worker on the account until 00:00 UTC. Ask the owner first (issue 3).
// It stops at the first refusal and prints the exact error.
// For full speed, first deploy with: npx wrangler deploy --env test --var LIVE_PER_SECOND:100000
import { randomBytes } from "node:crypto";
import { Client, init, newBoard, newKey } from "./client.js";

const [url, total] = [process.argv[2], Number(process.argv[3])];
const CLIENTS = 10, BATCH = 250;
const small = randomBytes(60), tooLarge = randomBytes(8 * 1024 + 1);
const started = Date.now(), seconds = () => ((Date.now() - started) / 1000).toFixed(1);
let left = total, answered = 0, refusal = null;

await Promise.all(Array.from({ length: CLIENTS }, async () => {
  const c = new Client(url, newBoard(), newKey());
  c.record = false;
  try {
    await c.join({ create: init() });
    while (left > 0 && !refusal) {
      const n = Math.min(BATCH, left);
      left -= n;
      for (let i = 1; i < n; i++) c.send({ t: "live" }, small);
      c.log.length = 0;
      c.send({ t: "me" }, tooLarge); // always refused and never stored: the answer shows that all before it arrived
      const answer = await c.until(() => c.closed ?? c.log.find(m => m.t === "refused"), "an answer");
      if (answer.reason !== "too_large") throw new Error(JSON.stringify(answer));
      answered += n;
    }
  } catch (e) {
    refusal ??= `after ${answered} messages and ${seconds()} s: ${e.message}`;
  }
  clearInterval(c.timer);
  c.ws.close();
}));

console.log(`${answered} of ${total} messages answered in ${seconds()} s`);
console.log(refusal ? `First refusal ${refusal}` : "No refusal.");
const r = await fetch(`${url}/v1/status`);
console.log(`Afterwards /v1/status answers ${r.status}: ${(await r.text()).slice(0, 300)}`);
process.exitCode = refusal ? 1 : 0;
