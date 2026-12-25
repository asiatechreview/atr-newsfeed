import { ensureAuthTables, verifyPassword, createSession, sessionCookieHeader } from "../../_lib/admin-auth.js";
import { writeOperationalEvent } from "../../_lib/operational-log.js";

// Accepts native form posts (application/x-www-form-urlencoded) so browsers
// offer to save the username and password, and JSON for API callers.
// On success it redirects to the requested page with the session cookie set.

export async function onRequestPost({ env, request }) {
  const contentType = request.headers.get("content-type") || "";
  let body;
  if (contentType.includes("application/json")) {
    body = await request.json().catch(() => ({}));
  } else {
    const form = await request.formData().catch(() => new FormData());
    body = Object.fromEntries(form.entries());
  }

  const username = clean(body.username);
  const password = String(body.password || "");
  const next = normalizeNext(body.next);

  if (!username || !password) {
    await writeOperationalEvent(env, request, {
      workflow: "admin_auth",
      action: "login",
      status: "unauthorized",
      severity: "warning",
      http_status: 401,
      message: "Admin login failed: username or password missing."
    });
    return redirectWithError(next);
  }

  await ensureAuthTables(env);

  // Generous brute-force guard (10 failed attempts / 15 min per username)
  // using existing operational_events — no schema migration needed.
  if (await isLoginRateLimited(env, username)) {
    return new Response("Too many login attempts. Try again in 15 minutes.", {
      status: 429,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "retry-after": "900",
        "cache-control": "no-store"
      }
    });
  }

  const user = await env.ATR_FEED_DB.prepare(
    "SELECT username, password_hash, role FROM admin_users WHERE username = ?"
  ).bind(username).first();

  if (!user) {
    await writeOperationalEvent(env, request, {
      workflow: "admin_auth",
      action: "login",
      status: "unauthorized",
      severity: "warning",
      http_status: 401,
      message: `Admin login failed for unknown user ${username}.`,
      details: { username }
    });
    return redirectWithError(next);
  }

  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    await writeOperationalEvent(env, request, {
      workflow: "admin_auth",
      action: "login",
      status: "unauthorized",
      severity: "warning",
      http_status: 401,
      message: `Admin login failed for ${username}: bad password.`,
      details: { username }
    });
    return redirectWithError(next);
  }

  const token = await createSession(env, user.username);

  await writeOperationalEvent(env, request, {
    workflow: "admin_auth",
    action: "login",
    status: "success",
    severity: "info",
    http_status: 200,
    message: `Admin login: ${user.username}.`,
    details: { username: user.username, role: user.role || "super_admin" }
  });

  return new Response(null, {
    status: 302,
    headers: {
      location: next,
      "set-cookie": sessionCookieHeader(token),
      "cache-control": "no-store"
    }
  });
}

const LOGIN_RATE_LIMIT_MAX = 10;
const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

async function isLoginRateLimited(env, username) {
  if (!env?.ATR_FEED_DB || !username) return false;
  try {
    const since = new Date(Date.now() - LOGIN_RATE_LIMIT_WINDOW_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
    const row = await env.ATR_FEED_DB.prepare(
      `SELECT COUNT(*) AS count
       FROM operational_events
       WHERE workflow = 'admin_auth'
         AND action = 'login'
         AND status = 'unauthorized'
         AND occurred_at >= ?
         AND json_extract(details_json, '$.username') = ?`
    ).bind(since, username).first();
    return Number(row?.count || 0) >= LOGIN_RATE_LIMIT_MAX;
  } catch {
    // Fail open so a transient DB issue never locks out admins.
    return false;
  }
}

function redirectWithError(next) {
  const separator = next.includes("?") ? "&" : "?";
  return new Response(null, {
    status: 302,
    headers: {
      location: `${next}${separator}error=1`,
      "cache-control": "no-store"
    }
  });
}

function normalizeNext(value) {
  const candidate = clean(value);
  if (candidate.startsWith("/") && !candidate.startsWith("//")) {
    return candidate;
  }
  return "/admin";
}

function clean(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}
