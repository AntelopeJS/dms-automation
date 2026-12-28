const assert = require("node:assert/strict");
const { test } = require("node:test");
const { memory } = require("./helpers/event-store.cjs");
const {
  MAX_LOG_BYTES,
  MAX_LOG_ENTRIES,
  MAX_TRIGGER_PAYLOAD_BYTES,
  REDACTED,
  boundRunLog,
  configureRedaction,
  isSensitiveHeader,
  readTriggerPayload,
  redactStoredPayload,
  redactedStoredRun,
  scrubRunLog,
  secretsOf,
  serializeTriggerPayload,
} = require("../dist/runtime/boundRunLog.js");
const { isPropertyBag, isString } = require("../dist/types/guards.js");

const ROOT = {
  id: "f0",
  parentFireId: null,
  sourceNodeId: "t",
  port: null,
  ts: 0,
  seq: 0,
};

/**
 * @param {number} seq
 * @param {string} [message]
 * @param {unknown} [value]
 * @returns {import("../dist/types/runLog.js").LogEntry}
 */
function entry(seq, message = `m${seq}`, value) {
  const e = {
    fireId: "f0",
    ts: seq,
    seq,
    level: "info",
    source: "exec",
    message,
  };
  if (value !== undefined) e.value = value;
  return e;
}

/**
 * @param {number} n
 * @param {unknown} [value]
 */
function entries(n, value) {
  return Array.from({ length: n }, (_, i) => entry(i + 1, undefined, value));
}

void test("the run stream takes over the procedure_runs table, dated by startedAt and filtered by procedure and status", async () => {
  const [stream] = await memory.listStreams();
  assert.equal(stream.name, "procedure_runs");
  assert.equal(stream.scope, "project");
  assert.deepEqual(stream.storedIn, {
    schema: "dms_automation",
    instance: "dms-automation",
  });
  assert.equal(stream.timeField, "startedAt");
  assert.equal(stream.fields.procedureId.filterable, true);
  assert.equal(stream.fields.status.filterable, true);
  assert.equal(stream.fields.errorMessage.filterable, true);
  assert.equal(
    stream.fields.errorMessage.index,
    false,
    "PostgreSQL refuses to index a long text, and with it the run",
  );
});

/**
 * @param {unknown} value
 * @returns {value is () => unknown}
 */
function isReader(value) {
  return value instanceof Function;
}

void test("runs are kept as long as the project says, read each time, and 0 days keeps them all", async () => {
  const { configureRetention } = require("../dist/runtime/retention.js");
  const [{ retention }] = await memory.listStreams();
  assert.ok(isReader(retention));
  assert.deepEqual(retention(), { days: 30 });
  configureRetention(7);
  assert.deepEqual(retention(), { days: 7 });
  configureRetention(0);
  assert.equal(retention(), "forever");
  configureRetention(undefined);
  assert.deepEqual(retention(), { days: 30 });
});

void test("a log within budget is returned unchanged", () => {
  const log = { fires: [ROOT], entries: entries(MAX_LOG_ENTRIES) };
  assert.equal(boundRunLog(log), log);
});

void test("too many entries are cut to the entry budget with a notice", () => {
  const total = MAX_LOG_ENTRIES + 500;
  const bounded = boundRunLog({ fires: [ROOT], entries: entries(total) });

  assert.equal(bounded.entries.length, MAX_LOG_ENTRIES);
  assert.equal(bounded.truncated, total - (MAX_LOG_ENTRIES - 1));
  assert.deepEqual(
    bounded.entries.slice(0, 3).map((e) => e.seq),
    [1, 2, 3],
  );
  const notice = bounded.entries.at(-1);
  assert.equal(notice.level, "warn");
  assert.equal(notice.source, "exec");
  assert.equal(notice.fireId, "f0");
  assert.equal(notice.seq, total + 1);
  assert.match(
    notice.message,
    new RegExp(`${bounded.truncated} entries dropped`),
  );
  assert.deepEqual(bounded.fires, [ROOT]);
});

void test("large entry values are cut to the byte budget", () => {
  const big = "x".repeat(64 * 1024);
  const log = { fires: [ROOT], entries: entries(200, big) };
  const bounded = boundRunLog(log);

  assert.ok(bounded.truncated > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= MAX_LOG_BYTES);
  assert.equal(bounded.entries.length, 200 - bounded.truncated + 1);
});

void test("the large values the steps of a loop share are not read again for each step", () => {
  let reads = 0;
  const list = Array.from({ length: 100 }, (_, i) => i);
  Object.defineProperty(list, "0", {
    enumerable: true,
    get: () => ++reads && "x".repeat(8 * 1024),
  });
  const log = {
    fires: [ROOT],
    entries: Array.from({ length: 1000 }, (_, i) =>
      entry(i + 1, "executing", { inputs: { list } }),
    ),
  };
  const bounded = boundRunLog(log);

  assert.ok(reads <= 2, `read ${reads} times`);
  assert.ok(bounded.truncated > 0, "each entry still counts the whole value");
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= MAX_LOG_BYTES);
});

