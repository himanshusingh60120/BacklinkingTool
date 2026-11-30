import devto from './devto.js';
import github from './github.js';
import blogger from './blogger.js';
import wordpress from './wordpress.js';
import tumblr from './tumblr.js';
import webhook from './webhook.js';

// Every adapter implements the same interface:
//   key, platform, defaultEnabled, notes, missingEnv() -> string[]
//   publish({ title, markdown, html, sourceUrl, anchorText, description, tags, slug }) -> { ok, url, error, draft? }
// To add a platform: create a file with that shape and list it here. The tool adds its row to _Target_Sites_DB.

export const ADAPTERS = Object.fromEntries([devto, github, blogger, wordpress, tumblr, webhook].map((a) => [a.key, a]));

/** Rows used to seed _Target_Sites_DB: Site_Key | Platform | Adapter_Type | Enabled | Notes */
export function seedTargetRows() {
  return Object.values(ADAPTERS).map((a) => [a.key, a.platform, a.key, a.defaultEnabled ? 'TRUE' : 'FALSE', a.notes]);
}

/** Enabled rows from the sheet, matched to adapters. Missing credentials become a "skip" reason, not a crash. */
export function resolveActiveAdapters(targets) {
  const out = [];
  const seen = new Set();
  for (const target of targets) {
    if (!target.enabled) continue;
    const adapter = ADAPTERS[target.adapterType];
    if (!adapter) {
      out.push({ target, adapter: null, skip: `Unknown Adapter_Type "${target.adapterType}". Use one of: ${Object.keys(ADAPTERS).join(', ')}` });
      continue;
    }
    if (seen.has(adapter.key)) continue;
    seen.add(adapter.key);
    const missing = adapter.missingEnv();
    out.push({ target, adapter, skip: missing.length ? `Missing env: ${missing.join(', ')}` : null });
  }
  return out;
}
