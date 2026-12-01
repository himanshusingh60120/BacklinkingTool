# Backlinking Tool

Two jobs, one free Vercel app, everything logged in Google Sheet `1X7R339xhh-o-2A8_cjqyMGHsdbk5aM2UpQi7ps_tOW0`:

1. **Outreach prospects**: for each report in a sitemap, find relevant sites that accept guest posts, their guidelines or contact page and email, and write a ready-to-send pitch (subject line, email and one-click Gmail draft link) for the team.
2. **Publish articles** (optional): build a long, reader-focused article for each report (templates only, no AI) and publish it through platform APIs you enable.

Zero npm dependencies. Every sheet tab is created by the tool itself.

## Outreach prospects

### How it works
1. Reads the sitemap and picks the newest reports that have not been scanned yet (tracked in `_Prospect_Scans`).
2. Derives the topic from each report page (for example "Oil and Gas Pump Market" becomes "oil and gas pump") and runs up to 3 guest post searches:
   `"oil and gas pump" "write for us"`, `oil and gas pump "guest post" guidelines`, `"oil and gas pump" "submit a guest post"`.
   If a niche topic finds fewer than 3 sites, one looser search (`oil and gas pump write for us guest post`) is added.
3. Skips **education domains** (.edu, .edu.xx, .ac.xx, k12, and university, college, school or academy sites), big platforms, social networks, other market research publishers, press release wires, and any site already in `_Prospects` (each site is only ever pitched once).
4. Visits the best candidates to confirm they accept guest posts (a write for us, guest post, contributor or submission page) and to find the guidelines or contact page and a public email address (including Cloudflare-protected addresses). Sites without a guest post page are left out.
5. Scores each site from 0 to 100 (guest post signals, topic relevance, contact found) and keeps those at or above `PROSPECT_MIN_SCORE`.
6. Writes one row per site to `_Prospects` with a subject line, a full pitch email and a Gmail draft link.

Nothing is ever sent automatically. To also collect resource pages, industry blogs or directories, set `PROSPECT_TYPES=guest_post,resource_page,blog,directory`.

### The `_Prospects` tab

| Column | Meaning |
|---|---|
| Found_Date, Source_Domain, Report_URL, Topic | Where the prospect came from |
| Prospect_Site, Prospect_URL, Type, Score | Who to contact and why |
| Contact_Page, Contact_Email | Guest post guidelines or contact page, and email |
| Email_Subject, Email_Body | Ready-to-send pitch, signed with your OUTREACH_* details |
| Gmail_Draft_Link | Opens Gmail with To, Subject and Body already filled in |
| Outreach_Status | Starts as `New`; the team updates it |
| Owner, Notes | For the team |

**Team workflow:** sort by Score (high to low), assign an Owner, open the Contact_Page to read the site's guest post guidelines, click the Gmail draft link, personalise the first line, send, and set Outreach_Status to `Contacted`. Suggested statuses: New, Contacted, Follow-up sent, Replied, Accepted, Published, Not interested. For a dropdown, select the Outreach_Status column and use Data > Data validation > Dropdown.

If Contact_Email is empty, the site usually takes submissions through a form on the Contact_Page; copy the subject and body from the row.

### Search API (free options)
Google's own Custom Search JSON API no longer accepts new customers, so the tool supports:

| Provider | Free allowance | Variable |
|---|---|---|
| Tavily (recommended) | 1,000 searches every month, no card | `TAVILY_API_KEY` from https://app.tavily.com |
| Serper | 2,500 searches once, no card, Google results | `SERPER_API_KEY` from https://serper.dev |
| Brave Search | small free monthly credit, card required | `BRAVE_API_KEY` |

With 3 to 4 searches per report, Tavily's free plan covers roughly 250 to 330 reports a month.

### Outreach etiquette
Read each site's guidelines before pitching, send emails individually from a real mailbox, keep the volume modest, and stop contacting anyone who asks you to.

## Setup

### 1. Google service account (for the sheet)
1. https://console.cloud.google.com, create a project, enable **Google Sheets API**.
2. IAM and Admin > Service Accounts > Create service account (no roles needed).
3. Keys > Add key > Create new key > JSON.
4. Share the spreadsheet with the `client_email` from the key file as **Editor**.

Keep the key file out of this project folder and out of GitHub.

### 2. Deploy on Vercel
1. Import `himanshusingh60120/BacklinkingTool` at https://vercel.com/new with Framework Preset **Other**.
2. Add environment variables (table below). Add `GOOGLE_SERVICE_ACCOUNT_JSON` on its own and paste the whole key file as its value.
3. Every push to `main` redeploys automatically. Environment variable changes need a manual redeploy.

### 3. First run
1. Open the site, enter the password, click **Check setup** (creates `_Properties_Index` and `_Target_Sites_DB`).
2. In **Outreach prospects**, paste a sitemap (for example `https://www.kingsresearch.com/sitemap-reports.xml`), pick 1 or 2 reports and click **Find Prospects**. This creates `_Prospects` and `_Prospect_Scans`.

## Environment variables

