import { Logging } from "@antelopejs/interface-core/logging";
import { instanceId } from "./instance";
import { isObject, isString } from "../types/guards";
import { withTimeout } from "../runtime/withTimeout";

export type RedisClient = Awaited<
  ReturnType<(typeof import("@antelopejs/interface-redis"))["GetClient"]>
>;

const CHANNEL = "dms-automation:reconcile";
/** How long close() waits for Redis, so a silent one can't hang shutdown. */
const CLOSE_GRACE_MS = 2_000;

/** A reconcile signal callers hand to `publish`; `publish` injects `origin`. */
export type ChangeMessage =
  | { kind: "procedure" }
  | { kind: "template-change"; id: string }
  | { kind: "template-delete"; id: string };

/** A deleted member's id and email, which no run in progress may be stored with. */
interface MemberDeletedMessage {
  kind: "member-deleted";
  identifiers: string[];
}

type OutgoingMessage = ChangeMessage | MemberDeletedMessage;

/** A message on the wire, tagged with the publisher so each instance skips its own echo. */
export type BusMessage = OutgoingMessage & { origin: string };

type Handler = (msg: BusMessage) => void;

/**
 * Validate a parsed payload before acting on it: a malformed/cross-version
 * message (or a channel collision) must not reach applyChange (e.g. delete an
 * undefined id) or defeat the self-echo skip with a missing origin.
 */
function isBusMessage(value: unknown): value is BusMessage {
  if (!isObject(value)) return false;
  if (!("origin" in value) || !isString(value.origin)) return false;
  if (!("kind" in value)) return false;
  if (value.kind === "procedure") return true;
  if (value.kind === "template-change" || value.kind === "template-delete") {
    return "id" in value && isString(value.id);
  }
  if (value.kind === "member-deleted") {
    return (
      "identifiers" in value &&
      Array.isArray(value.identifiers) &&
      value.identifiers.every(isString)
    );
  }
  return false;
}

let publisher: RedisClient | undefined;
let subscriber: RedisClient | undefined;
let started = false;

/**
 * Subscribe to the reconcile channel. Call once, in redis mode only.
 *
 * Claim the slot SYNCHRONOUSLY, before any await, so a concurrent start()
 * can't pass the guard and create a second subscriber (which would deliver
 * every message twice). If init fails (e.g. redis down at boot), the claim is
 * rolled back and the half-created subscriber torn down, so a retry can
 * re-init cleanly.
 *
 * Pub/sub keeps nothing for a subscriber that is away, so `onReconnect` runs
 * once a dropped connection listens again.
 */
export async function start(
  handler: Handler,
  onReconnect: () => void,
): Promise<void> {
  if (started) return;
  started = true;
  let sub: RedisClient | undefined;
  try {
    const { GetClient } = await import("@antelopejs/interface-redis");
    const client = await GetClient();
    sub = client.duplicate();
    sub.on("message", (_channel: string, raw: string) => {
      try {
        const msg: unknown = JSON.parse(raw);
        if (!isBusMessage(msg)) {
          Logging.Error(
            "[dms-automation] bus: malformed message dropped:",
            raw,
          );
          return;
        }
        handler(msg);
      } catch (err) {
        Logging.Error("[dms-automation] bus: bad message dropped:", err);
      }
    });
    const listening = sub;
    await listening.subscribe(CHANNEL);
    listening.on("ready", () => {
      listening.subscribe(CHANNEL).then(onReconnect, (err: unknown) => {
        Logging.Error("[dms-automation] bus: resubscribe failed:", err);
      });
    });
    publisher = client;
    subscriber = listening;
  } catch (err) {
    started = false;
    if (sub) await sub.quit().catch(() => {});
    throw err;
  }
}

/** Fan a message out to other instances. No-op (and never throws) until started. */
export async function publish(msg: OutgoingMessage): Promise<void> {
  if (!started || !publisher) return;
  try {
    await publisher.publish(
      CHANNEL,
      JSON.stringify({ ...msg, origin: instanceId }),
    );
  } catch (err) {
    Logging.Error("[dms-automation] bus: publish failed (best-effort):", err);
  }
}

/** Keep a text for the other instances, for `ttlMs`. No-op (and never throws) until started. */
export async function share(
  key: string,
  text: string,
  ttlMs: number,
): Promise<void> {
  try {
    await publisher?.set(key, text, "PX", ttlMs);
  } catch (err) {
    Logging.Error("[dms-automation] bus: share failed (best-effort):", err);
  }
}

/** The text an instance shared under `key`, while it is kept. */
export async function shared(key: string): Promise<string | undefined> {
  try {
    return (await publisher?.get(key)) ?? undefined;
  } catch (err) {
    Logging.Error("[dms-automation] bus: read failed (best-effort):", err);
    return undefined;
  }
}

/** Delete the text shared under `key`. No-op (and never throws) until started. */
export async function unshare(key: string): Promise<void> {
  try {
    await publisher?.del(key);
  } catch (err) {
    Logging.Error("[dms-automation] bus: delete failed (best-effort):", err);
  }
}

async function leave(sub: RedisClient): Promise<void> {
  await sub.unsubscribe(CHANNEL);
  await sub.quit();
}

export async function close(): Promise<void> {
  if (subscriber) {
    try {
      await withTimeout(leave(subscriber), CLOSE_GRACE_MS, "closing the bus");
    } catch (err) {
      Logging.Error("[dms-automation] bus: close failed:", err);
      subscriber.disconnect();
    }
  }
  publisher = undefined;
  subscriber = undefined;
  started = false;
}
