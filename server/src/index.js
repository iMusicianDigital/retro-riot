import { encode } from "./frame.js";
export { Board } from "./board.js";
export { Gate } from "./gate.js";

const BOARD_ID = /^[^\p{C}]{1,100}$/u; // room names in old links can hold spaces and accents
const ORIGIN = /^(https:\/\/imusiciandigital\.github\.io|https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?)$/;
const LIST_PAGE = 40; // one call per board, and the free plan allows 50 per request

const boardOf = (env, id) => env.BOARD.get(env.BOARD.idFromName(id), { locationHint: "weur" });
const gateOf = env => env.GATE.get(env.GATE.idFromName("gate"), { locationHint: "weur" });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const [, version, area, id, action, extra] = url.pathname.split("/");
    if (version !== "v1" || extra !== undefined) return new Response("not found", { status: 404 });
    if (area === "status" && id === undefined && request.method === "GET") return Response.json(await gateOf(env).status());
    if (area === "board" && id && action === undefined) return connect(request, env, id);
    if (area === "operator") return operate(request, env, url, id, action);
    return new Response("not found", { status: 404 });
  },
};

function decode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return "";
  }
}

function connect(request, env, id) {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("WebSocket only", { status: 426 });
  if (!ORIGIN.test(request.headers.get("Origin") ?? "")) return new Response("origin not accepted", { status: 403 });
  const name = decode(id);
  if (BOARD_ID.test(name)) return boardOf(env, name).fetch(request);
  // A page cannot read an HTTP status here, so say it over the socket.
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.send(encode({ t: "refused", of: "hello", reason: "not_found" }));
  server.close(4000, "not_found");
  return new Response(null, { status: 101, webSocket: client });
}

// Used by operator.mjs: GET boards?after=<id>, GET|PUT|DELETE board?id=<id>, POST board/freeze?id=<id>, POST board/unfreeze?id=<id>
async function operate(request, env, url, id, action) {
  if (!(await isOperator(request, env))) return new Response("refused", { status: 403 });
  const call = `${request.method} ${action ?? ""}`;
  if (id === "boards" && call === "GET ") {
    const boards = await gateOf(env).list(url.searchParams.get("after") ?? "", LIST_PAGE);
    const full = await Promise.all(boards.map(async b => ({ ...b, ...(await boardOf(env, b.id).info()) })));
    return Response.json({ boards: full, more: boards.length === LIST_PAGE });
  }
  if (id !== "board") return new Response("not found", { status: 404 });
  const name = url.searchParams.get("id") ?? "";
  if (!BOARD_ID.test(name)) return new Response("not a board id", { status: 400 });
  const board = boardOf(env, name);
  if (call === "POST freeze") return board.freeze(true);
  if (call === "POST unfreeze") return board.freeze(false);
  if (call === "GET ") return board.dump();
  if (call === "DELETE ") return board.empty(name, url.searchParams.get("sha256"));
  if (call === "PUT " && request.body) return board.loadBack(name, request.body);
  return new Response("not found", { status: 404 });
}

async function isOperator(request, env) {
  if (!env.OPERATOR_SECRET) return false;
  const digest = text => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const [given, wanted] = await Promise.all([
    digest(request.headers.get("Authorization") ?? ""),
    digest(`Bearer ${env.OPERATOR_SECRET}`),
  ]);
  return crypto.subtle.timingSafeEqual(given, wanted);
}
