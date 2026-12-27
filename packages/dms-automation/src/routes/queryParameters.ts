import { SetParameterProvider } from "@antelopejs/interface-api";
import { MakeParameterAndPropertyDecorator } from "@antelopejs/interface-core/decorators";
import { readPeriodRequest } from "@antelopejs/interface-dms/period-request";

/**
 * Parameter Provider: the named query parameters as one object, keyed by
 * name in the order given. Each is read as `Parameter(name, "query")` reads
 * it: `undefined` when absent, `true` when present without a value.
 */
export const QueryParameters = MakeParameterAndPropertyDecorator(
  (target, key, param, ...names: string[]) => {
    SetParameterProvider(target, key, param, (context) =>
      Object.fromEntries(
        names.map((name) => {
          const value = context.url.searchParams.get(name);
          return [name, value === null ? undefined : value || true];
        }),
      ),
    );
  },
);

/**
 * Parameter Provider: the reader's IANA time zone, as the dashboard keeps it in
 * a cookie; `undefined` before it did. The period of the request is left out,
 * so a malformed one is refused by the route that reads it.
 */
export const ReaderTimeZone = MakeParameterAndPropertyDecorator(
  (target, key, param) => {
    SetParameterProvider(target, key, param, ({ rawRequest }) => {
      const url = new URL("http://localhost/");
      return readPeriodRequest({ url, rawRequest }).timeZone;
    });
  },
);
