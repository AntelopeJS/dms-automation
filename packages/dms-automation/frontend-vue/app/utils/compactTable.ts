/** The `ui` of a `UTable` drawn as a small bordered reference table: mono uppercase headers on a tinted band, extra-small rows. */
export const COMPACT_TABLE_UI = {
  root: "rounded-md border-thin border-default",
  base: "text-xs",
  thead: "bg-elevated/60",
  tbody: "divide-default",
  th: "h-auto border-b-0 bg-transparent px-3 py-1.5 font-label text-2xs font-normal tracking-normal text-dimmed uppercase first:ps-3 last:pe-3",
  td: "h-auto px-3 py-1.5 text-xs whitespace-normal first:ps-3 last:pe-3",
  separator: "hidden",
};
