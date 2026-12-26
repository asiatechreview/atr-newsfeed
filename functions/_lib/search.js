// Word-boundary, phrase, relevance-ranked, and typo-tolerant search helpers.
// Used by /api/v1/search and public-api.js filterItems() so short terms like
// "AI" and "US" never match inside unrelated words ("said", "Taiwan", "users").

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Normalize punctuation variants (curly quotes, U.S. -> US, U.K. -> UK) so
// searches feel natural without false negatives.
export function normalizeForSearch(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\bu\.s\.a\.?\b/g, "usa")
    .replace(/\bu\.s\.(?=\s|[^a-z]|$)/g, "us")
    .replace(/\bu\.k\.(?=\s|[^a-z]|$)/g, "uk")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseSearchTerms(rawQuery) {
  const normalized = normalizeForSearch(rawQuery);
  if (!normalized) return { phrases: [], words: [], sqlTerms: [] };

  const phrases = [];
  const remainder = normalized.replace(/"([^"]+)"/g, (_, phrase) => {
    const cleaned = phrase.trim();
    if (cleaned) phrases.push(cleaned);
    return " ";
  });

  const words = remainder
    .split(/\s+/)
    .map((token) => token.replace(/^[,;:!?()[\]{}]+|[,;:!?()[\]{}]+$/g, ""))
    .filter(Boolean);

  const sqlTerms = [];
  for (const phrase of phrases) {
    for (const part of phrase.split(/\s+/)) {
      if (part) sqlTerms.push(part);
    }
  }
  for (const word of words) sqlTerms.push(word);

  return { phrases, words, sqlTerms: [...new Set(sqlTerms)] };
}

function makeExactWordRegex(term) {
  return new RegExp(`(^|[^a-z0-9])${escapeRegex(term)}([^a-z0-9]|$)`, "i");
}

function makePrefixWordRegex(term) {
  return new RegExp(`(^|[^a-z0-9])${escapeRegex(term)}`, "i");
}

function makePhraseRegex(phrase) {
  const pattern = phrase
    .split(/\s+/)
    .filter(Boolean)
    .map(escapeRegex)
    .join("\\s+");
  return new RegExp(`(^|[^a-z0-9])${pattern}([^a-z0-9]|$)`, "i");
}

function buildFieldTexts(item) {
  const tags = Array.isArray(item.tags) ? item.tags.join(" ") : String(item.tags || "");
  return {
    title: normalizeForSearch(item.title || item.headline || ""),
    blurb: normalizeForSearch(item.blurb || ""),
    meta: normalizeForSearch([item.source_name || "", item.country || "", item.category || "", tags].join(" "))
  };
}

function scoreItem(item, parsed) {
  const fields = buildFieldTexts(item);
  let totalScore = 0;

  for (const phrase of parsed.phrases) {
    const re = makePhraseRegex(phrase);
    const inTitle = re.test(fields.title);
    const inBlurb = re.test(fields.blurb);
    const inMeta = re.test(fields.meta);
    if (!inTitle && !inBlurb && !inMeta) return -1;
    if (inTitle) totalScore += 18;
    if (inBlurb) totalScore += 7;
    if (inMeta) totalScore += 5;
  }

  for (const word of parsed.words) {
    const exactRe = makeExactWordRegex(word);
    // Short terms (<= 3 chars like "ai", "us", "ev", "vc", "uk") require exact
    // word boundaries so they never explode into substring false positives.
    const matchRe = word.length <= 3 ? exactRe : makePrefixWordRegex(word);

    const exactTitle = exactRe.test(fields.title);
    const matchTitle = exactTitle || (matchRe !== exactRe && matchRe.test(fields.title));
    const exactBlurb = exactRe.test(fields.blurb);
    const matchBlurb = exactBlurb || (matchRe !== exactRe && matchRe.test(fields.blurb));
    const matchMeta = matchRe.test(fields.meta);

    if (!matchTitle && !matchBlurb && !matchMeta) return -1;

    if (exactTitle) totalScore += 12;
    else if (matchTitle) totalScore += 8;

    if (exactBlurb) totalScore += 4;
    else if (matchBlurb) totalScore += 2;

    if (matchMeta) totalScore += 5;
  }

  return totalScore;
}

