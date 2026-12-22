import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@antelopejs/interface-core/config";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

const MONGO_VERSION = "8.0.8";
const JWT_SECRET = "automation-test-secret-of-at-least-32-bytes";
const HTML_RENDER_SECRET = "automation-test-html-render-secret";
let mongo: MongoMemoryReplSet | undefined;
let storagePath: string | undefined;

/**
 * The integration suite's project: this module from its own build, the DMS
 * release it is tested against, and the api, auth, storage and mail modules
 * the DMS needs, over an in-memory MongoDB replica set. The module is rebuilt
 * with `pnpm build` unless `DMS_PREBUILT` is set, as CI does after its build.
 */
export default defineConfig({
  name: "dms-automation-test",
  cacheFolder: ".antelope/cache",
  logging: { channelFilter: { "*": "warn" } },
  modules: {
    "dms-automation": {
      source: {
        type: "local",
        path: ".",
        installCommand: process.env.DMS_PREBUILT ? [] : ["pnpm build"],
      },
    },
    dms: {
      source: {
        type: "package",
        package: "@antelopejs/dms",
        version: "~0.31.13",
      },
      config: {
        clientBaseUrl: "http://127.0.0.1",
        auth: { jwtSecret: JWT_SECRET },
        htmlRender: { serviceSecret: HTML_RENDER_SECRET },
        frontend: { bootstrapSecret: JWT_SECRET },
      },
    },
    "event-store-database": {
      source: {
        type: "local",
        path: "node_modules/@antelopejs/event-store-database",
      },
    },
    mongodb: {
      source: {
        type: "package",
        package: "@antelopejs/mongodb",
        version: "1.9.1",
      },
    },
    api: {
      source: {
        type: "package",
        package: "@antelopejs/api",
        version: "1.8.1",
      },
      config: {
        servers: [{ protocol: "http", host: "127.0.0.1", port: 0 }],
        publicBaseUrl: "http://127.0.0.1",
      },
    },
    "auth-jwt": {
      source: {
        type: "package",
        package: "@antelopejs/auth-jwt",
        version: "1.3.1",
      },
      config: { secret: JWT_SECRET },
    },
    "file-storage-local": {
      source: {
        type: "package",
        package: "@antelopejs/file-storage-local",
        version: "0.3.0",
      },
    },
    nodemailer: {
      source: {
        type: "package",
        package: "@antelopejs/nodemailer",
        version: "0.0.17",
      },
      config: { host: "127.0.0.1", port: 1, secure: false },
    },
  },
  test: {
    folder: "tests/integration",
    async setup() {
      mongo = await MongoMemoryReplSet.create({
        replSet: { count: 1 },
        binary: { version: MONGO_VERSION },
      });
      storagePath = await mkdtemp(join(tmpdir(), "dms-automation-test-"));
      return {
        modules: {
          mongodb: {
            config: { url: mongo.getUri(), database: "dms_automation_test" },
          },
          "file-storage-local": {
            config: {
              storagePath,
              baseUrl: "http://127.0.0.1",
              cleanupInterval: 0,
            },
          },
        },
      };
    },
    async cleanup() {
      await mongo?.stop();
      if (storagePath) await rm(storagePath, { recursive: true, force: true });
    },
  },
});
