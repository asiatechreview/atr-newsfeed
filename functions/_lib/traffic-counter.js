import { classifyBot } from "./crawler-log.js";

const PUBLIC_HOST = "bulletin.asiatechreview.com";
const PAGE_PATHS = new Set(["/", "/index.html", "/share", "/share.html", "/longform", "/longform/", "/longform/index.html"]);
const SAFE_KEY = /^[A-Za-z0-9._:-]+$/;

// Bots, crawlers, link-preview fetchers, uptime monitors, and HTTP clients that
// must be excluded from human web page views.
const NON_HUMAN_UA_PATTERN = /(?:bot|crawler|spider|slurp|scraper|archiver|facebookexternalhit|facebot|twitterbot|linkedinbot|slackbot|telegrambot|whatsapp|discordbot|pinterest|redditbot|embedly|vkshare|skypeuripreview|preview|headlesschrome|phantomjs|puppeteer|playwright|selenium|curl|wget|python-requests|python-urllib|httpx|aiohttp|go-http-client|java\/|okhttp|axios|node-fetch|undici|libwww|feedfetcher|feedly|inoreader|newsblur|miniflux|freshrss|tt-rss|netnewswire|reeder|cloudflare-workers|cloudflare-healthchecks|uptime|pingdom|statuscake|datadog|newrelic|checkly|lighthouse|pagespeed|gtmetrix|semrush|ahrefs|mj12bot|dotbot|petalbot|yandex|duckduckbot|baiduspider|sogou|exabot|ia_archiver|archive\.org)/i;

const SELF_HOSTS = new Set(["bulletin.asiatechreview.com", "atr-newsfeed.pages.dev"]);

const initializedDbs = new WeakSet();
let cachedSalt = { day: "", value: "" };

export function classifyTrafficKind(pathname) {
  if (PAGE_PATHS.has(pathname)) return "page";
  if (pathname === "/rss.xml") return "rss";
  if (pathname === "/feed.json") return "feed_json";
  if (pathname === "/api/v1" || pathname.startsWith("/api/v1/")) return "api";
  return null;
}

export function isLikelyBot(request) {
  const ua = String(request?.headers?.get("user-agent") || "").trim();
  if (!ua) return true;
  if (classifyBot(ua)) return true;
  return NON_HUMAN_UA_PATTERN.test(ua);
}

export function isPrefetchRequest(request) {
  const purpose = [
    request?.headers?.get("purpose"),
    request?.headers?.get("sec-purpose"),
    request?.headers?.get("x-moz")
  ].filter(Boolean).join(" ").toLowerCase();
  return purpose.includes("prefetch") || purpose.includes("prerender");
}

export function shouldRecordTraffic(url, request, response, kind) {
  if (!kind) return false;
  if (url.hostname !== PUBLIC_HOST) return false;
  if (request.method !== "GET") return false;
  const status = Number(response?.status || 0);
  if (status < 200 || status >= 300) return false;

  if (kind === "page") {
    if (isPrefetchRequest(request)) return false;
    if (isLikelyBot(request)) return false;
  }
  return true;
}

export function normalizeReferrerHost(request) {
  const raw = String(request?.headers?.get("referer") || "").trim();
  if (!raw) return "Direct";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "Direct";
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (!host) return "Direct";
    if (SELF_HOSTS.has(host) || host.endsWith(".atr-newsfeed.pages.dev")) return null;
    return host.slice(0, 100);
  } catch {
    return "Direct";
  }
}

