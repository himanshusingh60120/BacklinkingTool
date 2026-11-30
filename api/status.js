import { allowMethods, handleError, requireAppPassword, sendJson } from '../lib/http.js';
import { bootstrap, maxFresh } from '../lib/pipeline.js';
import * as sheets from '../lib/sheets.js';
import { ADAPTERS } from '../lib/adapters/index.js';
import { searchProvider, searchProviderLabel } from '../lib/search.js';
import { env, envBool, envInt } from '../lib/util.js';

// GET /api/status : connects to the sheet, creates the control tabs on first run,
// and reports which adapters are enabled and configured, plus prospect finder settings.

export default async function handler(req, res) {
  if (!allowMethods(req, res, ['GET'])) return;
  if (!requireAppPassword(req, res)) return;
  try {
    const { tabs, created } = await bootstrap({ syncTargets: true });
    const [targets, index] = await Promise.all([sheets.readTargets(), sheets.readIndex()]);
    const gidOf = (title) => (tabs.get(title) ? tabs.get(title).gid : null);

    const adapters = Object.values(ADAPTERS).map((a) => {
      const row = targets.find((t) => t.adapterType === a.key);
      return { key: a.key, platform: a.platform, inSheet: Boolean(row), enabledInSheet: Boolean(row && row.enabled), missingEnv: a.missingEnv() };
    });

    const controlTabs = [
      { title: sheets.INDEX_TAB, url: sheets.sheetUrl(gidOf(sheets.INDEX_TAB)) },
      { title: sheets.TARGETS_TAB, url: sheets.sheetUrl(gidOf(sheets.TARGETS_TAB)) },
    ];
    if (tabs.has('_Prospects')) controlTabs.push({ title: '_Prospects', url: sheets.sheetUrl(gidOf('_Prospects')) });

    sendJson(res, 200, {
      ok: true,
      sheetUrl: sheets.sheetUrl(),
      controlTabs,
      created,
      adapters,
      properties: index.map((p) => ({ ...p, url: sheets.sheetUrl(p.gid) })),
      search: { configured: Boolean(searchProvider()), provider: searchProviderLabel() },
      settings: {
        maxFresh: maxFresh(),
        cronFreshCount: envInt('CRON_FRESH_COUNT', 3),
        prospectCronCount: envInt('PROSPECT_CRON_COUNT', 0),
        statMode: env('STAT_MODE', 'alternate'),
        externalContext: envBool('ENABLE_EXTERNAL_CONTEXT', true),
        openAlex: Boolean(env('OPENALEX_API_KEY')),
        contactEmail: Boolean(env('CONTACT_EMAIL')),
        outreachSender: Boolean(env('OUTREACH_SENDER_NAME')),
      },
    });
  } catch (err) {
    handleError(res, err);
  }
}