function publishedMs(item) {
  const ms = new Date(item?.published_at || 0).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

export function rankSearchItems(items, rawQuery, { sort = "relevance" } = {}) {
  const parsed = parseSearchTerms(rawQuery);
  if (!parsed.phrases.length && !parsed.words.length) {
    return [...items].sort((a, b) => publishedMs(b) - publishedMs(a));
  }

  const scored = [];
  for (const item of items) {
    const score = scoreItem(item, parsed);
    if (score >= 0) {
      scored.push({ item, score, time: publishedMs(item) });
    }
  }

  if (sort === "date") {
    scored.sort((a, b) => b.time - a.time);
  } else {
    scored.sort((a, b) => (b.score - a.score) || (b.time - a.time));
  }

  return scored.map((entry) => entry.item);
}

// Fast bounded Damerau-Levenshtein distance (handles transpositions like
// "opneai" -> "openai" and missing letters like "nvida" -> "nvidia" as dist 1).
function editDistance(a, b, maxDist) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  const prev2 = new Array(lb + 1).fill(0);
  const prev = new Array(lb + 1);
  const curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j += 1) prev[j] = j;

  for (let i = 1; i <= la; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= lb; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, prev2[j - 2] + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= lb; j += 1) {
      prev2[j] = prev[j];
      prev[j] = curr[j];
    }
  }
  return prev[lb];
}

function tokenizeWords(text) {
  return [...new Set(text.split(/[^a-z0-9]+/).filter((w) => w.length >= 3))];
}

function maxTypoDistance(word) {
  if (word.length < 4) return 0;
  if (word.length <= 6) return 1;
  return 2;
}

export function findFuzzyMatches(items, rawQuery, { sort = "relevance" } = {}) {
  const parsed = parseSearchTerms(rawQuery);
  if (parsed.phrases.length > 0 || !parsed.words.length) {
    return { items: [], suggestion: null };
  }
  if (!parsed.words.some((w) => w.length >= 4)) {
    return { items: [], suggestion: null };
  }

  // Count corpus token frequency so common real words ("nvidia") beat rare typos.
  const tokenFreq = new Map();
  const itemTokens = items.map((item) => {
    const fields = buildFieldTexts(item);
    const titleToks = tokenizeWords(fields.title);
    const bodyToks = tokenizeWords(`${fields.blurb} ${fields.meta}`);
    const all = [...new Set([...titleToks, ...bodyToks])];
    for (const tok of all) {
      tokenFreq.set(tok, (tokenFreq.get(tok) || 0) + 1);
    }
    return { item, fields, titleToks, bodyToks, all };
  });

  const vocab = [...tokenFreq.keys()];
  const correctedWords = [];
  let changedAny = false;

  for (const word of parsed.words) {
    const maxD = maxTypoDistance(word);
    if (maxD === 0 || tokenFreq.has(word)) {
      correctedWords.push(word);
      continue;
    }

    let bestTok = null;
    let bestDist = maxD + 1;
    let bestFreq = -1;

    for (const tok of vocab) {
      if (tok[0] !== word[0] && word.length <= 5) continue;
      const d = editDistance(word, tok, maxD);
      if (d <= maxD) {
        const freq = tokenFreq.get(tok) || 0;
        if (d < bestDist || (d === bestDist && freq > bestFreq)) {
          bestDist = d;
          bestTok = tok;
          bestFreq = freq;
        }
      }
    }

    if (bestTok) {
      correctedWords.push(bestTok);
      changedAny = true;
    } else {
      correctedWords.push(word);
    }
  }

  if (!changedAny) return { items: [], suggestion: null };

  const suggestion = correctedWords.join(" ");
  const results = rankSearchItems(items, suggestion, { sort });
  return {
    items: results,
    suggestion: results.length ? suggestion : null
  };
}
