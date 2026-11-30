# Backlinking Tool

Paste a sitemap, choose how many fresh URLs to cover, and the tool writes a short, reader-focused article for each URL (templates only, no AI APIs), publishes it through the platform APIs you enable, and logs every result in Google Sheet `1X7R339xhh-o-2A8_cjqyMGHsdbk5aM2UpQi7ps_tOW0`.

It runs on the free Vercel Hobby plan, has **zero npm dependencies**, and creates every sheet tab it needs by itself.

## What happens on a run

1. **Sitemap**: reads the sitemap (nested sitemap indexes and `.xml.gz` included), drops images, feeds, tags, categories, authors and pagination, and ranks pages by `<lastmod>` (newest first, document order when there is no date).
2. **Skip what is done**: reads the `Source_URL` and `Status` columns of the domain's tab and skips every URL that already has a `Published` row.
3. **Per URL**: fetches the page, extracts title, headings, paragraphs, list items and at most one growth percentage, optionally adds Wikipedia and OpenAlex context, builds one article variant per enabled platform, runs the strict sanitizer, publishes, and writes all of that URL's rows in one `values.batchUpdate` call.
4. **Sheets**: the domain tab (for example `kingsresearch_com`) and the two control tabs are created automatically the first time they are needed.

## Project layout

```
api/
  status.js     GET  connects to the sheet, creates control tabs, reports adapters
  plan.js       POST reads the sitemap and picks fresh URLs
  process.js    POST builds and publishes one URL, writes its rows
  cron.js       GET  daily batch (Vercel Cron, once a day on Hobby)
lib/
  sheets.js     Google Sheets engine (service account JWT, tab creation, batched writes)
  sitemap.js    sitemap parser and freshness ranking
  extract.js    page text extraction (no headless browser)
  context.js    Wikipedia and OpenAlex lookups (optional)
  builder.js    deterministic article templates
  sanitize.js   content rules: no currency, one % max, no dashes
  markdown.js   Markdown to HTML for Blogger, WordPress and Tumblr
  pipeline.js   orchestration shared by the UI and the cron
  adapters/     devto, github, blogger, wordpress, tumblr, webhook
public/
  index.html    the single page UI
scripts/
  selftest.js   offline test of the builder and sanitizer
vercel.json     output folder, function durations, daily cron
```

## Setup

### 1. Google service account (for the sheet)

1. Open https://console.cloud.google.com and create a project (or reuse one).
2. APIs and Services > Library > enable **Google Sheets API**.
3. IAM and Admin > Service Accounts > Create service account. No roles are needed.
4. Open the account > Keys > Add key > Create new key > JSON. A key file downloads.
5. Open the spreadsheet, click **Share**, paste the `client_email` from the key file and give it **Editor** access.

If your Google Workspace blocks key creation (`iam.disableServiceAccountKeyCreation`), a Workspace admin has to allow it for this project.

### 2. Put the code on GitHub

Google Drive downloads this folder as a zip. Unzip it, open the folder in VS Code (dotfiles such as `.gitignore` and `.env.example` may be hidden in Explorer or Finder but VS Code shows them), then in the VS Code terminal:

```bash
npm run selftest          # optional: offline check, needs Node 20 or newer
git init
git add .
git commit -m "Backlinking tool v1"
git branch -M main
git remote add origin https://github.com/himanshusingh60120/BacklinkingTool.git
git push -u origin main
```

If the GitHub repo already has a commit (for example a README created on github.com), run `git pull origin main --allow-unrelated-histories` before pushing.

### 3. Deploy on Vercel

1. https://vercel.com/new > import `himanshusingh60120/BacklinkingTool`.
2. Framework Preset: **Other**. Leave the build and output settings alone (`vercel.json` already points the site at `public/`).
3. Add environment variables (see the table below). Minimum: `APP_ACCESS_PASSWORD`, `CRON_SECRET`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `CONTACT_EMAIL`.
4. Deploy. Any later change to environment variables needs a redeploy (Deployments > the latest one > Redeploy).

`vercel.json` gives the functions up to 120 seconds (300 for the cron). That relies on Fluid compute, which is on by default for new projects. If a deploy ever fails with a max duration error, turn on Fluid compute under Project Settings > Functions, or lower those numbers to 60.

### 4. First run

1. Open your Vercel URL, enter the password and click **Check setup**. This creates `_Properties_Index` and `_Target_Sites_DB` in the sheet.
2. In `_Target_Sites_DB`, set `Enabled` to `TRUE` for each platform you have credentials for (DEV and GitHub are seeded as `TRUE`, the rest as `FALSE`).
3. Paste a sitemap, choose **1** fresh URL, tick **Preview only** and click **Run Now**. Read the preview under the log.
4. Untick Preview only and run for real. The log links to every published post and to the domain tab.

