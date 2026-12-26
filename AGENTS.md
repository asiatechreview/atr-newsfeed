# AGENTS.md — ATR Bulletin (`bulletin.asiatechreview.com`)

Shared engineering rules for any coding agent working on this repository (including Antigravity and OpenClaw).

## 1. Source of truth & parallel workflow

- **GitHub `main` is the single source of truth.** Always pull latest `origin/main` before starting any edit (if working through a local mirror, sync the mirror and workspace from GitHub first).
- **Never push directly to `main` for unreviewed changes.** Use a task branch:
  - Antigravity: `ag/<short-task>`
  - OpenClaw: `claw/<short-task>`
- **Preview before prod:** pushing a branch creates a Cloudflare Pages preview at `https://<branch-with-slashes-as-hyphens>.atr-newsfeed.pages.dev`. Get explicit approval before merging to `main`, since `main` auto-deploys to production (`https://bulletin.asiatechreview.com`).
- **Avoid parallel edits to the same hot files** (`public/styles.css`, `public/app.js`, `public/admin.js`, `functions/_middleware.js`, `schema.sql`). Merge one PR at a time and re-sync before starting the next branch.
- **Schema & dashboard ownership:** there is no D1 migration framework; only one agent/person should modify `schema.sql`, D1 tables, or Cloudflare dashboard settings (Cron Triggers, env/secrets) at a time.

## 2. Architecture & commands

- **Stack:** static assets in `public/` + Cloudflare Pages Functions in `functions/` + D1 binding `ATR_FEED_DB` (`atr-newsfeed-db` in `wrangler.toml`; no build command).
- **Hosts:**
  - Public site: `https://bulletin.asiatechreview.com`
  - Admin/dev/preview host: `https://atr-newsfeed.pages.dev`
- **Local checks (must pass before pushing):**
  ```bash
  npm run check
  ```
- **Post-deploy live validation (read-only against production):**
  ```bash
  npm run check:live
  ```
- **Known doc/script mismatch:** `package.json` (`dev` / `d1:migrate`) and `README.md` still reference the older `atr-feed-db` name; `wrangler.toml` (`atr-newsfeed-db`) is authoritative. Do not rename unless asked.

## 3. Hard rules ("do not touch")

- **Public repo & secrets:** never commit `.dev.vars`, `.env*`, tokens, keys, cookies, or secret values. Never print secret values in docs, commits, or logs.
- **Posting & ingestion contract:** do not break `POST /api/items`, bearer-token auth (`FEED_INGEST_TOKEN`), Rapid Transit parsing (`parseRapidTransitPost`), Telegram webhook handling, or existing `feed_items` columns — external publishing automation relies on them.
- **API & feed contracts:** do not break `/rss.xml`, `/feed.json`, `/api/v1/*`, or `/api/openapi.json` response formats.
- **Host isolation:** keep all admin routes (`/admin`, `/admin/ingest`, `/api/auth/*`, `/api/ingest`, `/api/gather`, `/api/dashboard`, `/api/analytics`) blocked with `404` on `bulletin.asiatechreview.com` via `functions/_middleware.js`.
- **Auth & security:** preserve `atr_admin_session` cookie flags (`HttpOnly; Secure; SameSite=Lax`) and PBKDF2-SHA256 password hashing. Do not weaken `public/_headers` (`no-store` for HTML and admin).
- **Editorial & UI conventions:**
  - Keep blurbs verbatim; follow existing headline validation rules for automated ingests (human admin creates bypass automated style gates).
  - Keep Rapid Transit country prompt / auto-tag disabled.
  - Keep category taxonomy tags hidden from the public Bulletin UI (admin only), while preserving the story `#tag` container behavior tested by `scripts/check.mjs`.
  - Keep the "Latest Updates" heading hidden at all viewports and `SHOW_WATCHLIST = false` unless asked.
  - Newsletter carousel rules: 7 editions, no title/subtitle truncation (shrink font instead), each `Read now` links to its own URL, desktop horizontal paging, mobile swipe/infinite loop, iPad uses mobile layout; `/newsletters` archive shows 7 per page.
  - Telegram posting rules: link previews OFF and silent (`disable_notification`) where configured; preserve existing Rapid Transit and News Feed message formats.
  - Icons & meta: keep the black `ATR ADMIN` favicon (`admin-favicon.png?v=20261201`) separate from the public `20261129` cream icon set; keep `og:image` (1200x630) and the square `image_src` hint.
  - Timestamps: store/return UTC ISO; Daily Gather day keys use IST (UTC+5:30).
  - Preserve `functions/_data/static-items.js` (207 legacy public items).

## 4. Verification checklist before merging to `main`

- `npm run check` passes cleanly.
- Preview URL checked for the changed surface (plus `/api/health`, `/rss.xml`, `/feed.json`, `/api/v1`).
- **All UX/UI modifications must work cleanly across three screens:** phone (`~390×844`), iPad 11-inch (`834×1194`), and desktop (`1280px+`) — zero horizontal overflow, readable text, and comfortable touch targets on phone and iPad.
- On admin/auth changes: verify `/admin` and `/admin/ingest` return `404` on the public host and `401` when unauthenticated on protected write APIs (`/api/ingest`, `/api/gather`) on the Pages host.
- See `ADMIN-DESIGN-GUIDE.md` for admin design tokens and UI guidelines.
