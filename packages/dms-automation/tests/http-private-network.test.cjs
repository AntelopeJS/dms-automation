const assert = require("node:assert/strict");
const dns = require("node:dns");
const dnsPromises = require("node:dns/promises");
const http = require("node:http");
const net = require("node:net");
const { after, before, test } = require("node:test");
const {
  httpAction,
  setHttpRequestOptions,
} = require("../dist/runtime/builtins/actions/http.js");
const { isPropertyBag } = require("../dist/types/guards.js");

/** @typedef {import("node:dns").LookupAddress} LookupAddress */
/**
 * @typedef {(
 *   host: string,
 *   options: import("node:dns").LookupAllOptions,
 *   callback: (
 *     err: NodeJS.ErrnoException | null,
 *     found: LookupAddress[],
 *   ) => void,
 * ) => void} LookupAll
 */

const PUBLIC = "203.0.113.10";
const LOOPBACK = "127.0.0.1";

/** @type {import("node:http").Server} */
let server;
/** @type {number} */
let port;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/moved") {
      res.statusCode = 302;
      res.setHeader("location", `http://second.example:${port}/ok`);
    }
    res.end("here");
  });
  await new Promise((resolve) => {
    server.listen(0, LOOPBACK, () => resolve(undefined));
  });
  const address = server.address();
  assert.ok(isPropertyBag(address));
  port = address.port;
  setHttpRequestOptions({ blockPrivateNetwork: true });
});

after(() => {
  setHttpRequestOptions({});
  server.closeAllConnections();
  server.close();
});

/**
 * Resolves each host to a public address the first time and to loopback from
 * then on, and lands every connection on the local server.
 *
 * @param {import("node:test").TestContext} t
 * @returns {string[]} The addresses connected to, in order
 */
function changingHosts(t) {
  /** @type {Set<string>} */
  const seen = new Set();
  /** @param {string} host */
  const answer = (host) => {
    const address = seen.has(host) ? LOOPBACK : PUBLIC;
    seen.add(host);
    return [{ address, family: 4 }];
  };
  /** @type {LookupAll} */
  const lookupAll = (host, _options, callback) => callback(null, answer(host));
  t.mock.method(dns, "lookup", lookupAll);
  t.mock.method(dnsPromises, "lookup", async (/** @type {string} */ host) =>
    answer(host),
  );

  /** @type {string[]} */
  const connected = [];
  const { connect } = net;
  t.mock.method(
    net,
    "connect",
    (/** @type {object & { lookup?: LookupAll }} */ options) => {
      /** @type {LookupAll} */
      const lookup = (host, lookupOptions, callback) =>
        (options.lookup ?? lookupAll)(host, lookupOptions, (err, found) => {
          if (err) return callback(err, found);
          connected.push(...found.map(({ address }) => address));
          callback(null, [{ address: LOOPBACK, family: 4 }]);
        });
      return connect(Object.assign({ port }, options, { lookup }));
    },
  );
  return connected;
}

/** @param {string} url */
const get = (url) => httpAction.execute({ url }, { log: () => undefined });

void test("a request connects to the address that was checked, after a redirect too, whatever the next lookup answers", async (t) => {
  const connected = changingHosts(t);

  const { body } = await get(`http://first.example:${port}/moved`);

  assert.equal(body, "here");
  assert.deepEqual(connected, [PUBLIC, PUBLIC]);
});

void test("a host that resolves to a private address is refused before any connection", async (t) => {
  const connected = changingHosts(t);
  dns.lookup("third.example", { all: true }, () => undefined);

  await assert.rejects(
    get(`http://third.example:${port}/ok`),
    /third\.example is a private network address \(127\.0\.0\.1\)/,
  );

  assert.deepEqual(connected, []);
});