## Environment variables

| Variable | Needed | Default | Purpose |
|---|---|---|---|
| `APP_ACCESS_PASSWORD` | yes | | Password for the UI and every `/api` route |
| `CRON_SECRET` | yes | | Vercel sends it as `Authorization: Bearer ...` on the daily cron call |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | yes | | Entire key file, pasted as one line (raw JSON or base64) |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` + `GOOGLE_PRIVATE_KEY` | alternative | | Use instead of the JSON |
| `SHEET_ID` | no | your sheet | Target spreadsheet ID |
| `CONTACT_EMAIL` | recommended | | Added to the User-Agent; Wikipedia asks API clients for contact details |
| `OPENALEX_API_KEY` | no | | Free key from https://openalex.org/settings/api. OpenAlex has required a key since February 2026, so research links are skipped without it |
| `ENABLE_EXTERNAL_CONTEXT` | no | `true` | Wikipedia and OpenAlex lookups |
| `STAT_MODE` | no | `alternate` | `alternate` (growth % on about half of URLs), `always`, `never` |
| `MAX_FRESH_COUNT` | no | `20` | Upper limit of the Fresh URLs selector |
| `CRON_FRESH_COUNT` | no | `3` | URLs per property per daily run |
| `CRON_TIME_BUDGET_SEC` | no | `240` | The cron stops starting new URLs after this |
| `RETRY_LIMIT` | no | `5` | Failed rows after which a URL is no longer retried |
| `PUBLISH_DELAY_MS` | no | `1200` | Pause between platform posts |
| `SITEMAP_MAX_CHILDREN` | no | `15` | Child sitemaps read from a sitemap index (newest first) |
| `SITEMAP_EXCLUDE_PATTERNS` | no | | Extra comma separated URL fragments to skip, e.g. `/press/,/careers/` |
| `FETCH_USER_AGENT` | no | tool UA | Override if a site blocks the default User-Agent |
| `ALLOW_SLUG_FALLBACK` | no | `false` | Build from the URL slug when a page cannot be fetched |

Platform variables are listed with each adapter below and in `.env.example`.

## Platform adapters

All adapters share one interface: `publish({ title, markdown, html, sourceUrl, anchorText, ... }) -> { ok, url, error }`. Enabling a row in `_Target_Sites_DB` without its credentials is safe: the row is logged as `Skipped` with the missing variable names.

### DEV Community (`devto`)
dev.to > Settings > Extensions > DEV Community API Keys > Generate. Set `DEVTO_API_KEY`. Optional: `DEVTO_PUBLISHED=false` to create drafts, `DEVTO_TAGS=business,research` (max 4 tags total, letters and digits only).

### GitHub (`github`), for GitHub Pages or Zenn
Use a **separate** repository for posts (for example `himanshusingh60120/blog`). Do not point it at `BacklinkingTool`, or every post would trigger a redeploy of this tool.

1. Create a fine-grained token: GitHub > Settings > Developer settings > Fine-grained tokens. Repository access: only the blog repo. Permissions: Contents, Read and write.
2. Set `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO` (and `GITHUB_BRANCH` if not `main`).
3. **GitHub Pages (default, `GITHUB_FORMAT=jekyll`)**: posts are committed to `_posts/YYYY-MM-DD-slug.md`. In the blog repo add a `_config.yml` containing `theme: minima` and an `index.md`, then enable Settings > Pages > Deploy from branch. Set `GITHUB_PAGES_BASE_URL` (for example `https://himanshusingh60120.github.io/blog`) so the sheet gets the public post URL.
4. **Zenn (`GITHUB_FORMAT=zenn`)**: posts go to `articles/slug.md` with Zenn front matter. Link the repo in the Zenn dashboard and set `ZENN_USERNAME`.

### Blogger (`blogger`)
Service accounts cannot post to Blogger, so a refresh token from your own Google account is used.

1. In the same Google Cloud project, enable **Blogger API v3**.
2. Configure the OAuth consent screen (External) and **publish it to Production**. In Testing mode refresh tokens expire after 7 days.
3. Credentials > Create OAuth client ID > Web application, with redirect URI `https://developers.google.com/oauthplayground`.
4. Open https://developers.google.com/oauthplayground, click the gear, tick "Use your own OAuth credentials", enter the client ID and secret, authorize the scope `https://www.googleapis.com/auth/blogger`, then "Exchange authorization code for tokens" and copy the refresh token.
5. Set `BLOGGER_BLOG_ID` (the number after `blogID=` in your Blogger dashboard URL), `BLOGGER_CLIENT_ID`, `BLOGGER_CLIENT_SECRET`, `BLOGGER_REFRESH_TOKEN`.

Blogger returns 403 errors to accounts that post too often, so keep its volume low.

