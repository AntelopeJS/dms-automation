import type { AutomationTemplateRow } from "../db/models/automation_template.model";

/**
 * Module-level cache of every workspace-global template. Populated by
 * hydrate() at boot, kept in sync by onTemplateChange / onTemplateDelete, and
 * handed to the executor as the `TemplateCache` consumed by resolveSubgraph.
 */
export const templateCache = new Map<string, AutomationTemplateRow>();