| Variable | Needed | Default | Purpose |
|---|---|---|---|
| `APP_ACCESS_PASSWORD` | yes | | Password for the UI and every `/api` route |
| `CRON_SECRET` | yes | | Sent by Vercel on the daily cron call |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | yes | | Whole service account key file |
| `SHEET_ID` | no | your sheet | Target spreadsheet |
| `CONTACT_EMAIL` | recommended | | Added to the User-Agent |
| `TAVILY_API_KEY` / `SERPER_API_KEY` / `BRAVE_API_KEY` | for prospects | | Search API (first one found is used) |
| `SEARCH_PROVIDER` | no | auto | Force `tavily`, `serper` or `brave` |
| `SEARCH_COUNTRY` | no | `us` | Country for Serper results |
| `PROSPECT_TYPES` | no | `guest_post` | Prospect types to keep, comma separated |
| `OUTREACH_SENDER_NAME` | recommended | | Name in the email intro and signature |
| `OUTREACH_SENDER_ROLE` | no | | Job title in the signature |
| `OUTREACH_COMPANY` | recommended | sitemap domain | Company name in emails |
| `OUTREACH_WEBSITE` | no | sitemap domain | Website in the signature |
| `PROSPECT_SEARCHES_PER_REPORT` | no | `3` | Searches per report (plus one fallback for niche topics) |
| `PROSPECT_MAX_PER_REPORT` | no | `6` | Candidates checked for a guest post page per report |
| `PROSPECT_MIN_SCORE` | no | `30` | Lowest score written to the sheet |
| `PROSPECT_CRON_COUNT` | no | `0` | Reports per property scanned by the daily cron (0 = off) |
| `PROSPECT_EXCLUDE_DOMAINS` | no | | Extra domains to never suggest, comma separated |
| `OPENALEX_API_KEY` | no | | Research paper links in published articles |
| `ENABLE_WIKIPEDIA` | no | `false` | Adds a plain Wikipedia link under Further Reading |
| `STAT_MODE` | no | `alternate` | Growth % in articles: `alternate`, `always`, `never` |
| `MAX_FRESH_COUNT` | no | `20` | Upper limit of the Fresh URLs selector |
| `CRON_FRESH_COUNT` | no | `3` | Articles per property per daily run |
| `CRON_TIME_BUDGET_SEC` | no | `240` | The cron stops starting new work after this |
| `RETRY_LIMIT` | no | `5` | Failed rows before a URL is no longer retried |
| `PUBLISH_DELAY_MS` | no | `1200` | Pause between platform posts |
| `SITEMAP_MAX_CHILDREN` | no | `15` | Child sitemaps read from a sitemap index |
| `SITEMAP_EXCLUDE_PATTERNS` | no | | URL fragments to skip |
| `FETCH_USER_AGENT` | no | tool UA | Override if a site blocks the default |
| `ALLOW_SLUG_FALLBACK` | no | `false` | Build articles from the URL slug when a page cannot be fetched |

Publishing adapter variables are in `.env.example`.

## Publishing articles (optional)

Articles run to roughly 1,000 to 1,500 words for a report page: overview, demand drivers (with the optional growth figure), challenges, trends, segments from the report subtitle, regional picture, competitive landscape with key players, recent developments, practical implications with the link to the report, an FAQ and a checklist. Methodology boxes, author bios and country lists are left out.

Adapters: DEV Community, GitHub (Pages or Zenn), Blogger, self-hosted WordPress, Tumblr (experimental) and a custom REST endpoint. Turn each on or off in the `Enabled` column of `_Target_Sites_DB`; an enabled adapter without credentials is logged as `Skipped`. If you only want outreach, set every row to `FALSE`.

Content rules for articles and emails: no currency or market-size figures, at most one percentage (the growth stat, articles only), no em dashes, en dashes or double hyphens. A final check blocks publishing if anything slips through. Run `npm run selftest` to see a sample article and a sample outreach email offline.

DEV, Blogger and Tumblr all have spam policies that cover posts made mainly to place links, so keep volume low.

## Daily cron

`vercel.json` calls `/api/cron` at 06:00 UTC (11:30 IST); Hobby allows one run per day within that hour. For every property in `_Properties_Index` that is not `Paused`, it publishes `CRON_FRESH_COUNT` articles if any adapter is ready, and scans `PROSPECT_CRON_COUNT` reports for prospects if that is above 0. **Run daily batch now** in the UI triggers the same batch.

## Sheet tabs

* `_Properties_Index`: one row per sitemap. Type `Paused` in Status to skip it in the cron.
* `_Target_Sites_DB`: publishing adapters and their Enabled switch.
* `_Prospects`: outreach list with ready-to-send emails.
* `_Prospect_Scans`: which reports have been scanned, so none is searched twice.
* One tab per domain (for example `kingsresearch_com`): publishing log.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Search API not set` | Add `TAVILY_API_KEY` in Vercel and redeploy |
| `Tavily 401` or `Serper 403` | Wrong key, or the free allowance is used up |
| Few or no prospects for a report | Niche topic; raise `PROSPECT_SEARCHES_PER_REPORT` to 4 or `PROSPECT_MAX_PER_REPORT` to 10 |
| Many rows without email | Normal; many sites take guest posts through a form on the Contact_Page |
| `Google Sheets 403` | Share the sheet with the service account email as Editor |
| `HTTP 504` in the log | A site or API was slow; run again with fewer reports |
