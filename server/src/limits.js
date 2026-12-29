// The approved limits. A Worker variable with the same name replaces one; only tests do that.
const LIMITS = {
  MAX_PEOPLE: 30,
  MAX_CHANGES: 20_000,
  MAX_BOARD_BYTES: 10_000_000, // real database size
  MAX_OP_BYTES: 256 * 1024,
  MAX_LIVE_BYTES: 64 * 1024,
  MAX_ME_BYTES: 8 * 1024, // has to fit in the 16 KB Cloudflare keeps per connection
  OPS_PER_SECOND: 10,
  OPS_BURST: 100,
  LIVE_PER_SECOND: 30,
  STALE_MS: 150_000, // no keepalive for this long: closed at the next hello
  RESERVE_BYTES: 1_000_000, // a board reserves storage in steps of this size
  NEW_BOARDS_PER_IP: 30, // per hour
  NEW_BOARDS_PER_DAY: 100,
  NEW_BOARDS_STOP_BYTES: 3_000_000_000,
  GROWTH_STOP_BYTES: 4_500_000_000,
  DAILY_BYTES: 200_000_000, // new reservations a day, all boards together
  DAY_MS: 86_400_000, // days start at 00:00 UTC; an hour is a 24th of this
};

export const limits = env =>
  Object.fromEntries(Object.entries(LIMITS).map(([name, value]) => [name, Number(env[name] ?? value)]));
