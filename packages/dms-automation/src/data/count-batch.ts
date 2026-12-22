import { HTTPResult } from "@antelopejs/interface-api";

const MAX_COUNT_QUERIES = 50;
const COUNT_QUERY_SEPARATOR = "?";

function invalidCountQuery(): HTTPResult {
  return new HTTPResult(400, { error: "Invalid count batch query." });
}

function countId(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    throw invalidCountQuery();
  }
}

/** One counter of `GET count/batch`: its id and the list query it counts. */
export interface BatchEntry {
  id: string;
  params: URLSearchParams;
}

/**
 * The counters of `GET count/batch`: one per repeated `query` value, each an
 * escaped id, `?`, and the list query string it counts, as the DMS table view
 * sends them. Up to 50 entries; a value without `?` or with a malformed id is
 * a 400.
 */
export function batchEntries(entries: readonly string[]): BatchEntry[] {
  if (entries.length > MAX_COUNT_QUERIES) {
    throw new HTTPResult(400, { error: "Too many count batch queries." });
  }
  return entries.map((entry) => {
    const separator = entry.indexOf(COUNT_QUERY_SEPARATOR);
    if (separator < 0) throw invalidCountQuery();
    return {
      id: countId(entry.slice(0, separator)),
      params: new URLSearchParams(entry.slice(separator + 1)),
    };
  });
}
