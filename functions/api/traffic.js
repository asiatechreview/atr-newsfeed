import { isAdmin } from "../_lib/admin-auth.js";
import { ensureTrafficTables } from "../_lib/traffic-counter.js";
import { STATIC_ITEMS } from "../_data/static-items.js";

const STATIC_BY_ID = new Map(
  STATIC_ITEMS.map((item) => [String(item.id || "").trim(), item])
);

// Admin-only: first-party server-side traffic stats recorded by _middleware.js.
export async function onRequestGet({ env, request }) {
  if (!(await isAdmin(env, request))) {
    return json({ error: "Unauthorized" }, 401);
  }

  const url = new URL(request.url);
  const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 7, 1), 90);

  const now = new Date();
  const to = now.toISOString().slice(0, 10);
  const fromDate = new Date(now.getTime() - (days - 1) * 864e5);
  const from = fromDate.toISOString().slice(0, 10);

  try {
    await ensureTrafficTables(env);
    const db = env.ATR_FEED_DB;

    const [totalsRes, itemsRes, countriesRes, referrersRes, clientDimsRes] = await Promise.all([
      db.prepare(
        `SELECT day, kind, hits, uniques
         FROM traffic_daily_totals
         WHERE day >= ? AND day <= ?
         ORDER BY day ASC`
      ).bind(from, to).all(),
      db.prepare(
        `SELECT item_key, SUM(hits) AS hits
         FROM traffic_daily_items
         WHERE day >= ? AND day <= ?
         GROUP BY item_key
         ORDER BY hits DESC
         LIMIT 15`
      ).bind(from, to).all(),
      db.prepare(
        `SELECT value, SUM(hits) AS hits
         FROM traffic_daily_dims
         WHERE dim = 'country' AND day >= ? AND day <= ?
         GROUP BY value
         ORDER BY hits DESC
         LIMIT 10`
      ).bind(from, to).all(),
      db.prepare(
        `SELECT value, SUM(hits) AS hits
         FROM traffic_daily_dims
         WHERE dim = 'referrer' AND day >= ? AND day <= ?
         GROUP BY value
         ORDER BY hits DESC
         LIMIT 10`
      ).bind(from, to).all(),
      db.prepare(
        `SELECT dim, value, SUM(hits) AS hits
         FROM traffic_daily_dims
         WHERE dim IN ('device', 'os', 'browser', 'app', 'entry') AND day >= ? AND day <= ?
         GROUP BY dim, value
         ORDER BY hits DESC`
      ).bind(from, to).all()
    ]);

    const byDay = new Map();
    const totals = {
      pageViews: 0,
      dailyUniques: 0,
      storyOpens: 0,
      rssHits: 0,
      feedJsonHits: 0,
      apiHits: 0
    };

    for (const row of totalsRes.results || []) {
      const date = row.day;
      if (!byDay.has(date)) {
        byDay.set(date, {
          date,
          pageViews: 0,
          uniques: 0,
          storyOpens: 0,
          rssHits: 0,
          feedJsonHits: 0,
          apiHits: 0
        });
      }
      const entry = byDay.get(date);
      const hits = Number(row.hits || 0);
      const uniques = Number(row.uniques || 0);

      if (row.kind === "page") {
        entry.pageViews += hits;
        entry.uniques += uniques;
        totals.pageViews += hits;
        totals.dailyUniques += uniques;
      } else if (row.kind === "story") {
        entry.storyOpens += hits;
        totals.storyOpens += hits;
      } else if (row.kind === "rss") {
        entry.rssHits += hits;
        totals.rssHits += hits;
      } else if (row.kind === "feed_json") {
        entry.feedJsonHits += hits;
        totals.feedJsonHits += hits;
      } else if (row.kind === "api") {
        entry.apiHits += hits;
        totals.apiHits += hits;
      }
    }

    const daily = Array.from(byDay.values()).sort((a, b) => a.date.localeCompare(b.date));
    const topStories = await enrichStories(db, itemsRes.results || []);

    const countries = {};
    for (const row of countriesRes.results || []) {
      countries[row.value || "XX"] = Number(row.hits || 0);
    }

    const referrers = {};
    for (const row of referrersRes.results || []) {
      referrers[row.value || "Direct"] = Number(row.hits || 0);
    }

    const devices = {};
    const os = {};
    const browsers = {};
    const apps = {};
    const entries = {};
    for (const row of clientDimsRes.results || []) {
      const hits = Number(row.hits || 0);
      if (!hits) continue;
      if (row.dim === "device") devices[row.value || "Desktop"] = hits;
      else if (row.dim === "os") os[row.value || "Other"] = hits;
      else if (row.dim === "browser") browsers[row.value || "Other"] = hits;
      else if (row.dim === "app") apps[row.value || "Direct Browser"] = hits;
      else if (row.dim === "entry") entries[row.value || "Homepage"] = hits;
    }

    return json({
      type: "atr_bulletin_server_traffic",
      generated_at: new Date().toISOString(),
      window: { days, from, to },
      totals,
      daily,
      topStories,
      breakdowns: {
        countries,
        referrers,
        devices,
        os,
        browsers,
        apps,
        entries,
        feeds: {
          "RSS (/rss.xml)": totals.rssHits,
          "JSON (/feed.json)": totals.feedJsonHits,
          "API (/api/v1/*)": totals.apiHits
        }
      },
      note: "First-party server-side counts on bulletin.asiatechreview.com. Excludes known bots, link-preview fetchers, and health checks. No cookies, raw IPs, or raw User-Agent strings stored; daily unique hashes expire after 2 days."
    });
  } catch (error) {
    console.error("traffic stats query failed:", error?.message || error);
    return json({ error: "Failed to load traffic stats" }, 500);
  }
}

async function enrichStories(db, rows) {
  if (!rows.length) return [];

  const keys = rows.map((row) => String(row.item_key || "").trim()).filter(Boolean);
  const numericIds = keys.filter((k) => /^\d+$/.test(k)).map((k) => Number(k));
  const linkKeys = keys.filter((k) => !/^\d+$/.test(k));

  const byKey = new Map();

  if (linkKeys.length) {
    const placeholders = linkKeys.map(() => "?").join(", ");
    const res = await db.prepare(
      `SELECT id, link_key, headline, source_name, source_url
       FROM feed_items
       WHERE link_key IN (${placeholders})`
    ).bind(...linkKeys).all();
    for (const item of res.results || []) {
      if (item.link_key) byKey.set(String(item.link_key), item);
      if (item.id != null) byKey.set(String(item.id), item);
    }
  }

  if (numericIds.length) {
    const placeholders = numericIds.map(() => "?").join(", ");
    const res = await db.prepare(
      `SELECT id, link_key, headline, source_name, source_url
       FROM feed_items
       WHERE id IN (${placeholders})`
    ).bind(...numericIds).all();
    for (const item of res.results || []) {
      if (item.id != null) byKey.set(String(item.id), item);
      if (item.link_key) byKey.set(String(item.link_key), item);
    }
  }

  return rows.map((row) => {
    const key = String(row.item_key || "");
    const item = byKey.get(key) || STATIC_BY_ID.get(key) || null;
    return {
      itemKey: key,
      hits: Number(row.hits || 0),
      headline: item?.headline || item?.title || `Story ${key}`,
      sourceName: item?.source_name || item?.source || "",
      sourceUrl: item?.source_url || item?.url || ""
    };
  });
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}
