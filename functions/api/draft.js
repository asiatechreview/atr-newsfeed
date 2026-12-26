import { getActor } from "../_lib/admin-auth.js";

// Admin-only Gemini rephrase/drafting endpoint for /admin/ingest.
// Uses GEMINI_REPHRASE_KEY exclusively (never falls back to GEMINI_API_KEY)
// so rephrase quota stays separate from sorting, tagging, and Gemini Tools.

const DEFAULT_REPHRASE_MODEL = "gemini-helium";
const DRAFT_TIMEOUT_MS = 45000;

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

function extractUrl(text) {
  const match = String(text || "").match(/https?:\/\/[^\s<>()]+/i);
  return match ? match[0].replace(/[.,;:!?)\]]+$/, "") : "";
}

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

function cleanHeadline(raw) {
  return String(raw || "")
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, "")
    .replace(/\.+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanBlurb(raw) {
  return String(raw || "")
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const HOUSE_STYLE_SYSTEM = `You are an editor writing short news items for ATR (Asia Tech Review) Bulletin.
Rephrase the user's pasted text into exactly ONE headline and ONE concise blurb.

Return ONLY a valid JSON object:
{"headline":"...","blurb":"..."}

HOUSE STYLE (match strictly):
1. Spelling: British English (organisations, traveller, programme, defence, scrutinise, centre).
2. Headline:
   - 8 to 13 words, sentence case (only proper nouns capitalised), NO trailing period.
   - Lead directly with the country or main actor + active verb.
   - Include the key figure when central to the story ($44 billion, Rs 366 crore, 1,400 victims).
3. Blurb:
   - 1 to 2 crisp sentences, 25 to 55 words (aim for 35 to 45 words).
   - Plain, matter-of-fact wire tone. No hype, no editorialising, no framing filler.
   - Keep local currency first with USD equivalent in parentheses when given (e.g. Rs 44.6 billion ($480 million), ¥7.06 trillion ($44 billion)).
   - Omit the Oxford comma in lists (e.g. "identities, files and digital assets").
   - Use logical punctuation for quotes (e.g. "personal reasons",).
4. FACT PRESERVATION & HARD BANS:
   - NEVER add facts, numbers, dates, quotes, or attributions not explicitly present in the pasted text.
   - NEVER write anonymous-source filler phrases such as "according to people familiar with the matter", "people familiar with the matter", "people briefed on the matter", "sources said", "according to sources", or "sources familiar with".
   - NEVER write filler such as "this matters because", "in a move that", "marks a significant step", or "highlights growing tensions".
   - If the source text does not name a source, state the fact plainly without inventing an attribution.

EXAMPLES FROM LIVE ATR BULLETIN POSTS:
Example 1:
{"headline":"India summons Samsung executives in probe into alleged TV parts tax evasion","blurb":"Indian authorities have summoned senior Samsung executives, including Southwest Asia CEO J.B. Park, over alleged tax evasion involving high-end TV components. The probe adds to the company's tax disputes in India, where it is separately contesting a Rs 44.6 billion ($480 million) demand over telecom equipment imports."}

Example 2:
{"headline":"Japan earmarks record $44 billion for AI and semiconductor investment","blurb":"Japan's Industry Ministry has secured a record ¥7.06 trillion ($44 billion) budget for the fiscal year starting April 2027, including ¥5.76 trillion for a government investment programme targeting strategic industries such as AI and semiconductors."}

Example 3:
{"headline":"Bank of India suspends fund transfers after attempted data breach","blurb":"Bank of India has temporarily halted fund transfers and beneficiary additions across its internet and mobile banking services after detecting an attempted data breach that may have compromised some customer credentials."}

Example 4:
{"headline":"South Korea customs system hit by suspected AI-powered hack","blurb":"South Korea's customs agency said a suspected AI-powered cyberattack breached its online traveller declaration system, potentially exposing the personal data of 860,000 people."}

Output ONLY the JSON object with no markdown fences or explanation.`;

export async function onRequestPost({ env, request }) {
  const actor = await getActor(env, request);
  if (!actor) return json({ error: "Unauthorized" }, 401);

  // Strictly dedicated key — never fall back to GEMINI_API_KEY.
  const apiKey = String(env?.GEMINI_REPHRASE_KEY || "").trim();
  if (!apiKey) {
    return json({ ok: false, error: "GEMINI_REPHRASE_KEY is not configured in Cloudflare Pages." }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "Invalid JSON" }, 400);
  }

  const rawText = String(body.text || "").trim();
  if (!rawText) {
    return json({ ok: false, error: "Paste source text or notes to rephrase." }, 400);
  }
  const nudge = String(body.nudge || "").trim().slice(0, 200);
  const url = extractUrl(rawText);
  const textWithoutUrl = url ? rawText.replace(url, "").trim() : rawText;

  if (textWithoutUrl.length < 15) {
    return json({ ok: false, error: "Include a bit more text or notes alongside the URL." }, 400);
  }

  const model = String(env?.GEMINI_REPHRASE_MODEL || env?.GEMINI_MODEL || DEFAULT_REPHRASE_MODEL).trim() || DEFAULT_REPHRASE_MODEL;
  const userContent = [
    nudge ? `Optional editor nudge: ${nudge}\n` : "",
    `Source text:\n${textWithoutUrl.slice(0, 6000)}`
  ].filter(Boolean).join("\n");

  const generationConfig = {
    temperature: 0.25,
    maxOutputTokens: 512,
    responseMimeType: "application/json"
  };
  if (model.toLowerCase().includes("helium")) {
    generationConfig.thinkingConfig = { thinkingLevel: "MINIMAL" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DRAFT_TIMEOUT_MS);

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: HOUSE_STYLE_SYSTEM }] },
          contents: [{ role: "user", parts: [{ text: userContent }] }],
          generationConfig
        }),
        signal: controller.signal
      }
    );

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return json({
        ok: false,
        error: response.status === 429
          ? "Gemini free-tier rate limit hit. Wait a moment and try again."
          : `Gemini request failed (${response.status}).`,
        detail: errText.slice(0, 180)
      }, response.status === 429 ? 429 : 502);
    }

    const payload = await response.json();
    const parts = payload?.candidates?.[0]?.content?.parts || [];
    const rawOutput = parts
      .filter((p) => typeof p?.text === "string" && !p.thought)
      .map((p) => p.text)
      .join("")
      .trim();

    const parsed = extractJsonObject(rawOutput);
    const headline = cleanHeadline(parsed?.headline);
    const blurb = cleanBlurb(parsed?.blurb);

    if (!headline || !blurb) {
      return json({ ok: false, error: "Gemini did not return a clean headline and blurb. Try again." }, 502);
    }

    const combined = [headline, "", blurb, url ? "" : null, url || null]
      .filter((line) => line !== null)
      .join("\n");

    return json({
      ok: true,
      headline,
      blurb,
      url,
      combined,
      model
    });
  } catch (error) {
    const aborted = error?.name === "AbortError";
    return json({
      ok: false,
      error: aborted ? "Gemini timed out. Try again." : String(error?.message || error).slice(0, 180)
    }, aborted ? 504 : 500);
  } finally {
    clearTimeout(timer);
  }
}
