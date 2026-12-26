import { getActor } from "../../_lib/admin-auth.js";
import { classifyStoriesBatch, hasGeminiKey } from "../../_lib/qwen-assist.js";
import { writeOperationalEvent } from "../../_lib/operational-log.js";

// Admin-only batch endpoint to classify recent "Other news" (or uncategorised)
// published items using Google Gemini (gemini-helium). Never overwrites existing
// non-"Other news" categories or manually set countries.

const DEFAULT_DAYS = 45;
const MAX_DAYS = 90;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 15;

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

function cutoffIso(days) {
  return new Date(Date.now() - days * 864e5).toISOString();
}

function clampDays(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_DAYS;
  return Math.max(1, Math.min(MAX_DAYS, Math.round(n)));
}

function clampLimit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(MAX_LIMIT, Math.round(n)));
}

function sanitizeSkipIds(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 500);
}

const PENDING_WHERE = `status = 'published'
  AND published_at >= ?
  AND (
    category IS NULL OR trim(category) = '' OR lower(trim(category)) = 'other news'
    OR country IS NULL OR trim(country) = ''
  )`;

async function countPending(db, cutoff, skipIds = []) {
  if (!skipIds.length) {
    const row = await db.prepare(
      `SELECT COUNT(*) AS c
       FROM feed_items
       WHERE ${PENDING_WHERE}`
    ).bind(cutoff).first();
    return Number(row?.c || 0);
  }
  const placeholders = skipIds.map(() => "?").join(", ");
  const row = await db.prepare(
    `SELECT COUNT(*) AS c
     FROM feed_items
     WHERE ${PENDING_WHERE}
       AND id NOT IN (${placeholders})`
  ).bind(cutoff, ...skipIds).first();
  return Number(row?.c || 0);
}

export async function onRequestGet({ env, request }) {
  const actor = await getActor(env, request);
  if (!actor) return json({ error: "Unauthorized" }, 401);

  const url = new URL(request.url);
  const days = clampDays(url.searchParams.get("days"));
  const cutoff = cutoffIso(days);

  try {
    const pending = await countPending(env.ATR_FEED_DB, cutoff);
    return json({ ok: true, days, cutoff, pending });
  } catch (error) {
    return json({ ok: false, error: String(error?.message || error).slice(0, 200) }, 500);
  }
}

export async function onRequestPost({ env, request }) {
  const actor = await getActor(env, request);
  if (!actor) return json({ error: "Unauthorized" }, 401);

  if (!hasGeminiKey(env)) {
    return json({ ok: false, error: "GEMINI_API_KEY is not configured in Cloudflare Pages." }, 503);
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    // Use defaults.
  }

  const days = clampDays(body.days);
  const limit = clampLimit(body.limit);
  const offset = Math.max(0, Math.min(2000, Math.round(Number(body.offset) || 0)));
  const dryRun = body.dry_run === true;
  const skipIds = sanitizeSkipIds(body.skip_ids);
  const cutoff = cutoffIso(days);
  const db = env.ATR_FEED_DB;

  try {
    let rows;
    if (dryRun) {
      const res = await db.prepare(
        `SELECT id, headline, blurb, category, country, published_at
         FROM feed_items
         WHERE ${PENDING_WHERE}
         ORDER BY published_at DESC, id DESC
         LIMIT ? OFFSET ?`
      ).bind(cutoff, limit, offset).all();
      rows = res.results || [];
    } else if (skipIds.length) {
      const placeholders = skipIds.map(() => "?").join(", ");
      const res = await db.prepare(
        `SELECT id, headline, blurb, category, country, published_at
         FROM feed_items
         WHERE ${PENDING_WHERE}
           AND id NOT IN (${placeholders})
         ORDER BY published_at DESC, id DESC
         LIMIT ?`
      ).bind(cutoff, ...skipIds, limit).all();
      rows = res.results || [];
    } else {
      const res = await db.prepare(
        `SELECT id, headline, blurb, category, country, published_at
         FROM feed_items
         WHERE ${PENDING_WHERE}
         ORDER BY published_at DESC, id DESC
         LIMIT ?`
      ).bind(cutoff, limit).all();
      rows = res.results || [];
    }

    const batchResults = rows.length ? await classifyStoriesBatch(env, rows) : new Map();

    const results = [];
    const newlySkippedIds = [];
    let updated = 0;

    for (const row of rows) {
      const id = Number(row.id);
      const oldCategory = String(row.category || "Other news").trim() || "Other news";
      const oldCountry = String(row.country || "").trim();
      const needsCategory = !row.category || !String(row.category).trim() || oldCategory.toLowerCase() === "other news";
      const needsCountry = !oldCountry;
      const classified = batchResults.get(id) || { category: "", country: "" };
      const nextCategory = needsCategory && classified.category && classified.category !== "Other news"
        ? classified.category
        : "";
      const nextCountry = needsCountry && classified.country ? classified.country : "";

      let changed = false;
      if (!dryRun && (nextCategory || nextCountry)) {
        const finalCategory = nextCategory || oldCategory;
        const finalCountry = nextCountry || oldCountry;
        await db.prepare(
          `UPDATE feed_items
           SET category = ?, country = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
           WHERE id = ?`
        ).bind(finalCategory, finalCountry, id).run();
        changed = true;
        updated += 1;
      }

      // Skip in subsequent batches if Gemini couldn't resolve remaining missing field(s)
      // (prevents looping forever on items that stay in "Other news").
      if ((needsCategory && !nextCategory) || (needsCountry && !nextCountry) || (!nextCategory && !nextCountry)) {
        newlySkippedIds.push(id);
      }

      results.push({
        id,
        headline: row.headline || "",
        old_category: oldCategory,
        new_category: nextCategory || oldCategory,
        old_country: oldCountry,
        new_country: nextCountry || oldCountry,
        changed: dryRun ? Boolean(nextCategory || nextCountry) : changed
      });
    }

    const nextSkipIds = dryRun ? skipIds : [...skipIds, ...newlySkippedIds];
    const remaining = dryRun
      ? Math.max(0, (await countPending(db, cutoff)) - (offset + rows.length))
      : await countPending(db, cutoff, nextSkipIds);

    if (!dryRun && updated > 0) {
      await writeOperationalEvent(env, request, {
        workflow: "bulletin_admin",
        action: "backfill_categories",
        status: "success",
        severity: "info",
        http_status: 200,
        message: `Gemini sorted ${updated}/${rows.length} 'Other news' items (last ${days}d).`,
        details: { actor, days, processed: rows.length, updated, remaining }
      });
    }

    return json({
      ok: true,
      dry_run: dryRun,
      days,
      processed: rows.length,
      updated,
      remaining,
      skip_ids: newlySkippedIds,
      results
    });
  } catch (error) {
    return json({ ok: false, error: String(error?.message || error).slice(0, 200) }, 500);
  }
}
