import { GetInterfaceInstances } from "@antelopejs/interface-core";

const EVENT_STORE_INTERFACE_ID = "@antelopejs/interface-event-store";

const NO_EVENT_STORE = `[dms-automation] cannot start: it keeps its runs in the project's event store, and no module of this project provides ${EVENT_STORE_INTERFACE_ID}.
Add one under "modules" in antelope.config.ts. This one keeps the runs in the project's database, the runs already there included:

    "event-store-database": {
      source: {
        type: "package",
        package: "@antelopejs/event-store-database",
        version: "~0.1.0",
      },
    },
`;

/**
 * Refuse to start without an event store. A call to an interface nobody
 * provides waits for its provider forever, so the pages would never load and
 * the runs would be lost without an error.
 */
export function requireEventStore(): void {
  if (GetInterfaceInstances(EVENT_STORE_INTERFACE_ID).length === 0) {
    throw new Error(NO_EVENT_STORE);
  }
}
