# Restock tracker

Checks [Semilac's EL-Fil - 65W](https://semilac.dk/collections/el-fil-tilbehor/products/nail-drill-65w)
every day at **10:00 Europe/Copenhagen**, including weekends, and sends a Discord
message only when the observed status changes from sold out to available.

Based on the Bun/TypeScript, Discord webhook, and daylight-saving scheduling
patterns in `../skifteportalen-monitor` and `../whats-for-lunch`.

## GitHub setup

1. Push this project to a GitHub repository's default branch.
2. Add the repository Actions secret `DISCORD_WEBHOOK_URL` with your Discord
   channel's webhook URL.
3. Enable GitHub Actions and allow the workflow's `contents: write` permission.
   Repository rules must allow the Actions token to create and update `restock-state`.
4. Run **Restock tracker** manually once to establish the initial stock baseline,
   or let the first scheduled run do it.

The workflow uses the built-in `github.token`; no personal access token is needed.
Stock state is committed to `.restock-state/stock.json` on a dedicated
`restock-state` branch, not the default branch. Only changed stock status is saved.
Do not delete that branch unless you want to reset the baseline.

The first run does **not** alert, even if the product is already in stock.
Subsequent sold-out to available transitions alert once. A later sold-out
observation resets the tracker for another restock. Failed requests or malformed
responses fail the job without replacing stock state. Notification failures
leave state unchanged so delivery can be retried on the next run. If Discord
accepts a message but saving state fails, a later run may send a duplicate;
delivery and GitHub persistence cannot be atomic.

GitHub cron runs in UTC, so both 08:00 and 09:00 UTC are scheduled; only the one
matching 10:00 Copenhagen for the current daylight-saving offset checks stock.
Manual runs bypass this guard. GitHub may delay or drop scheduled runs, especially
at the start of the hour, so exact 10:00 execution is not guaranteed. This daily
polling cannot detect restocks that sell out again between checks.

## Local development

```sh
bun install --frozen-lockfile
bunx playwright install --with-deps chromium
bun run check
bun test
bun run build
bun run preview
```

`preview` performs a live, read-only product check without credentials,
notifications, or state changes. The monitor opens the public product page in
Playwright's Chromium and reads its schema.org Product/Offer JSON-LD. It validates
the product URL and explicit `InStock`/`OutOfStock` values rather than searching
the page for stock text. The direct Shopify Ajax endpoint returned persistent
HTTP 429 responses from both local and GitHub runners, whereas Chromium could
load the product page. The workflow installs Chromium and its system libraries.
Rate limits, verification pages, and unknown stock values still fail the check;
they are never treated as a sold-out observation.

To run the full monitor locally, set `DISCORD_WEBHOOK_URL`, `GITHUB_REPOSITORY`
(`owner/repo`), `RESTOCK_GITHUB_TOKEN` (repository contents write access), and
`RESTOCK_BASE_SHA` (an existing full commit SHA in that repository), then run
`bun run start`. This sends real alerts and writes real state.
