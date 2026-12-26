export const MAX_EARLIER_LINKS = 3;

const initializedDbs = new WeakSet();

export async function ensureStoryLinksSchema(env) {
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

  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS story_links (
        story_id INTEGER NOT NULL,
        related_story_id INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        PRIMARY KEY (story_id, related_story_id)
      )`
    ).run();
    await db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_story_links_related ON story_links (related_story_id)"
    ).run();
    initializedDbs.add(db);
  } catch {
    // Best-effort schema init; calling paths handle missing table gracefully.
  }
}

// Keep alias so existing callers importing ensureFollowsColumn keep working.
export const ensureFollowsColumn = ensureStoryLinksSchema;

function summarizeLink(row) {
  if (!row) return null;
  return {
    id: row.id,
    link_key: row.link_key || null,
    headline: row.headline || "",
    published_at: row.published_at || null
  };
}

function compareChronological(a, b) {
  const ta = new Date(a?.published_at || 0).getTime() || 0;
  const tb = new Date(b?.published_at || 0).getTime() || 0;
  if (ta !== tb) return ta - tb;
  return Number(a?.id || 0) - Number(b?.id || 0);
}

// Attaches `earlier_story_ids`, `earlier_stories`, `earlier_story`, and
// `follow_ups` onto each item in-place using compact batched queries.
// Fails silently so story links can never disrupt the public feed.
export async function attachStoryLinks(env, items) {
  const db = env?.ATR_FEED_DB;
  if (!db || !Array.isArray(items) || !items.length) return items;

  for (const item of items) {
    if (item.follows_item_id === undefined) item.follows_item_id = null;
    item.earlier_story_ids = [];
    item.earlier_stories = [];
    item.earlier_story = null;
    item.follow_ups = [];
  }

  try {
    await ensureStoryLinksSchema(env);

    const byId = new Map();
    for (const item of items) {
      if (item?.id != null) byId.set(String(item.id), item);
    }

    // Load all manual link edges (sparse table — avoids SQLite IN() limits).
    const linksRes = await db.prepare(
      `SELECT l.story_id, l.related_story_id,
              s.link_key AS story_link_key, s.headline AS story_headline,
              s.published_at AS story_published_at, s.status AS story_status,
              r.link_key AS related_link_key, r.headline AS related_headline,
              r.published_at AS related_published_at, r.status AS related_status
       FROM story_links l
       LEFT JOIN feed_items s ON s.id = l.story_id
       LEFT JOIN feed_items r ON r.id = l.related_story_id`
    ).all();

    const earlierByStory = new Map();
    const followUpsByTarget = new Map();
    const hasJoinRowForStory = new Set();

    for (const row of linksRes.results || []) {
      const sKey = String(row.story_id);
      const rKey = String(row.related_story_id);
      hasJoinRowForStory.add(sKey);

      if (row.related_status === "published") {
        if (!earlierByStory.has(sKey)) earlierByStory.set(sKey, []);
        earlierByStory.get(sKey).push(summarizeLink({
          id: row.related_story_id,
          link_key: row.related_link_key,
          headline: row.related_headline,
          published_at: row.related_published_at
        }));
      }

      if (row.story_status === "published") {
        if (!followUpsByTarget.has(rKey)) followUpsByTarget.set(rKey, []);
        followUpsByTarget.get(rKey).push(summarizeLink({
          id: row.story_id,
          link_key: row.story_link_key,
          headline: row.story_headline,
          published_at: row.story_published_at
        }));
      }
    }

    // Fall back to legacy single `follows_item_id` if a row was set before
    // `story_links` existed and isn't present in `story_links`.
    const missingLegacyIds = [];
    const seenMissing = new Set();
    for (const item of items) {
      const myKey = String(item.id);
      if (hasJoinRowForStory.has(myKey)) continue;
      const legacyId = item.follows_item_id;
      if (legacyId == null || legacyId === "") continue;
      const lKey = String(legacyId);
      if (!byId.has(lKey) && !seenMissing.has(lKey)) {
        const n = Number(lKey);
        if (Number.isInteger(n) && n > 0) {
          seenMissing.add(lKey);
          missingLegacyIds.push(n);
        }
      }
    }

    const extraTargets = new Map();
    if (missingLegacyIds.length) {
      for (let i = 0; i < missingLegacyIds.length; i += 90) {
        const chunk = missingLegacyIds.slice(i, i + 90);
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
      let earlierList = earlierByStory.get(myKey) || [];

      if (!hasJoinRowForStory.has(myKey) && item.follows_item_id != null && item.follows_item_id !== "") {
        const tKey = String(item.follows_item_id);
        const inMemory = byId.get(tKey);
        const target = (inMemory && (inMemory.status === undefined || inMemory.status === "published"))
          ? inMemory
          : extraTargets.get(tKey) || null;
        if (target) {
          earlierList = [summarizeLink(target)];
        }
      }

      earlierList.sort(compareChronological);
      const followUps = (followUpsByTarget.get(myKey) || []).sort(compareChronological);

      item.earlier_stories = earlierList;
      item.earlier_story_ids = earlierList.map((entry) => Number(entry.id)).filter((n) => Number.isInteger(n) && n > 0);
      item.earlier_story = earlierList[0] || null;
      item.follows_item_id = item.earlier_story_ids[0] ?? null;
      item.follow_ups = followUps;
    }
  } catch {
    // Keep empty defaults if anything goes wrong.
  }

  return items;
}

export async function validateEarlierLinks(env, itemId, rawValue) {
  let list = [];
  if (rawValue === null || rawValue === undefined || rawValue === "" || rawValue === 0 || rawValue === "0") {
    return { ok: true, value: [] };
  }
  if (Array.isArray(rawValue)) {
    list = rawValue;
  } else {
    list = [rawValue];
  }

  const selfId = Number(itemId);
  const uniqueIds = [];
  const seen = new Set();

  for (const entry of list) {
    if (entry === null || entry === undefined || entry === "") continue;
    const targetId = Number(entry);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      return { ok: false, error: "Each linked story ID must be a positive integer" };
    }
    if (Number.isInteger(selfId) && targetId === selfId) {
      return { ok: false, error: "A story cannot link to itself" };
    }
    if (!seen.has(targetId)) {
      seen.add(targetId);
      uniqueIds.push(targetId);
    }
  }

  if (uniqueIds.length > MAX_EARLIER_LINKS) {
    return { ok: false, error: `You can link up to ${MAX_EARLIER_LINKS} earlier stories` };
  }

  if (!uniqueIds.length) {
    return { ok: true, value: [] };
  }

  await ensureStoryLinksSchema(env);
  const db = env.ATR_FEED_DB;
  const placeholders = uniqueIds.map(() => "?").join(", ");

  const targetRes = await db.prepare(
    `SELECT id, status, follows_item_id FROM feed_items WHERE id IN (${placeholders})`
  ).bind(...uniqueIds).all();

  const targetMap = new Map((targetRes.results || []).map((row) => [Number(row.id), row]));
  for (const targetId of uniqueIds) {
    const row = targetMap.get(targetId);
    if (!row || row.status !== "published") {
      return { ok: false, error: "All linked earlier stories must be existing published items" };
    }
    if (Number.isInteger(selfId) && Number(row.follows_item_id) === selfId) {
      return { ok: false, error: "Cannot create a circular story link" };
    }
  }

  // Also check reverse edges in story_links to prevent 2-node cycles.
  if (Number.isInteger(selfId)) {
    const cycleRes = await db.prepare(
      `SELECT story_id FROM story_links WHERE related_story_id = ? AND story_id IN (${placeholders})`
    ).bind(selfId, ...uniqueIds).all();
    if ((cycleRes.results || []).length > 0) {
      return { ok: false, error: "Cannot create a circular story link" };
    }
  }

  return { ok: true, value: uniqueIds };
}

export async function saveStoryLinks(env, itemId, relatedIds) {
  await ensureStoryLinksSchema(env);
  const db = env.ATR_FEED_DB;
  const storyId = Number(itemId);
  const statements = [
    db.prepare("DELETE FROM story_links WHERE story_id = ?").bind(storyId)
  ];
  for (const relatedId of relatedIds) {
    statements.push(
      db.prepare(
        "INSERT OR IGNORE INTO story_links (story_id, related_story_id) VALUES (?, ?)"
      ).bind(storyId, Number(relatedId))
    );
  }
  await db.batch(statements);
}

// Legacy single-ID validator kept for compatibility with existing callers/tests.
export async function validateFollowsTarget(env, itemId, rawValue) {
  const result = await validateEarlierLinks(env, itemId, rawValue);
  if (!result.ok) return result;
  return { ok: true, value: result.value[0] ?? null };
}
