import { clampLimit, filterItems, json, summarizeCollection, toPublicItem } from "../../_lib/public-api.js";
import { findFuzzyMatches, parseSearchTerms } from "../../_lib/search.js";
import { attachStoryLinks, ensureStoryLinksSchema } from "../../_lib/story-links.js";
import {
  balanceArchiveDates,
  loadSheetItems,
  loadStaticItems,
  mergeItems,
  rebalanceJulyArchiveDates,
  withHeadlines
} from "../items.js";

const SEARCH_LIMIT = 5000;
const SELECT = "id, headline, blurb, source_name, source_url, category, country, tags, telegram_message_id, published_at, created_at, link_key, follows_item_id";

export async function onRequestGet({ env, request }) {
  const url = new URL(request.url);
  const query = url.searchParams.get("q");
  const category = url.searchParams.get("category");
  const tag = url.searchParams.get("tag");
  const sort = url.searchParams.get("sort") === "date" ? "date" : "relevance";
  const limit = clampLimit(url.searchParams.get("limit"));
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);

  if (!query && !tag) {
    return json({
      error: "Missing q parameter",
      example: "/api/v1/search?q=AI"
    }, 400, 60);
  }

  const parsed = parseSearchTerms(query || "");

  let d1Items = [];
  if (env?.ATR_FEED_DB) {
    await ensureStoryLinksSchema(env);
    d1Items = await queryD1Published(env, { category, tag, sqlTerms: parsed.sqlTerms });
    await attachStoryLinks(env, d1Items);
  }

  let publicItems = buildPublicItems(d1Items, category);
  if (!publicItems.length) {
    const sheetItems = await loadSheetItems({ category });
    publicItems = withHeadlines(sheetItems).map(toPublicItem);
  }

  let filtered = filterItems(publicItems, { query, category, tag, sort });
  let fuzzy = false;
  let suggestion = null;

  // Typo-tolerance fallback: only fires when strict word-boundary search finds
  // zero matches and the query contains at least one word of length >= 4.
  if (!filtered.length && parsed.words.some((w) => w.length >= 4) && !parsed.phrases.length) {
    let corpusD1 = [];
    if (env?.ATR_FEED_DB) {
      corpusD1 = await queryD1Published(env, { category, tag, sqlTerms: [] });
      await attachStoryLinks(env, corpusD1);
    }
    const corpusItems = buildPublicItems(corpusD1, category);
    const corpusFilteredByTag = filterItems(corpusItems, { category, tag });
    const fuzzyResult = findFuzzyMatches(corpusFilteredByTag, query, { sort });
    if (fuzzyResult.items.length) {
      filtered = fuzzyResult.items;
      fuzzy = true;
      suggestion = fuzzyResult.suggestion;
    }
  }

  return json({
    ...summarizeCollection(filtered.slice(offset, offset + limit), request, limit, filtered.length, offset),
    query,
    tag,
    sort,
    fuzzy,
    suggestion
  });
}

async function queryD1Published(env, { category, tag, sqlTerms }) {
  const params = ["published"];
  const where = ["status = ?"];
  if (category) {
    where.push("category = ?");
    params.push(category);
  }
  if (tag) {
    where.push("LOWER(COALESCE(tags, '') || ',' || COALESCE(category, '')) LIKE ?");
    params.push(`%${tag.toLowerCase()}%`);
  }
  // Broad SQL pre-filter over text columns only (excludes noisy source_url);
  // exact word boundaries and headline-first ranking happen in JS below.
  for (const term of sqlTerms) {
    const useDotStrip = term === "us" || term === "uk" || term === "usa";
    const normCol = (col) => useDotStrip
      ? `REPLACE(LOWER(COALESCE(${col}, '')), '.', '')`
      : `LOWER(COALESCE(${col}, ''))`;
    where.push(`(
      ${normCol("headline")} LIKE ?
      OR ${normCol("blurb")} LIKE ?
      OR ${normCol("source_name")} LIKE ?
      OR ${normCol("country")} LIKE ?
      OR ${normCol("category")} LIKE ?
      OR ${normCol("tags")} LIKE ?
    )`);
    for (let i = 0; i < 6; i += 1) params.push(`%${term}%`);
  }

  const sql = `SELECT ${SELECT} FROM feed_items WHERE ${where.join(" AND ")} ORDER BY published_at DESC, id DESC LIMIT ?`;
  params.push(SEARCH_LIMIT);

  try {
    const result = await env.ATR_FEED_DB.prepare(sql).bind(...params).all();
    return result.results || [];
  } catch {
    return [];
  }
}

function buildPublicItems(d1Items, category) {
  const d1SourceUrls = new Set(d1Items.map((d1) => String(d1.source_url || "").toLowerCase()).filter(Boolean));
  const staticItems = loadStaticItems({ limit: SEARCH_LIMIT, category }).filter((item) => {
    if (!item?.source_url) return true;
    return !d1SourceUrls.has(String(item.source_url).toLowerCase());
  });
  const merged = balanceArchiveDates(rebalanceJulyArchiveDates(mergeItems(d1Items, staticItems)));
  return merged.length ? withHeadlines(merged).map(toPublicItem) : [];
}
