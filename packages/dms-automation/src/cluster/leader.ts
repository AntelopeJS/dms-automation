import { Logging } from "@antelopejs/interface-core/logging";
import { instanceId } from "./instance";

type RedisClient = Awaited<
  ReturnType<(typeof import("@antelopejs/interface-redis"))["GetClient"]>
>;

const LOCK_KEY = "dms-automation:leader";
const TTL_MS = 30_000;
/** Tolerates two missed renews before expiry. */
const TICK_MS = TTL_MS / 3;
/**
 * Cap on how long halt() waits for an in-flight tick, and stop() for the release,
 * before tearing down anyway, so shutdown can't hang on a wedged trigger op or
 * Redis.
 */
const SHUTDOWN_GRACE_MS = 5_000;

/** Extend the lock only if we still own it. */
const RENEW_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";
/** Delete the lock only if we still own it (fast handoff on shutdown). */
const RELEASE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export interface LeaderTransitions {
  onBecameLeader(): Promise<void>;
  onLostLeadership(): Promise<void>;
}

let client: RedisClient | undefined;
let timer: NodeJS.Timeout | undefined;
/**
 * Whether THIS instance believes it holds the lock: set by a won SET NX,
 * cleared by a step-down. `isLeader()` also bounds it by the lease.
 */
let holdsLock = false;
let transitions: LeaderTransitions | undefined;
let ticking = false;
/**
 * The in-flight tick, if any — `halt()` awaits it so teardown never races a
 * running acquire/renew/transition.
 */
let currentTick: Promise<void> | undefined;
/**
 * The promotions in progress, if any. The ticks go on renewing meanwhile:
 * arming can outlast the lock's TTL. `halt()` awaits them like the tick.
 */
let promoting: Promise<void> | undefined;
/**
 * Monotonic time (ms, `performance.now()`) at which the command behind the
 * last CONFIRMED lock hold, an acquire or a successful renew, was sent. Redis
 * starts the key's TTL no earlier, so the key cannot expire, and no peer can
 * win it, before `lastHeldAt + TTL_MS`. Monotonic, so a wall-clock step back
 * cannot stretch the lease.
 */
let lastHeldAt = 0;
/**
 * Monotonic time (ms) at which the last CONFIRMED hold was answered. Redis
 * set the key's TTL no later, so once `TTL_MS` has passed since, the key has
 * surely expired: a Redis error steps down only then, so the step-down never
 * leaves a live key that stop() would not release.
 */
let confirmedAt = 0;
/** Bumped by halt(): a tick started under an older one no longer runs leadership. */
let generation = 0;
/** The wait of halt(), shared until stop() finishes. */
let halting: Promise<void> | undefined;

/** What the tick's Redis round trip asks it to do next. */
type Outcome = "promote" | "stepDown" | "none";

/** Whether the last confirmed hold still guarantees no peer can own the key. */
function leaseValid(): boolean {
  return performance.now() - lastHeldAt < TTL_MS;
}

/**
 * Does this instance hold the leader lock right now? Read live by
 * subscriptions, and by a singleton trigger each time it fires. False once the
 * lease runs out, even before a tick learns the key is gone, so a leader that
 * stalls past the TTL fires nothing while a peer may lead.
 */
export function isLeader(): boolean {
  return holdsLock && leaseValid();
}

/** Swallow a faulty callback so it can't escape the fire-and-forget tick loop. */
async function stepDown(): Promise<void> {
  try {
    await transitions?.onLostLeadership();
  } catch (err) {
    Logging.Error("[dms-automation] leader: onLostLeadership failed:", err);
  }
}

/**
 * Delete the lock if (and only if) we still own it. Used on graceful stop and
 * when a promotion's side-effects fail, so the lock doesn't linger held by an
 * instance that isn't actually running the singletons.
 */
async function release(c: RedisClient): Promise<void> {
  try {
    await c.eval(RELEASE_LUA, 1, LOCK_KEY, instanceId);
  } catch (err) {
    Logging.Error("[dms-automation] leader: release failed:", err);
  }
}

/**
 * Won the lock: become leader and arm singletons. On failure, release the lock
 * and step down so a fresh election — our next tick or a peer — retries cleanly,
 * instead of holding leadership with no singletons running. A failure that
 * lands after halt() leaves the lock to the generation running now.
 */
async function promote(
  c: RedisClient,
  t: LeaderTransitions,
  gen: number,
): Promise<void> {
  try {
    await t.onBecameLeader();
  } catch (err) {
    Logging.Error(
      "[dms-automation] leader: promotion failed, releasing lock:",
      err,
    );
    if (gen !== generation) return;
    holdsLock = false;
    await release(c);
  }
}

function startPromotion(
  c: RedisClient,
  t: LeaderTransitions,
  gen: number,
): void {
  const p = Promise.all([promoting, promote(c, t, gen)]).then(() => {
    if (promoting === p) promoting = undefined;
  });
  promoting = p;
}