void test("an unserializable value counts as over budget instead of throwing", () => {
  const circular = {};
  circular.self = circular;
  const log = {
    fires: [ROOT],
    entries: [entry(1), entry(2, "loop", circular), entry(3)],
  };
  const bounded = boundRunLog(log);

  assert.deepEqual(
    bounded.entries.map((e) => e.message),
    ["m1", "m3", "log truncated: 1 entries dropped"],
  );
});

void test("an oversized log keeps its errors, its start and its end", () => {
  const total = MAX_LOG_ENTRIES * 2;
  const log = { fires: [ROOT], entries: entries(total) };
  log.entries[total / 2].level = "error";
  log.entries[total / 2].message = "boom";
  const bounded = boundRunLog(log);
  const seqs = bounded.entries.map((e) => e.seq);

  assert.equal(bounded.entries.length, MAX_LOG_ENTRIES);
  assert.ok(seqs.includes(total / 2 + 1));
  assert.ok(seqs.includes(total));
  assert.ok(seqs.includes(1));
  assert.deepEqual(
    seqs.slice(0, -1),
    seqs.slice(0, -1).sort((a, b) => a - b),
  );
  assert.match(bounded.entries.at(-1).message, /entries dropped/);
});

void test("an oversized log keeps only the fires its kept entries hang from", () => {
  const total = MAX_LOG_ENTRIES * 3;
  const fires = [ROOT];
  const log = { fires, entries: [] };
  for (let i = 1; i <= total; i += 1) {
    fires.push({
      id: `f${i}`,
      parentFireId: "f0",
      sourceNodeId: "loop",
      port: "body",
      ts: i,
      seq: i * 2,
      iteration: i - 1,
    });
    log.entries.push({ ...entry(i * 2 + 1), fireId: `f${i}` });
  }
  const bounded = boundRunLog(log);
  const kept = new Set(bounded.fires.map((f) => f.id));

  assert.ok(bounded.fires.length <= MAX_LOG_ENTRIES);
  assert.ok(kept.has("f0"));
  for (const e of bounded.entries) assert.ok(kept.has(e.fireId), e.fireId);
});

void test("a webhook payload is stored without the value of its credential headers", () => {
  const payload = {
    method: "POST",
    headers: {
      authorization: "Bearer SUPER-SECRET",
      cookie: "session=abc",
      "x-api-key": "k",
      "stripe-signature": "t=1,v1=x",
      "content-type": "application/json",
    },
    body: { token: "kept: a body field, not a header" },
  };
  const stored = readTriggerPayload(serializeTriggerPayload(payload));

  assert.equal(stored.kept, true);
  assert.deepEqual(stored.payload.headers, {
    authorization: REDACTED,
    cookie: REDACTED,
    "x-api-key": REDACTED,
    "stripe-signature": REDACTED,
    "content-type": "application/json",
  });
  assert.deepEqual(stored.payload.body, payload.body);
  assert.equal(payload.headers.authorization, "Bearer SUPER-SECRET");
  assert.doesNotMatch(serializeTriggerPayload(payload), /SUPER-SECRET|abc/);
});

void test("credential headers are told by their name, whatever its case", () => {
  for (const name of [
    "X-Shopify-Hmac-Sha256",
    "X-Auth-User",
    "X-Access-Key",
    "x-client-key",
    "client_key",
    "token",
    "key",
    "Authorization",
    "Proxy-Authorization",
    "Set-Cookie",
    "X-Auth-Token",
    "X-Hub-Signature-256",
    "api_key",
    "X-Session-Id",
  ]) {
    assert.equal(isSensitiveHeader(name), true, name);
  }
  for (const name of ["content-type", "user-agent", "host", "x-request-id"]) {
    assert.equal(isSensitiveHeader(name), false, name);
  }
});

void test("a trigger payload within budget is stored as plain JSON", () => {
  assert.equal(serializeTriggerPayload({ a: 1 }), '{"a":1}');
  assert.equal(serializeTriggerPayload(undefined), "null");
});

void test("an oversized trigger payload is replaced by a JSON marker", () => {
  const payload = { body: "y".repeat(MAX_TRIGGER_PAYLOAD_BYTES) };
  const stored = serializeTriggerPayload(payload);
  /** @type {unknown} */
  const marker = JSON.parse(stored);

  assert.ok(isPropertyBag(marker) && isString(marker.preview));
  assert.equal(marker.truncated, true);
  assert.equal(
    marker.originalBytes,
    Buffer.byteLength(JSON.stringify(payload)),
  );
  assert.ok(stored.length < MAX_TRIGGER_PAYLOAD_BYTES);
  assert.ok(marker.preview.startsWith('{"body":"yyy'));
});

