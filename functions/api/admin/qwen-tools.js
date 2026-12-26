import { getActor } from "../../_lib/admin-auth.js";
import { checkSemanticDuplicates, hasGeminiKey, runGemini, suggestTagsBatch } from "../../_lib/qwen-assist.js";
import { writeOperationalEvent } from "../../_lib/operational-log.js";

// Admin-only AI Tools endpoint (Gemini Helium) inside /admin.
// Groups:
//   1. Data cleanup & quality checks:
//      - audit_outlets    { days?, limit? }
//      - audit_headlines  { days?, limit? }
//      - backfill_tags    { days?, limit?, dry_run?, skip_ids? }
//   2. Editorial helpers:
//      - find_related     { item_id, days? }
//      - check_duplicates { headline, blurb, item_id? }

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

function clamp(raw, fallback, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function hostOf(rawUrl) {
  try {
    return new URL(String(rawUrl || "").trim()).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function extractJsonArray(text) {
  if (!text) return [];
  const s = String(text);
  const start = s.indexOf("[");
  const end = s.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(s.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function domainLooksSuspicious(domain, sourceName) {
  const d = String(domain || "").toLowerCase();
  const s = String(sourceName || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!d || !s) return true;
  const hostCore = d.split(".")[0].replace(/[^a-z0-9]/g, "");
  // Fast-pass obvious exact/substring matches so Qwen only checks uncertain rows.
  if (hostCore && (hostCore.includes(s) || s.includes(hostCore))) return false;
  // Common well-known abbreviations that never need flagging.
  const known = {
    "ft.com": ["ft", "financialtimes"],
    "wsj.com": ["wsj", "wallstreetjournal"],
    "scmp.com": ["scmp", "southchinamorningpost"],
    "economictimes.indiatimes.com": ["economictimes", "et"],
    "caixinglobal.com": ["caixin", "caixinglobal"],
    "nikkei.com": ["nikkei", "nikkeiasia"],
    "asia.nikkei.com": ["nikkei", "nikkeiasia"],
    "bloomberg.com": ["bloomberg"],
    "reuters.com": ["reuters"],
    "cnbc.com": ["cnbc"],
    "techcrunch.com": ["techcrunch"],
    "theinformation.com": ["theinformation", "information"],
    "kr-asia.com": ["krasia"],
    "technode.com": ["technode"],
    "straitstimes.com": ["straitstimes"],
    "channelnewsasia.com": ["cna", "channelnewsasia"],
    "nytimes.com": ["nyt", "nytimes", "newyorktimes"],
    "theverge.com": ["theverge", "verge"],
    "bbc.com": ["bbc"],
    "bbc.co.uk": ["bbc"],
    "aljazeera.com": ["aljazeera"],
    "wired.com": ["wired"],
    "arstechnica.com": ["arstechnica"],
    "x.com": ["x", "twitter"],
    "twitter.com": ["x", "twitter"]
  };
  const aliases = known[d];
  if (aliases && aliases.includes(s)) return false;
  return true;
}

const TAG_BACKFILL_STATE_KEY = "qwen_tag_backfill_state";

const EMPTY_TAGS_CONDITION = `(tags IS NULL OR trim(tags) = '' OR trim(tags) = '[]')`;

function parseScopeDays(raw) {
  if (raw === null || raw === undefined || raw === "") return 45;
  const str = String(raw).trim().toLowerCase();
  if (str === "all" || str === "0") return 0; // 0 = entire database
  const n = Number(str);
  if (!Number.isFinite(n) || n <= 0) return 45;
  return Math.max(1, Math.min(3650, Math.round(n)));
}

async function readTagBackfillState(db) {
  try {
    const row = await db.prepare(
      `SELECT value_json FROM site_content WHERE content_key = ?`
    ).bind(TAG_BACKFILL_STATE_KEY).first();
    if (!row?.value_json) return { skipped_ids: [], total_tagged: 0 };
    const parsed = JSON.parse(row.value_json);
    const skipped = Array.isArray(parsed?.skipped_ids)
      ? [...new Set(parsed.skipped_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
      : [];
    return {
      skipped_ids: skipped,
      total_tagged: Number(parsed?.total_tagged || 0)
    };
  } catch {
    return { skipped_ids: [], total_tagged: 0 };
  }
}

async function writeTagBackfillState(db, nextState, actor = "admin") {
  try {
    await db.prepare(
      `INSERT INTO site_content (content_key, value_json, updated_at, updated_by)
       VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), ?)
       ON CONFLICT(content_key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
         updated_by = excluded.updated_by`
    ).bind(TAG_BACKFILL_STATE_KEY, JSON.stringify(nextState), String(actor || "admin")).run();
  } catch {
    // Non-fatal: never block tag updates if state table write fails.
  }
}

async function getTagStats(db, days, skippedIds) {
  const skippedSet = new Set(skippedIds);
  const cutoff = days > 0 ? cutoffIso(days) : null;

  const emptyRes = cutoff
    ? await db.prepare(
        `SELECT id FROM feed_items
         WHERE status = 'published' AND published_at >= ? AND ${EMPTY_TAGS_CONDITION}`
      ).bind(cutoff).all()
    : await db.prepare(
        `SELECT id FROM feed_items
         WHERE status = 'published' AND ${EMPTY_TAGS_CONDITION}`
      ).all();

  const totalRes = cutoff
    ? await db.prepare(
        `SELECT COUNT(*) AS c FROM feed_items WHERE status = 'published' AND published_at >= ?`
      ).bind(cutoff).first()
    : await db.prepare(
        `SELECT COUNT(*) AS c FROM feed_items WHERE status = 'published'`
      ).first();

  const emptyIds = (emptyRes.results || []).map((r) => Number(r.id));
  let pending = 0;
  let skippedInScope = 0;
  for (const id of emptyIds) {
    if (skippedSet.has(id)) skippedInScope += 1;
    else pending += 1;
  }
  const totalPublished = Number(totalRes?.c || 0);
  const taggedCount = Math.max(0, totalPublished - emptyIds.length);
  return { pending, tagged_count: taggedCount, total_published: totalPublished, skipped_count: skippedInScope };
}

export async function onRequestGet({ env, request }) {
  const actor = await getActor(env, request);
  if (!actor) return json({ error: "Unauthorized" }, 401);

  const url = new URL(request.url);
  const days = parseScopeDays(url.searchParams.get("days"));

  try {
    const state = await readTagBackfillState(env.ATR_FEED_DB);
    const stats = await getTagStats(env.ATR_FEED_DB, days, state.skipped_ids);
    return json({
      ok: true,
      days,
      empty_tags_pending: stats.pending,
      tagged_count: stats.tagged_count,
      total_published: stats.total_published,
      skipped_count: stats.skipped_count
    });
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
    return json({ ok: false, error: "Invalid JSON" }, 400);
  }

  const action = String(body.action || "").trim();
  const db = env.ATR_FEED_DB;

  try {
    switch (action) {
      case "audit_outlets": {
        const days = clamp(body.days, 90, 1, 365);
        const cutoff = cutoffIso(days);
        const res = await db.prepare(
          `SELECT id, headline, source_name, source_url
           FROM feed_items
           WHERE status = 'published' AND published_at >= ?
           ORDER BY published_at DESC, id DESC
           LIMIT 500`
        ).bind(cutoff).all();
        const rows = res.results || [];
        const suspicious = rows
          .map((row) => ({ ...row, domain: hostOf(row.source_url) }))
          .filter((row) => row.domain && domainLooksSuspicious(row.domain, row.source_name))
          .slice(0, 40);

        if (!suspicious.length) {
          return json({ ok: true, checked: rows.length, suspicious: 0, flagged: [] });
        }

        const lines = suspicious
          .map((r) => `${r.id} | ${r.domain} | label="${r.source_name}"`)
          .join("\n");
        const system = `You audit outlet labels for ATR (Asia Tech Review). Each line is: id | domain | label="...".
Flag ONLY genuine mismatches where the label clearly names the WRONG publisher or company for that domain (for example ft.com labeled "Microsoft", or reuters.com labeled "Bloomberg").
Do NOT flag normal abbreviations, parent groups, or regional editions (e.g. wsj.com = WSJ, indiatimes.com = Economic Times, scmp.com = SCMP, asia.nikkei.com = Nikkei Asia, techinasia.com = Tech in Asia, moneycontrol.com = Moneycontrol, substack.com = newsletter author).
Output ONLY a JSON array of objects: [{"id":123,"suggested_label":"FT","reason":"ft.com is Financial Times"}]. Return [] if all look valid.`;
        const raw = await runGemini(env, system, lines, 768);
        const parsed = extractJsonArray(raw);
        const byId = new Map(suspicious.map((r) => [Number(r.id), r]));
        const flagged = [];
        for (const entry of parsed) {
          const id = Number(entry?.id);
          const item = byId.get(id);
          if (!item) continue;
          flagged.push({
            id,
            headline: item.headline || "",
            source_name: item.source_name || "",
            domain: item.domain,
            source_url: item.source_url || "",
            suggested_label: String(entry?.suggested_label || "").trim(),
            reason: String(entry?.reason || "Domain and label may not match").trim()
          });
        }
        return json({ ok: true, checked: rows.length, suspicious: suspicious.length, flagged });
      }

      case "audit_headlines": {
        const days = clamp(body.days, 30, 1, 90);
        const limit = clamp(body.limit, 25, 5, 40);
        const cutoff = cutoffIso(days);
        const res = await db.prepare(
          `SELECT id, headline, blurb
           FROM feed_items
           WHERE status = 'published' AND published_at >= ?
           ORDER BY published_at DESC, id DESC
           LIMIT ?`
        ).bind(cutoff, limit).all();
        const rows = res.results || [];
        if (!rows.length) return json({ ok: true, checked: 0, flagged: [] });

        const lines = rows
          .map((r) => `${r.id} | HEADLINE: ${r.headline || "(empty)"} | BLURB: ${String(r.blurb || "").slice(0, 180)}`)
          .join("\n");
        const system = `You audit headlines for ATR (Asia Tech Review). Flag ONLY headlines that are genuinely defective:
- empty, truncated, or cut off mid-sentence
- vague/clickbait ("You won't believe", "Big news")
- clearly contradicts or misses the core fact of the blurb
- trailing dangling preposition/conjunction or raw URL
Do NOT nitpick good, concise headlines.
Output ONLY a JSON array: [{"id":123,"reason":"short reason"}]. Return [] if all are fine.`;
        const raw = await runGemini(env, system, lines, 768);
        const parsed = extractJsonArray(raw);
        const byId = new Map(rows.map((r) => [Number(r.id), r]));
        const flagged = [];
        for (const entry of parsed) {
          const id = Number(entry?.id);
          const item = byId.get(id);
          if (!item) continue;
          flagged.push({
            id,
            headline: item.headline || "",
            reason: String(entry?.reason || "Headline may need review").trim()
          });
        }
        return json({ ok: true, checked: rows.length, flagged });
      }

      case "backfill_tags": {
        const days = parseScopeDays(body.days);
        const limit = clamp(body.limit, 10, 1, 15);
        const dryRun = body.dry_run === true;
        const cutoff = days > 0 ? cutoffIso(days) : null;

        const storedState = await readTagBackfillState(db);
        const persistedSkipSet = new Set(storedState.skipped_ids);
        const sessionSkipIds = Array.isArray(body.skip_ids)
          ? body.skip_ids.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0)
          : [];
        const skipSet = new Set([...persistedSkipSet, ...sessionSkipIds]);

        const allRes = cutoff
          ? await db.prepare(
              `SELECT id, headline, blurb, tags
               FROM feed_items
               WHERE status = 'published' AND published_at >= ? AND ${EMPTY_TAGS_CONDITION}
               ORDER BY published_at DESC, id DESC`
            ).bind(cutoff).all()
          : await db.prepare(
              `SELECT id, headline, blurb, tags
               FROM feed_items
               WHERE status = 'published' AND ${EMPTY_TAGS_CONDITION}
               ORDER BY published_at DESC, id DESC`
            ).all();

        const candidates = (allRes.results || []).filter((row) => !skipSet.has(Number(row.id)));
        const rows = candidates.slice(0, limit);

        const batchTags = rows.length ? await suggestTagsBatch(env, rows) : new Map();

        const results = [];
        const newlySkippedIds = [];
        let updated = 0;

        for (const row of rows) {
          const id = Number(row.id);
          const tags = (batchTags.get(id) || []).slice(0, 4);
          let changed = false;
          if (!dryRun && tags.length) {
            await db.prepare(
              `UPDATE feed_items SET tags = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`
            ).bind(JSON.stringify(tags), id).run();
            changed = true;
            updated += 1;
          }
          if (!tags.length) newlySkippedIds.push(id);
          results.push({
            id,
            headline: row.headline || "",
            tags,
            changed: dryRun ? tags.length > 0 : changed
          });
        }

        let nextSkippedIds = storedState.skipped_ids;
        if (!dryRun && (newlySkippedIds.length || updated > 0)) {
          nextSkippedIds = [...new Set([...storedState.skipped_ids, ...newlySkippedIds])];
          await writeTagBackfillState(db, {
            skipped_ids: nextSkippedIds,
            total_tagged: storedState.total_tagged + updated
          }, actor);
        }

        const stats = await getTagStats(db, days, dryRun ? [...skipSet, ...newlySkippedIds] : nextSkippedIds);

        if (!dryRun && updated > 0) {
          await writeOperationalEvent(env, request, {
            workflow: "bulletin_admin",
            action: "qwen_backfill_tags",
            status: "success",
            severity: "info",
            http_status: 200,
            message: `Gemini tagged ${updated}/${rows.length} items (${days > 0 ? `last ${days}d` : "all time"}).`,
            details: { actor, days, processed: rows.length, updated, remaining: stats.pending }
          });
        }

        return json({
          ok: true,
          dry_run: dryRun,
          days,
          processed: rows.length,
          updated,
          remaining: stats.pending,
          tagged_count: stats.tagged_count,
          total_published: stats.total_published,
          skipped_count: stats.skipped_count,
          skip_ids: newlySkippedIds,
          results
        });
      }

      case "reset_tag_skips": {
        await writeTagBackfillState(db, { skipped_ids: [], total_tagged: 0 }, actor);
        const days = parseScopeDays(body.days);
        const stats = await getTagStats(db, days, []);
        return json({
          ok: true,
          days,
          empty_tags_pending: stats.pending,
          tagged_count: stats.tagged_count,
          total_published: stats.total_published,
          skipped_count: stats.skipped_count
        });
      }

      case "find_related": {
        const itemId = Number(body.item_id);
        if (!Number.isInteger(itemId) || itemId <= 0) {
          return json({ ok: false, error: "Valid item_id is required" }, 400);
        }
        const days = clamp(body.days, 14, 1, 60);
        const target = await db.prepare(
          `SELECT id, headline, blurb, source_name, published_at FROM feed_items WHERE id = ? AND status = 'published'`
        ).bind(itemId).first();
        if (!target) return json({ ok: false, error: "Story not found" }, 404);

        const cutoff = new Date(new Date(target.published_at).getTime() - days * 864e5).toISOString();
        const candRes = await db.prepare(
          `SELECT id, headline, blurb, source_name, published_at
           FROM feed_items
           WHERE status = 'published' AND id != ? AND published_at >= ? AND published_at <= ?
           ORDER BY published_at DESC, id DESC
           LIMIT 50`
        ).bind(itemId, cutoff, target.published_at).all();
        const candidates = candRes.results || [];
        if (!candidates.length) return json({ ok: true, item: target, matches: [] });

        const lines = candidates
          .map((c) => `${c.id} | ${c.headline || ""} | ${String(c.blurb || "").slice(0, 160)}`)
          .join("\n");
        const system = `You find earlier context stories for ATR (Asia Tech Review) readers.
Given a TARGET story and earlier CANDIDATES, return ONLY candidates that are direct earlier chapters or the SAME specific event/thread (even if worded differently).
Do NOT return unrelated stories that merely share a broad country (China, US, India) or broad topic (AI, chips, robots).
Return at most 5 matches.
Output ONLY a JSON array: [{"id":123,"reason":"short reason"}]. Return [] if no genuine context link exists.`;
        const user = `TARGET: ${target.headline || ""} | ${String(target.blurb || "").slice(0, 400)}\n\nCANDIDATES:\n${lines}`;
        const raw = await runGemini(env, system, user, 640);
        const parsed = extractJsonArray(raw);
        const byId = new Map(candidates.map((c) => [Number(c.id), c]));
        const matches = [];
        for (const entry of parsed.slice(0, 5)) {
          const cid = Number(entry?.id);
          const cand = byId.get(cid);
          if (!cand) continue;
          matches.push({
            id: cid,
            headline: cand.headline || "",
            source_name: cand.source_name || "",
            published_at: cand.published_at || "",
            reason: String(entry?.reason || "Related development").trim()
          });
        }
        return json({ ok: true, item: target, checked: candidates.length, matches });
      }

      case "check_duplicates": {
        const headline = String(body.headline || "").trim();
        const blurb = String(body.blurb || "").trim();
        const excludeId = Number(body.item_id) || 0;
        if (!headline && !blurb) {
          return json({ ok: false, error: "Enter a headline or blurb to check" }, 400);
        }
        const candRes = await db.prepare(
          `SELECT id, headline, blurb, source_name, source_url, published_at
           FROM feed_items
           WHERE status = 'published' AND id != ?
           ORDER BY published_at DESC, id DESC
           LIMIT 40`
        ).bind(excludeId).all();
        const candidates = (candRes.results || []).map((row) => ({
          id: String(row.id),
          headline: row.headline || "",
          blurb: row.blurb || "",
          source_name: row.source_name || "",
          source_url: row.source_url || "",
          published_at: row.published_at || ""
        }));
        const ids = await checkSemanticDuplicates(env, headline, blurb, candidates);
        const matches = candidates.filter((c) => ids.includes(c.id));
        return json({ ok: true, checked: candidates.length, matches });
      }

      default:
        return json({ ok: false, error: `Unknown action: ${action}` }, 400);
    }
  } catch (error) {
    return json({ ok: false, error: String(error?.message || error).slice(0, 200) }, 500);
  }
}
