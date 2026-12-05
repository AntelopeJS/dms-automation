/** The translation functions a data category label is resolved with. */
export interface CategoryText {
  /** Whether a translation key has a message. */
  te: (key: string) => boolean;
  /** The message of a translation key. */
  t: (key: string) => string;
}

/** A key as words: "file-storage" → "File storage", "fileStorage" → "File storage". */
function wordsOf(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The i18n namespace of a module id: "dms-media" → "dms_media". */
function namespaceOf(module: string): string {
  return module
    .replace(/^@[^/]+\//, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * The label of a data node category, the first of:
 * - the module's own `$`-key, when the category is one
 *   (`$dms_media.automation.dataCategories.media`);
 * - this module's `dms_automation.types.dataCategories.<category>`;
 * - `<module namespace>.automation.dataCategories.<category>`, for a type
 *   another module registered;
 * - the category as a capitalised word.
 */
export function dataCategoryLabel(
  category: string,
  text: CategoryText,
  module?: string,
): string {
  if (category.startsWith("$")) {
    const key = category.slice(1);
    return text.te(key) ? text.t(key) : wordsOf(key.split(".").pop() ?? key);
  }
  const keys = [`dms_automation.types.dataCategories.${category}`];
  if (module) {
    keys.push(`${namespaceOf(module)}.automation.dataCategories.${category}`);
  }
  const key = keys.find(text.te);
  return key ? text.t(key) : wordsOf(category);
}