### WordPress, self-hosted (`wordpress`)
Users > Profile > Application Passwords > Add. Set `WP_URL` (site root), `WP_USERNAME`, `WP_APP_PASSWORD`. If pretty permalinks are off, set `WP_API_PATH=/?rest_route=/wp/v2/posts`.

### Tumblr (`tumblr`, experimental)
Register an app at https://www.tumblr.com/oauth/apps for the consumer key and secret, then obtain an OAuth 1.0a token and token secret for your blog (the Tumblr API console can generate them). Set the five `TUMBLR_*` variables. Uses the legacy text post endpoint.

### Custom REST endpoint (`webhook`)
`CUSTOM_WEBHOOK_URL` receives `POST` JSON `{ title, markdown, html, sourceUrl, anchorText, description, tags, slug }` and should answer `{ "url": "https://..." }`. Optional `CUSTOM_WEBHOOK_AUTH` is sent as the `Authorization` header.

### Adding another platform
Create `lib/adapters/yourplatform.js` with the same shape as `webhook.js`, add it to `lib/adapters/index.js`, redeploy, and click Check setup: its row is added to `_Target_Sites_DB` automatically. Medium is intentionally not included because it has no open posting API.

## Content rules and how they are enforced

* **No currency or market-size figures.** Any sentence with a currency symbol or code next to a number, the words million, billion, trillion, crore or lakh, "valued at", "market size" or "revenue of" is dropped. Source sentences are filtered before assembly and the finished Markdown is filtered again.
* **At most one percentage.** Only the extracted growth rate can appear, written as a fresh sentence. With `STAT_MODE=alternate` it appears on about half of URLs, decided by a hash of the URL so a re-run makes the same choice.
* **No em dashes, en dashes or double hyphens.** They become commas, or "to" in number ranges (2024 to 2031). URLs are never touched.
* **Final gate.** Title, Markdown and HTML are checked once more right before publishing. If anything slips through, that platform is marked `Failed` and nothing is posted.
* **Deterministic.** The same URL and platform always give the same article; each platform gets a different template variant so posts are not identical copies of each other.

Run `npm run selftest` to see a sample article and the rule checks offline.

## Google Sheet layout

* `_Properties_Index`: `Domain | Sitemap_URL | Sheet_Tab | Sheet_GID | Last_Run | Status`. One row per sitemap you have run. To exclude a property from the daily cron, type `Paused` in its Status cell (a manual run from the UI overwrites it).
* `_Target_Sites_DB`: `Site_Key | Platform | Adapter_Type | Enabled | Notes`. Controls which adapters publish.
* One tab per domain, e.g. `kingsresearch_com`: `Run_ID | Source_URL | Target_Platform | Published_URL | Anchor_Text | Status | Details`. Status is `Published`, `Published (draft)`, `Failed` or `Skipped`.

**Writes.** Each URL produces exactly one `values.batchUpdate` (all of its rows plus its index status). Rows are flushed per URL rather than once per run so that a timeout can never lose the record of a post that already went live, which would otherwise cause a double post on the next run. Tabs grow automatically when they fill up.

## Daily cron

`vercel.json` calls `/api/cron` at `0 6 * * *`, which is 06:00 UTC (11:30 IST). Hobby allows one run per day and may fire anywhere within that hour. Each run processes every property in `_Properties_Index` that is not paused, `CRON_FRESH_COUNT` URLs each, within `CRON_TIME_BUDGET_SEC`. Vercel now labels `vercel.json` cron jobs as legacy (they are moving to "Schedules"), but they still run. The **Run daily batch now** button in the UI triggers the same batch manually.

## Before going live

DEV, Blogger and Tumblr all have spam policies that cover posts made mainly to place links, and accounts that publish templated posts every day are a common target for suspension. Start with one to three posts a day, read the previews, and keep the posts genuinely useful to a reader.

## Local development

```bash
npm i -g vercel
vercel link
vercel env pull .env.local
vercel dev
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Google Sheets 403` | Share the sheet with the service account `client_email` as Editor |
| `Google auth failed` | Paste the complete key file into `GOOGLE_SERVICE_ACCOUNT_JSON` and redeploy |
| `Could not read source page: HTTP 403` | The site blocks bots: set `FETCH_USER_AGENT` to a browser User-Agent, or `ALLOW_SLUG_FALLBACK=true` |
| `Not a sitemap` | Use the real sitemap URL (open it in a browser first) or paste just the domain and let robots.txt be used |
| No Wikipedia context | Set `CONTACT_EMAIL` |
| `HTTP 504` in the log | A platform API was slow; fewer enabled adapters per run helps |
| `DEV 429` | DEV rate limit; raise `PUBLISH_DELAY_MS` or post fewer per day |
