# The board server

A Cloudflare Worker with one Durable Object per board (`Board`) and one that counts new boards and storage (`Gate`). Free plan only. It keeps a numbered list of encrypted changes per board and passes them on. It cannot read them. The design is "Approved architecture" on issue #3; deploying and going back are in `factory/PLAYBOOK.md`.

**Never remove, rename or change a class in `exports` in `wrangler.jsonc`.** That can erase every board.

| Command (in `server/`, after `npm install`) | Does |
|---|---|
| `npm test` | All tests on local servers, about 3 minutes |
| `npm run test:deployed` | Deploys the **test** Worker, tries tiny limits on newer versions, rolls back to the first version and tests that with the approved limits. About 7 minutes. Never two at once. After a run that stopped halfway, wait an hour: the limit on new boards per address also holds for tests |
| `node operator.mjs` | Lists the operator commands. It asks for the secret |
| `node test/allowance.js` | Measures the daily message allowance. Read its warning first |

No file holds the server's address: `wrangler deploy` prints it. Limits are in `src/limits.js`.

## Messages

`wss://<server address>/v1/board/<board id>`. The board id is 1 to 100 characters, URL-encoded. Every message is one binary frame (`src/frame.js`): a version byte `1`, the header length in 2 bytes, a JSON header, then the encrypted parts. The header has the type `t` and the sizes `b` of the encrypted parts. `test/client.js` is a working example.

| Page sends | Header | Encrypted parts |
|---|---|---|
| `hello` | `token`, `since`, `boardRun?`, `create?: {opId}` | `me`, and with `create` the first change |
| `op` | `opId` | the change |
| `live`, `me` | | one |
| the text `ping`, every 20 s | answered with `pong` | |

| Server sends | Header | Encrypted parts |
|---|---|---|
| `welcome` | `boardRun`, `seq`, `serverTime`, `full`, `people`: connection ids of the others | their `me`, same order |
| `op` | `seq`, `opId`, `full` | the change |
| `ready` | the whole list was sent | |
| `join`, `me` | `id` | `me` |
| `leave` | `id` | |
| `live` | | one |
| `refused` | `of`: the refused type, `reason`, `opId?` | |

- Send nothing between `hello` and `ready`. A refused `hello` also closes the connection.
- `opId`: 1 to 64 letters, digits, `-` or `_`. A resent one is answered to its sender only, with the first number and the first content. That number can be one the page already has.
- Changes are stored in the order they arrive, but a refused one does not hold up those after it. A page that sends a card and then an edit of it must resend both in order if the first gets `slow_down`.
- `token` is 32 bytes from HKDF-SHA-256 over the raw key: empty salt, info `retro-riot/access/v1`. In base64url, 43 characters.
- An encrypted part is a version byte `1`, 12 random bytes, then the AES-GCM output. Its authenticated data is the JSON text `["<board id>","<type>"]`, with the change id as a third item for `op`. The server cannot check this.
- `slow_down` and `no_new_boards` are temporary. `slow_down` also answers `hello` while the operator empties a board.
- Close codes: 4000 refused, 4001 no keepalive, 4002 frozen.
