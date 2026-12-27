import { escapeRegex } from "../../runtime/boundRunLog";
import type { ProcedureRun } from "../tables/procedure_run.table";

/** The parts of a run that may name a person. */
type MentioningRun = Pick<
  ProcedureRun,
  "triggerPayload" | "errorMessage" | "logs"
>;

/**
 * A pattern matching `email` as a whole address, not as the end or the start
 * of a longer one (`max@corp.io`, `o'x@corp.io` or `x@corp.io-lab.uk` for
 * `x@corp.io`). Payloads and values are searched as JSON text, where a line
 * break before the address is an escape that ends in a letter.
 */
function wholeAddress(email: string): string {
  const escape = String.raw`\\(?:[bfnrt]|u[0-9a-f]{4})`;
  const start = String.raw`(?:(?<=${escape})|(?<![\p{L}\p{N}_][.+'-]?))`;
  return String.raw`${start}${escapeRegex(email)}(?![.-]?[\p{L}\p{N}])`;
}

/**
 * Whether a run names one of `identifiers`, without case; `undefined` when
 * there is nobody to look for.
 */
export function mentionOf(
  identifiers: readonly string[],
): ((run: MentioningRun) => boolean) | undefined {
  const wanted = identifiers.filter((id) => id.trim() !== "");
  if (wanted.length === 0) return undefined;
  const pattern = new RegExp(
    wanted
      .map((id) => (id.includes("@") ? wholeAddress(id) : escapeRegex(id)))
      .join("|"),
    "iu",
  );
  return ({ triggerPayload, errorMessage, logs }) =>
    pattern.test(triggerPayload ?? "") ||
    pattern.test(errorMessage ?? "") ||
    (logs?.entries ?? []).some(
      ({ message, value }) =>
        pattern.test(message ?? "") ||
        (value !== undefined && pattern.test(JSON.stringify(value))),
    );
}
