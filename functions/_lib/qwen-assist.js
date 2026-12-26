// ai-assist backend — powered by Google Gemini (default: gemini-helium) with
// minimal thinking level to stay fast and inside the free tier.
//
// Used by /api/ai-assist, /api/admin/qwen-tools, /api/admin/backfill-categories,
// and the Rapid Transit Telegram webhook. Exported function names keep their
// legacy `runQwen` / `classifyStoryWithQwen` aliases so imports stay stable.

const DEFAULT_GEMINI_MODEL = "gemini-helium";
const AI_ASSIST_TIMEOUT_MS = 45000;

// Canonical category list for the suggest-category prompt. Mirrors
// SEED_CATEGORIES names plus the standard fallback. Kept in sync with the
// admin's category management table.
const CATEGORY_NAMES = [
  "WAIC 2026", "Cloud", "AI", "Chips", "Robotics", "EVs", "Transportation",
  "Energy", "Space", "E-commerce", "Hardware", "Biotech", "Health", "Crypto",
  "Fintech", "Venture Capital", "Funding", "Deals", "Earnings", "Markets",
  "Policy", "Cybersecurity", "Mobility", "Gaming", "Telecommunications",
  "Startups", "Apps", "Other news"
];

export function hasGeminiKey(env) {
  return Boolean(String(env?.GEMINI_API_KEY || "").trim());
}

export function getGeminiModel(env) {
  return String(env?.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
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

// Run one Gemini completion. Returns the trimmed text or null on any failure.
export async function runGemini(env, systemPrompt, userContent, maxTokens = 512, timeoutMs = AI_ASSIST_TIMEOUT_MS) {
  const apiKey = String(env?.GEMINI_API_KEY || "").trim();
  if (!apiKey) return null;

  const model = getGeminiModel(env);
  const controller = new AbortController();
  const effectiveTimeout = Math.max(1000, Number(timeoutMs) || AI_ASSIST_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);
  try {
    const generationConfig = {
      temperature: 0.2,
      maxOutputTokens: Math.max(Number(maxTokens) || 512, 256)
    };
    if (model.toLowerCase().includes("helium")) {
      generationConfig.thinkingConfig = { thinkingLevel: "MINIMAL" };
    }

    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userContent }] }],
      generationConfig
    });

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey
        },
        body,
        signal: controller.signal
      }
    );
    if (!response.ok) return null;
    const payload = await response.json();
    const parts = payload?.candidates?.[0]?.content?.parts || [];
    const text = parts
      .filter((p) => typeof p?.text === "string" && !p.thought)
      .map((p) => p.text)
      .join("")
      .trim();
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Backwards-compatible alias used across existing endpoints.
export async function runQwen(env, systemPrompt, userContent, maxTokens = 512, timeoutMs = AI_ASSIST_TIMEOUT_MS) {
  return runGemini(env, systemPrompt, userContent, maxTokens, timeoutMs);
}