export function classifyClientDims(request, url) {
  const ua = String(request?.headers?.get("user-agent") || "");
  const secMobile = String(request?.headers?.get("sec-ch-ua-mobile") || "").trim();

  // Device
  let device = "Desktop";
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    device = "Tablet";
  } else if (secMobile === "?1" || /iPhone|iPod|Android.*Mobile|Windows Phone|BlackBerry|IEMobile|Opera Mini|\bMobile\b/i.test(ua)) {
    device = "Mobile";
  }

  // OS
  let os = "Other";
  if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Macintosh|Mac OS X/i.test(ua)) os = "macOS";
  else if (/Windows NT|Windows Phone/i.test(ua)) os = "Windows";
  else if (/Linux/i.test(ua)) os = "Linux";

  // Browser
  let browser = "Other";
  if (/Edg(?:A|iOS)?\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera\//i.test(ua)) browser = "Opera";
  else if (/SamsungBrowser\//i.test(ua)) browser = "Samsung Internet";
  else if (/Firefox\/|FxiOS\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\/|CriOS\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";

  // In-app webview vs regular browser
  let app = "Direct Browser";
  if (/Telegram/i.test(ua)) app = "Telegram";
  else if (/LinkedInApp/i.test(ua)) app = "LinkedIn";
  else if (/Instagram/i.test(ua)) app = "Instagram";
  else if (/FBAN|FBAV|FB_IAB/i.test(ua)) app = "Facebook";
  else if (/MicroMessenger/i.test(ua)) app = "WeChat";
  else if (/\bLine\//i.test(ua)) app = "LINE";
  else if (/Twitter|X-Client/i.test(ua)) app = "X / Twitter";

  // Entry type
  let entry = "Homepage";
  const pathname = url?.pathname || "/";
  if (pathname === "/share" || pathname === "/share.html") entry = "Share page";
  else if (pathname === "/longform" || pathname.startsWith("/longform/")) entry = "Longform";
  else if (url?.searchParams?.has("item")) entry = "Story link";

  return { device, os, browser, app, entry };
}

export async function ensureTrafficTables(env) {
  const db = env?.ATR_FEED_DB;
  if (!db) return;
  if (initializedDbs.has(db)) return;

  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS traffic_daily_totals (
        day TEXT NOT NULL,
        kind TEXT NOT NULL,
        hits INTEGER NOT NULL DEFAULT 0,
        uniques INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, kind)
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS traffic_daily_uniques (
        day TEXT NOT NULL,
        visitor_hash TEXT NOT NULL,
        PRIMARY KEY (day, visitor_hash)
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS traffic_daily_salts (
        day TEXT PRIMARY KEY,
        salt TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS traffic_daily_items (
        day TEXT NOT NULL,
        item_key TEXT NOT NULL,
        hits INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, item_key)
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS traffic_daily_dims (
        day TEXT NOT NULL,
        dim TEXT NOT NULL,
        value TEXT NOT NULL,
        hits INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, dim, value)
      )`
    )
  ]);

  initializedDbs.add(db);
}

export async function recordTrafficHit({ env, request, response, url, kind, resolvedItem = null }) {
  const db = env?.ATR_FEED_DB;
  if (!db) return;
  if (!shouldRecordTraffic(url, request, response, kind)) return;

  const day = new Date().toISOString().slice(0, 10);

  try {
    await ensureTrafficTables(env);

    // Feeds & API are tracked strictly in their own counters, never mixed into human page views.
    if (kind !== "page") {
      await db.prepare(
        `INSERT INTO traffic_daily_totals (day, kind, hits, uniques)
         VALUES (?, ?, 1, 0)
         ON CONFLICT(day, kind) DO UPDATE SET hits = hits + 1`
      ).bind(day, kind).run();
      return;
    }

    const visitorHash = await dailyVisitorHash(env, day, request);
    let isNewUnique = false;
    if (visitorHash) {
      const uniqRes = await db.prepare(
        `INSERT OR IGNORE INTO traffic_daily_uniques (day, visitor_hash)
         VALUES (?, ?)`
      ).bind(day, visitorHash).run();
      isNewUnique = Number(uniqRes?.meta?.changes || 0) > 0;
    }

    const statements = [
      db.prepare(
        `INSERT INTO traffic_daily_totals (day, kind, hits, uniques)
         VALUES (?, 'page', 1, ?)
         ON CONFLICT(day, kind) DO UPDATE SET
           hits = hits + 1,
           uniques = uniques + excluded.uniques`
      ).bind(day, isNewUnique ? 1 : 0)
    ];

    const cfCountry = String(request?.cf?.country || "").trim().toUpperCase();
    const country = /^[A-Z]{2}$/.test(cfCountry) ? cfCountry : "XX";
    statements.push(
      db.prepare(
        `INSERT INTO traffic_daily_dims (day, dim, value, hits)
         VALUES (?, 'country', ?, 1)
         ON CONFLICT(day, dim, value) DO UPDATE SET hits = hits + 1`
      ).bind(day, country)
    );

    const referrer = normalizeReferrerHost(request);
    if (referrer) {
      statements.push(
        db.prepare(
          `INSERT INTO traffic_daily_dims (day, dim, value, hits)
           VALUES (?, 'referrer', ?, 1)
           ON CONFLICT(day, dim, value) DO UPDATE SET hits = hits + 1`
        ).bind(day, referrer)
      );
    }

    const clientDims = classifyClientDims(request, url);
    for (const [dim, value] of Object.entries(clientDims)) {
      if (!value) continue;
      statements.push(
        db.prepare(
          `INSERT INTO traffic_daily_dims (day, dim, value, hits)
           VALUES (?, ?, ?, 1)
           ON CONFLICT(day, dim, value) DO UPDATE SET hits = hits + 1`
        ).bind(day, dim, value)
      );
    }

    const itemKey = resolvedItem ? String(resolvedItem.link_key || resolvedItem.id || "").trim().slice(0, 80) : "";
    if (itemKey && SAFE_KEY.test(itemKey)) {
      statements.push(
        db.prepare(
          `INSERT INTO traffic_daily_totals (day, kind, hits, uniques)
           VALUES (?, 'story', 1, 0)
           ON CONFLICT(day, kind) DO UPDATE SET hits = hits + 1`
        ).bind(day)
      );
      statements.push(
        db.prepare(
          `INSERT INTO traffic_daily_items (day, item_key, hits)
           VALUES (?, ?, 1)
           ON CONFLICT(day, item_key) DO UPDATE SET hits = hits + 1`
        ).bind(day, itemKey)
      );
    }

    await db.batch(statements);
  } catch {
    // Traffic counting must never affect page delivery.
  }
}

async function getDailySalt(env, day) {
  if (cachedSalt.day === day && cachedSalt.value) return cachedSalt.value;

  const db = env.ATR_FEED_DB;
  const generated = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  await db.prepare(
    `INSERT OR IGNORE INTO traffic_daily_salts (day, salt) VALUES (?, ?)`
  ).bind(day, generated).run();

  const row = await db.prepare(
    `SELECT salt FROM traffic_daily_salts WHERE day = ?`
  ).bind(day).first();

  const value = row?.salt || generated;
  cachedSalt = { day, value };
  return value;
}

async function dailyVisitorHash(env, day, request) {
  try {
    const ip = String(request?.headers?.get("cf-connecting-ip") || "").trim();
    const ua = String(request?.headers?.get("user-agent") || "").trim().slice(0, 200);
    if (!ip && !ua) return null;
    const salt = await getDailySalt(env, day);
    const input = new TextEncoder().encode(`${day}|${salt}|${ip}|${ua}`);
    const digest = await crypto.subtle.digest("SHA-256", input);
    return bytesToHex(new Uint8Array(digest).slice(0, 8));
  } catch {
    return null;
  }
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
