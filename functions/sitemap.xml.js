// Dynamic XML sitemap for bulletin.asiatechreview.com (replaces SPA HTML soft-404).
// Uses public top-level pages only and reads latest published_at from D1 when bound.

const BASE_URL = "https://bulletin.asiatechreview.com";

function xmlEscape(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function isoDateOnly(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

export async function onRequestGet({ env }) {
  let lastMod = "";
  try {
    if (env?.ATR_FEED_DB) {
      const row = await env.ATR_FEED_DB.prepare(
        "SELECT MAX(published_at) AS latest FROM feed_items WHERE status = 'published'"
      ).first();
      lastMod = isoDateOnly(row?.latest);
    }
  } catch {
    // Serve valid sitemap even if D1 lookup is temporarily unavailable.
  }

  const urls = [
    { loc: `${BASE_URL}/`, changefreq: "hourly", priority: "1.0", lastmod: lastMod },
    { loc: `${BASE_URL}/newsletters`, changefreq: "weekly", priority: "0.8", lastmod: lastMod },
    { loc: `${BASE_URL}/latest`, changefreq: "hourly", priority: "0.7", lastmod: lastMod }
  ];

  const entries = urls.map((u) => [
    "  <url>",
    `    <loc>${xmlEscape(u.loc)}</loc>`,
    u.lastmod ? `    <lastmod>${xmlEscape(u.lastmod)}</lastmod>` : "",
    `    <changefreq>${u.changefreq}</changefreq>`,
    `    <priority>${u.priority}</priority>`,
    "  </url>"
  ].filter(Boolean).join("\n")).join("\n");

  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;

  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": "public, max-age=300"
    }
  });
}
