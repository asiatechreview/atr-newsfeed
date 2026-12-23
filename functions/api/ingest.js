import { getActor } from "../_lib/admin-auth.js";
import {
  cleanHeadlineOutput,
  cleanLabelInput,
  fallbackLabel,
  generateHeadline,
  hostOf,
  ingestItem,
  probableStoryMatches,
  resolveLabel,
  suppliedHeadlineLooksUsable
} from "./telegram/webhook.js";

// Admin web ingest: the same publish pipeline as the Rapid Transit Telegram
// bot (headline, outlet label, duplicate advisory, category, dedupe and
// operational logging all live in /api/items), but without any group message.
// Auth: admin session cookie or FEED_INGEST_TOKEN bearer.

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

export async function onRequestPost({ env, request }) {
  const actor = await getActor(env, request);
  if (!actor) return json({ error: "Unauthorized" }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const url = String(body.url || "").trim();
  const blurb = String(body.blurb || "").replace(/\s+/g, " ").trim();
  const title = cleanHeadlineOutput(body.title || body.headline || "");
  const force = body.force === true;

  if (!blurb) return json({ error: "A blurb is required." }, 400);
  if (!/^https?:\/\//i.test(url)) {
    return json({ error: "The URL must start with http:// or https://" }, 400);
  }
  if (title && !suppliedHeadlineLooksUsable(title)) {
    return json({ error: "That title doesn't look usable." }, 400);
  }

  let headline = title;
  if (!headline) {
    headline = await generateHeadline(env, blurb);
  }
  if (!headline) {
    return json({ error: "Couldn't generate a title — enter one manually." }, 422);
  }

  if (!force) {
    const matches = await probableStoryMatches(env, headline, blurb);
    if (matches.length) {
      return json({
        ok: false,
        duplicate: true,
        error: "Possible duplicate story",
        matches: matches.slice(0, 3).map((match) => ({
          id: match.id,
          headline: match.headline || "Untitled",
          source_name: match.source_name || "Unknown source",
          days_ago: match.days_ago
        }))
      }, 409);
    }
  }

  const domain = hostOf(url);
  const label = cleanLabelInput(body.label) || await resolveLabel(env, domain) || fallbackLabel(domain);

  const result = await ingestItem(env, request, {
    blurb,
    url,
    label,
    headline,
    postedBy: actor === "automation" ? "admin_ingest" : actor,
    postedVia: "admin_ingest"
  });

  if (!result.ok) {
    return json({ ok: false, error: result.detail || "Ingest failed", status: result.status || null }, 502);
  }

  return json({
    ok: true,
    duplicate: Boolean(result.duplicate),
    headline,
    label,
    item: result.item || null
  });
}
