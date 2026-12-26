const initializedDbs = new WeakSet();

export async function ensureFollowsColumn(env) {
  const db = env?.ATR_FEED_DB;
  if (!db) return;
  if (initializedDbs.has(db)) return;

  try {
    await db.prepare("ALTER TABLE feed_items ADD COLUMN follows_item_id INTEGER").run();
  } catch {
    // D1 throws once the column already exists.
  }

  try {
    await db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_feed_items_follows_item_id ON feed_items (follows_item_id)"
    ).run();
  } catch {
    // Ignore if index creation fails on an older schema snapshot.
  }

  initializedDbs.add(db);
}

function summarizeLink(row) {
  if (!row) return null;
  return {
    id: row.id,
    link_key: row.link_key || null,
    headline: row.headline || "",
    published_at: row.published_at || null
  };
}

// Attaches `earlier_story` and `follow_ups` onto each item in-place using at
// most two lightweight batched queries. Fails silently so story links can
// never disrupt the public feed.
export async function attachStoryLinks(env, items) {
  const db = env?.ATR_FEED_DB;
  if (!db || !Array.isArray(items) || !items.length) return items;

  for (const item of items) {
    if (item.follows_item_id === undefined) item.follows_item_id = null;
    item.earlier_story = null;
    item.follow_ups = [];
  }

  try {
    await ensureFollowsColumn(env);

    const byId = new Map();
    for (const item of items) {
      if (item?.id != null) byId.set(String(item.id), item);
    }

    // Fetch all published rows that point to an earlier story (sparse manual
    // links only — avoids SQLite parameter limits on large feed windows).
    const linksRes = await db.prepare(
      `SELECT id, link_key, headline, published_at, follows_item_id
       FROM feed_items
       WHERE status = 'published' AND follows_item_id IS NOT NULL
       ORDER BY published_at ASC, id ASC`
    ).all();

    const followUpsByTarget = new Map();
    for (const row of linksRes.results || []) {
      const targetKey = String(row.follows_item_id);
      if (!followUpsByTarget.has(targetKey)) followUpsByTarget.set(targetKey, []);
      followUpsByTarget.get(targetKey).push(summarizeLink(row));
    }

    // Collect any `follows_item_id` targets not already in `items` (e.g. older
    // stories outside the current page window).
    const missingIds = [];
    const seenMissing = new Set();
    for (const item of items) {
      const raw = item?.follows_item_id;
      if (raw == null || raw === "") continue;
      const key = String(raw);
      if (byId.has(key) || seenMissing.has(key)) continue;
      const n = Number(key);
      if (!Number.isInteger(n) || n <= 0) continue;
      seenMissing.add(key);
      missingIds.push(n);
    }

    const extraTargets = new Map();
    if (missingIds.length) {
      for (let i = 0; i < missingIds.length; i += 90) {
        const chunk = missingIds.slice(i, i + 90);
        const placeholders = chunk.map(() => "?").join(", ");
        const res = await db.prepare(
          `SELECT id, link_key, headline, published_at, status
           FROM feed_items
           WHERE id IN (${placeholders}) AND status = 'published'`
        ).bind(...chunk).all();
        for (const row of res.results || []) {
          extraTargets.set(String(row.id), row);
        }
      }
    }

    for (const item of items) {
      const myKey = String(item.id);
      const followUps = followUpsByTarget.get(myKey);
      if (followUps?.length) item.follow_ups = followUps;

      const targetId = item.follows_item_id;
      if (targetId != null && targetId !== "") {
        const tKey = String(targetId);
        const inMemory = byId.get(tKey);
        const target = (inMemory && (inMemory.status === undefined || inMemory.status === "published"))
          ? inMemory
          : extraTargets.get(tKey) || null;
        if (target) {
          item.earlier_story = summarizeLink(target);
        }
      }
    }
  } catch {
    // Keep defaults (null / []) if anything goes wrong.
  }

  return items;
}

export async function validateFollowsTarget(env, itemId, rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === "" || rawValue === 0 || rawValue === "0") {
    return { ok: true, value: null };
  }

  const targetId = Number(rawValue);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return { ok: false, error: "follows_item_id must be a positive integer or null" };
  }

  const selfId = Number(itemId);
  if (Number.isInteger(selfId) && targetId === selfId) {
    return { ok: false, error: "A story cannot link to itself" };
  }

  await ensureFollowsColumn(env);
  const target = await env.ATR_FEED_DB.prepare(
    "SELECT id, status, follows_item_id FROM feed_items WHERE id = ?"
  ).bind(targetId).first();

  if (!target || target.status !== "published") {
    return { ok: false, error: "Linked earlier story must be an existing published item" };
  }

  if (Number.isInteger(selfId) && Number(target.follows_item_id) === selfId) {
    return { ok: false, error: "Cannot create a circular story link" };
  }

  return { ok: true, value: targetId };
}