// Pull a JSON array out of a model response that may contain prose around it.
function extractJsonArray(text) {
  if (!text) return [];
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Pull a JSON object out of a model response.
function extractJsonObject(text) {
  if (!text) return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export function cleanAssistText(text) {
  return String(text || "")
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, "")
    .replace(/^[A-Za-z]+:\s*/i, "")
    .replace(/\.+$/g, "")
    .trim();
}

// Suggest a scan-first headline for a blurb.
export async function suggestHeadline(env, blurb) {
  const system = `You write scan-first headlines for ATR (Asia Tech Review), a daily Asia tech news bulletin. Match this style: telegraphic, lead with the actor and action, keep the key figure or subject noun, use the blurb's own verb where it works, never add facts not in the blurb, no trailing period. Output ONLY the title, 4-14 words.`;
  const text = await runQwen(env, system, `Blurb: ${blurb}\nTitle:`, 80);
  const cleaned = cleanAssistText(text);
  if (cleaned.startsWith("{")) {
    try {
      const parsed = JSON.parse(cleaned);
      if (parsed && typeof parsed.title === "string") return cleanAssistText(parsed.title);
    } catch {
      // Not JSON; fall through to the cleaned text.
    }
  }
  return cleaned;
}

// Suggest a single canonical category for a blurb.
export async function suggestCategory(env, blurb, headline) {
  const list = CATEGORY_NAMES.join(", ");
  const system = `You assign bulletin categories for ATR (Asia Tech Review). Pick exactly ONE category from this list: ${list}. Rules: Funding = money moving into a company (rounds, raises, seed, Series A-Z). Venture Capital = VC/PE firms raising their own funds, LPs, funds. Deals = M&A only (acquisitions, mergers, buyouts, stakes). When a story spans AI and chips, pick the dominant angle. Avoid "Other news" unless nothing fits. Output ONLY the category name.`;
  const text = await runQwen(env, system, `Headline: ${headline || "—"}\nBlurb: ${blurb}\nCategory:`, 20);
  const cleaned = cleanAssistText(text);
  if (CATEGORY_NAMES.includes(cleaned)) return cleaned;
  return null;
}

// Streamlined, event-first categories for the 1-week Qwen auto-classification trial.
export const QWEN_CATEGORY_NAMES = [
  // Event-first (priority when the main event is financial, deal, policy, or security)
  "Earnings", "Funding", "Deals", "Markets", "Policy", "Cybersecurity",
  // Topic categories
  "AI", "Chips", "Cloud", "Robotics", "EVs & Mobility", "Hardware",
  "E-commerce", "Fintech", "Crypto", "Energy", "Biotech & Health",
  "Space", "Telecoms", "Gaming & Media", "Other news"
];

export const QWEN_COUNTRY_NAMES = [
  "China", "India", "Japan", "South Korea", "Taiwan",
  "Singapore", "Indonesia", "Malaysia", "Vietnam", "Thailand", "Philippines", "Hong Kong",
  "Southeast Asia", "Asia", "US", "Europe", "UK", "UAE", "Global"
];

const COUNTRY_ALIASES = new Map([
  ["usa", "US"],
  ["u.s.", "US"],
  ["u.s", "US"],
  ["united states", "US"],
  ["america", "US"],
  ["eu", "Europe"],
  ["european union", "Europe"],
  ["united kingdom", "UK"],
  ["britain", "UK"],
  ["korea", "South Korea"],
  ["sea", "Southeast Asia"],
  ["hk", "Hong Kong"],
  ["united arab emirates", "UAE"],
  ["other", ""]
]);

const CATEGORY_LOOKUP = new Map(QWEN_CATEGORY_NAMES.map((c) => [c.toLowerCase(), c]));
const COUNTRY_LOOKUP = new Map(QWEN_COUNTRY_NAMES.map((c) => [c.toLowerCase(), c]));

export function normalizeQwenCategory(raw) {
  const cleaned = cleanAssistText(raw).toLowerCase();
  if (!cleaned) return "";
  return CATEGORY_LOOKUP.get(cleaned) || "";
}

export function normalizeQwenCountry(raw) {
  const cleaned = cleanAssistText(raw).toLowerCase();
  if (!cleaned) return "";
  if (COUNTRY_ALIASES.has(cleaned)) return COUNTRY_ALIASES.get(cleaned);
  return COUNTRY_LOOKUP.get(cleaned) || "";
}

// Classify category (event-first), region/country, and 2-4 topic tags in a single
// Gemini JSON call. Always fails open ({ category: "", country: "", tags: [] })
// so ingest is never blocked.
export async function classifyStoryWithQwen(env, headline, blurb, { timeoutMs } = {}) {
  const catList = QWEN_CATEGORY_NAMES.join(", ");
  const countryList = QWEN_COUNTRY_NAMES.join(", ");
  const system = `You classify news items for ATR (Asia Tech Review), a daily Asia tech bulletin.
Return ONLY a valid JSON object: {"category":"...","country":"...","tags":["...","..."]}.

CATEGORY — pick exactly ONE from: ${catList}.
Use EVENT-FIRST priority:
1. If the main event is financial results, profit, loss, revenue, or guidance -> Earnings.
2. If the main event is a startup/company raising capital (seed, Series A-Z, funding round) -> Funding.
3. If the main event is M&A, buyout, merger, acquisition, stake, or divestment -> Deals.
4. If the main event is IPO, listing, stock move, valuation, or market selloff/rally -> Markets.
5. If the main event is government action, regulation, export controls/curbs, subsidies, antitrust, bans, tax probe, or law -> Policy.
6. If the main event is a hack, breach, ransomware, cyberattack, or security flaw -> Cybersecurity.
7. Otherwise pick the primary sector/topic: AI, Chips, Cloud, Robotics, EVs & Mobility, Hardware, E-commerce, Fintech, Crypto, Energy, Biotech & Health, Space, Telecoms, or Gaming & Media.
8. Only use "Other news" if nothing fits.

COUNTRY / REGION — pick exactly ONE from: ${countryList}.
Pick the primary country or region where the story happens or where the main actor/regulator is based. Do NOT pick a country merely mentioned in passing.
- For policy/action stories: pick the regulator/government taking action (e.g. US announces export curbs -> US; Beijing responds -> China; India summons Samsung -> India).
- For broad multi-country Southeast Asia stories -> Southeast Asia; broader Asia -> Asia.
- If genuinely unclear, return "" for country.

TAGS — return 2 to 4 short, single-topic tags (max 2 words each, no phrases): include the country/region, key company, sector, or event type. Good: ["China","AI","DeepSeek","Funding"]. Bad: ["Open-weight models","Tech stocks"].

Output ONLY the JSON object with no explanation.`;

  const user = `Headline: ${headline || "—"}\nBlurb: ${String(blurb || "").slice(0, 1200)}`;
  const text = await runGemini(env, system, user, 320, timeoutMs);
  const parsed = extractJsonObject(text);
  if (!parsed) return { category: "", country: "", tags: [] };

  const tags = Array.isArray(parsed.tags)
    ? parsed.tags
      .map((t) => String(t).trim())
      .filter((t) => t && t.length <= 40)
      .slice(0, 4)
    : [];

  return {
    category: normalizeQwenCategory(parsed.category),
    country: normalizeQwenCountry(parsed.country),
    tags
  };
}

// Suggest 2-5 single-word tags for a blurb.
export async function suggestTags(env, blurb, headline) {
  const system = `You suggest tags for ATR (Asia Tech Review) bulletin items. Rules: tags are short, single-topic words only. Max two words, no phrases, no descriptive clauses. 2-5 tags per item: country/region, company, sector, event type. Good: China, AI, Earnings, IPO, DeepSeek, Semiconductors, South Korea, SK Hynix. Bad: "Open-weight models", "Digital sovereignty", "Tech stocks", "Valuations". Output ONLY a JSON array of strings, e.g. ["China", "AI", "DeepSeek"].`;
  const text = await runQwen(env, system, `Headline: ${headline || "—"}\nBlurb: ${blurb}\nTags:`, 80);
  return extractJsonArray(text)
    .map((t) => String(t).trim())
    .filter((t) => t && t.length <= 40)
    .slice(0, 5);
}

// Tighten a blurb into concise newsroom copy while preserving every fact.
export async function tightenBlurb(env, blurb) {
  const system = `You tighten news blurbs for ATR (Asia Tech Review). Keep every fact, name, number and date from the original. Remove padding and vague framing. Keep it to one short paragraph, roughly 35-60 words. Plain English, no hype, no "this matters" phrasing. Output ONLY the rewritten blurb.`;
  const text = await runQwen(env, system, `Blurb: ${blurb}`, 180);
  return cleanAssistText(text);
}

// Semantic duplicate check: compare a new story against candidate items and
// return the ids that appear to be the same story.
export async function checkSemanticDuplicates(env, headline, blurb, candidates) {
  if (!Array.isArray(candidates) || !candidates.length) return [];
  const lines = candidates
    .map((c) => `${c.id} | ${c.headline || c.title || ""} | ${String(c.blurb || "").slice(0, 220)}`)
    .join("\n");
  const system = `You detect duplicate news stories for ATR (Asia Tech Review). A duplicate means the same underlying story: same company/person/country AND same event (a raise, an earnings report, an acquisition, a launch, a regulatory action). Different outlets covering the same story are duplicates. Similar but genuinely different events are not. The new story is listed first as NEW. Output ONLY a JSON array of the candidate ids that are the same story as NEW. Empty array if none.`;
  const user = `NEW: ${headline || "—"} | ${blurb || ""}\n\nCANDIDATES:\n${lines}`;
  const text = await runGemini(env, system, user, 384);
  const ids = extractJsonArray(text)
    .map((id) => String(id))
    .filter((id) => candidates.some((c) => String(c.id) === id));
  return ids;
}

// Batched category + country classification (one Gemini call for up to 15 items).
// Returns Map<number, { category: string, country: string }>.
export async function classifyStoriesBatch(env, items) {
  const resultMap = new Map();
  if (!Array.isArray(items) || !items.length) return resultMap;

  const catList = QWEN_CATEGORY_NAMES.join(", ");
  const countryList = QWEN_COUNTRY_NAMES.join(", ");
  const system = `You classify news items for ATR (Asia Tech Review), a daily Asia tech bulletin.
Return ONLY a valid JSON array with one object per item: [{"id":123,"category":"...","country":"..."}].

CATEGORY — pick exactly ONE from: ${catList}.
Use EVENT-FIRST priority:
1. Financial results, profit, loss, revenue, or guidance -> Earnings.
2. Startup/company raising capital (seed, Series A-Z, funding round) -> Funding.
3. M&A, buyout, merger, acquisition, stake, or divestment -> Deals.
4. IPO, listing, stock move, valuation, or market selloff/rally -> Markets.
5. Government action, regulation, export controls/curbs, subsidies, antitrust, bans, tax probe, or law -> Policy.
6. Hack, breach, ransomware, cyberattack, or security flaw -> Cybersecurity.
7. Otherwise pick the primary sector/topic: AI, Chips, Cloud, Robotics, EVs & Mobility, Hardware, E-commerce, Fintech, Crypto, Energy, Biotech & Health, Space, Telecoms, or Gaming & Media.
8. Only use "Other news" if nothing fits.

COUNTRY / REGION — pick exactly ONE from: ${countryList}.
Pick the primary country or region where the story happens or where the main actor/regulator is based. Do NOT pick a country merely mentioned in passing.
- Policy/action stories: pick the regulator/government taking action.
- Multi-country Southeast Asia -> Southeast Asia; broader Asia -> Asia.
- If genuinely unclear, return "" for country.

Output ONLY the JSON array with no explanation.`;

  const lines = items
    .map((item) => `ID:${item.id} | HEADLINE: ${item.headline || "—"} | BLURB: ${String(item.blurb || "").slice(0, 420)}`)
    .join("\n");

  const text = await runGemini(env, system, lines, Math.min(2048, 256 + items.length * 100));
  const parsed = extractJsonArray(text);
  for (const entry of parsed) {
    const id = Number(entry?.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    resultMap.set(id, {
      category: normalizeQwenCategory(entry?.category),
      country: normalizeQwenCountry(entry?.country)
    });
  }
  return resultMap;
}

// Batched topic tag suggestions (one Gemini call for up to 15 items).
// Returns Map<number, string[]> (each item gets 2-4 concise tags).
export async function suggestTagsBatch(env, items) {
  const resultMap = new Map();
  if (!Array.isArray(items) || !items.length) return resultMap;

  const system = `You suggest topic tags for ATR (Asia Tech Review) bulletin items.
Rules: tags are short, single-topic words only (max two words, no phrases or descriptive clauses). Suggest 2-4 tags per item: country/region, company, sector, event type.
Good: China, AI, Earnings, IPO, DeepSeek, Semiconductors, South Korea, SK Hynix.
Bad: "Open-weight models", "Digital sovereignty", "Tech stocks", "Valuations".
Output ONLY a valid JSON array with one object per item: [{"id":123,"tags":["China","AI","DeepSeek"]}].`;

  const lines = items
    .map((item) => `ID:${item.id} | HEADLINE: ${item.headline || "—"} | BLURB: ${String(item.blurb || "").slice(0, 420)}`)
    .join("\n");

  const text = await runGemini(env, system, lines, Math.min(2048, 256 + items.length * 90));
  const parsed = extractJsonArray(text);
  for (const entry of parsed) {
    const id = Number(entry?.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    const rawTags = Array.isArray(entry?.tags) ? entry.tags : [];
    const tags = rawTags
      .map((t) => String(t).trim())
      .filter((t) => t && t.length <= 40)
      .slice(0, 4);
    resultMap.set(id, tags);
  }
  return resultMap;
}
