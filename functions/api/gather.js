import { getActor } from "../_lib/admin-auth.js";
import { istDateKey, readRecentGathers, runGather } from "../_lib/daily-gather.js";

// Admin web trigger & recent history for the Rapid Transit /gather command.
// Runs the same runGather() pipeline (Google Doc tabs + links), without posting
// to Telegram. Auth: admin session cookie or FEED_INGEST_TOKEN bearer.

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

export async function onRequestGet({ env, request }) {
  const actor = await getActor(env, request);
  if (!actor) return json({ error: "Unauthorized" }, 401);

  const url = new URL(request.url);
  const limit = Math.max(1, Math.min(20, Number(url.searchParams.get("limit")) || 5));

  try {
    const gathers = await readRecentGathers(env, limit);
    return json({ ok: true, gathers });
  } catch (error) {
    return json({ ok: false, error: String(error?.message || error).slice(0, 300) }, 500);
  }
}

export async function onRequestPost({ env, request }) {
  const actor = await getActor(env, request);
  if (!actor) return json({ error: "Unauthorized" }, 401);

  let body = {};
  try {
    body = await request.json();
  } catch {
    // Empty body means "today".
  }

  const raw = String(body.date || "today").trim();
  let date;
  if (raw === "today") date = istDateKey();
  else if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) date = raw;
  else return json({ error: "date must be 'today' or YYYY-MM-DD" }, 400);

  try {
    const summary = await runGather(env, {
      date,
      mode: "manual",
      source: "admin_ingest",
      actor: actor === "automation" ? "admin_ingest" : actor
    });
    return json({
      ok: true,
      date,
      items: (summary.dates || {})[date] || 0,
      links_read_back: summary.links_read_back ?? null,
      doc_id: summary.doc_id || null
    });
  } catch (error) {
    return json({ ok: false, error: String(error?.message || error).slice(0, 300) }, 500);
  }
}
