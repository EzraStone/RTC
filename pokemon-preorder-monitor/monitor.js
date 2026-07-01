#!/usr/bin/env node
/**
 * Pokemon Center preorder / restock monitor.
 *
 * WHAT THIS DOES
 *   Polls one or more Pokemon Center product or search pages on a polite
 *   interval, detects when an item changes from "coming soon" / "sold out"
 *   to purchasable ("Pre-Order" / "Add to Cart"), and alerts you so you can
 *   complete the checkout YOURSELF in your browser.
 *
 * WHAT THIS DOES NOT DO
 *   It does not log in, add anything to a cart, submit an order, solve
 *   captchas, or try to defeat queue / bot-protection systems. Auto-checkout
 *   bots violate Pokemon Center's Terms of Service and get orders cancelled.
 *   This tool just watches and notifies.
 *
 * USAGE
 *   node monitor.js                 # run continuously using config.json
 *   node monitor.js --once          # single check (good for cron / CI)
 *   node monitor.js --config x.json # use an alternate config file
 *   node monitor.js --test-alert    # fire every configured alert channel once
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getOpt = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};

const RUN_ONCE = hasFlag('--once');
const TEST_ALERT = hasFlag('--test-alert');
const CONFIG_PATH = resolve(__dirname, getOpt('--config', 'config.json'));

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------
const DEFAULT_CONFIG = {
  // Poll every N seconds. Keep this respectful (>= 30s). Aggressive polling
  // is what gets IPs rate-limited or blocked, and it will not make you faster
  // than a human refresh when the drop happens.
  pollIntervalSeconds: 60,
  // Random extra 0..jitterSeconds added to each interval so requests are not
  // perfectly periodic.
  jitterSeconds: 20,
  // Requests that look like a normal browser fare better; still honest.
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/125.0 Safari/537.36',
  requestTimeoutSeconds: 25,
  // Re-alert if an item is still available after this many minutes (0 = only
  // alert once per state transition).
  reAlertAfterMinutes: 0,
  targets: [],
  alerts: {},
};

// Signals that an item is BUYABLE. Any match => available.
const DEFAULT_IN_STOCK = [
  'add to cart',
  'addtocart',
  'add-to-cart',
  'pre-order',
  'preorder',
  'pre order',
  '"available":true',
  '"orderable":true',
  '"inStock":true',
  'data-available="true"',
];

// Signals that an item is NOT buyable. Checked first; a match forces
// "unavailable" even if an in-stock word also appears on the page.
const DEFAULT_OUT_OF_STOCK = [
  'sold out',
  'soldout',
  'out of stock',
  'coming soon',
  'notify me',
  'email when available',
  'currently unavailable',
  '"available":false',
  '"orderable":false',
];

// ---------------------------------------------------------------------------
// Small logger
// ---------------------------------------------------------------------------
const ts = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const log = {
  info: (...a) => console.log(`[${ts()}]`, ...a),
  warn: (...a) => console.warn(`[${ts()}] WARN`, ...a),
  err: (...a) => console.error(`[${ts()}] ERROR`, ...a),
  hit: (...a) => console.log(`[${ts()}] \x07`, ...a), // \x07 = terminal bell
};

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
async function loadConfig() {
  let raw;
  try {
    raw = await readFile(CONFIG_PATH, 'utf8');
  } catch {
    log.err(
      `No config file at ${CONFIG_PATH}.\n` +
        `Copy config.example.json to config.json and edit it.`
    );
    process.exit(1);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    log.err(`config file is not valid JSON: ${e.message}`);
    process.exit(1);
  }
  const cfg = { ...DEFAULT_CONFIG, ...parsed };
  cfg.alerts = parsed.alerts || {};
  if (!Array.isArray(cfg.targets) || cfg.targets.length === 0) {
    log.err('config.targets must be a non-empty array of { name, url }.');
    process.exit(1);
  }
  cfg.targets = cfg.targets.map((t, i) => ({
    name: t.name || `target-${i + 1}`,
    url: t.url,
    inStock: t.inStock || DEFAULT_IN_STOCK,
    outOfStock: t.outOfStock || DEFAULT_OUT_OF_STOCK,
    // Optional: only treat the page as relevant if it also contains this text
    // (e.g. the product name) — guards against matching unrelated widgets.
    mustContain: t.mustContain || null,
  }));
  return cfg;
}

// ---------------------------------------------------------------------------
// Availability check
// ---------------------------------------------------------------------------
async function checkTarget(cfg, target) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    cfg.requestTimeoutSeconds * 1000
  );
  let res;
  try {
    res = await fetch(target.url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': cfg.userAgent,
        Accept:
          'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
  } catch (e) {
    clearTimeout(timer);
    return { status: 'error', reason: `request failed: ${e.message}` };
  }
  clearTimeout(timer);

  if (res.status === 403 || res.status === 429) {
    return {
      status: 'blocked',
      reason: `HTTP ${res.status} (rate-limited or bot-blocked). Back off.`,
    };
  }
  if (!res.ok) {
    return { status: 'error', reason: `HTTP ${res.status}` };
  }

  const html = (await res.text()).toLowerCase();

  if (target.mustContain && !html.includes(target.mustContain.toLowerCase())) {
    return {
      status: 'error',
      reason: `page did not contain expected marker "${target.mustContain}" ` +
        `(page may be a captcha/queue or the URL changed)`,
    };
  }

  const outHit = target.outOfStock.find((s) => html.includes(s.toLowerCase()));
  const inHit = target.inStock.find((s) => html.includes(s.toLowerCase()));

  if (outHit && !inHit) return { status: 'unavailable', reason: outHit };
  if (inHit && !outHit) return { status: 'available', reason: inHit };
  if (inHit && outHit) {
    // Ambiguous: page has both. Treat out-of-stock as authoritative to avoid
    // false alarms, but surface it.
    return {
      status: 'unavailable',
      reason: `ambiguous (in:"${inHit}" out:"${outHit}") — treating as sold out`,
    };
  }
  return {
    status: 'unknown',
    reason: 'no in-stock or out-of-stock markers matched',
  };
}

// ---------------------------------------------------------------------------
// Notifiers
// ---------------------------------------------------------------------------
async function notifyConsole(_alerts, msg) {
  log.hit('ALERT:', msg.title, '->', msg.url);
}

async function notifyDesktop(_alerts, msg) {
  // Best-effort native notification; silently no-ops if the tool is absent.
  const tryCmd = (cmd, cmdArgs) =>
    new Promise((r) => {
      const p = spawn(cmd, cmdArgs, { stdio: 'ignore' });
      p.on('error', () => r(false));
      p.on('close', (code) => r(code === 0));
    });
  if (process.platform === 'darwin') {
    await tryCmd('osascript', [
      '-e',
      `display notification "${msg.title}" with title "Pokemon preorder LIVE" sound name "Ping"`,
    ]);
  } else if (process.platform === 'linux') {
    await tryCmd('notify-send', ['Pokemon preorder LIVE', msg.title]);
  }
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`webhook responded HTTP ${res.status}`);
  }
}

async function notifyDiscord(alerts, msg) {
  const url = alerts.discordWebhookUrl;
  if (!url) return;
  await postJson(url, {
    username: 'Pokemon Preorder Monitor',
    content:
      `**PREORDER / RESTOCK LIVE** — ${msg.title}\n` +
      `Buy it yourself now: ${msg.url}\n_(matched: ${msg.reason})_`,
  });
}

async function notifySlack(alerts, msg) {
  const url = alerts.slackWebhookUrl;
  if (!url) return;
  await postJson(url, {
    text:
      `:rotating_light: *PREORDER / RESTOCK LIVE* — ${msg.title}\n` +
      `Buy it yourself now: ${msg.url}\n_(matched: ${msg.reason})_`,
  });
}

async function notifyGenericWebhook(alerts, msg) {
  const url = alerts.webhookUrl;
  if (!url) return;
  await postJson(url, {
    event: 'preorder_available',
    title: msg.title,
    url: msg.url,
    matched: msg.reason,
    timestamp: new Date().toISOString(),
  });
}

// Ntfy.sh: dead-simple push to your phone with no account. Set ntfyTopic to a
// hard-to-guess topic string and subscribe in the ntfy app.
async function notifyNtfy(alerts, msg) {
  if (!alerts.ntfyTopic) return;
  const base = alerts.ntfyServer || 'https://ntfy.sh';
  const res = await fetch(`${base}/${encodeURIComponent(alerts.ntfyTopic)}`, {
    method: 'POST',
    headers: {
      Title: 'Pokemon preorder LIVE',
      Priority: 'urgent',
      Tags: 'rotating_light',
      Click: msg.url,
    },
    body: `${msg.title} — buy it yourself now`,
  });
  if (!res.ok) throw new Error(`ntfy responded HTTP ${res.status}`);
}

const NOTIFIERS = [
  notifyConsole,
  notifyDesktop,
  notifyDiscord,
  notifySlack,
  notifyGenericWebhook,
  notifyNtfy,
];

async function sendAlerts(cfg, msg) {
  await Promise.allSettled(
    NOTIFIERS.map(async (fn) => {
      try {
        await fn(cfg.alerts, msg);
      } catch (e) {
        log.warn(`alert channel ${fn.name} failed: ${e.message}`);
      }
    })
  );
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runOnce(cfg, state) {
  for (const target of cfg.targets) {
    const result = await checkTarget(cfg, target);
    const prev = state.get(target.name) || { status: null, lastAlert: 0 };

    if (result.status === 'available') {
      const now = Date.now();
      const reAlertMs = (cfg.reAlertAfterMinutes || 0) * 60_000;
      const isNewTransition = prev.status !== 'available';
      const isStaleReAlert =
        reAlertMs > 0 && now - prev.lastAlert >= reAlertMs;

      if (isNewTransition || isStaleReAlert) {
        log.hit(`AVAILABLE: ${target.name} (matched "${result.reason}")`);
        await sendAlerts(cfg, {
          title: target.name,
          url: target.url,
          reason: result.reason,
        });
        state.set(target.name, { status: 'available', lastAlert: now });
      } else {
        log.info(`${target.name}: still available (already alerted)`);
      }
    } else {
      const label = {
        unavailable: 'not yet',
        unknown: 'unknown state',
        blocked: 'BLOCKED',
        error: 'error',
      }[result.status];
      log.info(`${target.name}: ${label} — ${result.reason}`);
      // Preserve lastAlert so re-alert timing survives a transient dip.
      state.set(target.name, {
        status: result.status,
        lastAlert: prev.lastAlert,
      });
    }
  }
}

async function main() {
  const cfg = await loadConfig();

  if (TEST_ALERT) {
    log.info('Sending a test alert to every configured channel...');
    await sendAlerts(cfg, {
      title: 'TEST — Pokemon 30th Anniversary Elite Trainer Box',
      url: cfg.targets[0].url,
      reason: 'test-alert',
    });
    log.info('Done. Check your channels.');
    return;
  }

  log.info(
    `Monitoring ${cfg.targets.length} target(s) every ` +
      `~${cfg.pollIntervalSeconds}s (+0-${cfg.jitterSeconds}s jitter).`
  );
  log.info('This tool only WATCHES and ALERTS — it never buys for you.');

  const state = new Map();

  if (RUN_ONCE) {
    await runOnce(cfg, state);
    return;
  }

  // Continuous polling with jitter.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    await runOnce(cfg, state);
    const wait =
      cfg.pollIntervalSeconds * 1000 +
      Math.floor(Math.random() * cfg.jitterSeconds * 1000);
    await sleep(wait);
  }
}

main().catch((e) => {
  log.err(e.stack || e.message);
  process.exit(1);
});