void test("a webhook's secret query parameters are not stored either", () => {
  const stored = readTriggerPayload(
    serializeTriggerPayload({
      query: { token: "abcdef123", api_key: "k-123456", page: "2" },
    }),
  );
  assert.deepEqual(stored.payload.query, {
    token: REDACTED,
    api_key: REDACTED,
    page: "2",
  });
});

void test("a credential a step copied from the trigger is scrubbed from its log", () => {
  const payload = {
    headers: {
      authorization: "Bearer tok-SECRET-1",
      cookie: "sid=cookie-SECRET-2; theme=dark",
    },
    query: { signature: "sig-SECRET-3" },
  };
  const secrets = secretsOf(payload);
  const log = {
    fires: [ROOT],
    entries: [
      entry(1, "got Bearer tok-SECRET-1", {
        inputs: { value: { type: "string", value: "tok-SECRET-1" } },
        output: {
          type: "object",
          value: { s: "cookie-SECRET-2", q: "sig-SECRET-3" },
        },
      }),
    ],
  };
  const scrubbed = JSON.stringify(scrubRunLog(log, secrets));
  assert.doesNotMatch(scrubbed, /SECRET/);
  assert.match(scrubbed, /got \[redacted\]/);
  assert.ok(!secrets.includes("dark"));
  assert.equal(scrubRunLog(log, []), log);
});

void test("the project names its own credentials", () => {
  assert.equal(isSensitiveHeader("X-Shop-Pin"), false);
  configureRedaction(["shop-pin"]);
  try {
    assert.equal(isSensitiveHeader("X-Shop-Pin"), true);
  } finally {
    configureRedaction(undefined);
  }
});

void test("a payload stored before its name was sensitive is redacted when it is read", () => {
  const old = JSON.stringify({
    headers: { authorization: "Bearer OLD" },
    body: { a: 1 },
  });
  assert.equal(readTriggerPayload(old).payload.headers.authorization, REDACTED);
  assert.doesNotMatch(redactStoredPayload(old), /OLD/);
  assert.equal(redactStoredPayload("not json"), "not json");
});

void test("a run read after a name became sensitive hides it in its payload, error and log", () => {
  const old = {
    triggerPayload: JSON.stringify({
      headers: { "x-api-key": "OLDSECRET99" },
      query: { token: "OLDQTOKEN77" },
    }),
    errorMessage: '"OLDSECRET99" is not a valid URL.',
    logs: {
      fires: [ROOT],
      entries: [entry(1, "fetch ?token=OLDQTOKEN77", { url: "OLDSECRET99" })],
    },
  };
  const rewritten = redactedStoredRun(old);

  assert.doesNotMatch(JSON.stringify(rewritten), /OLDSECRET99|OLDQTOKEN77/);
  assert.equal(rewritten.errorMessage, '"[redacted]" is not a valid URL.');
  assert.equal(redactedStoredRun({ ...old, ...rewritten }), undefined);
  assert.equal(
    redactedStoredRun({
      triggerPayload: serializeTriggerPayload({
        headers: { cookie: "s=abcdef" },
      }),
      errorMessage: "boom",
    }),
    undefined,
  );
});

void test("a stored run whose unset fields came back as null is still redacted", () => {
  const stored = {
    triggerPayload: JSON.stringify({ headers: { "x-api-key": "OLDSECRET99" } }),
    errorMessage: null,
    logs: {
      fires: [ROOT],
      entries: [
        { ...entry(1, "got OLDSECRET99"), nodeId: null, nodeKind: null },
      ],
    },
  };
  const rewritten = redactedStoredRun(stored);

  assert.equal(rewritten.errorMessage, null);
  assert.equal(rewritten.logs.entries[0].nodeId, null);
  assert.equal(rewritten.logs.entries[0].nodeKind, null);
  assert.equal(rewritten.logs.entries[0].message, "got [redacted]");
});

void test("an oversized log keeps the failure that ended the run, after many caught ones", () => {
  const log = { fires: [ROOT], entries: entries(MAX_LOG_ENTRIES * 3) };
  log.entries.forEach((e, i) => {
    e.nodeId = `n${Math.floor(i / 2)}`;
    e.message = i % 2 === 0 ? "executing" : `boom ${i}`;
    if (i % 2 === 1) e.level = "error";
  });
  const bounded = boundRunLog(log);

  assert.equal(bounded.entries.length, MAX_LOG_ENTRIES);
  assert.deepEqual(bounded.entries.slice(-3, -1), log.entries.slice(-2));
});

void test("a failure whose inputs are over the budget keeps its message", () => {
  const failure = {
    ...entry(2, "boom", "x".repeat(MAX_LOG_BYTES)),
    level: "error",
  };
  const bounded = boundRunLog({
    fires: [ROOT],
    entries: [entry(1), failure, entry(3)],
  });

  assert.deepEqual(
    bounded.entries.map((e) => e.message),
    ["m1", "boom", "m3"],
  );
});
