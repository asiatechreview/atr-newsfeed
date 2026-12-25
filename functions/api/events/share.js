import { writeOperationalEvent } from "../../_lib/operational-log.js";
import { STATIC_ITEMS } from "../../_data/static-items.js";

const STATIC_IDS = new Set(STATIC_ITEMS.map((item) => String(item.id || "").trim()).filter(Boolean));
const SAFE_KEY = /^[A-Za-z0-9._:-]+$/;

// Public, silent beacon from the share button. No cookies, no identifiers —
// just an aggregate copy count per item. Failures never affect the reader.
export async function onRequestPost({ env, request }) {
  try {
    const body = await request.json().catch(() => ({}));
    const itemId = String(body.id || "").trim().slice(0, 80);
    const linkKey = String(body.link_key || "").trim().slice(0, 40);
    if (!itemId && !linkKey) return json({ ok: false }, 400);
    if ((itemId && !SAFE_KEY.test(itemId)) || (linkKey && !SAFE_KEY.test(linkKey))) {
      return json({ ok: false }, 400);
    }

    const exists = await itemExists(env, itemId, linkKey);
    if (!exists) return json({ ok: true });

    await writeOperationalEvent(env, request, {
      workflow: "share",
      action: "copy",
      status: "success",
      severity: "info",
      item_id: itemId || linkKey,
      message: "Share link copied.",
      details: { link_key: linkKey || null }
    });
    return json({ ok: true });
  } catch {
    return json({ ok: true });
  }
}

async function itemExists(env, itemId, linkKey) {
  if (itemId && STATIC_IDS.has(itemId)) return true;
  if (!env?.ATR_FEED_DB) return false;
  if (itemId && /^\d+$/.test(itemId)) {
    const row = await env.ATR_FEED_DB.prepare(
      "SELECT 1 FROM feed_items WHERE id = ? AND status = 'published' LIMIT 1"
    ).bind(Number(itemId)).first();
    if (row) return true;
  }
  if (linkKey) {
    const row = await env.ATR_FEED_DB.prepare(
      "SELECT 1 FROM feed_items WHERE link_key = ? AND status = 'published' LIMIT 1"
    ).bind(linkKey).first();
    if (row) return true;
  }
  return false;
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}
