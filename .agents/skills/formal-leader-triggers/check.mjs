#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkSpec, EXIT } from "@antelopejs/tooling-configs/formal";

const dir = path.dirname(fileURLToPath(import.meta.url));

/** Rules the running cluster breaks, with the states in TLC's shortest counterexample. */
const RUNNING = { AtMostOneArmed: 12, ArmedImpliesBelief: 10 };

/** Rules a cluster where one instance runs destroy() breaks. */
const SHUTDOWN = { AtMostOneArmed: 12, ArmedImpliesBelief: 10 };

/**
 * Rules a shutdown breaks while no key expires, which leaves F1 out.
 * @type {Record<string, number>}
 */
const HANDOFF = {};

/** The configurations and their findings, in run order. */
const CONFIGS = [
  { ci: "Running.ci", full: "Running", findings: RUNNING },
  { ci: "Shutdown.ci", full: "Shutdown", findings: SHUTDOWN },
  { ci: "Handoff", full: "Handoff", findings: HANDOFF },
];

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--full")) {
  console.error("usage: node check.mjs [--full]");
  process.exit(EXIT.tool);
}
const mode = args.includes("--full") ? "full" : "ci";

for (const entry of CONFIGS) {
  await checkSpec({
    dir,
    spec: "LeaderTriggers",
    config: entry[mode],
    findings: entry.findings,
  });
}
