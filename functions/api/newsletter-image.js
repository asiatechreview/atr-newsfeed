import { readSiteContent } from "../_lib/site-content.js";

const DEFAULT_WIDTH = 960;
const ALLOWED_WIDTHS = new Set([320, 480, 640, 800, 960]);
const ASPECT = 9 / 16;
const IMAGE_QUALITY = 70;
const CACHE_SECONDS = 7 * 24 * 60 * 60;
const ALLOWED_HOSTS = new Set([
  "substackcdn.com",
  "substack-post-media.s3.amazonaws.com"
]);

export async function onRequestGet({ env, request }) {
  const requestUrl = new URL(request.url);
  let source = requestUrl.searchParams.get("src") || "";

  if (!source) {
    const content = await readSiteContent(env);
    source = content.newsletter?.image || "";
  }

  const requestedWidth = Number(requestUrl.searchParams.get("w"));
  const width = ALLOWED_WIDTHS.has(requestedWidth) ? requestedWidth : DEFAULT_WIDTH;
  const height = Math.max(1, Math.round(width * ASPECT));

  const sourceUrl = parseAllowedImageUrl(source);
  if (!sourceUrl) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "public, max-age=60"
      }
    });
  }

  const cache = caches.default;
  const cacheUrl = new URL(request.url);
  cacheUrl.searchParams.set("src", sourceUrl.href);
  cacheUrl.searchParams.set("w", String(width));
  const cacheKey = new Request(cacheUrl.toString(), request);
  try {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  } catch {
    // Proceed without cache if edge cache lookup fails.
  }

  let upstream = null;
  try {
    upstream = await fetch(sourceUrl.href, {
      signal: AbortSignal.timeout(8000),
      cf: {
        image: {
          width,
          height,
          fit: "cover",
          quality: IMAGE_QUALITY,
          format: "webp"
        }
      }
    });
  } catch {
    upstream = null;
  }

  if (!upstream || !upstream.ok) {
    try {
      upstream = await fetch(sourceUrl.href, {
        signal: AbortSignal.timeout(8000)
      });
    } catch {
      upstream = null;
    }
  }

  const upstreamType = (upstream?.headers?.get("content-type") || "").toLowerCase();
  if (!upstream || !upstream.ok || !upstreamType.startsWith("image/")) {
    return new Response("Image fetch failed", {
      status: 502,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "public, max-age=60"
      }
    });
  }

  const headers = new Headers(upstream.headers);
  headers.set("cache-control", `public, max-age=${CACHE_SECONDS}, immutable`);
  headers.set("x-content-type-options", "nosniff");

  const response = new Response(upstream.body, {
    status: 200,
    headers
  });

  try {
    await cache.put(cacheKey, response.clone());
  } catch {
    // Cache write failure must not break image delivery.
  }
  return response;
}

function parseAllowedImageUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (url.protocol !== "https:") return null;
    if (!ALLOWED_HOSTS.has(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}
