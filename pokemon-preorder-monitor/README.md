# Pokémon Center Preorder Monitor

Watches Pokémon Center product / search pages and **alerts you the moment a
preorder or restock goes live** — for the 30th Anniversary Elite Trainer Box or
anything else — so you can open the page and check out **yourself** within
seconds.

## Why a monitor and not an auto-buy bot

Automated *checkout* bots (add-to-cart + auto-submit the instant a drop
happens) are a bad idea here:

- **They violate Pokémon Center's Terms of Service.** Automated ordering is
  explicitly prohibited, and orders flagged as bot activity get **cancelled**
  and the account **banned** — so an auto-buyer can actually cost you the box.
- **Pokémon Center runs queue + bot-protection systems.** Defeating those is
  circumvention, not automation.
- At scale, auto-buyers are what create the shortages that make fans miss out.

This tool stays on the right side of that line: it **only reads a public page
and notifies you**. It never logs in, adds to a cart, submits an order, or
touches a captcha/queue. You make the purchase like any other shopper — just
without missing the drop.

## How it works

1. On an interval (default ~60s + jitter) it fetches each target URL.
2. It scans the page for "buyable" markers (`Pre-Order`, `Add to Cart`, …) vs
   "not yet" markers (`Coming Soon`, `Sold Out`, …).
3. When a target flips from *not buyable* → *buyable*, it fires every alert
   channel you've configured, with a direct link.
4. It alerts once per transition (set `reAlertAfterMinutes` to be reminded
   again while it stays live).

## Setup

Requires **Node.js 18+** (uses built-in `fetch`; no dependencies to install).

```bash
cd pokemon-preorder-monitor
cp config.example.json config.json
# edit config.json — see below
node monitor.js
```

### Configure targets

Edit `targets` in `config.json`:

- `name` — label used in alerts.
- `url` — the product page URL. Until the official product listing exists you
  can point at a **search results page**, e.g.
  `https://www.pokemoncenter.com/search/30th%20anniversary%20elite%20trainer%20box`,
  and the monitor will alert when a buyable listing appears.
- `mustContain` *(optional)* — require this text on the page before trusting
  the result (guards against captcha/queue pages that don't contain the
  product). Use a lowercase snippet of the product name.
- `inStock` / `outOfStock` *(optional)* — override the default marker lists if
  you want to tune detection.

> **Tip:** the moment the real product page exists, grab its exact URL from
> your browser and drop it into `url` (and remove the search-page target). A
> specific product URL is far more reliable than a search page.

### Configure alerts

Fill in only the channels you want in `config.json` → `alerts`. Blank ones are
skipped. The **console + desktop** notifiers always run.

| Channel | Field(s) | Notes |
|---|---|---|
| Desktop popup | *(automatic)* | macOS `osascript` / Linux `notify-send`, best-effort. |
| Discord | `discordWebhookUrl` | Server Settings → Integrations → Webhooks. Great for instant phone pings. |
| Slack | `slackWebhookUrl` | Slack Incoming Webhook URL. |
| Phone push | `ntfyTopic` (+ optional `ntfyServer`) | Free, no account. Install the [ntfy](https://ntfy.sh) app, subscribe to your topic. |
| Anything else | `webhookUrl` | Generic JSON POST — wire into IFTTT, Zapier, Twilio-SMS, email relays, etc. |

Test all configured channels without waiting for a drop:

```bash
node monitor.js --test-alert
```

## Running modes

```bash
node monitor.js              # run continuously
node monitor.js --once       # single check, then exit (for cron / GitHub Actions)
node monitor.js --config foo.json
```

### Run it on a schedule (so your machine needn't stay on)

`--once` exits after one check, so it drops cleanly into cron:

```cron
# every 2 minutes
*/2 * * * * cd /path/to/pokemon-preorder-monitor && /usr/bin/node monitor.js --once >> monitor.log 2>&1
```

State is not persisted between `--once` runs, so with cron you'll get an alert
on **every** run where the item is available (not just the first). Use webhook
channels you can mute, or run continuously if you want strict once-per-transition
alerts.

## Being a good citizen

- Keep `pollIntervalSeconds` at **30s or higher**. Hammering the site won't get
  you the box faster than a human refresh at drop time — it just gets your IP
  rate-limited or blocked.
- If you see `BLOCKED (HTTP 403/429)` in the logs, **increase the interval**.
- This is for buying **one** box for yourself. Don't turn it into a scalping
  operation.

## Limitations

- Pokémon Center is a bot-protected single-page app. A plain `fetch` may
  sometimes receive a challenge/queue page instead of product HTML; the
  `mustContain` guard catches that and logs an error rather than false-alerting.
  If it happens persistently, run against the search URL, lengthen the interval,
  or check the page manually.
- Detection is text-based. If the site changes its wording, update the
  `inStock` / `outOfStock` markers in your config.