/**
 * renewed === 0 → definitive loss (key gone or owned by another instance).
 * A renew confirmed after the lease ran out promotes again: while
 * `isLeader()` read false, a reconcile may have torn the singletons down.
 * A halt() during the round trip leaves the lock to stop(), which releases it.
 */
async function renew(
  c: RedisClient,
  gen: number,
  sentAt: number,
): Promise<Outcome> {
  const renewed = Number(
    await c.eval(RENEW_LUA, 1, LOCK_KEY, instanceId, String(TTL_MS)),
  );
  if (gen !== generation) return "none";
  if (renewed !== 0) {
    const lapsed = !leaseValid();
    lastHeldAt = sentAt;
    confirmedAt = performance.now();
    return lapsed ? "promote" : "none";
  }
  holdsLock = false;
  return "stepDown";
}

/**
 * A key won after halt() began is released at once, through the client the
 * tick started with: halt() may already have returned.
 */
async function acquire(
  c: RedisClient,
  gen: number,
  sentAt: number,
): Promise<Outcome> {
  if ((await c.set(LOCK_KEY, instanceId, "PX", TTL_MS, "NX")) !== "OK") {
    return "none";
  }
  if (gen !== generation) {
    await release(c);
    return "none";
  }
  holdsLock = true;
  lastHeldAt = sentAt;
  confirmedAt = performance.now();
  return "promote";
}

/**
 * Transient redis error. Do NOT step down on the first failure: the lock is
 * almost certainly still ours (its TTL has not lapsed), and a false
 * step-down would black out singleton triggers cluster-wide while this
 * instance still owns the un-expired key (which also blocks re-acquire).
 * Relinquish only once TTL has elapsed since the last confirmed hold.
 */
async function tick(): Promise<void> {
  if (!client || !transitions || ticking) return;
  const c = client;
  const t = transitions;
  const gen = generation;
  ticking = true;
  const sentAt = performance.now();
  try {
    const outcome = await (holdsLock
      ? renew(c, gen, sentAt)
      : acquire(c, gen, sentAt));
    if (outcome === "promote") startPromotion(c, t, gen);
    else if (outcome === "stepDown") await stepDown();
  } catch (err) {
    Logging.Error("[dms-automation] leader: tick failed:", err);
    if (gen !== generation) return;
    if (holdsLock && performance.now() - confirmedAt > TTL_MS) {
      holdsLock = false;
      await stepDown();
    }
  } finally {
    ticking = false;
  }
}

/**
 * Run a tick and expose it as `currentTick` for halt() to await. Skips while a
 * tick is already in flight so the interval can't overwrite the running tick's
 * handle with a no-op (which would let halt() race a still-running tick). The
 * finally only clears `currentTick` if it still points at this tick.
 */
function runTick(): void {
  if (ticking) return;
  const p = tick().finally(() => {
    if (currentTick === p) currentTick = undefined;
  });
  currentTick = p;
}

/**
 * Begin contending for leadership. Redis mode only.
 *
 * Kick off an immediate acquisition attempt, but do NOT await it: a slow
 * promotion (e.g. a slow trigger activate) must not block module startup.
 * The interval continues contending.
 */
export async function start(t: LeaderTransitions): Promise<void> {
  if (timer) return;
  transitions = t;
  const { GetClient } = await import("@antelopejs/interface-redis");
  client = await GetClient();
  runTick();
  timer = setInterval(runTick, TICK_MS);
}

/** Wait for `p`, but at most SHUTDOWN_GRACE_MS. */
async function withinGrace(p: Promise<void>): Promise<void> {
  let graceTimer: NodeJS.Timeout | undefined;
  const grace = new Promise<void>((resolve) => {
    graceTimer = setTimeout(resolve, SHUTDOWN_GRACE_MS);
    graceTimer.unref?.();
  });
  await Promise.race([p, grace]);
  clearTimeout(graceTimer);
}

async function stopTicking(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = undefined;
  }
  generation += 1;
  await withinGrace(
    (async () => {
      await currentTick;
      await promoting;
    })(),
  );
}

/**
 * Stop contending but keep the lock: no tick starts, and the in-flight one is
 * awaited with the promotions in progress, at most SHUTDOWN_GRACE_MS. A tick
 * still running past the cap no
 * longer promotes or steps down, and releases a key it wins. Calls until the
 * next stop() share one wait.
 */
export function halt(): Promise<void> {
  halting ??= stopTicking();
  return halting;
}

/**
 * Stop contending, then release the lock if we hold it and `releaseKey` is
 * true (graceful handoff). With `releaseKey` false the lock expires after
 * TTL_MS. The release has its own grace, so a silent Redis can't hang
 * shutdown and a wedged tick leaves the release its full grace.
 */
export async function stop(releaseKey = true): Promise<void> {
  await halt();
  if (releaseKey && holdsLock && client) await withinGrace(release(client));
  holdsLock = false;
  ticking = false;
  promoting = undefined;
  client = undefined;
  transitions = undefined;
  halting = undefined;
}
