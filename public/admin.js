const DEFAULT_CATEGORY = "Other news";
const ITEMS_PER_PAGE = 25;
// Pause automatic category fill until the classifier is reworked and verified.
// Manual selection and existing items are unaffected.
const AUTO_CATEGORY_TAGGING_ENABLED = false;

function inferCategory(text) {
  const lower = String(text || "").toLowerCase();
  for (const rule of state.categoryRules) {
    if (rule.pattern.test(lower)) return rule.name;
  }
  return "";
}

let lastAutoCategory = "";

function maybeAutoFillCategory() {
  if (!AUTO_CATEGORY_TAGGING_ENABLED) return;
  if (state.mode !== "new") return;
  const current = els.category.value.trim();
  const untouched = current === "" || current === DEFAULT_CATEGORY || current === lastAutoCategory;
  if (!untouched) return;
  const text = [els.blurb.value, els.headline.value, els.sourceName.value].join(" ");
  const inferred = inferCategory(text);
  if (!inferred) return;
  lastAutoCategory = inferred;
  els.category.value = inferred;
}

// Soft duplicate guard for the publish form: when the typed headline closely
// matches an existing item's headline, show a non-blocking warning so a story
// that was already carried (possibly under a different URL) is flagged before
// posting. Similarity is token-overlap on normalised text; >= 0.8 warns.
function headlineTokens(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function headlineSimilarity(a, b) {
  const ta = headlineTokens(a);
  const tb = headlineTokens(b);
  if (!ta.length || !tb.length) return 0;
  const set = new Set(tb);
  const overlap = ta.filter((token) => set.has(token)).length;
  return overlap / Math.max(ta.length, tb.length);
}

function checkSimilarHeadline() {
  const warning = els.headlineSimilarWarning;
  if (!warning) return;
  const value = (els.headline.value || "").trim();
  if (!value) {
    warning.hidden = true;
    return;
  }

  const editingId = state.mode === "edit" && state.selected ? String(state.selected.id) : null;
  let best = null;
  let bestScore = 0;
  for (const item of state.items) {
    const id = String(item.id);
    if (editingId && id === editingId) continue;
    const score = headlineSimilarity(value, item.headline || item.title || "");
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  if (best && bestScore >= 0.8) {
    const exact = bestScore >= 0.99;
    warning.textContent = `${exact ? "Duplicate" : "Similar"} headline already exists: "${best.headline || best.title}" (id ${best.id})`;
    warning.hidden = false;
  } else {
    warning.hidden = true;
  }
}

// Server-side story match: same company + same event within the match window
// (see /api/story-match and _lib/story-match.js). Debounced so typing does
// not hammer the endpoint; results are appended to the same warning element.
let storyMatchTimer = null;
function checkStoryMatch() {
  if (state.mode !== "new") return;
  const headline = (els.headline.value || "").trim();
  const blurb = (els.blurb.value || "").trim();
  if (!headline && !blurb) return;

  window.clearTimeout(storyMatchTimer);
  storyMatchTimer = window.setTimeout(async () => {
    const warning = els.headlineSimilarWarning;
    if (!warning) return;
    try {
      const response = await fetch(`/api/story-match?headline=${encodeURIComponent(headline)}&blurb=${encodeURIComponent(blurb)}`, {
        headers: { accept: "application/json" },
        credentials: "same-origin"
      });
      if (response.status === 401) return;
      if (!response.ok) return;
      const payload = await response.json();
      const matches = Array.isArray(payload.matches) ? payload.matches : [];
      if (!matches.length) {
        if (!warning.textContent) warning.hidden = true;
        return;
      }
      const top = matches.slice(0, 2);
      const lines = top.map((m) => {
        const when = m.days_ago < 1 ? "today" : `${m.days_ago}d ago`;
        return `"${m.headline}" (${m.source_name || "?"}, ${when}, id ${m.id})`;
      });
      const label = matches.length > 1 ? `Possible same story (${matches.length}):` : "Possible same story:";
      warning.textContent = `${label} ${lines.join(" | ")}`;
      warning.hidden = false;
    } catch {
      // Story match is advisory; never block the form on a network error.
    }
  }, 350);
}

// Source name inference: derive the outlet from the source URL domain.
const SOURCE_NAME_MAP = {
  "reuters.com": "Reuters",
  "bloomberg.com": "Bloomberg",
  "nytimes.com": "NYT",
  "wsj.com": "WSJ",
  "ft.com": "FT",
  "techcrunch.com": "TechCrunch",
  "techmeme.com": "Techmeme",
  "economist.com": "The Economist",
  "theverge.com": "The Verge",
  "theinformation.com": "The Information",
  "nikkei.com": "Nikkei",
  "asia.nikkei.com": "Nikkei",
  "nikkei.asia": "Nikkei",
  "economictimes.indiatimes.com": "The Economic Times",
  "entrackr.com": "Entrackr",
  "theblock.co": "The Block",
  "coindesk.com": "CoinDesk",
  "cointelegraph.com": "CoinTelegraph",
  "technode.global": "TechNode",
  "techinasia.com": "Tech in Asia",
  "news.nus.edu.sg": "NUS",
  "dealstreetasia.com": "DealStreetAsia",
  "thehindu.com": "The Hindu",
  "livemint.com": "Mint",
  "moneycontrol.com": "Moneycontrol",
  "businesstoday.in": "Business Today",
  "indianexpress.com": "The Indian Express",
  "straitstimes.com": "The Straits Times",
  "channelnewsasia.com": "CNA",
  "scmp.com": "South China Morning Post",
  "japantimes.co.jp": "The Japan Times",
  "koreaherald.com": "The Korea Herald",
  "yonhapnews.co.kr": "Yonhap",
  "cnbc.com": "CNBC",
  "cnn.com": "CNN",
  "bbc.com": "BBC",
  "bbc.co.uk": "BBC",
  "apnews.com": "AP",
  "theguardian.com": "The Guardian",
  "wired.com": "Wired",
  "restofworld.org": "Rest of World",
  "semafor.com": "Semafor",
  "axios.com": "Axios",
  "thefintechtimes.com": "The Fintech Times",
  "finews.asia": "finews.asia",
  "pymnts.com": "PYMNTS",
  "thenextweb.com": "TNW",
  "sifted.eu": "Sifted",
  "campaignasia.com": "Campaign Asia",
  "marketing-interactive.com": "Marketing Interactive",
  "digiday.com": "Digiday",
  "gizmochina.com": "Gizmochina",
  "xda-developers.com": "XDA Developers"
};

function domainOf(url) {
  const value = String(url || "").trim();
  if (!value) return "";
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    try {
      return new URL(`https://${value}`).hostname.toLowerCase();
    } catch {
      return "";
    }
  }
}

const COMPOUND_TLDS = ["co.uk", "org.uk", "gov.uk", "com.au", "org.au", "com.sg", "com.cn", "org.cn", "co.jp", "co.kr", "com.hk", "co.in", "com.my", "com.tw", "com.br", "co.nz", "com.ph", "com.vn", "com.th", "com.id", "co.za"];

function registrableName(parts) {
  const host = parts.join(".");
  for (const suffix of COMPOUND_TLDS) {
    if (host === suffix || host.endsWith(`.${suffix}`)) {
      const base = host.slice(0, -(suffix.length + 1));
      const baseParts = base.split(".");
      return baseParts[baseParts.length - 1];
    }
  }
  return parts.length > 2 ? parts[parts.length - 2] : parts[0];
}

function inferSourceName(url) {
  const host = domainOf(url);
  if (!host) return "";
  const parts = host.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const candidate = parts.slice(i).join(".");
    if (SOURCE_NAME_MAP[candidate]) return SOURCE_NAME_MAP[candidate];
  }
  return registrableName(parts)
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

let lastAutoSourceName = "";

function maybeAutoFillSourceName() {
  if (state.mode !== "new") return;
  const current = els.sourceName.value.trim();
  if (current !== "" && current !== lastAutoSourceName) return;
  const inferred = inferSourceName(els.sourceUrl.value);
  if (!inferred) return;
  lastAutoSourceName = inferred;
  els.sourceName.value = inferred;
}

const state = {
  items: [],
  filtered: [],
  selected: null,
  mode: "edit",
  sponsors: [],
  newsletterEditions: [],
  editingEdition: null,
  page: 1,
  category: "",
  categories: [],
  categoryRules: [],
  currentUser: "",
  selectedIds: new Set(),
  source: "",
  sources: [],
  sort: "newest",
  sourcesPage: 0,
  sourcesPageSize: 15,
  sourcesTotal: 0,
  apiTotal: 0,
  loadingMore: false
};

const els = {
  loadBar: document.querySelector("#load-bar"),
  authPanel: document.querySelector("#auth-panel"),
  authMessage: document.querySelector("#auth-message"),
  usernameInput: document.querySelector("#username-input"),
  passwordInput: document.querySelector("#password-input"),
  saveTokenButton: document.querySelector("#save-token-button"),
  tokenButton: document.querySelector("#token-button"),
  whoami: document.querySelector("#whoami"),
  whoamiAvatar: document.querySelector("#whoami-avatar"),
  whoamiRole: document.querySelector("#whoami-role"),
  tabProfile: document.querySelector("#tab-profile"),
  profileView: document.querySelector("#profile-view"),
  profileStatus: document.querySelector("#profile-status"),
  profileDisplayName: document.querySelector("#profile-display-name"),
  profileUsername: document.querySelector("#profile-username"),
  profileRole: document.querySelector("#profile-role"),
  profileCreated: document.querySelector("#profile-created"),
  profileCurrentPassword: document.querySelector("#profile-current-password"),
  profileNewPassword: document.querySelector("#profile-new-password"),
  profileConfirmPassword: document.querySelector("#profile-confirm-password"),
  profileSave: document.querySelector("#profile-save"),
  profilePasswordSave: document.querySelector("#profile-password-save"),
  refreshButton: document.querySelector("#refresh-button"),
  newButton: document.querySelector("#new-button"),
  statusTitle: document.querySelector("#status-title"),
  statusDetail: document.querySelector("#status-detail"),
  loadedCount: document.querySelector("#loaded-count"),
  filteredCount: document.querySelector("#filtered-count"),
  selectedId: document.querySelector("#selected-id"),
  selectedDetail: document.querySelector("#selected-detail"),
  listCount: document.querySelector("#list-count"),
  topSharedList: document.querySelector("#top-shared-list"),
  topSharedCount: document.querySelector("#top-shared-count"),
  searchInput: document.querySelector("#search-input"),
  categoryFilter: document.querySelector("#category-filter"),
  sourceFilter: document.querySelector("#source-filter"),
  sortOrder: document.querySelector("#sort-order"),
  bulkBar: document.querySelector("#bulk-bar"),
  bulkCount: document.querySelector("#bulk-count"),
  bulkShow: document.querySelector("#bulk-show"),
  bulkHide: document.querySelector("#bulk-hide"),
  bulkCategory: document.querySelector("#bulk-category"),
  bulkApplyCategory: document.querySelector("#bulk-apply-category"),
  bulkClear: document.querySelector("#bulk-clear"),
  itemList: document.querySelector("#item-list"),
  editorTitle: document.querySelector("#editor-title"),
  editorMode: document.querySelector("#editor-mode"),
  form: document.querySelector("#item-form"),
  itemId: document.querySelector("#item-id"),
  category: document.querySelector("#category-input"),
  itemStatus: document.querySelector("#item-status"),
  itemScheduledAt: document.querySelector("#item-scheduled-at"),
  headline: document.querySelector("#headline-input"),
  headlineSimilarWarning: document.querySelector("#headline-similar-warning"),
  blurb: document.querySelector("#blurb-input"),
  tags: document.querySelector("#tags-input"),
  aiHeadlineBtn: document.querySelector("#ai-headline-btn"),
  aiCategoryBtn: document.querySelector("#ai-category-btn"),
  aiBlurbBtn: document.querySelector("#ai-blurb-btn"),
  aiTagsBtn: document.querySelector("#ai-tags-btn"),
  aiDupesBtn: document.querySelector("#ai-dupes-btn"),
  aiDupesWarning: document.querySelector("#ai-dupes-warning"),
  aiBlurbNote: document.querySelector("#ai-blurb-note"),
  sourceName: document.querySelector("#source-name-input"),
  sourceUrl: document.querySelector("#source-url-input"),
  publishedAt: document.querySelector("#published-at-input"),
  saveButton: document.querySelector("#save-button"),
  removeButton: document.querySelector("#remove-button"),
  resetButton: document.querySelector("#reset-button"),
  readbackStatus: document.querySelector("#readback-status"),
  readbackOutput: document.querySelector("#readback-output"),
  deploySha: document.querySelector("#deploy-sha"),
  deployDetail: document.querySelector("#deploy-detail"),
  ingestFailures: document.querySelector("#ingest-failures"),
  strandedDetail: document.querySelector("#stranded-detail"),
  ingestSuccesses: document.querySelector("#ingest-successes"),
  successDetail: document.querySelector("#success-detail"),
  opsCount: document.querySelector("#ops-count"),
  opsBody: document.querySelector("#ops-body"),
  opsSuccessCount: document.querySelector("#ops-success-count"),
  opsSuccessBody: document.querySelector("#ops-success-body"),
  tabPublish: document.querySelector("#tab-publish"),
  tabLive: document.querySelector("#tab-live"),
  tabSources: document.querySelector("#tab-sources"),
  tabCategories: document.querySelector("#tab-categories"),
  tabOps: document.querySelector("#tab-ops"),
  tabAnalytics: document.querySelector("#tab-analytics"),
  tabShared: document.querySelector("#tab-shared"),
  tabQwen: document.querySelector("#tab-qwen"),
  tabNewsletter: document.querySelector("#tab-newsletter"),
  tabSponsors: document.querySelector("#tab-sponsors"),
  tabDashboard: document.querySelector("#tab-dashboard"),
  publishView: document.querySelector("#publish-view"),
  liveView: document.querySelector("#live-view"),
  sourcesView: document.querySelector("#sources-view"),
  categoriesView: document.querySelector("#categories-view"),
  categoriesCount: document.querySelector("#categories-count"),
  categoriesUsedCount: document.querySelector("#categories-used-count"),
  categoriesListCount: document.querySelector("#categories-list-count"),
  categoriesBody: document.querySelector("#categories-body"),
  categoryAddForm: document.querySelector("#category-add-form"),
  backfillPending: document.querySelector("#backfill-pending"),
  backfillPreviewBtn: document.querySelector("#backfill-preview-btn"),
  backfillRunBtn: document.querySelector("#backfill-run-btn"),
  backfillStopBtn: document.querySelector("#backfill-stop-btn"),
  backfillStatus: document.querySelector("#backfill-status"),
  backfillResults: document.querySelector("#backfill-results"),
  categoryNameInput: document.querySelector("#category-name-input"),
  categoryPatternInput: document.querySelector("#category-pattern-input"),
  sourcesBody: document.querySelector("#sources-body"),
  sourcesCount: document.querySelector("#sources-count"),
  sourcesCountDetail: document.querySelector("#sources-count-detail"),
  sourcesHiddenCount: document.querySelector("#sources-hidden-count"),
  sourcesHiddenDetail: document.querySelector("#sources-hidden-detail"),
  sourcesPageLabel: document.querySelector("#sources-page-label"),
  sourcesPrevPage: document.querySelector("#sources-prev-page"),
  sourcesNextPage: document.querySelector("#sources-next-page"),
  opsView: document.querySelector("#ops-view"),
  analyticsView: document.querySelector("#analytics-view"),
  sharedView: document.querySelector("#shared-view"),
  qwenView: document.querySelector("#qwen-view"),
  qtOutletsBtn: document.querySelector("#qt-outlets-btn"),
  qtOutletsMeta: document.querySelector("#qt-outlets-meta"),
  qtOutletsStatus: document.querySelector("#qt-outlets-status"),
  qtOutletsResults: document.querySelector("#qt-outlets-results"),
  qtHeadlinesBtn: document.querySelector("#qt-headlines-btn"),
  qtHeadlinesMeta: document.querySelector("#qt-headlines-meta"),
  qtHeadlinesStatus: document.querySelector("#qt-headlines-status"),
  qtHeadlinesResults: document.querySelector("#qt-headlines-results"),
  qtTagsPending: document.querySelector("#qt-tags-pending"),
  qtTagsScope: document.querySelector("#qt-tags-scope"),
  qtTagsBatch: document.querySelector("#qt-tags-batch"),
  qtTagsStats: document.querySelector("#qt-tags-stats"),
  qtTagsPreviewBtn: document.querySelector("#qt-tags-preview-btn"),
  qtTagsRunBtn: document.querySelector("#qt-tags-run-btn"),
  qtTagsStopBtn: document.querySelector("#qt-tags-stop-btn"),
  qtTagsStatus: document.querySelector("#qt-tags-status"),
  qtTagsResults: document.querySelector("#qt-tags-results"),
  qtRelatedSelect: document.querySelector("#qt-related-select"),
  qtRelatedBtn: document.querySelector("#qt-related-btn"),
  qtRelatedStatus: document.querySelector("#qt-related-status"),
  qtRelatedResults: document.querySelector("#qt-related-results"),
  qtDupHeadline: document.querySelector("#qt-dup-headline"),
  qtDupBlurb: document.querySelector("#qt-dup-blurb"),
  qtDupBtn: document.querySelector("#qt-dup-btn"),
  qtDupStatus: document.querySelector("#qt-dup-status"),
  qtDupResults: document.querySelector("#qt-dup-results"),
  newsletterView: document.querySelector("#newsletter-view"),
  sponsorsView: document.querySelector("#sponsors-view"),
  dashboardView: document.querySelector("#dashboard-view"),
  dashboardWindow: document.querySelector("#dashboard-window"),
  overallStatus: document.querySelector("#overall-status"),
  overallDetail: document.querySelector("#overall-detail"),
  publicItems: document.querySelector("#public-items"),
  latestItem: document.querySelector("#latest-item"),
  apiHits: document.querySelector("#api-hits"),
  hitErrors: document.querySelector("#hit-errors"),
  postingErrors: document.querySelector("#posting-errors"),
  postingTotal: document.querySelector("#posting-total"),
  trafficTotal: document.querySelector("#traffic-total"),
  trafficBreakdown: document.querySelector("#traffic-breakdown"),
  botTotal: document.querySelector("#bot-total"),
  botBreakdown: document.querySelector("#bot-breakdown"),
  eventsTotal: document.querySelector("#publishing-events-total"),
  eventsBody: document.querySelector("#publishing-events-body"),
  otherEventsTotal: document.querySelector("#other-events-total"),
  otherEventsBody: document.querySelector("#other-events-body"),
  logsTotal: document.querySelector("#logs-total"),
  logsBody: document.querySelector("#logs-body"),
  analyticsVisits: document.querySelector("#analytics-visits"),
  analyticsWindow: document.querySelector("#analytics-window"),
  analyticsPageviews: document.querySelector("#analytics-pageviews"),
  analyticsPvDetail: document.querySelector("#analytics-pv-detail"),
  analyticsDays: document.querySelector("#analytics-days"),
  analyticsBreakdown: document.querySelector("#analytics-breakdown"),
  analyticsWindowSelect: document.querySelector("#analytics-window-select"),
  analyticsCountries: document.querySelector("#analytics-countries"),
  analyticsCountriesTotal: document.querySelector("#analytics-countries-total"),
  analyticsReferrers: document.querySelector("#analytics-referrers"),
  analyticsReferrersTotal: document.querySelector("#analytics-referrers-total"),
  trafficPageviews: document.querySelector("#traffic-pageviews"),
  trafficWindow: document.querySelector("#traffic-window"),
  trafficUniques: document.querySelector("#traffic-uniques"),
  trafficUniquesNote: document.querySelector("#traffic-uniques-note"),
  trafficStories: document.querySelector("#traffic-stories"),
  trafficFeeds: document.querySelector("#traffic-feeds"),
  trafficFeedsNote: document.querySelector("#traffic-feeds-note"),
  trafficDays: document.querySelector("#traffic-days"),
  trafficWindowSelect: document.querySelector("#traffic-window-select"),
  trafficDaily: document.querySelector("#traffic-daily"),
  trafficNote: document.querySelector("#traffic-note"),
  trafficTopStories: document.querySelector("#traffic-top-stories"),
  trafficStoriesTotal: document.querySelector("#traffic-stories-total"),
  trafficCountries: document.querySelector("#traffic-countries"),
  trafficCountriesTotal: document.querySelector("#traffic-countries-total"),
  trafficReferrers: document.querySelector("#traffic-referrers"),
  trafficReferrersTotal: document.querySelector("#traffic-referrers-total"),
  trafficFeedsBreakdown: document.querySelector("#traffic-feeds-breakdown"),
  trafficFeedsTotal: document.querySelector("#traffic-feeds-total"),
  trafficDevices: document.querySelector("#traffic-devices"),
  trafficDevicesTotal: document.querySelector("#traffic-devices-total"),
  trafficOs: document.querySelector("#traffic-os"),
  trafficOsTotal: document.querySelector("#traffic-os-total"),
  trafficBrowsers: document.querySelector("#traffic-browsers"),
  trafficBrowsersTotal: document.querySelector("#traffic-browsers-total"),
  trafficApps: document.querySelector("#traffic-apps"),
  trafficAppsTotal: document.querySelector("#traffic-apps-total"),
  trafficEntries: document.querySelector("#traffic-entries"),
  trafficEntriesTotal: document.querySelector("#traffic-entries-total"),
  newsletterStatus: document.querySelector("#newsletter-status"),
  newsletterForm: document.querySelector("#newsletter-form"),
  newsletterTitle: document.querySelector("#newsletter-title"),
  newsletterBlurb: document.querySelector("#newsletter-blurb"),
  newsletterUrl: document.querySelector("#newsletter-url"),
  newsletterImage: document.querySelector("#newsletter-image"),
  newsletterSave: document.querySelector("#newsletter-save"),
  newsletterUpdateNow: document.querySelector("#newsletter-update-now"),
  newsletterReload: document.querySelector("#newsletter-reload"),
  newsletterPreview: document.querySelector("#newsletter-preview"),
  newsletterPreviewStatus: document.querySelector("#newsletter-preview-status"),
  previewNewsletterImageLink: document.querySelector("#preview-newsletter-image-link"),
  previewNewsletterImage: document.querySelector("#preview-newsletter-image"),
  previewNewsletterTitle: document.querySelector("#preview-newsletter-title"),
  previewNewsletterBlurb: document.querySelector("#preview-newsletter-blurb"),
  previewNewsletterReadLink: document.querySelector("#preview-newsletter-read-link"),
  newsletterReadbackStatus: document.querySelector("#newsletter-readback-status"),
  newsletterReadbackOutput: document.querySelector("#newsletter-readback-output"),
  newsletterArchiveList: document.querySelector("#newsletter-archive-list"),
  newsletterArchiveCount: document.querySelector("#newsletter-archive-count"),
  newsletterArchiveStatus: document.querySelector("#newsletter-archive-status"),
  sponsorsList: document.querySelector("#sponsors-list"),
  sponsorAdd: document.querySelector("#sponsor-add"),
  sponsorsSave: document.querySelector("#sponsors-save"),
  sponsorsCount: document.querySelector("#sponsors-count"),
  sponsorsSaveStatus: document.querySelector("#sponsors-save-status"),
  sponsorsReadbackStatus: document.querySelector("#sponsors-readback-status"),
  sponsorsReadbackOutput: document.querySelector("#sponsors-readback-output"),
  liveEditOverlay: document.querySelector("#live-edit-overlay"),
  liveEditTitle: document.querySelector("#live-edit-title"),
  liveEditMode: document.querySelector("#live-edit-mode"),
  liveEditMeta: document.querySelector("#live-edit-meta"),
  liveEditClose: document.querySelector("#live-edit-close"),
  liveEditForm: document.querySelector("#live-edit-form"),
  liveEditId: document.querySelector("#live-edit-id"),
  liveEditCategory: document.querySelector("#live-edit-category"),
  liveEditHeadline: document.querySelector("#live-edit-headline"),
  liveEditBlurb: document.querySelector("#live-edit-blurb"),
  liveEditSourceName: document.querySelector("#live-edit-source-name"),
  liveEditSourceUrl: document.querySelector("#live-edit-source-url"),
  liveEditPublishedAt: document.querySelector("#live-edit-published-at"),
  liveEditScheduledAt: document.querySelector("#live-edit-scheduled-at"),
  liveEditStatusSelect: document.querySelector("#live-edit-status-select"),
  liveEditTags: document.querySelector("#live-edit-tags"),
  liveEditStatus: document.querySelector("#live-edit-status"),
  liveEditHistory: document.querySelector("#live-edit-history"),
  liveEditHistoryStatus: document.querySelector("#live-edit-history-status"),
  liveEditSave: document.querySelector("#live-edit-save"),
  liveEditRemove: document.querySelector("#live-edit-remove"),
  liveEditCancel: document.querySelector("#live-edit-cancel"),
  liveEditReadbackStatus: document.querySelector("#live-edit-readback-status"),
  liveEditReadbackOutput: document.querySelector("#live-edit-readback-output"),
  liveEditFollowsSelected: document.querySelector("#live-edit-follows-selected"),
  liveEditFollowsWrap: document.querySelector("#live-edit-follows-wrap"),
  liveEditFollowsSummary: document.querySelector("#live-edit-follows-summary"),
  liveEditFollowsSearch: document.querySelector("#live-edit-follows-search"),
  liveEditFollowsOlder: document.querySelector("#live-edit-follows-older"),
  liveEditFollowsAll: document.querySelector("#live-edit-follows-all"),
  liveEditFollowsList: document.querySelector("#live-edit-follows-list"),
  liveEditExtUrl: document.querySelector("#live-edit-ext-url"),
  liveEditExtLabel: document.querySelector("#live-edit-ext-label"),
  liveEditExtDate: document.querySelector("#live-edit-ext-date"),
  liveEditExtAdd: document.querySelector("#live-edit-ext-add"),
  liveEditExtError: document.querySelector("#live-edit-ext-error")
};

function newsletterImageProxyUrl(value) {
  try {
    const url = new URL(String(value || "").trim(), window.location.origin);
    if (url.protocol !== "https:") return "";
    if (!["substackcdn.com", "substack-post-media.s3.amazonaws.com"].includes(url.hostname)) return url.href;
    return `/api/newsletter-image?src=${encodeURIComponent(url.href)}`;
  } catch {
    return "";
  }
}

function setNewsletterPreviewImage(imageUrl) {
  const source = String(imageUrl || "").trim();
  if (!source) {
    els.previewNewsletterImage.removeAttribute("src");
    els.previewNewsletterImage.hidden = true;
    return;
  }

  const preview = els.previewNewsletterImage;
  const optimised = newsletterImageProxyUrl(source);
  preview.hidden = false;
  preview.onerror = () => {
    // The card data is the source of truth. A failed image optimisation must
    // not turn an otherwise valid Substack image into a blank admin preview.
    if (preview.src !== source) preview.src = source;
  };
  preview.src = optimised || source;
}

function switchTab(name) {
  const publish = name === "publish";
  const live = name === "live";
  const sources = name === "sources";
  const categories = name === "categories";
  const ops = name === "ops";
  const analytics = name === "analytics";
  const shared = name === "shared";
  const qwen = name === "qwen";
  const newsletter = name === "newsletter";
  const sponsors = name === "sponsors";
  const dashboard = name === "dashboard";
  const profile = name === "profile";
  els.publishView.hidden = !publish;
  els.liveView.hidden = !live;
  els.sourcesView.hidden = !sources;
  els.categoriesView.hidden = !categories;
  els.opsView.hidden = !ops;
  els.analyticsView.hidden = !analytics;
  if (els.sharedView) els.sharedView.hidden = !shared;
  if (els.qwenView) els.qwenView.hidden = !qwen;
  els.newsletterView.hidden = !newsletter;
  els.sponsorsView.hidden = !sponsors;
  els.dashboardView.hidden = !dashboard;
  els.profileView.hidden = !profile;
  els.tabPublish.classList.toggle("active", publish);
  els.tabLive.classList.toggle("active", live);
  els.tabSources.classList.toggle("active", sources);
  els.tabCategories.classList.toggle("active", categories);
  els.tabOps.classList.toggle("active", ops);
  els.tabAnalytics.classList.toggle("active", analytics);
  if (els.tabShared) els.tabShared.classList.toggle("active", shared);
  if (els.tabQwen) els.tabQwen.classList.toggle("active", qwen);
  els.tabNewsletter.classList.toggle("active", newsletter);
  els.tabSponsors.classList.toggle("active", sponsors);
  els.tabDashboard.classList.toggle("active", dashboard);

  const pageTitles = {
    publish: ["Publish", "Create and manage bulletin items"],
    live: ["Live Items", "Browse and search published items"],
    sources: ["Sources", "Where each item came from, who posted it and when"],
    categories: ["Categories", "Create, rename, delete and manage categories"],
    ops: ["Ingest Log", "Automation and manual runs"],
    analytics: ["Analytics", "Traffic and engagement"],
    shared: ["Top Shared", "Most-shared stories from the public feed"],
    qwen: ["Gemini Tools", "Gemini Helium cleanup, batch tagging & editorial helpers"],
    newsletter: ["Newsletter", "Homepage latest-post card"],
    sponsors: ["Sponsors", "Sponsor blurbs and placements"],
    dashboard: ["Dashboard", "Deploys, traffic and operational health"],
    profile: ["Profile", "Account settings"]
  };
  const pageTitle = document.querySelector("#page-title");
  const pageSub = document.querySelector("#page-sub");
  if (pageTitle) pageTitle.textContent = pageTitles[name][0];
  if (pageSub) pageSub.textContent = pageTitles[name][1];

  closeSidebar();
}

document.addEventListener("DOMContentLoaded", () => {
  checkSession();
});

els.saveTokenButton.addEventListener("click", () => {
  // Native form submit handles login; nothing else needed.
});

async function checkSession() {
  try {
    const response = await fetch("/api/auth/me", { credentials: "same-origin" });
    if (response.status === 200) {
      const payload = await response.json();
      document.body.classList.remove("logged-out");
      const shownName = payload.display_name || payload.username || "";
      state.currentUser = shownName;
      els.whoami.textContent = shownName;
      els.whoami.hidden = false;
      els.whoamiAvatar.textContent = (shownName || "?").charAt(0).toUpperCase();
      els.whoamiAvatar.hidden = false;
      if (payload.role) els.whoamiRole.textContent = payload.role;
      els.authPanel.hidden = true;
      await loadCategories();
      await loadItems();
      loadSourceOptions();
      startNewItem();
      loadOps();
      loadServerTraffic();
      loadAnalytics();
      loadSiteContent();
      loadDashboard();
      loadProfile();
      return;
    }
  } catch {
    // Fall through to the login panel.
  }

  document.body.classList.add("logged-out");
  els.authPanel.hidden = false;
  els.usernameInput.focus();
  const errorParam = new URLSearchParams(window.location.search).get("error");
  setAuthMessage(errorParam ? "Invalid username or password." : "Sign in with your admin account.");
}

async function logout() {
  try {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
  } catch {
    // Best effort; the panel shows either way.
  }
  document.body.classList.add("logged-out");
  els.whoami.hidden = true;
  els.whoami.textContent = "";
  els.authPanel.hidden = false;
  els.usernameInput.focus();
  setAuthMessage("Signed out.");
}

els.tokenButton.addEventListener("click", () => {
  logout();
});

els.tabPublish.addEventListener("click", () => switchTab("publish"));
els.tabLive.addEventListener("click", () => {
  switchTab("live");
  // Refresh the category and source options so the dropdown reflects any
  // category edits made since boot.
  loadCategories();
  loadSourceOptions();
});
// ---------------------------------------------------------------------------
// AI assist (Qwen via /api/ai-assist). Advisory only; every result is
// inserted into the form for Sai/Jon to review before saving.
// ---------------------------------------------------------------------------

async function runAiAssist(action, payload) {
  const response = await fetch("/api/ai-assist", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ action, ...payload })
  });
  if (response.status === 401) throw new Error("Session expired, sign in again.");
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `AI assist returned ${response.status}`);
  }
  return response.json();
}

function setAiButtonBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.originalLabel = label || button.textContent;
    button.textContent = "…";
    button.disabled = true;
  } else {
    button.textContent = button.dataset.originalLabel || button.textContent;
    button.disabled = false;
  }
}

function aiError(button, message) {
  setAiButtonBusy(button, false);
  console.error("AI assist:", message);
  const warning = els.aiDupesWarning;
  if (warning) {
    warning.textContent = `AI assist error: ${message}`;
    warning.hidden = false;
  }
}

function wireAiAssist() {
  // Suggest headline from the blurb.
  els.aiHeadlineBtn?.addEventListener("click", async () => {
    const blurb = (els.blurb.value || "").trim();
    if (!blurb) return;
    setAiButtonBusy(els.aiHeadlineBtn, true);
    try {
      const data = await runAiAssist("suggest_headline", { blurb });
      if (data.result) els.headline.value = data.result;
    } catch (error) {
      aiError(els.aiHeadlineBtn, error.message);
    } finally {
      setAiButtonBusy(els.aiHeadlineBtn, false);
    }
  });

  // Suggest category from the blurb.
  els.aiCategoryBtn?.addEventListener("click", async () => {
    const blurb = (els.blurb.value || "").trim();
    if (!blurb) return;
    setAiButtonBusy(els.aiCategoryBtn, true);
    try {
      const data = await runAiAssist("suggest_category", { blurb, headline: els.headline.value });
      if (data.result) els.category.value = data.result;
    } catch (error) {
      aiError(els.aiCategoryBtn, error.message);
    } finally {
      setAiButtonBusy(els.aiCategoryBtn, false);
    }
  });

  // Tighten the blurb.
  els.aiBlurbBtn?.addEventListener("click", async () => {
    const blurb = (els.blurb.value || "").trim();
    if (!blurb) return;
    setAiButtonBusy(els.aiBlurbBtn, true);
    try {
      const data = await runAiAssist("tighten_blurb", { blurb });
      if (data.result) {
        els.blurb.value = data.result;
        if (els.aiBlurbNote) {
          els.aiBlurbNote.innerHTML = "<strong>Tightened.</strong> Review before saving.";
          els.aiBlurbNote.hidden = false;
        }
      }
    } catch (error) {
      aiError(els.aiBlurbBtn, error.message);
    } finally {
      setAiButtonBusy(els.aiBlurbBtn, false);
    }
  });

  // Suggest tags from the blurb.
  els.aiTagsBtn?.addEventListener("click", async () => {
    const blurb = (els.blurb.value || "").trim();
    if (!blurb) return;
    setAiButtonBusy(els.aiTagsBtn, true);
    try {
      const data = await runAiAssist("suggest_tags", { blurb, headline: els.headline.value });
      if (Array.isArray(data.tags) && data.tags.length) {
        els.tags.value = data.tags.join(", ");
      }
    } catch (error) {
      aiError(els.aiTagsBtn, error.message);
    } finally {
      setAiButtonBusy(els.aiTagsBtn, false);
    }
  });

  // Semantic duplicate check against the bulletin.
  els.aiDupesBtn?.addEventListener("click", async () => {
    const blurb = (els.blurb.value || "").trim();
    const headline = (els.headline.value || "").trim();
    if (!blurb && !headline) return;
    setAiButtonBusy(els.aiDupesBtn, true);
    try {
      const data = await runAiAssist("check_duplicates", { blurb, headline, sourceUrl: els.sourceUrl.value });
      const matches = Array.isArray(data.matches) ? data.matches : [];
      if (els.aiDupesWarning) {
        if (!matches.length) {
          els.aiDupesWarning.textContent = `No same-story matches found across ${data.checked ?? 0} recent items.`;
          els.aiDupesWarning.classList.add("ok");
        } else {
          const lines = matches.map((m) => `"${m.headline}" (${m.source_name || "?"}, id ${m.id})`).join(" | ");
          els.aiDupesWarning.textContent = `Possible same story (${matches.length}): ${lines}`;
          els.aiDupesWarning.classList.remove("ok");
        }
        els.aiDupesWarning.hidden = false;
      }
    } catch (error) {
      aiError(els.aiDupesBtn, error.message);
    } finally {
      setAiButtonBusy(els.aiDupesBtn, false);
    }
  });
}

wireAiAssist();

els.tabSources.addEventListener("click", () => {
  switchTab("sources");
  loadSources();
});
els.sourcesPrevPage.addEventListener("click", () => {
  if (state.sourcesPage <= 0) return;
  state.sourcesPage -= 1;
  loadSources();
});
els.sourcesNextPage.addEventListener("click", () => {
  if ((state.sourcesPage + 1) * state.sourcesPageSize >= state.sourcesTotal) return;
  state.sourcesPage += 1;
  loadSources();
});
els.tabCategories.addEventListener("click", () => {
  switchTab("categories");
  loadCategories();
});
els.tabDashboard.addEventListener("click", () => switchTab("dashboard"));
els.tabProfile.addEventListener("click", () => switchTab("profile"));
els.tabOps.addEventListener("click", () => switchTab("ops"));
els.tabAnalytics.addEventListener("click", () => switchTab("analytics"));
els.tabShared?.addEventListener("click", () => {
  switchTab("shared");
  loadTopShared();
});
els.tabQwen?.addEventListener("click", () => {
  switchTab("qwen");
  loadQwenToolsTab();
});
els.qtOutletsBtn?.addEventListener("click", () => runQtOutletsAudit());
els.qtHeadlinesBtn?.addEventListener("click", () => runQtHeadlinesAudit());
els.qtTagsScope?.addEventListener("change", () => loadQwenToolsTab());
els.qtTagsPreviewBtn?.addEventListener("click", () => runQtTagsBackfill({ dryRun: true }));
els.qtTagsRunBtn?.addEventListener("click", () => runQtTagsBackfill({ dryRun: false }));
els.qtTagsStopBtn?.addEventListener("click", () => {
  state.qtTagsAbort = true;
  if (els.qtTagsStatus) els.qtTagsStatus.textContent = "Stopping after current batch…";
});
els.qtRelatedBtn?.addEventListener("click", () => runQtFindRelated());
els.qtDupBtn?.addEventListener("click", () => runQtCheckDuplicates());
els.tabNewsletter.addEventListener("click", () => switchTab("newsletter"));
els.tabSponsors.addEventListener("click", () => switchTab("sponsors"));

els.newsletterForm.addEventListener("submit", (event) => {
  event.preventDefault();
  saveNewsletter();
});
els.categoryAddForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const name = els.categoryNameInput.value.trim();
  const pattern = els.categoryPatternInput.value.trim();
  if (!name) return;
  createCategory(name, pattern).then(() => {
    els.categoryNameInput.value = "";
    els.categoryPatternInput.value = "";
  });
});
els.backfillPreviewBtn?.addEventListener("click", () => runQwenBackfill({ dryRun: true }));
els.backfillRunBtn?.addEventListener("click", () => runQwenBackfill({ dryRun: false }));
els.backfillStopBtn?.addEventListener("click", () => {
  state.backfillAbort = true;
  if (els.backfillStatus) els.backfillStatus.textContent = "Stopping after current batch…";
});
els.newsletterReload.addEventListener("click", () => {
  resetNewsletterEditing();
  loadLatestSubstackPost();
});
els.newsletterUpdateNow.addEventListener("click", updateNewsletterNow);
els.sponsorAdd.addEventListener("click", () => {
  state.sponsors.push({ name: "", blurb: "", url: "", logo: "", enabled: false });
  renderSponsors();
});
els.sponsorsSave.addEventListener("click", saveSponsors);
els.profileSave.addEventListener("click", saveProfile);
els.profilePasswordSave.addEventListener("click", changePassword);

els.refreshButton.addEventListener("click", () => {
  loadItems();
  loadOps();
  loadServerTraffic();
  loadAnalytics();
  loadDashboard();
});

const mobileRefreshButton = document.querySelector("#mobile-refresh-button");
const mobileNewButton = document.querySelector("#mobile-new-button");

if (mobileRefreshButton) {
  mobileRefreshButton.addEventListener("click", () => {
    loadItems();
    loadOps();
    loadServerTraffic();
    loadAnalytics();
    loadDashboard();
  });
}

if (mobileNewButton) {
  mobileNewButton.addEventListener("click", () => {
    startNewItem();
    switchTab("publish");
  });
}
els.trafficWindowSelect?.addEventListener("change", () => loadServerTraffic());
els.analyticsWindowSelect.addEventListener("change", () => loadAnalytics());
els.dashboardWindow.addEventListener("change", () => loadDashboard());
els.searchInput.addEventListener("input", filterItems);
els.categoryFilter.addEventListener("change", () => {
  state.category = els.categoryFilter.value;
  // Server-side filter: jump to page 1 and page through that category's items.
  fetchPage(1);
});
els.sourceFilter?.addEventListener("change", () => {
  state.source = els.sourceFilter.value;
  // Server-side filter: jump to page 1 and page through that source's items.
  fetchPage(1);
});
els.sortOrder?.addEventListener("change", () => {
  state.sort = els.sortOrder.value;
  filterItems();
});
els.bulkShow?.addEventListener("click", () => bulkUpdate({ status: "published" }));
els.bulkHide?.addEventListener("click", () => bulkUpdate({ status: "hidden" }));
els.bulkClear?.addEventListener("click", clearBulkSelection);
els.bulkCategory?.addEventListener("change", () => {
  if (els.bulkApplyCategory) els.bulkApplyCategory.disabled = !els.bulkCategory.value;
});
els.bulkApplyCategory?.addEventListener("click", () => {
  if (els.bulkCategory && els.bulkCategory.value) {
    bulkUpdate({ category: els.bulkCategory.value });
  }
});
els.blurb.addEventListener("input", maybeAutoFillCategory);
els.headline.addEventListener("input", maybeAutoFillCategory);
els.sourceName.addEventListener("input", maybeAutoFillCategory);
els.headline.addEventListener("input", checkSimilarHeadline);
els.blurb.addEventListener("input", checkSimilarHeadline);
els.headline.addEventListener("input", checkStoryMatch);
els.blurb.addEventListener("input", checkStoryMatch);
els.sourceUrl.addEventListener("input", maybeAutoFillSourceName);
els.newButton.addEventListener("click", () => {
  startNewItem();
  switchTab("publish");
});
els.resetButton.addEventListener("click", () => {
  if (state.mode === "new") startNewItem();
  else if (state.selected) selectItem(state.selected.id);
});

els.removeButton.addEventListener("click", async () => {
  if (!state.selected || state.mode === "new") return;
  const ok = window.confirm(`Remove bulletin item ${state.selected.id}? This hides it from the public site, API, RSS and JSON feed.`);
  if (!ok) return;

  await mutateItem("DELETE", { id: String(state.selected.id) }, "Removed");
});

els.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = collectForm();

  if (!payload.blurb || !payload.sourceName || !payload.sourceUrl || !payload.category) {
    setStatus("Missing fields", "Blurb, source, URL and category are required.");
    return;
  }

  if (state.mode === "new") {
    await mutateItem("POST", payload, "Created");
    return;
  }

  if (!state.selected) return;
  payload.id = String(state.selected.id);
  await mutateItem("PATCH", payload, "Saved");
});

els.liveEditClose.addEventListener("click", closeLiveEditor);
els.liveEditCancel.addEventListener("click", closeLiveEditor);
els.liveEditForm.addEventListener("submit", (event) => {
  event.preventDefault();
  saveLiveEditor();
});
els.liveEditRemove.addEventListener("click", removeLiveEditor);
els.liveEditFollowsSearch?.addEventListener("input", () => renderFollowsCandidates());
els.liveEditFollowsOlder?.addEventListener("change", () => renderFollowsCandidates());
els.liveEditFollowsAll?.addEventListener("change", () => renderFollowsCandidates());
els.liveEditExtAdd?.addEventListener("click", () => addExternalContextLink());
[els.liveEditExtUrl, els.liveEditExtLabel].forEach((input) => {
  input?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addExternalContextLink();
    }
  });
});
els.liveEditOverlay.addEventListener("click", (event) => {
  if (event.target === els.liveEditOverlay) closeLiveEditor();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !els.liveEditOverlay.hidden) {
    closeLiveEditor();
    return;
  }

  // Global shortcuts are disabled while the user is typing in a field,
  // except Ctrl/Cmd+S (save) and Escape.
  const target = event.target;
  const typing =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target?.isContentEditable;

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (!els.liveEditOverlay.hidden && els.liveEditForm) {
      els.liveEditForm.requestSubmit();
    } else if (els.form) {
      els.form.requestSubmit();
    }
    return;
  }

  if (typing) return;

  if (event.key === "/") {
    event.preventDefault();
    els.searchInput?.focus();
    return;
  }

  if (event.key === "j" || event.key === "k") {
    const rows = [...document.querySelectorAll(".item-row")];
    if (!rows.length) return;
    event.preventDefault();
    const current = document.activeElement instanceof HTMLElement ? rows.indexOf(document.activeElement) : -1;
    let next = current;
    if (event.key === "j") next = current + 1 >= rows.length ? current : current + 1;
    else next = current - 1 < 0 ? (current === -1 ? rows.length - 1 : current) : current - 1;
    if (next === -1) next = 0;
    rows[next].focus();
    rows[next].scrollIntoView({ block: "nearest" });
  }
});

let loadCount = 0;
function beginLoad() {
  loadCount += 1;
  if (els.loadBar) els.loadBar.hidden = false;
}
function endLoad() {
  loadCount = Math.max(0, loadCount - 1);
  if (els.loadBar && loadCount === 0) els.loadBar.hidden = true;
}

async function loadItems() {
  beginLoad();
  setStatus("Loading", "Fetching live D1 items");

  try {
    // Fetch page 1 only (25 items). Next/Previous refetch the relevant
    // offset from the server instead of growing the loaded set.
    await fetchPage(1);
    await loadTopShared();
  } catch (error) {
    setStatus("Error", error.message);
  } finally {
    endLoad();
  }
}

// Load a single page of 25 items from the server, replacing the current
// list. Used by the pagination controls so each page fetch shows exactly
// that page's items (offset paging) rather than appending to a growing list.
async function fetchPage(targetPage) {
  if (state.loadingMore) return;
  state.loadingMore = true;
  beginLoad();
  const pageSize = 25;
  const offset = (targetPage - 1) * pageSize;
  try {
    const response = await fetch(`/api/items?status=all&limit=${pageSize}&offset=${offset}&source=${encodeURIComponent(state.source || "")}&category=${encodeURIComponent(state.category || "")}&_=${Date.now()}`, {
      headers: { accept: "application/json", "cache-control": "no-cache" }
    });
    if (response.status === 401) {
      throw new Error("Admin session expired, sign in again.");
    }
    if (!response.ok) throw new Error(`/api/items returned ${response.status}`);
    const payload = await response.json();
    const allItems = Array.isArray(payload.items) ? payload.items : [];

    state.items = allItems;
    state.apiTotal = Number(payload.total) || offset + allItems.length;
    state.page = targetPage;
    populateCategoryFilter();
    filterItems(true);
    setStatus("Ready", `Page ${targetPage}: ${allItems.length} items`);
  } catch (error) {
    setStatus("Error", error.message);
  } finally {
    state.loadingMore = false;
    endLoad();
  }
}

async function loadSources() {
  beginLoad();
  try {
    const offset = state.sourcesPage * state.sourcesPageSize;
    const response = await fetch(`/api/items?status=all&limit=${state.sourcesPageSize}&offset=${offset}&_=${Date.now()}`, {
      headers: { accept: "application/json", "cache-control": "no-cache" },
      credentials: "same-origin"
    });
    if (response.status === 401) throw new Error("Session expired, sign in again.");
    if (!response.ok) throw new Error(`/api/items returned ${response.status}`);
    const payload = await response.json();
    const total = Number(payload.total) || 0;
    if (state.sourcesPage > 0 && offset >= total) {
      state.sourcesPage = Math.max(0, Math.ceil(total / state.sourcesPageSize) - 1);
      return loadSources();
    }
    state.sourcesTotal = total;
    renderSources(Array.isArray(payload.items) ? payload.items : [], {
      total,
      hidden: Number(payload.summary?.hidden) || 0
    });
  } catch (error) {
    els.sourcesCount.textContent = "Error";
    els.sourcesCountDetail.textContent = error.message;
  } finally {
    endLoad();
  }
}

const POSTER_LABELS = {
  telegram_rapid_transit: "Rapid Transit",
  admin_ingest: "Admin ingest",
  telegram_backup_bot: "Backup bot",
  daily_news_automation: "Daily News Automation",
  "": "Not recorded"
};

function displayPoster(value) {
  const v = String(value || "").trim();
  if (!v) return "Not recorded";
  return POSTER_LABELS[v] || v;
}

function displayVia(value) {
  const v = String(value || "").trim();
  if (!v) return "-";
  return POSTER_LABELS[v] || v;
}

function renderSources(items, summary = {}) {
  els.sourcesBody.replaceChildren();
  const total = Number(summary.total) || 0;
  const hidden = Number(summary.hidden) || 0;
  els.sourcesCount.textContent = String(total);
  els.sourcesCountDetail.textContent = `${hidden} hidden`;
  els.sourcesHiddenCount.textContent = String(hidden);
  els.sourcesHiddenDetail.textContent = `${total - hidden} visible`;

  if (!total) {
    els.sourcesBody.append(emptyTableRow(7, "No items tracked yet."));
  } else {
    for (const item of items) {
      const tr = document.createElement("tr");
      tr.className = item.status === "hidden" ? "item-row item-row-hidden" : "item-row";
      tr.append(cell(String(item.id), "nowrap id-cell", "ID"));
      tr.append(cell(item.headline || item.title || firstWords(item.blurb, 12), "truncate", "Title"));
      tr.append(cell(item.source_name || "-", "truncate", "Source"));
      tr.append(cell(displayPoster(item.posted_by), "", "Posted by"));
      tr.append(cell(displayVia(item.posted_via), "", "Via"));
      tr.append(cell(formatDateTime(item.published_at || item.created_at), "nowrap", "When"));
      tr.append(cell(item.status === "hidden" ? "Hidden" : "Published", item.status === "hidden" ? "status-error" : "status-ok", "Status"));
      els.sourcesBody.append(tr);
    }
  }

  const start = total ? state.sourcesPage * state.sourcesPageSize + 1 : 0;
  const end = Math.min((state.sourcesPage + 1) * state.sourcesPageSize, total);
  els.sourcesPageLabel.textContent = total ? `Showing ${start}–${end} of ${total}` : "No sources to show";
  els.sourcesPrevPage.disabled = state.sourcesPage === 0;
  els.sourcesNextPage.disabled = end >= total;
}

async function loadBackfillPending() {
  if (!els.backfillPending) return;
  try {
    const response = await fetch(`/api/admin/backfill-categories?days=45&_=${Date.now()}`, {
      headers: { accept: "application/json", "cache-control": "no-cache" },
      credentials: "same-origin"
    });
    if (!response.ok) return;
    const data = await response.json();
    if (data && data.ok) {
      els.backfillPending.textContent = `${data.pending} pending`;
    }
  } catch {
    // Non-blocking badge.
  }
}

function appendBackfillRows(results, dryRun) {
  if (!els.backfillResults || !Array.isArray(results) || !results.length) return;
  els.backfillResults.hidden = false;
  for (const r of results) {
    const row = document.createElement("div");
    row.className = "backfill-row";

    const title = document.createElement("div");
    title.className = "backfill-row-title";
    title.textContent = `#${r.id} · ${r.headline || "Untitled"}`;

    const meta = document.createElement("div");
    meta.className = r.changed ? "backfill-row-meta is-changed" : "backfill-row-meta";
    const catPart = r.new_category !== r.old_category
      ? `${r.old_category} → ${r.new_category}`
      : r.new_category;
    const countryPart = r.new_country && r.new_country !== r.old_country
      ? ` · +${r.new_country}`
      : (r.new_country ? ` · ${r.new_country}` : "");
    const prefix = dryRun ? "[preview] " : "";
    meta.textContent = `${prefix}${catPart}${countryPart}`;

    row.append(title, meta);
    els.backfillResults.append(row);
  }
}

async function runQwenBackfill({ dryRun = false } = {}) {
  if (state.backfillRunning) return;
  state.backfillRunning = true;
  state.backfillAbort = false;

  if (els.backfillPreviewBtn) els.backfillPreviewBtn.disabled = true;
  if (els.backfillRunBtn) els.backfillRunBtn.disabled = true;
  if (els.backfillStopBtn) els.backfillStopBtn.hidden = dryRun;
  if (els.backfillStatus) {
    els.backfillStatus.hidden = false;
    els.backfillStatus.textContent = dryRun ? "Previewing 10 items with Gemini…" : "Starting Gemini backfill (last 45 days)…";
  }
  if (els.backfillResults) {
    els.backfillResults.replaceChildren();
    els.backfillResults.hidden = true;
  }

  let totalProcessed = 0;
  let totalUpdated = 0;
  let skipIds = [];

  try {
    while (!state.backfillAbort) {
      const response = await fetch("/api/admin/backfill-categories", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ days: 45, limit: 10, dry_run: dryRun, skip_ids: skipIds })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        throw new Error(data.error || `Request failed (${response.status})`);
      }

      totalProcessed += Number(data.processed || 0);
      totalUpdated += Number(data.updated || 0);
      if (Array.isArray(data.skip_ids) && data.skip_ids.length) {
        skipIds = [...skipIds, ...data.skip_ids];
      }
      appendBackfillRows(data.results || [], dryRun);

      if (els.backfillPending && data.remaining != null) {
        els.backfillPending.textContent = `${data.remaining} pending`;
      }
      if (els.backfillStatus) {
        els.backfillStatus.textContent = dryRun
          ? `Previewed ${totalProcessed} items (${data.remaining} more remaining).`
          : `Sorted ${totalUpdated} of ${totalProcessed} checked · ${data.remaining} remaining…`;
      }

      if (dryRun || !data.processed || !data.remaining) break;
    }

    if (!dryRun && els.backfillStatus) {
      els.backfillStatus.textContent = state.backfillAbort
        ? `Stopped. Updated ${totalUpdated} of ${totalProcessed} checked.`
        : `Done. Updated ${totalUpdated} of ${totalProcessed} checked.`;
    }
    if (!dryRun) {
      loadCategories();
      if (typeof loadItems === "function") loadItems();
    }
  } catch (error) {
    if (els.backfillStatus) {
      els.backfillStatus.textContent = `Error: ${error?.message || "Backfill failed"}`;
    }
  } finally {
    state.backfillRunning = false;
    state.backfillAbort = false;
    if (els.backfillPreviewBtn) els.backfillPreviewBtn.disabled = false;
    if (els.backfillRunBtn) els.backfillRunBtn.disabled = false;
    if (els.backfillStopBtn) els.backfillStopBtn.hidden = true;
  }
}

async function loadCategories() {
  loadBackfillPending();
  beginLoad();
  try {
    const response = await fetch(`/api/admin/categories?_=${Date.now()}`, {
      headers: { accept: "application/json", "cache-control": "no-cache" },
      credentials: "same-origin"
    });
    if (response.status === 401) throw new Error("Session expired, sign in again.");
    if (!response.ok) throw new Error(`/api/admin/categories returned ${response.status}`);
    const payload = await response.json();
    const categories = Array.isArray(payload.categories) ? payload.categories : [];
    state.categoryRules = categories
      .filter((cat) => !cat.legacy && cat.pattern)
      .flatMap((cat) => {
        try {
          return [{ name: cat.name, pattern: new RegExp(cat.pattern, "i") }];
        } catch {
          return [];
        }
      });
    state.categories = categories.map((cat) => cat.name);
    state.categoryCounts = {};
    for (const cat of categories) {
      state.categoryCounts[cat.name] = Number(cat.count) || 0;
    }
    renderCategories(categories);
  } catch (error) {
    els.categoriesCount.textContent = "Error";
    els.categoriesListCount.textContent = error.message;
  } finally {
    endLoad();
  }
}

function renderCategories(categories) {
  els.categoriesBody.replaceChildren();
  els.categoriesCount.textContent = String(categories.length);
  els.categoriesUsedCount.textContent = String(categories.filter((cat) => cat.count > 0).length);
  els.categoriesListCount.textContent = `${categories.length} total`;

  if (!categories.length) {
    els.categoriesBody.append(emptyTableRow(5, "No categories found."));
    return;
  }

  for (const cat of categories) {
    const tr = document.createElement("tr");
    tr.append(cell(cat.name, "truncate", "Name"));
    tr.append(cell(String(cat.count), "", "Items"));
    tr.append(cell(cat.pattern || "—", "truncate pattern-cell", "Pattern"));
    tr.append(cell(cat.legacy ? "Legacy" : "Main", cat.legacy ? "status-error" : "status-ok", "Type"));

    const actions = document.createElement("td");
    actions.className = "nowrap";
    actions.dataset.label = "Actions";

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "btn btn-ghost";
    renameBtn.textContent = "Rename";
    renameBtn.style.padding = "4px 8px";
    renameBtn.style.fontSize = "12px";
    renameBtn.addEventListener("click", () => renameCategory(cat));
    actions.append(renameBtn);

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "btn btn-danger";
    deleteBtn.textContent = "Delete";
    deleteBtn.style.padding = "4px 8px";
    deleteBtn.style.fontSize = "12px";
    deleteBtn.addEventListener("click", () => deleteCategory(cat));
    actions.append(deleteBtn);

    tr.append(actions);
    els.categoriesBody.append(tr);
  }
}

async function createCategory(name, pattern) {
  try {
    const response = await fetch("/api/admin/categories", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ name, pattern })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `POST returned ${response.status}`);
    await loadCategories();
  } catch (error) {
    setStatus("Error", `Create category failed: ${error.message}`);
  }
}

async function renameCategory(cat) {
  const newName = window.prompt(`Rename "${cat.name}" to:`, cat.name);
  if (newName === null) return;
  const cleanName = newName.trim();
  if (!cleanName || cleanName === cat.name) return;

  try {
    const response = await fetch("/api/admin/categories", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ name: cat.name, newName: cleanName })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `PATCH returned ${response.status}`);
    setStatus("Saved", `Category renamed to ${cleanName}. Items updated.`);
    await loadCategories();
    await loadItems();
  } catch (error) {
    setStatus("Error", `Rename failed: ${error.message}`);
  }
}

async function deleteCategory(cat) {
  if (cat.count > 0) {
    const reassign = window.prompt(
      `"${cat.name}" is on ${cat.count} live item(s). Enter the category to reassign them to, or leave blank to use "Other news":`,
      "Other news"
    );
    if (reassign === null) return;
    const target = reassign.trim() || "Other news";
    const confirmed = window.confirm(`Delete "${cat.name}" and move its ${cat.count} item(s) to "${target}"?`);
    if (!confirmed) return;
    try {
      const response = await fetch("/api/admin/categories", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ name: cat.name, reassignTo: target })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `DELETE returned ${response.status}`);
      setStatus("Saved", `Category "${cat.name}" deleted. Items moved to "${target}".`);
      await loadCategories();
      await loadItems();
    } catch (error) {
      setStatus("Error", `Delete failed: ${error.message}`);
    }
    return;
  }

  const confirmed = window.confirm(`Delete category "${cat.name}"?`);
  if (!confirmed) return;
  try {
    const response = await fetch("/api/admin/categories", {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ name: cat.name, reassignTo: "Other news" })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `DELETE returned ${response.status}`);
    setStatus("Saved", `Category "${cat.name}" deleted.`);
    await loadCategories();
    await loadItems();
  } catch (error) {
    setStatus("Error", `Delete failed: ${error.message}`);
  }
}

async function loadOps() {
  beginLoad();
  try {
    const since = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();
    const response = await fetch(`/api/dashboard?since=${encodeURIComponent(since)}&limit=50`, {
      headers: { accept: "application/json" },
      credentials: "same-origin"
    });
    if (!response.ok) throw new Error(`/api/dashboard returned ${response.status}`);
    const payload = await response.json();
    renderOps(payload);
  } catch (error) {
    els.deployDetail.textContent = error.message;
  } finally {
    endLoad();
  }
}

async function loadServerTraffic() {
  if (!els.trafficPageviews) return;
  beginLoad();
  try {
    const days = els.trafficWindowSelect?.value || "7";
    const response = await fetch(`/api/traffic?days=${encodeURIComponent(days)}&_=${Date.now()}`, {
      headers: { accept: "application/json" },
      credentials: "same-origin"
    });
    if (!response.ok) throw new Error(`/api/traffic returned ${response.status}`);
    const payload = await response.json();
    renderServerTraffic(payload);
  } catch (error) {
    els.trafficPageviews.textContent = "Error";
    if (els.trafficWindow) els.trafficWindow.textContent = error.message;
  } finally {
    endLoad();
  }
}

function renderServerTraffic(payload) {
  const totals = payload.totals || {};
  const daily = Array.isArray(payload.daily) ? payload.daily : [];
  const win = payload.window || {};
  const feedsTotal = Number(totals.rssHits || 0) + Number(totals.feedJsonHits || 0) + Number(totals.apiHits || 0);

  els.trafficPageviews.textContent = formatNumber(totals.pageViews || 0);
  if (els.trafficWindow) els.trafficWindow.textContent = `${win.days || 7} day window (UTC)`;
  if (els.trafficUniques) els.trafficUniques.textContent = formatNumber(totals.dailyUniques || 0);
  if (els.trafficUniquesNote) {
    els.trafficUniquesNote.textContent = win.days === 1 ? "Estimated unique visitors today" : "Sum of per-day unique visitors";
  }
  if (els.trafficStories) els.trafficStories.textContent = formatNumber(totals.storyOpens || 0);
  if (els.trafficFeeds) els.trafficFeeds.textContent = formatNumber(feedsTotal);
  if (els.trafficNote && payload.note) els.trafficNote.textContent = payload.note;

  if (els.trafficDays) els.trafficDays.textContent = `${daily.length} day${daily.length === 1 ? "" : "s"} with data`;

  if (els.trafficDaily) {
    els.trafficDaily.replaceChildren();
    if (!daily.length) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No server traffic recorded yet. Counts begin as soon as visitors open bulletin.asiatechreview.com.";
      els.trafficDaily.append(empty);
    } else {
      const max = Math.max(...daily.map((day) => Number(day.pageViews || 0)), 1);
      for (const day of daily) {
        const row = document.createElement("div");
        row.className = "bar-row traffic-bar-row";

        const label = document.createElement("span");
        label.textContent = day.date || "-";
        row.append(label);

        const track = document.createElement("div");
        track.className = "bar-track";
        const fill = document.createElement("div");
        fill.className = "bar-fill";
        const views = Number(day.pageViews || 0);
        fill.style.width = `${views > 0 ? Math.max(4, (views / max) * 100) : 0}%`;
        track.append(fill);
        row.append(track);

        const value = document.createElement("span");
        value.className = "bar-value";
        value.textContent = `${formatNumber(views)} views · ${formatNumber(day.uniques || 0)} uniq`;
        row.append(value);

        els.trafficDaily.append(row);
      }
    }
  }

  const topStories = Array.isArray(payload.topStories) ? payload.topStories : [];
  if (els.trafficStoriesTotal) els.trafficStoriesTotal.textContent = `${formatNumber(topStories.length)} shown`;
  if (els.trafficTopStories) {
    els.trafficTopStories.replaceChildren();
    if (!topStories.length) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No shared story opens in this window.";
      els.trafficTopStories.append(empty);
    } else {
      for (const story of topStories) {
        const row = document.createElement("div");
        row.className = "traffic-story-row";

        const main = document.createElement("div");
        main.className = "traffic-story-main";

        const link = document.createElement("a");
        link.className = "traffic-story-link";
        link.href = `https://bulletin.asiatechreview.com/?item=${encodeURIComponent(story.itemKey)}`;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = story.headline || `Story ${story.itemKey}`;
        main.append(link);

        const meta = document.createElement("span");
        meta.className = "traffic-story-meta";
        meta.textContent = story.sourceName ? `${story.sourceName} · ?item=${story.itemKey}` : `?item=${story.itemKey}`;
        main.append(meta);

        const hits = document.createElement("span");
        hits.className = "traffic-story-hits";
        hits.textContent = `${formatNumber(story.hits || 0)} opens`;

        row.append(main, hits);
        els.trafficTopStories.append(row);
      }
    }
  }

  const breakdowns = payload.breakdowns || {};
  const countries = {};
  for (const [code, count] of Object.entries(breakdowns.countries || {})) {
    const label = code === "XX" ? "Unknown" : (COUNTRY_NAMES[code] || code);
    countries[label] = count;
  }
  renderAnalyticsBreakdown(countries, els.trafficCountries, els.trafficCountriesTotal);
  renderAnalyticsBreakdown(breakdowns.referrers || {}, els.trafficReferrers, els.trafficReferrersTotal);
  renderAnalyticsBreakdown(breakdowns.feeds || {}, els.trafficFeedsBreakdown, els.trafficFeedsTotal);
  renderAnalyticsBreakdown(breakdowns.devices || {}, els.trafficDevices, els.trafficDevicesTotal);
  renderAnalyticsBreakdown(breakdowns.os || {}, els.trafficOs, els.trafficOsTotal);
  renderAnalyticsBreakdown(breakdowns.browsers || {}, els.trafficBrowsers, els.trafficBrowsersTotal);
  renderAnalyticsBreakdown(breakdowns.apps || {}, els.trafficApps, els.trafficAppsTotal);
  renderAnalyticsBreakdown(breakdowns.entries || {}, els.trafficEntries, els.trafficEntriesTotal);
}

async function loadAnalytics() {
  beginLoad();
  try {
    const days = els.analyticsWindowSelect.value || "7";
    const response = await fetch(`/api/analytics?days=${days}&_=${Date.now()}`, {
      headers: { accept: "application/json" },
      credentials: "same-origin"
    });    if (!response.ok) throw new Error(`/api/analytics returned ${response.status}`);
    const payload = await response.json();
    renderAnalytics(payload);
  } catch (error) {
    els.analyticsVisits.textContent = "Error";
    els.analyticsWindow.textContent = error.message;
  } finally {
    endLoad();
  }
}

function renderAnalytics(payload) {  const totals = payload.totals || {};
  const daily = Array.isArray(payload.daily) ? payload.daily : [];
  const window = payload.window || {};

  els.analyticsVisits.textContent = formatNumber(totals.visits);
  els.analyticsWindow.textContent = `${window.days || 7} day window`;
  els.analyticsPageviews.textContent = formatNumber(totals.pageViews);
  els.analyticsPvDetail.textContent = `${daily.length} days with data`;

  els.analyticsDays.textContent = `${daily.length} days shown`;
  els.analyticsBreakdown.replaceChildren();

  const breakdowns = payload.breakdowns || {};
  const countries = {};
  for (const [code, count] of Object.entries(breakdowns.countries || {})) {
    countries[COUNTRY_NAMES[code] || code] = count;
  }
  renderAnalyticsBreakdown(countries, els.analyticsCountries, els.analyticsCountriesTotal);
  renderAnalyticsBreakdown(breakdowns.referrers, els.analyticsReferrers, els.analyticsReferrersTotal);

  if (!daily.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No analytics data yet. The beacon went live today, so check back in a day or two.";
    els.analyticsBreakdown.append(empty);
    return;
  }

  const max = Math.max(...daily.map((day) => day.visits), 1);
  for (const day of daily) {
    const row = document.createElement("div");
    row.className = "bar-row traffic-bar-row";

    const label = document.createElement("span");
    label.className = "bar-label";
    label.textContent = day.date || "-";
    row.append(label);

    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = "bar-fill";
    fill.style.width = `${Math.max(4, (day.visits / max) * 100)}%`;
    track.append(fill);
    row.append(track);

    const value = document.createElement("span");
    value.className = "bar-value";
    value.textContent = `${formatNumber(day.visits)} visits · ${formatNumber(day.pageViews)} views`;
    row.append(value);
    els.analyticsBreakdown.append(row);
  }
}

function renderOps(payload) {
  const deploy = payload.deploy || {};
  const ingest = payload.ingest || {};
  const status = payload.status || {};

  els.deploySha.textContent = deploy.commit_sha ? deploy.commit_sha.slice(0, 7) : "-";
  els.deployDetail.textContent = deploy.deployed_at
    ? `${deploy.branch || "main"} / ${formatTime(deploy.deployed_at)}`
    : "No deploy recorded";

  els.ingestFailures.textContent = formatNumber(ingest.failure_count != null ? ingest.failure_count : status.ingest_failures || 0);
  const stranded = ingest.stranded != null ? ingest.stranded : status.stranded_items;
  els.strandedDetail.textContent = `${formatNumber(stranded || 0)} draft-but-not-posted`;

  const failures = Array.isArray(ingest.failures) ? ingest.failures : [];
  els.opsCount.textContent = `${failures.length} shown`;
  els.opsBody.replaceChildren();

  if (!failures.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 7;
    td.className = "muted";
    td.textContent = "No ingest failures in this window.";
    tr.append(td);
    els.opsBody.append(tr);
  } else {
    for (const failure of failures) {
      const tr = document.createElement("tr");
      tr.append(cell(formatTime(failure.occurred_at), "nowrap", "Time"));
      tr.append(cell(failure.action || "-", "", "Action"));
      tr.append(cell(failure.status || "-", `status-${failure.status || ""}`, "Status"));
      tr.append(cell(failure.http_status != null ? String(failure.http_status) : "-", Number(failure.http_status) >= 400 ? "status-error" : "status-ok", "HTTP"));
      tr.append(cell(failure.message || "-", "truncate", "Message"));
      tr.append(cell(failure.source_name || failure.source_url || "-", "truncate", "Source"));
      tr.append(cell(failure.posted === true ? "yes" : failure.posted === false ? "no" : "-", "", "Posted"));
      els.opsBody.append(tr);
    }
  }

  els.ingestSuccesses.textContent = formatNumber(ingest.success_count != null ? ingest.success_count : 0);
  const successes = Array.isArray(ingest.successes) ? ingest.successes : [];
  els.successDetail.textContent = `${successes.length} latest events`;
  els.opsSuccessCount.textContent = `${successes.length} shown`;
  els.opsSuccessBody.replaceChildren();

  if (!successes.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 7;
    td.className = "muted";
    td.textContent = "No successful ingest events in this window.";
    tr.append(td);
    els.opsSuccessBody.append(tr);
  } else {
    for (const event of successes) {
      const tr = document.createElement("tr");
      tr.append(cell(formatTime(event.occurred_at), "nowrap", "Time"));
      tr.append(cell(event.action || "-", "", "Action"));
      tr.append(cell(event.status || "-", `status-${event.status || ""}`, "Status"));
      tr.append(cell(event.http_status != null ? String(event.http_status) : "-", "status-ok", "HTTP"));
      tr.append(cell(event.message || "-", "truncate", "Message"));
      tr.append(cell(event.source_name || event.source_url || "-", "truncate", "Source"));
      tr.append(cell(event.posted === true ? "yes" : event.posted === false ? "no" : "-", "", "Posted"));
      els.opsSuccessBody.append(tr);
    }
  }
}

async function loadDashboard() {
  beginLoad();
  els.overallStatus.textContent = "Loading";
  els.overallDetail.textContent = "Refreshing dashboard";
  const since = new Date(Date.now() - Number(els.dashboardWindow.value) * 60 * 60 * 1000).toISOString();

  try {
    const response = await fetch(`/api/dashboard?since=${encodeURIComponent(since)}&limit=120`, {
      credentials: "same-origin"
    });
    if (response.status === 401) {
      els.authPanel.hidden = false;
      setAuthMessage("Session expired, sign in again.");
      endLoad();
      return;
    }
    if (!response.ok) throw new Error(`Dashboard API returned ${response.status}`);
    const payload = await response.json();
    renderDashboard(payload);
  } catch (error) {
    els.overallStatus.textContent = "Error";
    els.overallDetail.textContent = error.message;
  } finally {
    endLoad();
  }
}

function renderDashboard(payload) {
  const status = payload.status || {};
  const traffic = payload.traffic || {};
  const operations = payload.operations || {};
  const items = payload.items || {};

  els.overallStatus.classList.toggle("stat-ok", status.overall === "ok");
  els.overallStatus.classList.toggle("stat-attention", status.overall !== "ok");
  els.overallStatus.textContent = status.overall === "ok" ? "OK" : "Attention";
  els.overallDetail.textContent = `Generated ${formatTime(payload.generated_at)}`;
  els.publicItems.textContent = formatNumber(status.public_items);
  els.latestItem.textContent = items.latest_published ? `Latest ${formatTime(items.latest_published.published_at)}` : "No published item";
  els.apiHits.textContent = formatNumber(status.api_hits);
  els.hitErrors.textContent = `${formatNumber(traffic.totals?.errors || 0)} HTTP errors`;
  els.postingErrors.textContent = formatNumber(operations.totals?.errors || 0);
  els.postingTotal.textContent = `${formatNumber(operations.totals?.total || 0)} operational events`;

  els.trafficTotal.textContent = `${formatNumber(traffic.totals?.total || 0)} hits`;
  els.botTotal.textContent = `${formatNumber(traffic.totals?.total || 0)} hits`;
  els.eventsTotal.textContent = `${formatNumber(operations.publishing?.length || 0)} shown`;
  els.otherEventsTotal.textContent = `${formatNumber(operations.other?.length || 0)} shown`;
  els.logsTotal.textContent = `${formatNumber(traffic.logs?.length || 0)} shown`;

  renderBreakdown(els.trafficBreakdown, traffic.totals?.byPath || {});
  renderBreakdown(els.botBreakdown, traffic.totals?.byBot || {});
  renderEvents(operations.publishing || [], els.eventsBody);
  renderEvents(operations.other || [], els.otherEventsBody);
  renderLogs(traffic.logs || []);
}

function renderBreakdown(target, values, emptyMessage = "No hits in this window.") {
  target.replaceChildren();
  const entries = Object.entries(values).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const max = Math.max(...entries.map(([, count]) => count), 1);

  if (!entries.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = emptyMessage;
    target.append(empty);
    return;
  }

  for (const [label, count] of entries) {
    const row = document.createElement("div");
    row.className = "bar-row";

    const name = document.createElement("span");
    name.className = "bar-label";
    name.textContent = label || "Unclassified";
    name.title = name.textContent;
    row.append(name);

    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = "bar-fill";
    fill.style.width = `${Math.max(4, (count / max) * 100)}%`;
    track.append(fill);
    row.append(track);

    const value = document.createElement("span");
    value.className = "bar-value";
    value.textContent = formatNumber(count);
    row.append(value);
    target.append(row);
  }
}

function renderEvents(events, body) {
  body.replaceChildren();
  if (!events.length) {
    body.append(emptyTableRow(8, "No events in this window."));
    return;
  }
  for (const event of events) {
    const tr = document.createElement("tr");
    tr.append(cell(formatTime(event.occurred_at), "nowrap", "Time"));
    tr.append(cell(event.severity || "info", `severity-${event.severity || "info"}`, "Severity"));
    tr.append(cell(event.workflow || "-", "", "Workflow"));
    tr.append(cell(event.action || "-", "", "Action"));
    tr.append(cell(event.status || "-", `status-${event.status || ""}`, "Status"));
    tr.append(cell(event.details?.actor || "-", "", "Actor"));
    tr.append(cell(event.message || "-", "truncate", "Message"));
    tr.append(cell(event.source_name || event.source_url || "-", "truncate", "Source"));
    body.append(tr);
  }
}

function renderLogs(logs) {
  els.logsBody.replaceChildren();
  if (!logs.length) {
    els.logsBody.append(emptyTableRow(6, "No API/feed/crawler hits in this window."));
    return;
  }
  for (const log of logs) {
    const tr = document.createElement("tr");
    tr.append(cell(formatTime(log.requested_at), "nowrap", "Time"));
    tr.append(cell(log.path || "-", "nowrap", "Path"));
    tr.append(cell(log.status || "-", Number(log.status) >= 400 ? "status-error" : "status-ok", "Status"));
    tr.append(cell(log.bot_name || "Unclassified", "", "Bot"));
    tr.append(cell([log.country, log.colo].filter(Boolean).join(" / ") || "-", "", "Country"));
    tr.append(cell(log.user_agent || "-", "truncate", "User Agent"));
    els.logsBody.append(tr);
  }
}

const COUNTRY_NAMES = {
  IN: "India", TH: "Thailand", US: "United States", GB: "United Kingdom", SG: "Singapore",
  JP: "Japan", CN: "China", KR: "South Korea", ID: "Indonesia", MY: "Malaysia",
  PH: "Philippines", VN: "Vietnam", TW: "Taiwan", HK: "Hong Kong", AU: "Australia",
  DE: "Germany", FR: "France", NL: "Netherlands", AE: "UAE", SA: "Saudi Arabia",
  CA: "Canada", BR: "Brazil", MX: "Mexico", NZ: "New Zealand", PK: "Pakistan",
  BD: "Bangladesh", LK: "Sri Lanka", MM: "Myanmar", KH: "Cambodia", LA: "Laos"
};

function renderAnalyticsBreakdown(values, target, countEl) {
  if (!target) return;
  const entries = Object.entries(values || {});
  countEl.textContent = `${formatNumber(entries.length)} shown`;
  renderBreakdown(target, values || {}, "No data in this window.");
}

function emptyTableRow(colspan, message) {
  const tr = document.createElement("tr");
  const td = document.createElement("td");
  td.colSpan = colspan;
  td.className = "muted";
  td.textContent = message;
  tr.append(td);
  return tr;
}

async function loadProfile() {
  beginLoad();
  try {
    const response = await fetch("/api/auth/profile", { credentials: "same-origin" });
    if (!response.ok) throw new Error(`Profile API returned ${response.status}`);
    const payload = await response.json();
    els.profileUsername.value = payload.username || "";
    els.profileRole.value = payload.role || "";
    els.profileCreated.value = formatDateOnly(payload.created_at);
    els.profileDisplayName.value = payload.display_name || "";
    els.profileStatus.textContent = "Loaded";
    if (payload.role) els.whoamiRole.textContent = payload.role;
  } catch (error) {
    els.profileStatus.textContent = "Error";
    els.profileStatus.title = error.message;
  } finally {
    endLoad();
  }
}

async function saveProfile() {
  const displayName = els.profileDisplayName.value.trim();
  els.profileStatus.textContent = "Saving";
  try {
    const response = await fetch("/api/auth/profile", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ displayName })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `PATCH returned ${response.status}`);
    const shownName = displayName || els.profileUsername.value || "";
    els.whoami.textContent = shownName;
    els.whoamiAvatar.textContent = (shownName || "?").charAt(0).toUpperCase();
    els.whoamiAvatar.hidden = false;
    els.profileStatus.textContent = "Saved";
  } catch (error) {
    els.profileStatus.textContent = "Error";
    els.profileStatus.title = error.message;
  }
}

async function changePassword() {
  const currentPassword = els.profileCurrentPassword.value;
  const newPassword = els.profileNewPassword.value;
  const confirm = els.profileConfirmPassword.value;
  if (newPassword.length < 8) {
    els.profileStatus.textContent = "8+ chars";
    els.profileStatus.title = "New password must be at least 8 characters.";
    return;
  }
  if (newPassword !== confirm) {
    els.profileStatus.textContent = "Mismatch";
    els.profileStatus.title = "New passwords do not match.";
    return;
  }
  els.profileStatus.textContent = "Saving";
  try {
    const response = await fetch("/api/auth/profile", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ currentPassword, newPassword })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `PATCH returned ${response.status}`);
    els.profileCurrentPassword.value = "";
    els.profileNewPassword.value = "";
    els.profileConfirmPassword.value = "";
    els.profileStatus.textContent = "Password updated";
  } catch (error) {
    els.profileStatus.textContent = "Error";
    els.profileStatus.title = error.message;
  }
}

function formatDateOnly(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" }).format(date);
}

function cell(value, className = "", label = "") {
  const td = document.createElement("td");
  td.textContent = value;
  if (className) td.className = className;
  if (label) td.dataset.label = label;
  return td;
}

function filterItems(preservePage = false) {
  if (!preservePage) state.page = 1;
  const query = els.searchInput.value.trim().toLowerCase();
  const category = state.category;
  const source = state.source;

  state.filtered = state.items.filter((item) => {
    if (category && (item.category || "Other news") !== category) return false;
    if (source && (item.source_name || "") !== source) return false;
    const published = item.published_at ? new Date(item.published_at) : null;
    if (!query) return true;
    return [
      item.id,
      item.headline,
      item.title,
      item.blurb,
      item.source_name,
      item.source_url,
      item.category,
      item.published_at
    ].some((value) => String(value || "").toLowerCase().includes(query));
  });

  state.filtered.sort(comparatorForSort(state.sort));
  renderList();
  renderCounts();
}

function comparatorForSort(sort) {
  if (sort === "oldest") {
    return (a, b) => (new Date(a.published_at).getTime() || 0) - (new Date(b.published_at).getTime() || 0) || String(a.id).localeCompare(String(b.id));
  }
  if (sort === "category") {
    return (a, b) => (a.category || "Other news").localeCompare(b.category || "Other news") || (new Date(b.published_at).getTime() || 0) - (new Date(a.published_at).getTime() || 0);
  }
  if (sort === "source") {
    return (a, b) => (a.source_name || "").localeCompare(b.source_name || "") || (new Date(b.published_at).getTime() || 0) - (new Date(a.published_at).getTime() || 0);
  }
  return (a, b) => (new Date(b.published_at).getTime() || 0) - (new Date(a.published_at).getTime() || 0) || String(b.id).localeCompare(String(a.id));
}

function populateCategoryFilter() {
  const counts = new Map();
  for (const item of state.items) {
    const cat = item.category || DEFAULT_CATEGORY;
    counts.set(cat, (counts.get(cat) || 0) + 1);
  }

  // The categories table (state.categories + state.categoryCounts, loaded from
  // /api/admin/categories) is the single source of truth for the dropdown. Show
  // ARCHIVE-wide counts (all items ever posted per category), not the count of
  // items in the currently loaded page. Do NOT mutate state.categories with
  // item-only legacy values here, otherwise deleted/renamed categories keep
  // resurfacing and the list drifts from the real category set.
  const canonical = [...state.categories].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

  els.categoryFilter.replaceChildren();
  const all = document.createElement("option");
  all.value = "";
  all.textContent = "All categories";
  els.categoryFilter.append(all);
  for (const cat of canonical) {
    const opt = document.createElement("option");
    opt.value = cat;
    opt.textContent = `${cat} (${state.categoryCounts[cat] || 0})`;
    els.categoryFilter.append(opt);
  }
  els.categoryFilter.value = state.category;

  // Source filter options. Prefer the exhaustive server list; fall back to
  // whatever is currently loaded so the dropdown is never empty mid-load.
  const sources = state.sources.length
    ? [...state.sources]
    : [...new Set(state.items.map((item) => item.source_name).filter(Boolean))];
  els.sourceFilter.replaceChildren();
  const allSources = document.createElement("option");
  allSources.value = "";
  allSources.textContent = "All sources";
  els.sourceFilter.append(allSources);
  for (const name of [...sources].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    els.sourceFilter.append(opt);
  }
  els.sourceFilter.value = state.source;
}

// Populate the exhaustive source list for the dropdown (all publishers, not
// just those on the currently loaded page). Fetched once on boot.
async function loadSourceOptions() {
  try {
    const response = await fetch("/api/admin/sources", {
      headers: { accept: "application/json", "cache-control": "no-cache" },
      credentials: "same-origin"
    });
    if (response.status === 401) return;
    if (!response.ok) return;
    const payload = await response.json();
    if (Array.isArray(payload.sources)) {
      state.sources = payload.sources;
      if (els.sourceFilter) {
        const current = state.source;
        els.sourceFilter.replaceChildren();
        const allSources = document.createElement("option");
        allSources.value = "";
        allSources.textContent = "All sources";
        els.sourceFilter.append(allSources);
        for (const name of [...state.sources].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))) {
          const opt = document.createElement("option");
          opt.value = name;
          opt.textContent = name;
          els.sourceFilter.append(opt);
        }
        els.sourceFilter.value = current;
      }
    }
  } catch {
    // Non-fatal; the dropdown falls back to loaded items.
  }
}


/* Exclusive colour per category (mockup palette, Aug 23 2026). Known categories
   get a curated colour; unknown ones get a deterministic hue so every category
   is visually distinct. Applied to the Live Items category select. */
const COUNTRY_OPTIONS = ["Southeast Asia", "China", "India", "Japan", "South Korea", "Taiwan", "Singapore", "Indonesia", "Malaysia", "Vietnam", "Thailand", "Philippines", "Hong Kong", "US", "UK", "UAE", "Saudi Arabia", "Australia"];

const CATEGORY_COLOURS = {
  "Markets": "#2563eb",
  "AI": "#7c3aed",
  "Cloud": "#0d9488",
  "Transport": "#ea580c",
  "Space": "#0284c7",
  "Robotics": "#db2777",
  "Chips": "#ca8a04",
  "EVs": "#16a34a",
  "Energy": "#d97706",
  "E-commerce": "#9333ea",
  "Hardware": "#475569",
  "Biotech": "#059669",
  "Health": "#e11d48",
  "Earnings": "#22c55e",
  "Policy": "#6366f1",
  "Crypto": "#d97706",
  "Fintech": "#0891b2",
  "Funding": "#3b82f6",
  "Venture Capital": "#8b5cf6",
  "Deals": "#dc2626",
  "Mobility": "#0ea5e9",
  "Cybersecurity": "#4f46e5",
  "Gaming": "#c026d3",
  "Telecommunications": "#14b8a6",
  "Startups": "#84cc16",
  "Apps": "#2563eb",
  "WAIC 2026": "#0d9488",
  "Other news": "#64748b"
};

function categoryColour(name) {
  const key = String(name || "Other news").trim();
  if (CATEGORY_COLOURS[key]) return CATEGORY_COLOURS[key];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return `hsl(${hash % 360} 65% 45%)`;
}

function styleCategorySelect(select, category) {
  const colour = categoryColour(category);
  select.style.color = colour;
  select.style.backgroundColor = `color-mix(in srgb, ${colour} 12%, transparent)`;
  select.style.borderColor = `color-mix(in srgb, ${colour} 30%, transparent)`;
}

function renderList() {
  els.itemList.replaceChildren();
  // Each fetch already returns exactly one page (25 items) from the server,
  // so render the full filtered set rather than slicing locally again.
  const total = state.filtered.length;
  const pageItems = state.filtered;
  els.listCount.textContent = `${total} shown`;

  if (!state.filtered.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No matching items.";
    els.itemList.append(empty);
    renderListPagination(total);
    return;
  }

  const wrap = document.createElement("div");
  wrap.className = "table-wrap item-table-wrap";
  const table = document.createElement("table");
  table.className = "item-table";

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  const checkTh = document.createElement("th");
  checkTh.className = "select-col";
  const selectAll = document.createElement("input");
  selectAll.type = "checkbox";
  selectAll.className = "row-check select-all-check";
  selectAll.title = "Select all items on this page";
  selectAll.checked = pageItems.length > 0 && pageItems.every((item) => state.selectedIds.has(String(item.id)));
  selectAll.addEventListener("change", () => {
    for (const item of pageItems) {
      if (selectAll.checked) state.selectedIds.add(String(item.id));
      else state.selectedIds.delete(String(item.id));
    }
    renderList();
  });
  checkTh.append(selectAll);
  headRow.append(checkTh);
  for (const label of ["ID", "Title", "Publisher", "Category", "Shares", "Context", "Published", "Visible", "Link"]) {
    const th = document.createElement("th");
    th.textContent = label;
    if (label === "ID") th.className = "id-cell";
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = document.createElement("tbody");
  for (const item of pageItems) {
    const tr = document.createElement("tr");
    tr.className = "item-row" + (item.status === "hidden" ? " item-row-hidden" : "");
    tr.tabIndex = 0;
    const checkTd = document.createElement("td");
    checkTd.className = "select-col";
    const rowCheck = document.createElement("input");
    rowCheck.type = "checkbox";
    rowCheck.className = "row-check";
    rowCheck.checked = state.selectedIds.has(String(item.id));
    rowCheck.title = "Select this item";
    rowCheck.addEventListener("click", (event) => event.stopPropagation());
    rowCheck.addEventListener("change", () => {
      if (rowCheck.checked) state.selectedIds.add(String(item.id));
      else state.selectedIds.delete(String(item.id));
      updateBulkBar();
    });
    checkTd.append(rowCheck);
    tr.append(checkTd);
    tr.addEventListener("click", () => {
      openLiveEditor(item.id);
    });
    tr.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openLiveEditor(item.id);
      }
    });
    tr.append(cell(String(item.id), "nowrap id-cell", "ID"));
    tr.append(titleCell(item));
    tr.append(cell(item.source_name || "Source", "truncate", "Publisher"));

    const catTd = document.createElement("td");
    catTd.dataset.label = "Category";
    const currentCat = item.category || "Other news";

    // Pill view (mockup style). Click to swap in the quick-edit select.
    const buildCatSelect = () => {
      const sel = document.createElement("select");
      sel.className = "input cat-edit";
      styleCategorySelect(sel, currentCat);
      const cats = state.categories.length ? state.categories : [currentCat];
      for (const cat of cats) {
        const opt = document.createElement("option");
        opt.value = cat;
        opt.textContent = cat;
        if (cat === currentCat) opt.selected = true;
        sel.append(opt);
      }
      sel.addEventListener("change", () => saveItemCategory(item, sel.value));
      sel.addEventListener("click", (event) => event.stopPropagation());
      sel.addEventListener("blur", () => {
        if (sel.value === currentCat) catTd.replaceChildren(buildCatPill());
      });
      return sel;
    };

    const buildCatPill = () => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "cat-pill";
      pill.textContent = currentCat;
      const colour = categoryColour(currentCat);
      pill.style.setProperty("--cat", colour);
      pill.title = "Change category";
      pill.addEventListener("click", (event) => {
        event.stopPropagation();
        const sel = buildCatSelect();
        catTd.replaceChildren(sel);
        sel.focus();
      });
      return pill;
    };

    catTd.append(buildCatPill());
    tr.append(catTd);

    const shareTd = document.createElement("td");
    shareTd.className = "nowrap share-cell";
    shareTd.dataset.label = "Shares";
    shareTd.textContent = String(item.share_count ?? 0);
    if (item.share_count_7d) {
      const recent = document.createElement("span");
      recent.className = "share-recent";
      recent.textContent = ` · ${item.share_count_7d} in 7d`;
      shareTd.append(recent);
    }
    tr.append(shareTd);

    // Context links column (replaces unused Region column for now).
    const contextTd = document.createElement("td");
    contextTd.className = "nowrap context-cell";
    contextTd.dataset.label = "Context";
    const earlierCount = Array.isArray(item.earlier_story_ids) && item.earlier_story_ids.length
      ? item.earlier_story_ids.length
      : (item.follows_item_id != null && item.follows_item_id !== "" ? 1 : 0);
    const extLinks = Array.isArray(item.external_links) ? item.external_links : [];
    const totalContextCount = earlierCount + extLinks.length;
    const followUpCount = Array.isArray(item.follow_ups) ? item.follow_ups.length : 0;
    const isEditable = Number.isInteger(Number(item.id)) && Number(item.id) > 0;

    const contextBtn = document.createElement("button");
    contextBtn.type = "button";
    contextBtn.className = "context-pill";
    if (totalContextCount > 0) {
      contextBtn.classList.add("is-linked");
      contextBtn.textContent = followUpCount > 0
        ? `↳ ${totalContextCount}/${MAX_EARLIER_LINKS} · +${followUpCount}`
        : `↳ ${totalContextCount}/${MAX_EARLIER_LINKS}`;
      const titles = [
        ...(Array.isArray(item.earlier_stories) ? item.earlier_stories : []).map((entry) => entry.headline),
        ...extLinks.map((entry) => entry.label ? `${entry.label} ↗` : "")
      ].filter(Boolean);
      contextBtn.title = titles.length ? titles.join(" | ") : "Manage context links";
    } else if (followUpCount > 0) {
      contextBtn.classList.add("is-followup");
      contextBtn.textContent = `${followUpCount} update${followUpCount === 1 ? "" : "s"}`;
      contextBtn.title = "Has linked update; click to manage context links";
    } else {
      contextBtn.textContent = "+ Link";
      contextBtn.title = "Add context links (up to 3 total)";
    }
    contextBtn.disabled = !isEditable;
    contextBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      openLiveEditor(item.id, { focusLinks: true });
    });
    contextTd.append(contextBtn);
    tr.append(contextTd);

    tr.append(cell(formatDateTime(item.published_at), "nowrap", "Published"));

    // Visible toggle: iOS-style switch for hide/show on the public site.
    const visTd = document.createElement("td");
    visTd.dataset.label = "Visible";
    if (item.status === "removed") {
      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "btn btn-ghost btn-sm";
      restoreBtn.textContent = "Restore";
      restoreBtn.title = "Restore this item to published";
      restoreBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        restoreItem(item);
      });
      visTd.append(restoreBtn);
    } else {
      const visible = item.status !== "hidden" && item.status !== "draft";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "vis-switch" + (visible ? " on" : "");
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", visible ? "true" : "false");
      toggle.title = visible ? "Visible on the public site. Click to hide." : "Hidden from the public site. Click to show.";
      const knob = document.createElement("span");
      knob.className = "vis-switch-knob";
      toggle.append(knob);
      toggle.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleItemVisibility(item);
      });
      visTd.append(toggle);
      if (item.status === "draft") {
        const draftBadge = document.createElement("span");
        draftBadge.className = "status-badge status-badge-draft";
        draftBadge.textContent = item.scheduled_at ? "Scheduled" : "Draft";
        draftBadge.title = item.scheduled_at ? `Publishes ${formatDateTime(item.scheduled_at)}` : "Draft item";
        visTd.append(draftBadge);
      }
    }
    tr.append(visTd);

    const linkUrl = `https://bulletin.asiatechreview.com/?item=${encodeURIComponent(item.link_key || item.id)}`;
    const linkTd = document.createElement("td");
    linkTd.dataset.label = "Link";
    linkTd.className = "truncate";
    const linkBtn = document.createElement("button");
    linkBtn.type = "button";
    linkBtn.className = "link-icon-btn";
    linkBtn.title = linkUrl;
    linkBtn.setAttribute("aria-label", "Copy link");
    linkBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
    linkBtn.addEventListener("click", async (event) => {
      event.stopPropagation();
      try {
        await navigator.clipboard.writeText(linkUrl);
        const prev = linkBtn.title;
        linkBtn.title = "Copied";
        setTimeout(() => { linkBtn.title = prev; }, 1200);
      } catch {
        setStatus("Error", "Could not copy link");
      }
    });
    linkTd.append(linkBtn);
    tr.append(linkTd);
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  els.itemList.append(wrap);
  renderListPagination(total);
  updateBulkBar();
}

function renderListPagination(total) {
  const wrap = document.querySelector("#item-pagination");
  if (!wrap) return;
  wrap.replaceChildren();
  const totalPages = Math.max(1, Math.ceil(state.apiTotal / ITEMS_PER_PAGE));

  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "btn btn-ghost";
  prev.textContent = "Previous";
  prev.disabled = state.page <= 1;
  prev.addEventListener("click", () => fetchPage(state.page - 1));
  wrap.append(prev);

  const label = document.createElement("span");
  label.className = "pagination-label";
  label.textContent = `Page ${state.page} of ${totalPages}`;
  wrap.append(label);

  const next = document.createElement("button");
  next.type = "button";
  next.className = "btn btn-ghost";
  next.textContent = "Next";
  next.disabled = state.page >= totalPages;
  next.addEventListener("click", () => fetchPage(state.page + 1));
  wrap.append(next);
}

function updateBulkBar() {
  const count = state.selectedIds.size;
  if (els.bulkBar) els.bulkBar.hidden = count === 0;
  if (els.bulkCount) els.bulkCount.textContent = `${count} selected`;
  // The select ships with a "Reassign to…" placeholder option, so options
  // length is 1 before categories are added. Populate whenever we only have
  // the placeholder (or nothing) so the category list always loads.
  if (els.bulkCategory && count > 0 && els.bulkCategory.options.length <= 1) {
    const cats = state.categories.length ? state.categories : [DEFAULT_CATEGORY];
    for (const cat of cats) {
      const opt = document.createElement("option");
      opt.value = cat;
      opt.textContent = cat;
      els.bulkCategory.append(opt);
    }
  }
  if (els.bulkApplyCategory) {
    els.bulkApplyCategory.disabled = !(els.bulkCategory && els.bulkCategory.value);
  }
}

async function bulkUpdate(payload) {
  const ids = [...state.selectedIds];
  if (!ids.length) return;
  setStatus("Saving", `Updating ${ids.length} items`);
  try {
    const response = await fetch("/api/items/batch", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ ids, ...payload })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `batch returned ${response.status}`);
    state.selectedIds.clear();
    setStatus("Saved", `${result.updated} item(s) updated`);
    await loadItems();
  } catch (error) {
    setStatus("Error", error.message);
    await loadItems();
  }
}

function clearBulkSelection() {
  state.selectedIds.clear();
  renderList();
  updateBulkBar();
}

async function saveItemCategory(item, newCategory) {
  const oldCategory = item.category || "Other news";
  if (newCategory === oldCategory) return;
  setStatus("Saving", `Updating category for item ${item.id}`);
  try {
    const response = await fetch("/api/items", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ id: String(item.id), category: newCategory })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `PATCH returned ${response.status}`);
    const updated = result.item;
    if (updated) {
      const idx = state.items.findIndex((candidate) => String(candidate.id) === String(item.id));
      if (idx >= 0) state.items[idx] = { ...state.items[idx], category: updated.category || newCategory };
    } else {
      item.category = newCategory;
    }
    setStatus("Saved", `Category updated for item ${item.id}`);
    filterItems(true);
  } catch (error) {
    setStatus("Error", error.message);
    filterItems(true);
  }
}

async function saveItemCountry(item, newCountry) {
  const oldCountry = item.country || "";
  if (newCountry === oldCountry) return;
  setStatus("Saving", `Updating region for item ${item.id}`);
  try {
    const response = await fetch("/api/items", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ id: String(item.id), country: newCountry })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `PATCH returned ${response.status}`);
    const updated = result.item;
    const value = updated ? (updated.country || "") : newCountry;
    const idx = state.items.findIndex((candidate) => String(candidate.id) === String(item.id));
    if (idx >= 0) state.items[idx] = { ...state.items[idx], country: value };
    else item.country = value;
    setStatus("Saved", `Region updated for item ${item.id}`);
    filterItems(true);
  } catch (error) {
    setStatus("Error", error.message);
    filterItems(true);
  }
}

async function restoreItem(item) {
  setStatus("Saving", `Restoring item ${item.id}`);
  try {
    const response = await fetch("/api/items", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ id: String(item.id), status: "published" })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `PATCH returned ${response.status}`);
    setStatus("Saved", `Item ${item.id} restored to published`);
    await loadItems();
  } catch (error) {
    setStatus("Error", error.message);
    await loadItems();
  }
}

async function toggleItemVisibility(item) {
  const next = item.status === "hidden" ? "published" : "hidden";
  const label = next === "hidden" ? "Hide" : "Show";
  setStatus("Saving", `${label}ing item ${item.id} on the public site`);
  try {
    const response = await fetch("/api/items", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ id: String(item.id), status: next })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `PATCH returned ${response.status}`);
    const updated = result.item;
    const idx = state.items.findIndex((candidate) => String(candidate.id) === String(item.id));
    if (idx >= 0) state.items[idx] = { ...state.items[idx], status: updated?.status || next };
    setStatus("Saved", `Item ${item.id} is now ${updated?.status === "hidden" ? "hidden" : "visible"} on the public site`);
    filterItems(true);
  } catch (error) {
    setStatus("Error", error.message);
    filterItems(true);
  }
}

// Title cell with a hover tooltip showing the full blurb, so the operator can
// take a quick look at the story without opening the editor. Mirrors the tag
// tooltip pattern: a wrapper chip that reveals a tooltip on hover. The tooltip
// lives OUTSIDE the chip (sibling of it) because the chip clips with
// overflow:hidden for the ellipsis, which would cut the popup off.
function titleCell(item) {
  const td = document.createElement("td");
  td.dataset.label = "Title";
  td.className = "title-cell";
  const title = item.headline || item.title || firstWords(item.blurb, 12);

  const chip = document.createElement("span");
  chip.className = "title-chip";
  chip.textContent = title;
  td.append(chip);

  return td;
}

// Render tags as a single small icon that reveals all tags on hover.
// Keeps the row compact regardless of tag count; the tooltip lists every tag.
function tagsIconCell(value) {
  const td = document.createElement("td");
  td.dataset.label = "Tags";
  let tags = value;
  if (typeof tags === "string") {
    const trimmed = tags.trim();
    if (trimmed.startsWith("[")) {
      try {
        tags = JSON.parse(trimmed);
      } catch {
        tags = trimmed.split(",").map((t) => t.trim()).filter(Boolean);
      }
    } else if (trimmed) {
      tags = trimmed.split(",").map((t) => t.trim()).filter(Boolean);
    }
  }
  const list = Array.isArray(tags) ? tags.filter(Boolean) : [];

  const chip = document.createElement("span");
  chip.className = "tags-icon" + (list.length ? "" : " tags-icon-empty");

  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "2");
  icon.setAttribute("stroke-linecap", "round");
  icon.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.83z");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
  line.setAttribute("x1", "7");
  line.setAttribute("y1", "7");
  line.setAttribute("x2", "7.01");
  line.setAttribute("y2", "7");
  icon.append(path, line);
  chip.append(icon);

  if (list.length) {
    const count = document.createElement("span");
    count.className = "tags-count";
    count.textContent = String(list.length);
    chip.append(count);
    chip.title = list.join(", ");

    const tooltip = document.createElement("span");
    tooltip.className = "tags-tooltip";
    tooltip.setAttribute("role", "tooltip");
    for (const tag of list) {
      const pill = document.createElement("span");
      pill.className = "tag-pill";
      pill.textContent = tag;
      tooltip.append(pill);
    }
    chip.append(tooltip);
  } else {
    chip.title = "No tags";
  }

  td.append(chip);
  return td;
}

// ---------- Live item editor (custom CMS panel, not the publish form) ----------

function tagsToInput(value) {
  if (!value) return "";
  let tags = value;
  if (typeof tags === "string") {
    const trimmed = tags.trim();
    if (trimmed.startsWith("[")) {
      try {
        tags = JSON.parse(trimmed);
      } catch {
        return trimmed;
      }
    } else {
      return trimmed;
    }
  }
  if (Array.isArray(tags)) return tags.filter(Boolean).join(", ");
  return String(tags);
}

function openLiveEditor(id, { focusLinks = false } = {}) {
  const item = state.items.find((candidate) => String(candidate.id) === String(id));
  if (!item) return;

  state.selected = item;
  state.mode = "edit";
  els.liveEditTitle.textContent = "Edit Item";
  els.liveEditMode.textContent = item.status === "hidden" ? "Hidden" : "Published";
  els.liveEditMeta.textContent = `${item.source_name || "Source"} · ${item.category || DEFAULT_CATEGORY} · ${formatDateTime(item.published_at)}`;
  fillLiveEditor(item);
  els.liveEditOverlay.hidden = false;
  document.body.classList.add("edit-open");
  if (focusLinks && els.liveEditFollowsWrap && !els.liveEditFollowsWrap.classList.contains("is-disabled")) {
    els.liveEditFollowsWrap.open = true;
    window.requestAnimationFrame(() => {
      els.liveEditFollowsWrap.scrollIntoView({ behavior: "smooth", block: "center" });
      els.liveEditFollowsSearch?.focus();
    });
  } else {
    els.liveEditHeadline.focus();
  }
}

function fillLiveEditor(item) {
  const numeric = Number(item.id);
  const editable = Number.isInteger(numeric) && numeric > 0;

  els.liveEditId.value = item.id || "";
  els.liveEditHeadline.value = item.headline || item.title || "";
  els.liveEditBlurb.value = item.blurb || "";
  els.liveEditSourceName.value = item.source_name || "";
  els.liveEditSourceUrl.value = item.source_url || "";
  els.liveEditPublishedAt.value = formatDateTime(item.published_at);
  els.liveEditTags.value = tagsToInput(item.tags);
  if (els.liveEditStatusSelect) els.liveEditStatusSelect.value = item.status === "draft" ? "draft" : item.status === "hidden" ? "hidden" : "published";
  if (els.liveEditScheduledAt) els.liveEditScheduledAt.value = item.scheduled_at ? toLocalDateTime(item.scheduled_at) : "";

  const currentCategory = item.category || DEFAULT_CATEGORY;
  const cats = state.categories.length ? state.categories : [currentCategory];
  if (!cats.includes(currentCategory)) cats.unshift(currentCategory);
  const catOptions = document.querySelector("#live-edit-category-options");
  if (catOptions) {
    catOptions.replaceChildren();
    for (const cat of cats) {
      const opt = document.createElement("option");
      opt.value = cat;
      catOptions.append(opt);
    }
  }
  els.liveEditCategory.value = currentCategory;

  const controls = [
    els.liveEditHeadline,
    els.liveEditBlurb,
    els.liveEditSourceName,
    els.liveEditSourceUrl,
    els.liveEditCategory,
    els.liveEditTags
  ];
  controls.forEach((control) => { control.disabled = !editable; });
  els.liveEditSave.disabled = !editable;
  els.liveEditRemove.disabled = !editable;

  els.liveEditStatus.hidden = true;
  if (!editable) {
    els.liveEditStatus.hidden = false;
    els.liveEditStatus.textContent = "Static legacy item — not in the database, cannot be edited here.";
    els.liveEditStatus.className = "edit-status";
  }

  els.liveEditReadbackStatus.textContent = "Loaded";
  els.liveEditReadbackOutput.textContent = JSON.stringify(item, null, 2);
  const loadedIds = Array.isArray(item.earlier_story_ids) && item.earlier_story_ids.length
    ? item.earlier_story_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : (item.follows_item_id != null && item.follows_item_id !== "" ? [Number(item.follows_item_id)] : []);
  const loadedExt = Array.isArray(item.external_links)
    ? item.external_links.map((entry) => ({
        url: String(entry?.url || "").trim(),
        label: String(entry?.label || "").trim(),
        link_date: entry?.link_date ? String(entry.link_date).trim() : null
      })).filter((entry) => entry.url && entry.label)
    : [];
  state.initialEarlierIds = [...loadedIds];
  state.earlierDraftIds = [...loadedIds];
  state.initialExternalLinks = loadedExt.map((entry) => ({ ...entry }));
  state.externalDraftLinks = loadedExt.map((entry) => ({ ...entry }));
  if (els.liveEditFollowsWrap) {
    els.liveEditFollowsWrap.open = false;
    els.liveEditFollowsWrap.classList.toggle("is-disabled", !editable);
  }
  if (els.liveEditFollowsSearch) {
    els.liveEditFollowsSearch.value = "";
    els.liveEditFollowsSearch.disabled = !editable;
  }
  if (els.liveEditFollowsOlder) {
    els.liveEditFollowsOlder.checked = false;
    els.liveEditFollowsOlder.disabled = !editable;
  }
  if (els.liveEditFollowsAll) {
    els.liveEditFollowsAll.checked = false;
    els.liveEditFollowsAll.disabled = !editable;
  }
  if (els.liveEditExtUrl) {
    els.liveEditExtUrl.value = "";
    els.liveEditExtUrl.disabled = !editable;
  }
  if (els.liveEditExtLabel) {
    els.liveEditExtLabel.value = "";
    els.liveEditExtLabel.disabled = !editable;
  }
  if (els.liveEditExtDate) {
    els.liveEditExtDate.value = "";
    els.liveEditExtDate.disabled = !editable;
  }
  setExternalLinkError("");
  renderFollowsCurrent();
  renderFollowsCandidates();
  loadItemHistory(item);
}

function closeLiveEditor() {
  els.liveEditOverlay.hidden = true;
  document.body.classList.remove("edit-open");
  state.selected = null;
}

const MAX_EARLIER_LINKS = 3;

function findStoryById(id) {
  if (id == null || id === "") return null;
  const key = String(id);
  const fromList = state.items.find((candidate) => String(candidate.id) === key);
  if (fromList) return fromList;
  const fromEarlier = Array.isArray(state.selected?.earlier_stories)
    ? state.selected.earlier_stories.find((entry) => String(entry.id) === key)
    : null;
  if (fromEarlier) return fromEarlier;
  if (state.selected?.earlier_story && String(state.selected.earlier_story.id) === key) {
    return state.selected.earlier_story;
  }
  return null;
}

function setExternalLinkError(message) {
  if (!els.liveEditExtError) return;
  const text = String(message || "").trim();
  els.liveEditExtError.textContent = text;
  els.liveEditExtError.hidden = !text;
}

function formatExternalDateLabel(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const d = new Date(`${raw}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  }
  return "";
}

function totalContextDraftCount() {
  const ids = Array.isArray(state.earlierDraftIds) ? state.earlierDraftIds : [];
  const exts = Array.isArray(state.externalDraftLinks) ? state.externalDraftLinks : [];
  return ids.length + exts.length;
}

function addExternalContextLink() {
  setExternalLinkError("");
  const numeric = Number(state.selected?.id);
  if (!Number.isInteger(numeric) || numeric <= 0) return;

  if (totalContextDraftCount() >= MAX_EARLIER_LINKS) {
    setExternalLinkError(`Maximum ${MAX_EARLIER_LINKS} context links total. Remove one above first.`);
    return;
  }

  const rawUrl = String(els.liveEditExtUrl?.value || "").trim();
  const label = String(els.liveEditExtLabel?.value || "").replace(/\s+/g, " ").trim();
  const linkDate = String(els.liveEditExtDate?.value || "").trim() || null;

  if (!rawUrl) {
    setExternalLinkError("Paste an http:// or https:// URL.");
    els.liveEditExtUrl?.focus();
    return;
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    setExternalLinkError("Enter a valid http:// or https:// URL.");
    els.liveEditExtUrl?.focus();
    return;
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    setExternalLinkError("URL must start with http:// or https://.");
    els.liveEditExtUrl?.focus();
    return;
  }
  if (!label) {
    setExternalLinkError("Add a short label for readers.");
    els.liveEditExtLabel?.focus();
    return;
  }
  if (label.length > 120) {
    setExternalLinkError("Label must be 120 characters or fewer.");
    els.liveEditExtLabel?.focus();
    return;
  }

  const currentExts = Array.isArray(state.externalDraftLinks) ? state.externalDraftLinks : [];
  if (currentExts.some((entry) => entry.url.toLowerCase() === parsedUrl.href.toLowerCase())) {
    setExternalLinkError("That URL is already added.");
    return;
  }

  state.externalDraftLinks = [...currentExts, { url: parsedUrl.href, label, link_date: linkDate }];
  if (els.liveEditExtUrl) els.liveEditExtUrl.value = "";
  if (els.liveEditExtLabel) els.liveEditExtLabel.value = "";
  if (els.liveEditExtDate) els.liveEditExtDate.value = "";
  renderFollowsCurrent();
  renderFollowsCandidates();
}

function renderFollowsCurrent() {
  if (!els.liveEditFollowsSelected) return;
  els.liveEditFollowsSelected.replaceChildren();
  const ids = Array.isArray(state.earlierDraftIds) ? state.earlierDraftIds : [];
  const exts = Array.isArray(state.externalDraftLinks) ? state.externalDraftLinks : [];
  const totalCount = ids.length + exts.length;
  const atLimit = totalCount >= MAX_EARLIER_LINKS;

  if (els.liveEditFollowsSummary) {
    els.liveEditFollowsSummary.textContent = totalCount
      ? `Manage context links (${totalCount}/${MAX_EARLIER_LINKS})`
      : "Add context link";
  }

  const numeric = Number(state.selected?.id);
  const editable = Number.isInteger(numeric) && numeric > 0;
  if (els.liveEditExtAdd) {
    els.liveEditExtAdd.disabled = !editable || atLimit;
  }

  if (!totalCount) {
    const empty = document.createElement("span");
    empty.className = "follows-current-text is-empty";
    empty.textContent = "No context links added.";
    els.liveEditFollowsSelected.append(empty);
    return;
  }

  for (const targetId of ids) {
    const target = findStoryById(targetId);
    const row = document.createElement("div");
    row.className = "follows-current";

    const label = document.createElement("span");
    label.className = "follows-current-text";
    const datePart = target?.published_at
      ? new Date(target.published_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })
      : "";
    const titlePart = target?.headline || `Story #${targetId}`;
    label.textContent = datePart ? `↳ ${datePart}: ${titlePart}` : `↳ ${titlePart}`;
    row.append(label);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-ghost btn-sm";
    removeBtn.textContent = "Remove";
    removeBtn.disabled = !editable;
    removeBtn.addEventListener("click", () => {
      state.earlierDraftIds = (state.earlierDraftIds || []).filter((id) => id !== targetId);
      setExternalLinkError("");
      renderFollowsCurrent();
      renderFollowsCandidates();
    });
    row.append(removeBtn);

    els.liveEditFollowsSelected.append(row);
  }

  exts.forEach((ext, extIdx) => {
    const row = document.createElement("div");
    row.className = "follows-current";

    const label = document.createElement("span");
    label.className = "follows-current-text";
    const datePart = formatExternalDateLabel(ext.link_date);
    label.textContent = datePart ? `↳ ${datePart}: ${ext.label} ↗` : `↳ ${ext.label} ↗`;
    label.title = ext.url;
    row.append(label);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-ghost btn-sm";
    removeBtn.textContent = "Remove";
    removeBtn.disabled = !editable;
    removeBtn.addEventListener("click", () => {
      state.externalDraftLinks = (state.externalDraftLinks || []).filter((_, i) => i !== extIdx);
      setExternalLinkError("");
      renderFollowsCurrent();
      renderFollowsCandidates();
    });
    row.append(removeBtn);

    els.liveEditFollowsSelected.append(row);
  });
}

function formatFollowsGap(newerIso, olderIso) {
  const a = new Date(newerIso).getTime();
  const b = new Date(olderIso).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return "";
  const hours = Math.round(Math.abs(a - b) / 36e5);
  if (hours < 1) return "same hr";
  if (hours < 24) return `${hours}h earlier`;
  const days = Math.round(hours / 24);
  return `${days}d earlier`;
}

const CONTEXT_NOISE_TERMS = new Set([
  // Common English stop words
  "the", "and", "for", "that", "this", "with", "from", "into", "onto", "over", "under", "after",
  "before", "amid", "among", "about", "more", "less", "than", "then", "when", "where", "which",
  "while", "will", "would", "could", "should", "have", "has", "had", "been", "being", "were",
  "was", "are", "its", "their", "they", "them", "his", "her", "our", "your", "also", "only",
  "just", "even", "such", "some", "most", "many", "much", "very", "both", "each", "other",
  "next", "last", "first", "second", "third", "new", "now", "own", "out", "off", "back", "down",
  "says", "said", "told", "tells", "say", "report", "reports", "reported", "according", "plans",
  "plan", "planned", "set", "sets", "make", "makes", "made", "making", "push", "pushes", "pushing",
  "seek", "seeks", "seeking", "aim", "aims", "launch", "launches", "launched", "build", "builds",
  "building", "grow", "grows", "growth", "rise", "rises", "rising", "fall", "falls", "falling",
  "high", "low", "major", "big", "global", "world", "local", "year", "years", "month", "months",
  "week", "weeks", "day", "days", "time", "million", "billion", "trillion", "percent", "nearly",
  "around", "roughly", "about", "between", "through", "across", "during", "against", "without",
  "could", "may", "might", "still", "already", "soon", "expected", "move", "moves", "moving",
  "need", "needs", "want", "wants", "using", "used", "uses", "use", "work", "works", "working",
  "help", "helps", "part", "way", "ways", "two", "three", "four", "five", "six", "seven", "eight",
  // Broad ATR geography & genre terms (avoid matching unrelated regional/AI news)
  "china", "chinese", "beijing", "shanghai", "shenzhen", "usa", "american", "america", "washington",
  "india", "indian", "delhi", "mumbai", "bengaluru", "japan", "japanese", "tokyo", "korea", "korean",
  "seoul", "taiwan", "taiwanese", "asia", "asian", "southeast", "singapore", "hong", "kong",
  "vietnam", "thailand", "malaysia", "indonesia", "philippines", "tech", "technology", "company",
  "companies", "firm", "firms", "startup", "startups", "business", "industry", "industrial",
  "sector", "market", "markets", "stock", "stocks", "share", "shares", "investor", "investors",
  "investment", "fund", "funding", "money", "deal", "deals", "price", "prices", "cost", "costs",
  "revenue", "profit", "earnings", "quarter", "sales", "value", "valuation", "government",
  "officials", "state", "country", "countries", "firm", "giant", "maker", "makers", "group",
  "platform", "service", "services", "product", "products", "user", "users", "system", "systems",
  "data", "model", "models", "software", "hardware", "chip", "chips", "semiconductor", "semiconductors",
  "digital", "online", "cloud", "app", "apps", "ceo", "founder", "founders", "chief", "executive"
]);

function extractContextTerms(text, isHeadline = false) {
  const raw = String(text || "").replace(/['’]s\b/g, "");
  const terms = new Map(); // normalized -> { display, entity }
  const re = /[\p{L}\p{N}][\p{L}\p{N}-]*/gu;
  let match;
  let idx = 0;
  while ((match = re.exec(raw))) {
    const word = match[0];
    const norm = word.toLowerCase();
    const isStart = idx === 0;
    idx += 1;
    if (norm.length < 3 || CONTEXT_NOISE_TERMS.has(norm)) continue;
    if (/^\d+$/.test(norm)) continue;
    const isAcronym = word.length >= 2 && word.length <= 8 && /^[A-Z][A-Z0-9-]+$/.test(word);
    const isMidCap = !isStart && /^[A-Z][a-z]/.test(word);
    const entity = isAcronym || isMidCap;
    const existing = terms.get(norm);
    if (!existing) {
      terms.set(norm, { display: word, entity, headline: isHeadline });
    } else if (entity && !existing.entity) {
      existing.entity = true;
      existing.display = word;
    }
  }
  return terms;
}

function scoreContextCandidate(src, cand) {
  const srcH = extractContextTerms(src.headline, true);
  const srcB = extractContextTerms(src.blurb, false);
  const candH = extractContextTerms(cand.headline, true);
  const candB = extractContextTerms(cand.blurb, false);

  const srcAll = new Map([...srcB, ...srcH]);
  const candAll = new Map([...candB, ...candH]);

  let score = 0;
  const matched = [];
  for (const [term, sMeta] of srcAll) {
    const cMeta = candAll.get(term);
    if (!cMeta) continue;
    const inBothHeadlines = srcH.has(term) && candH.has(term);
    const inOneHeadline = srcH.has(term) || candH.has(term);
    const isEntity = sMeta.entity || cMeta.entity;
    let pts = 0;
    if (inBothHeadlines) pts = 4;
    else if (inOneHeadline) pts = 2;
    else pts = 1;
    if (isEntity) pts += 2;
    score += pts;
    matched.push({ term: sMeta.display || cMeta.display || term, pts });
  }

  matched.sort((a, b) => b.pts - a.pts);
  return {
    score,
    matched: matched.slice(0, 3).map((m) => m.term)
  };
}

function renderFollowsCandidates() {
  if (!els.liveEditFollowsList || !state.selected) return;
  els.liveEditFollowsList.replaceChildren();

  const item = state.selected;
  const myId = Number(item.id);
  const srcMs = new Date(item.published_at).getTime();
  const includeOlder = Boolean(els.liveEditFollowsOlder?.checked);
  const showAllRecent = Boolean(els.liveEditFollowsAll?.checked);
  const query = String(els.liveEditFollowsSearch?.value || "").trim().toLowerCase();
  const maxWindowMs = 48 * 3600 * 1000;
  const selectedIds = Array.isArray(state.earlierDraftIds) ? state.earlierDraftIds : [];
  const atLimit = totalContextDraftCount() >= MAX_EARLIER_LINKS;
  const suggestMode = !query && !showAllRecent;

  if (atLimit) {
    const note = document.createElement("p");
    note.className = "follows-limit-note";
    note.textContent = `Maximum ${MAX_EARLIER_LINKS} context links total — remove one above to add another.`;
    els.liveEditFollowsList.append(note);
  }

  const eligible = state.items.filter((candidate) => {
    const cid = Number(candidate.id);
    if (!Number.isInteger(cid) || cid <= 0) return false;
    if (cid === myId) return false;
    if (candidate.status && candidate.status !== "published") return false;
    // Exclude direct reverse links to prevent circular references.
    const candEarlier = Array.isArray(candidate.earlier_story_ids) ? candidate.earlier_story_ids.map(Number) : [];
    if (Number(candidate.follows_item_id) === myId || candEarlier.includes(myId)) return false;

    const ms = new Date(candidate.published_at).getTime();
    if (!Number.isNaN(srcMs) && !Number.isNaN(ms)) {
      if (ms > srcMs) return false;
      if (!includeOlder && srcMs - ms > maxWindowMs) return false;
    }
    if (query) {
      const hay = `${candidate.headline || ""} ${candidate.source_name || ""} ${candidate.blurb || ""}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  let displayRows;
  if (suggestMode) {
    displayRows = eligible
      .map((candidate) => {
        const cid = Number(candidate.id);
        const { score, matched } = scoreContextCandidate(item, candidate);
        return { candidate, score, matched, isSelected: selectedIds.includes(cid) };
      })
      .filter((entry) => entry.isSelected || entry.score >= 4)
      .sort((a, b) => {
        if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1;
        if (b.score !== a.score) return b.score - a.score;
        return new Date(b.candidate.published_at).getTime() - new Date(a.candidate.published_at).getTime();
      })
      .slice(0, 12);
  } else {
    displayRows = eligible.slice(0, 40).map((candidate) => ({
      candidate,
      score: 0,
      matched: [],
      isSelected: selectedIds.includes(Number(candidate.id))
    }));
  }

  if (!displayRows.length) {
    const empty = document.createElement("p");
    empty.className = "follows-empty";
    if (suggestMode) {
      empty.textContent = includeOlder
        ? "No close matches found. Search above or check “Show all recent”."
        : "No close matches in the past 48 hours. Search above or check “Show all recent”.";
    } else {
      empty.textContent = includeOlder
        ? "No earlier published stories match your search."
        : "No earlier stories in the past 48 hours match. Check “Include older than 48h” to widen.";
    }
    els.liveEditFollowsList.append(empty);
    return;
  }

  for (const { candidate, matched, isSelected: selected } of displayRows) {
    const cid = Number(candidate.id);

    const row = document.createElement("div");
    row.className = selected ? "follows-candidate selected" : "follows-candidate";

    const main = document.createElement("div");
    main.className = "follows-candidate-main";

    const title = document.createElement("div");
    title.className = "follows-candidate-title";
    title.textContent = candidate.headline || candidate.blurb?.slice(0, 80) || `Item #${cid}`;
    main.append(title);

    const meta = document.createElement("span");
    meta.className = "follows-candidate-meta";
    const metaParts = [formatFollowsGap(item.published_at, candidate.published_at), candidate.source_name || ""].filter(Boolean);
    meta.textContent = metaParts.join(" · ");
    if (matched.length) {
      const hint = document.createElement("span");
      hint.className = "follows-match-hint";
      hint.textContent = `${metaParts.length ? " · " : ""}Matched: ${matched.join(", ")}`;
      meta.append(hint);
    }
    main.append(meta);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = selected ? "btn btn-ghost btn-sm" : "btn btn-primary btn-sm";
    btn.textContent = selected ? "Added" : "Add";
    btn.disabled = selected || atLimit;
    btn.addEventListener("click", () => {
      if (selectedIds.includes(cid) || totalContextDraftCount() >= MAX_EARLIER_LINKS) return;
      state.earlierDraftIds = [...(state.earlierDraftIds || []), cid];
      setExternalLinkError("");
      renderFollowsCurrent();
      renderFollowsCandidates();
    });

    row.append(main, btn);
    els.liveEditFollowsList.append(row);
  }
}

async function loadItemHistory(item) {
  if (!els.liveEditHistory || !els.liveEditHistoryStatus) return;
  const id = String(item?.id || "");
  if (!id) {
    els.liveEditHistoryStatus.textContent = "No id";
    els.liveEditHistory.replaceChildren();
    return;
  }
  els.liveEditHistoryStatus.textContent = "Loading";
  try {
    const response = await fetch(`/api/items/${encodeURIComponent(id)}/history?_=${Date.now()}`, {
      headers: { accept: "application/json" },
      credentials: "same-origin"
    });
    if (!response.ok) throw new Error(`history returned ${response.status}`);
    const payload = await response.json();
    const events = Array.isArray(payload.events) ? payload.events : [];
    els.liveEditHistoryStatus.textContent = `${events.length} event(s)`;
    els.liveEditHistory.replaceChildren();
    if (!events.length) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No edit history yet.";
      els.liveEditHistory.append(empty);
      return;
    }
    for (const event of events) {
      const row = document.createElement("div");
      row.className = "history-event";
      const time = document.createElement("time");
      time.textContent = formatTime(event.occurred_at);
      row.append(time);
      const msg = document.createElement("span");
      msg.className = "history-msg";
      const action = String(event.action || "");
      const label = String(event.details?.actor || "");
      msg.append(`${event.message || ""} `);
      if (label) {
        const actor = document.createElement("strong");
        actor.textContent = label;
        msg.append(actor);
      }
      row.append(msg);
      const act = document.createElement("span");
      act.className = "history-action";
      act.textContent = action;
      row.append(act);
      els.liveEditHistory.append(row);
    }
  } catch (error) {
    els.liveEditHistoryStatus.textContent = "Error";
    els.liveEditHistory.replaceChildren();
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = error.message;
    els.liveEditHistory.append(empty);
  }
}

function setLiveEditStatus(status, message) {
  els.liveEditStatus.hidden = false;
  els.liveEditStatus.textContent = `${status}: ${message}`;
  els.liveEditStatus.className = "edit-status";
  if (status === "Error") els.liveEditStatus.classList.add("status-error");
  if (status === "Saved" || status === "Removed") els.liveEditStatus.classList.add("status-ok");
}

async function saveLiveEditor() {
  if (!state.selected) return;
  const item = state.selected;
  const numeric = Number(item.id);
  const id = Number.isInteger(numeric) && numeric > 0 ? numeric : String(item.id);

  const payload = {
    id,
    headline: els.liveEditHeadline.value.trim(),
    blurb: els.liveEditBlurb.value.trim(),
    sourceName: els.liveEditSourceName.value.trim(),
    sourceUrl: els.liveEditSourceUrl.value.trim(),
    category: els.liveEditCategory.value.trim() || DEFAULT_CATEGORY,
    tags: els.liveEditTags.value.split(",").map((tag) => tag.trim()).filter(Boolean)
  };

  if (els.liveEditStatusSelect) payload.status = els.liveEditStatusSelect.value;
  if (els.liveEditScheduledAt && els.liveEditScheduledAt.value) {
    payload.scheduledAt = fromLocalDateTime(els.liveEditScheduledAt.value);
    if (payload.status === "draft") payload.status = "draft";
  } else if (payload.status === "draft") {
    payload.scheduledAt = null;
  }

  const nextEarlierIds = [...(state.earlierDraftIds || [])].map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, MAX_EARLIER_LINKS);
  const initialEarlierIds = [...(state.initialEarlierIds || [])].map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const followsChanged = JSON.stringify([...nextEarlierIds].sort((a, b) => a - b)) !== JSON.stringify([...initialEarlierIds].sort((a, b) => a - b));
  if (followsChanged) {
    payload.earlier_story_ids = nextEarlierIds;
  }

  const nextExternalLinks = (Array.isArray(state.externalDraftLinks) ? state.externalDraftLinks : [])
    .map((entry) => ({
      url: String(entry?.url || "").trim(),
      label: String(entry?.label || "").trim(),
      link_date: entry?.link_date ? String(entry.link_date).trim() : null
    }))
    .filter((entry) => entry.url && entry.label)
    .slice(0, MAX_EARLIER_LINKS);
  const initialExternalLinks = (Array.isArray(state.initialExternalLinks) ? state.initialExternalLinks : [])
    .map((entry) => ({
      url: String(entry?.url || "").trim(),
      label: String(entry?.label || "").trim(),
      link_date: entry?.link_date ? String(entry.link_date).trim() : null
    }));
  const externalChanged = JSON.stringify(nextExternalLinks) !== JSON.stringify(initialExternalLinks);
  if (externalChanged) {
    payload.external_links = nextExternalLinks;
  }

  if (!payload.blurb || !payload.sourceName || !payload.sourceUrl || !payload.category) {
    setLiveEditStatus("Missing fields", "Blurb, source, URL and category are required.");
    return;
  }

  setLiveEditStatus("Saving", "PATCH /api/items");
  try {
    const response = await fetch("/api/items", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 401) {
      els.authPanel.hidden = false;
      throw new Error("Token rejected.");
    }
    if (!response.ok) throw new Error(result.error || `/api/items returned ${response.status}`);

    const updated = result.item;
    if (updated) {
      const idx = state.items.findIndex((candidate) => String(candidate.id) === String(item.id));
      if (idx >= 0) state.items[idx] = { ...state.items[idx], ...updated };
      state.selected = { ...state.selected, ...updated };
      const savedIds = Array.isArray(updated.earlier_story_ids)
        ? updated.earlier_story_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];
      const savedExt = Array.isArray(updated.external_links)
        ? updated.external_links.map((entry) => ({
            url: String(entry?.url || "").trim(),
            label: String(entry?.label || "").trim(),
            link_date: entry?.link_date ? String(entry.link_date).trim() : null
          })).filter((entry) => entry.url && entry.label)
        : [];
      state.initialEarlierIds = [...savedIds];
      state.earlierDraftIds = [...savedIds];
      state.initialExternalLinks = savedExt.map((entry) => ({ ...entry }));
      state.externalDraftLinks = savedExt.map((entry) => ({ ...entry }));
      renderFollowsCurrent();
      renderFollowsCandidates();
    }
    setLiveEditStatus("Saved", `Item ${item.id} updated`);
    els.liveEditReadbackStatus.textContent = "Saved";
    els.liveEditReadbackOutput.textContent = JSON.stringify(result, null, 2);
    if (followsChanged) {
      await loadItems();
    } else {
      filterItems();
    }
    setStatus("Saved", `Item ${item.id} updated`);
  } catch (error) {
    setLiveEditStatus("Error", error.message);
    els.liveEditReadbackStatus.textContent = "Error";
    els.liveEditReadbackOutput.textContent = error.message;
  }
}

async function removeLiveEditor() {
  if (!state.selected) return;
  const item = state.selected;
  const numeric = Number(item.id);
  const id = Number.isInteger(numeric) && numeric > 0 ? numeric : String(item.id);

  const ok = window.confirm(`Remove bulletin item ${item.id}? This hides it from the public site, API, RSS and JSON feed.`);
  if (!ok) return;

  setLiveEditStatus("Removing", "DELETE /api/items");
  try {
    const response = await fetch("/api/items", {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ id })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `DELETE returned ${response.status}`);

    state.items = state.items.filter((candidate) => String(candidate.id) !== String(item.id));
    closeLiveEditor();
    filterItems();
    setStatus("Removed", `Item ${item.id} removed`);
  } catch (error) {
    setLiveEditStatus("Error", error.message);
    els.liveEditReadbackStatus.textContent = "Error";
    els.liveEditReadbackOutput.textContent = error.message;
  }
}

function formatDateTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function selectItem(id) {
  const item = state.items.find((candidate) => String(candidate.id) === String(id));
  if (!item) return;

  state.selected = item;
  state.mode = "edit";
  els.editorTitle.textContent = "Edit Item";
  els.editorMode.textContent = "Published";
  fillForm(item);
  renderList();
  renderCounts();
  setReadback("Loaded", item);
}

function startNewItem() {
  state.mode = "new";
  state.selected = null;
  lastAutoCategory = "";
  lastAutoSourceName = "";
  els.editorTitle.textContent = "New Item";
  els.editorMode.textContent = "Draft";
  fillForm({
    id: "",
    headline: "",
    blurb: "",
    source_name: "",
    source_url: "",
    category: DEFAULT_CATEGORY,
    published_at: new Date().toISOString()
  });
  renderList();
  renderCounts();
  setReadback("New", { message: "Create a new published bulletin item." });
}

function fillForm(item) {
  els.itemId.value = item.id || "";
  els.category.value = item.category || DEFAULT_CATEGORY;
  els.headline.value = item.headline || item.title || "";
  els.blurb.value = item.blurb || "";
  els.sourceName.value = item.source_name || "";
  els.sourceUrl.value = item.source_url || "";
  els.publishedAt.value = toLocalDateTime(item.published_at);
  if (els.itemStatus) els.itemStatus.value = item.status === "draft" ? "draft" : item.status === "hidden" ? "hidden" : "published";
  if (els.itemScheduledAt) els.itemScheduledAt.value = item.scheduled_at ? toLocalDateTime(item.scheduled_at) : "";
  els.removeButton.disabled = state.mode === "new";
}

function collectForm() {
  const payload = {
    headline: els.headline.value.trim(),
    blurb: els.blurb.value.trim(),
    sourceName: els.sourceName.value.trim(),
    sourceUrl: els.sourceUrl.value.trim(),
    category: els.category.value.trim() || DEFAULT_CATEGORY,
  };

  if (els.tags && els.tags.value.trim()) {
    payload.tags = els.tags.value.split(",").map((tag) => tag.trim()).filter(Boolean);
  }

  // Provenance is grabbed automatically from the session, never typed in.
  // Only set it for new items; edits keep the original provenance.
  if (state.mode === "new") {
    if (state.currentUser) payload.postedBy = state.currentUser;
    payload.postedVia = "Admin";
  }

  if (els.itemStatus && els.itemStatus.value) payload.status = els.itemStatus.value;
  if (els.itemScheduledAt && els.itemScheduledAt.value) {
    payload.scheduledAt = fromLocalDateTime(els.itemScheduledAt.value);
  }

  const publishedAt = fromLocalDateTime(els.publishedAt.value);
  if (state.mode === "new" && publishedAt) payload.publishedAt = publishedAt;

  return payload;
}

async function mutateItem(method, payload, successLabel) {
  setStatus("Saving", `${method} /api/items`);
  setReadback("Saving", payload);

  try {
    const response = await fetch("/api/items", {
      method,
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify(payload)
    });

    const result = await response.json().catch(() => ({}));
    if (response.status === 401) {
      els.authPanel.hidden = false;
      throw new Error("Token rejected.");
    }
    if (!response.ok) throw new Error(result.error || `/api/items returned ${response.status}`);

    setStatus(successLabel, `Item ${result.item?.id || payload.id || ""}`);
    setReadback(successLabel, result);
    await loadItems();

    const id = result.item?.id;
    if (id && method !== "DELETE") selectItem(id);
    if (method === "DELETE") startNewItem();
  } catch (error) {
    setStatus("Error", error.message);
    setReadback("Error", { error: error.message });
  }
}

function renderCounts() {
  els.loadedCount.textContent = formatNumber(state.items.length);
  els.filteredCount.textContent = `${formatNumber(state.filtered.length)} matching`;
  els.selectedId.textContent = state.selected ? state.selected.id : state.mode === "new" ? "New" : "-";
  els.selectedDetail.textContent = state.selected ? `${state.selected.source_name || "Source"} / ${state.selected.category || DEFAULT_CATEGORY}` : state.mode === "new" ? "Unsaved item" : "-";
}

async function loadSiteContent() {
  beginLoad();
  try {
    const response = await fetch("/api/site-content", { credentials: "same-origin" });
    if (!response.ok) throw new Error(`/api/site-content returned ${response.status}`);
    const content = await response.json();
    fillNewsletterForm(content.newsletter || {});
    renderNewsletterPreview(content.newsletter || {});
    state.sponsors = Array.isArray(content.sponsors) ? content.sponsors.map((s) => ({ ...s })) : [];
    state.newsletterEditions = Array.isArray(content.newsletterEditions)
      ? content.newsletterEditions.map((edition) => ({ ...edition }))
      : [];
    state.editingEdition = null;
    els.newsletterSave.textContent = "Save card";
    renderNewsletterArchiveList();
    renderSponsors();
  } catch (error) {
    els.newsletterStatus.textContent = "Error";
    els.newsletterStatus.title = error.message;
  } finally {
    endLoad();
  }
}

function fillNewsletterForm(newsletter) {
  els.newsletterTitle.value = newsletter.title || "";
  els.newsletterBlurb.value = newsletter.blurb || "";
  els.newsletterUrl.value = newsletter.url || "";
  els.newsletterImage.value = newsletter.image || "";
  els.newsletterStatus.textContent = "Loaded";
  renderNewsletterPreview(newsletter);
}

function renderNewsletterArchiveList() {
  if (!els.newsletterArchiveList) return;
  const editions = state.newsletterEditions;
  els.newsletterArchiveCount.textContent = `${editions.length} edition${editions.length === 1 ? "" : "s"}`;
  els.newsletterArchiveList.textContent = "";
  if (!editions.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No archived editions yet.";
    els.newsletterArchiveList.appendChild(empty);
    return;
  }
  editions.forEach((edition, index) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "newsletter-archive-item";
    if (state.editingEdition === index) row.classList.add("current");
    const title = document.createElement("span");
    title.className = "newsletter-archive-title";
    title.textContent = edition.title || "(untitled)";
    const sub = document.createElement("span");
    sub.className = "newsletter-archive-sub";
    sub.textContent = edition.subhead || "";
    row.append(title, sub);
    row.addEventListener("click", () => editNewsletterEdition(index));
    els.newsletterArchiveList.appendChild(row);
  });
}

function editNewsletterEdition(index) {
  const edition = state.newsletterEditions[index];
  if (!edition) return;
  state.editingEdition = index;
  fillNewsletterForm({
    title: edition.title,
    blurb: edition.subhead || edition.blurb || "",
    url: edition.url,
    image: edition.image
  });
  els.newsletterStatus.textContent = `Editing edition ${index + 1}`;
  els.newsletterSave.textContent = "Save edition";
  els.newsletterArchiveStatus.textContent = "Editing";
  renderNewsletterArchiveList();
  els.newsletterTitle.focus();
}

function resetNewsletterEditing() {
  state.editingEdition = null;
  els.newsletterSave.textContent = "Save card";
  els.newsletterArchiveStatus.textContent = "Idle";
  renderNewsletterArchiveList();
}

async function refreshNewsletterEditions() {
  try {
    const response = await fetch("/api/site-content", { credentials: "same-origin" });
    if (!response.ok) return;
    const content = await response.json();
    state.newsletterEditions = Array.isArray(content.newsletterEditions)
      ? content.newsletterEditions.map((edition) => ({ ...edition }))
      : [];
    renderNewsletterArchiveList();
  } catch {
    // Listing is advisory; the form still works.
  }
}

function renderNewsletterPreview(newsletter) {
  const title = newsletter.title || "";
  const url = newsletter.url || "";
  const image = newsletter.image || "";
  const blurb = newsletter.blurb || "";

  els.previewNewsletterTitle.textContent = title || "No card loaded";
  els.previewNewsletterBlurb.textContent = blurb;
  els.previewNewsletterImage.alt = title;
  els.previewNewsletterReadLink.href = url || "#";
  els.previewNewsletterImageLink.href = url || "#";

  const previewEmpty = document.querySelector("#newsletter-preview-empty");
  if (previewEmpty) previewEmpty.hidden = Boolean(title || url || image || blurb);
  if (els.newsletterPreview) els.newsletterPreview.hidden = !(title || url || image || blurb);

  setNewsletterPreviewImage(image);

  els.newsletterPreviewStatus.textContent = "Live from /api/site-content";
}

async function updateNewsletterNow() {
  els.newsletterUpdateNow.disabled = true;
  els.newsletterStatus.textContent = "Updating";
  els.newsletterPreviewStatus.textContent = "Fetching latest post";
  try {
    const response = await fetch("/api/site-content/newsletter/refresh", {
      method: "POST",
      credentials: "same-origin"
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Refresh returned ${response.status}`);

    const item = result.item || {};
    // The refresh endpoint reads Substack's RSS description as its subhead.
    // Map it explicitly into the form field, while retaining blurb for older
    // responses during deployment rollouts.
    const newsletter = { ...item, blurb: item.subhead || item.blurb || "" };
    fillNewsletterForm(newsletter);
    renderNewsletterPreview(newsletter);
    els.newsletterStatus.textContent = result.updated ? "Updated to latest post" : "Already current";
    els.newsletterReadbackStatus.textContent = result.updated ? "Updated" : "No change";
    els.newsletterReadbackOutput.textContent = JSON.stringify(result, null, 2);
    state.editingEdition = null;
    els.newsletterSave.textContent = "Save card";
    await refreshNewsletterEditions();
  } catch (error) {
    els.newsletterStatus.textContent = "Update failed";
    els.newsletterReadbackStatus.textContent = "Error";
    els.newsletterReadbackOutput.textContent = error.message;
  } finally {
    els.newsletterUpdateNow.disabled = false;
  }
}

async function saveNewsletter() {
  const form = {
    title: els.newsletterTitle.value.trim(),
    subhead: els.newsletterBlurb.value.trim(),
    url: els.newsletterUrl.value.trim(),
    image: els.newsletterImage.value.trim()
  };
  const editing = state.editingEdition;
  const payload = editing === null
    ? { newsletter: { title: form.title, blurb: form.subhead, url: form.url, image: form.image } }
    : {
        newsletterEditions: state.newsletterEditions.map((edition, index) =>
          index === editing
            ? { title: form.title, subhead: form.subhead, url: form.url, image: form.image }
            : {
                title: edition.title,
                subhead: edition.subhead || edition.blurb || "",
                url: edition.url,
                image: edition.image || ""
              }
        )
      };

  els.newsletterReadbackStatus.textContent = "Saving";
  try {
    const response = await fetch("/api/site-content", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `PUT returned ${response.status}`);

    if (editing === null) {
      const newsletter = result.newsletter || payload.newsletter;
      renderNewsletterPreview(newsletter);
      els.newsletterStatus.textContent = "Saved";
      els.newsletterReadbackStatus.textContent = "Saved";
      els.newsletterReadbackOutput.textContent = JSON.stringify(newsletter, null, 2);
      return;
    }

    state.newsletterEditions = Array.isArray(result.newsletterEditions)
      ? result.newsletterEditions.map((edition) => ({ ...edition }))
      : payload.newsletterEditions;
    state.editingEdition = null;
    els.newsletterSave.textContent = "Save card";
    els.newsletterStatus.textContent = "Edition saved";
    els.newsletterArchiveStatus.textContent = "Saved";
    els.newsletterReadbackStatus.textContent = "Saved";
    els.newsletterReadbackOutput.textContent = JSON.stringify(form, null, 2);
    renderNewsletterArchiveList();
  } catch (error) {
    els.newsletterReadbackStatus.textContent = "Error";
    els.newsletterReadbackOutput.textContent = error.message;
  }
}

async function loadTopShared() {
  if (!els.topSharedList) return;
  try {
    const response = await fetch("/api/share-stats?limit=20", { credentials: "same-origin" });
    if (!response.ok) throw new Error(`share stats ${response.status}`);
    const data = await response.json();
    const top = Array.isArray(data.top) ? data.top : [];
    els.topSharedCount.textContent = top.length ? `${top.length} stories` : "No shares yet";
    els.topSharedList.textContent = "";
    if (!top.length) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No shares recorded yet.";
      els.topSharedList.append(empty);
      return;
    }
    top.forEach((row, index) => {
      const item = document.createElement("div");
      item.className = "top-shared-item";
      const title = document.createElement("span");
      title.className = "top-shared-title";
      title.textContent = `${index + 1}. ${row.headline || `Item ${row.item_id}`}`;
      const count = document.createElement("span");
      count.className = "top-shared-count";
      count.textContent = `${row.total}${row.recent ? ` (${row.recent} in 7d)` : ""}`;
      item.append(title, count);
      els.topSharedList.append(item);
    });
  } catch {
    els.topSharedCount.textContent = "Unavailable";
  }
}

async function loadLatestSubstackPost() {
  els.newsletterStatus.textContent = "Fetching";
  try {
    // Do not let a browser or intermediary serve a cached RSS response here.
    // This is a manual latest-post action, so freshness matters more than reuse.
    const feedUrl = new URL("https://www.asiatechreview.com/feed");
    feedUrl.searchParams.set("atr_refresh", String(Date.now()));
    const feedResponse = await fetch(feedUrl, {
      cache: "no-store",
      headers: { accept: "application/xml", "cache-control": "no-cache" }
    });
    if (!feedResponse.ok) throw new Error(`Feed returned ${feedResponse.status}`);
    const xml = await feedResponse.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(xml, "text/xml");
    const items = doc.querySelectorAll("item");
    const first = items[0];
    if (!first) throw new Error("No items in feed");
    const title = first.querySelector("title")?.textContent?.trim() || "";
    const link = first.querySelector("link")?.textContent?.trim() || "";
    const description = first.querySelector("description")?.textContent?.trim() || "";
    const image = first.querySelector("enclosure")?.getAttribute("url") || "";
    fillNewsletterForm({ title, blurb: description, url: link, image });
    els.newsletterStatus.textContent = "Loaded latest";
    els.newsletterReadbackStatus.textContent = "Fetched";
    els.newsletterReadbackOutput.textContent = JSON.stringify({ title, url: link, description, image }, null, 2);
  } catch (error) {
    els.newsletterStatus.textContent = "Fetch failed";
    els.newsletterReadbackStatus.textContent = "Error";
    els.newsletterReadbackOutput.textContent = error.message;
  }
}

function renderSponsors() {
  els.sponsorsList.replaceChildren();
  const count = state.sponsors.length;
  if (els.sponsorsCount) {
    els.sponsorsCount.textContent = count === 1 ? "1 sponsor" : `${count} sponsors`;
  }
  if (!count) {
    const empty = document.createElement("div");
    empty.className = "sponsors-empty";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "2");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("x", "2");
    rect.setAttribute("y", "7");
    rect.setAttribute("width", "20");
    rect.setAttribute("height", "14");
    rect.setAttribute("rx", "2");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16");
    icon.append(rect, path);
    empty.append(icon);
    const text = document.createElement("p");
    text.textContent = "No sponsors yet";
    empty.append(text);
    const sub = document.createElement("span");
    sub.textContent = "Add one to draft a sponsor blurb.";
    empty.append(sub);
    els.sponsorsList.append(empty);
    return;
  }

  state.sponsors.forEach((sponsor, index) => {
    const card = document.createElement("div");
    card.className = "sponsor-card";

    const head = document.createElement("div");
    head.className = "sponsor-card-head";
    const title = document.createElement("div");
    title.className = "sponsor-card-title";
    title.textContent = sponsor.name || `Sponsor ${index + 1}`;
    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "btn btn-ghost btn-sm sponsor-remove";
    removeButton.textContent = "Remove";
    removeButton.addEventListener("click", () => {
      state.sponsors.splice(index, 1);
      renderSponsors();
    });
    head.append(title, removeButton);
    card.append(head);

    const grid = document.createElement("div");
    grid.className = "sponsor-grid";

    const nameLabel = document.createElement("label");
    nameLabel.append("Sponsor name");
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.value = sponsor.name || "";
    nameInput.placeholder = "Banxa";
    nameInput.addEventListener("input", () => {
      sponsor.name = nameInput.value;
      title.textContent = sponsor.name || `Sponsor ${index + 1}`;
    });
    nameLabel.append(nameInput);
    grid.append(nameLabel);

    const urlLabel = document.createElement("label");
    urlLabel.append("Link");
    const urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.value = sponsor.url || "";
    urlInput.placeholder = "https://...";
    urlInput.addEventListener("input", () => { sponsor.url = urlInput.value; });
    urlLabel.append(urlInput);
    grid.append(urlLabel);

    const blurbLabel = document.createElement("label");
    blurbLabel.className = "sponsor-blurb";
    blurbLabel.append("Blurb");
    const blurbInput = document.createElement("textarea");
    blurbInput.rows = 3;
    blurbInput.value = sponsor.blurb || "";
    blurbInput.placeholder = "What the sponsor does";
    blurbInput.addEventListener("input", () => { sponsor.blurb = blurbInput.value; });
    blurbLabel.append(blurbInput);
    grid.append(blurbLabel);

    const logoLabel = document.createElement("label");
    logoLabel.append("Logo URL");
    const logoInput = document.createElement("input");
    logoInput.type = "url";
    logoInput.value = sponsor.logo || "";
    logoInput.placeholder = "https://... (optional)";
    logoInput.addEventListener("input", () => { sponsor.logo = logoInput.value; });
    logoLabel.append(logoInput);
    grid.append(logoLabel);

    const foot = document.createElement("div");
    foot.className = "sponsor-card-foot";
    const enabledLabel = document.createElement("span");
    enabledLabel.className = "sponsor-toggle";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "vis-switch" + (sponsor.enabled ? " on" : "");
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", sponsor.enabled ? "true" : "false");
    const knob = document.createElement("span");
    knob.className = "vis-switch-knob";
    toggle.append(knob);
    toggle.addEventListener("click", () => {
      sponsor.enabled = !sponsor.enabled;
      toggle.classList.toggle("on", sponsor.enabled);
      toggle.setAttribute("aria-checked", sponsor.enabled ? "true" : "false");
    });
    const toggleText = document.createElement("span");
    toggleText.textContent = "Show on site";
    enabledLabel.append(toggle, toggleText);
    foot.append(enabledLabel);

    card.append(grid, foot);
    els.sponsorsList.append(card);
  });
}

async function saveSponsors() {
  const payload = {
    sponsors: state.sponsors.map((sponsor) => ({
      name: sponsor.name || "",
      blurb: sponsor.blurb || "",
      url: sponsor.url || "",
      logo: sponsor.logo || "",
      enabled: Boolean(sponsor.enabled)
    }))
  };

  els.sponsorsReadbackStatus.textContent = "Saving";
  if (els.sponsorsSaveStatus) {
    els.sponsorsSaveStatus.hidden = false;
    els.sponsorsSaveStatus.textContent = "Saving…";
  }
  try {
    const response = await fetch("/api/site-content", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `PUT returned ${response.status}`);
    els.sponsorsReadbackStatus.textContent = "Saved";
    els.sponsorsReadbackOutput.textContent = JSON.stringify(result.sponsors || payload.sponsors, null, 2);
    if (els.sponsorsSaveStatus) {
      els.sponsorsSaveStatus.textContent = "Saved ✓";
      els.sponsorsSaveStatus.className = "pill status-ok";
      setTimeout(() => { if (els.sponsorsSaveStatus) els.sponsorsSaveStatus.hidden = true; }, 4000);
    }
  } catch (error) {
    els.sponsorsReadbackStatus.textContent = "Error";
    els.sponsorsReadbackOutput.textContent = error.message;
    if (els.sponsorsSaveStatus) {
      els.sponsorsSaveStatus.textContent = "Save failed";
      els.sponsorsSaveStatus.className = "pill status-error";
    }
  }
}

function setStatus(title, detail) {  els.statusTitle.textContent = title;
  els.statusDetail.textContent = detail;
}

function setReadback(status, value) {
  els.readbackStatus.textContent = status;
  els.readbackOutput.textContent = JSON.stringify(value, null, 2);
}

function setAuthMessage(message) {
  els.authMessage.textContent = message;
  els.authMessage.classList.toggle("error", /invalid|incorrect|expired|failed/i.test(message));
}

function formatNumber(value) {
  return new Intl.NumberFormat("en-US").format(Number(value || 0));
}

function formatTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function toLocalDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function fromLocalDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function firstWords(value, maxWords) {
  return String(value || "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, maxWords)
    .join(" ");
}

const menuToggle = document.querySelector("#menu-toggle");
const sidebar = document.querySelector("#sidebar");
const scrim = document.querySelector("#scrim");

function closeSidebar() {
  if (!sidebar) return;
  sidebar.classList.remove("open");
  if (scrim) scrim.hidden = true;
  if (menuToggle) {
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-label", "Open menu");
  }
}

if (menuToggle && sidebar) {
  menuToggle.addEventListener("click", () => {
    const open = sidebar.classList.toggle("open");
    menuToggle.setAttribute("aria-expanded", open ? "true" : "false");
    menuToggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    if (scrim) scrim.hidden = !open;
  });
}

if (scrim) {
  scrim.addEventListener("click", closeSidebar);
}

const themeToggle = document.querySelector("#theme-toggle");
const themeLabel = document.querySelector("#theme-label");

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("atr-admin-theme", theme);
  } catch (error) {}
  if (themeLabel) themeLabel.textContent = theme === "light" ? "Dark mode" : "Light mode";
}

if (themeToggle) {
  themeToggle.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    applyTheme(next);
  });
}

if (themeLabel) {
  themeLabel.textContent = document.documentElement.dataset.theme === "light" ? "Dark mode" : "Light mode";
}

sidebar?.addEventListener("click", (event) => {
  if (event.target.closest("a, button")) closeSidebar();
});

/* ============ REDESIGN ENHANCEMENTS (Aug 23, 2026) ============ */
// Analytics tabs: Server Traffic | Cloudflare Beacon
(function () {
  const tabServer = document.querySelector("#analytics-tab-server");
  const tabCf = document.querySelector("#analytics-tab-cf");
  const panelServer = document.querySelector("#analytics-server-panel");
  const panelCf = document.querySelector("#analytics-cf-panel");
  if (tabServer && tabCf && panelServer && panelCf) {
    const activate = (server) => {
      tabServer.classList.toggle("active", server);
      tabCf.classList.toggle("active", !server);
      tabServer.setAttribute("aria-selected", server ? "true" : "false");
      tabCf.setAttribute("aria-selected", server ? "false" : "true");
      panelServer.hidden = !server;
      panelCf.hidden = server;
    };
    tabServer.addEventListener("click", () => activate(true));
    tabCf.addEventListener("click", () => activate(false));
  }
})();

// Ingest Log tabs: Failures | Successes
(function () {
  const tabFail = document.querySelector("#ops-tab-failures");
  const tabSucc = document.querySelector("#ops-tab-success");
  const panelFail = document.querySelector("#ops-failures-panel");
  const panelSucc = document.querySelector("#ops-success-panel");
  if (tabFail && tabSucc && panelFail && panelSucc) {
    const activate = (failures) => {
      tabFail.classList.toggle("active", failures);
      tabSucc.classList.toggle("active", !failures);
      tabFail.setAttribute("aria-selected", failures ? "true" : "false");
      tabSucc.setAttribute("aria-selected", failures ? "false" : "true");
      panelFail.hidden = !failures;
      panelSucc.hidden = failures;
    };
    tabFail.addEventListener("click", () => activate(true));
    tabSucc.addEventListener("click", () => activate(false));
  }
})();

// Dashboard tabs: Overview | Events | Logs
(function () {
  const tabs = {
    overview: document.querySelector("#dash-tab-overview"),
    events: document.querySelector("#dash-tab-events"),
    logs: document.querySelector("#dash-tab-logs")
  };
  const panels = {
    overview: document.querySelector("#dash-overview-panel"),
    events: document.querySelector("#dash-events-panel"),
    logs: document.querySelector("#dash-logs-panel")
  };
  if (tabs.overview && tabs.events && tabs.logs) {
    const activate = (name) => {
      for (const key of Object.keys(tabs)) {
        const on = key === name;
        tabs[key].classList.toggle("active", on);
        tabs[key].setAttribute("aria-selected", on ? "true" : "false");
        if (panels[key]) panels[key].hidden = !on;
      }
    };
    tabs.overview.addEventListener("click", () => activate("overview"));
    tabs.events.addEventListener("click", () => activate("events"));
    tabs.logs.addEventListener("click", () => activate("logs"));
  }
})();

// Character counters: headline 0/120, blurb 0/300 (publish form + live editor)
function bindCharCounter(inputSelector, counterSelector, max) {
  const input = document.querySelector(inputSelector);
  const counter = document.querySelector(counterSelector);
  if (!input || !counter) return;
  const update = () => {
    counter.textContent = `${input.value.length}/${max}`;
    counter.classList.toggle("over", input.value.length > max);
  };
  input.addEventListener("input", update);
  update();
}
bindCharCounter("#headline-input", "#headline-count", 120);
bindCharCounter("#blurb-input", "#blurb-count", 300);
bindCharCounter("#live-edit-headline", "#live-edit-headline-count", 120);
bindCharCounter("#live-edit-blurb", "#live-edit-blurb-count", 300);

/* Publish toolbar wiring (Aug 23, 2026) */
(function () {
  const backBtn = document.querySelector("#publish-back");
  if (backBtn) backBtn.addEventListener("click", () => switchTab("live"));
  const quickBtn = document.querySelector("#publish-quick");
  if (quickBtn) quickBtn.addEventListener("click", () => {
    const status = document.querySelector("#item-status");
    if (status) status.value = "published";
    if (els.form) els.form.requestSubmit();
  });
})();

/* ============ QWEN TOOLS TAB (DEMO) ============ */
function qtSetStatus(el, text) {
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || "";
}

function qtClearResults(el) {
  if (!el) return;
  el.replaceChildren();
  el.hidden = true;
}

function qtMakeRow({ title, meta, changed = false, actions = [] }) {
  const row = document.createElement("div");
  row.className = "backfill-row";

  const titleEl = document.createElement("div");
  titleEl.className = "backfill-row-title";
  titleEl.textContent = title;
  row.append(titleEl);

  if (meta) {
    const metaEl = document.createElement("div");
    metaEl.className = changed ? "backfill-row-meta is-changed" : "backfill-row-meta";
    metaEl.textContent = meta;
    row.append(metaEl);
  }

  if (actions.length) {
    const actionWrap = document.createElement("div");
    actionWrap.className = "backfill-row-actions";
    for (const act of actions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = act.primary ? "btn btn-primary btn-sm" : "btn btn-ghost btn-sm";
      btn.textContent = act.label;
      btn.addEventListener("click", act.onClick);
      actionWrap.append(btn);
    }
    row.append(actionWrap);
  }

  return row;
}

async function qtPost(payload) {
  const res = await fetch("/api/admin/qwen-tools", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function populateQtRelatedSelect() {
  if (!els.qtRelatedSelect) return;
  const prev = els.qtRelatedSelect.value;
  els.qtRelatedSelect.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Choose a recent story…";
  els.qtRelatedSelect.append(placeholder);

  const recent = (Array.isArray(state.items) ? state.items : [])
    .filter((item) => Number.isInteger(Number(item.id)) && Number(item.id) > 0 && item.status !== "removed")
    .slice(0, 40);

  for (const item of recent) {
    const opt = document.createElement("option");
    opt.value = String(item.id);
    const label = String(item.headline || item.blurb || "").slice(0, 78);
    opt.textContent = `#${item.id} · ${label}`;
    els.qtRelatedSelect.append(opt);
  }
  if (prev) els.qtRelatedSelect.value = prev;
}

function renderQtTagsStats({ remaining, tagged_count, total_published, skipped_count }) {
  if (els.qtTagsPending && remaining != null) {
    els.qtTagsPending.textContent = `${formatNumber(remaining)} untagged`;
  }
  if (els.qtTagsStats && total_published != null) {
    els.qtTagsStats.hidden = false;
    const parts = [
      `${formatNumber(tagged_count || 0)} tagged`,
      `${formatNumber(remaining || 0)} remaining`
    ];
    if (skipped_count) parts.push(`${formatNumber(skipped_count)} skipped`);
    parts.push(`${formatNumber(total_published)} total`);
    els.qtTagsStats.textContent = parts.join(" · ");
  }
}

async function loadQwenToolsTab() {
  populateQtRelatedSelect();
  if (!els.qtTagsPending) return;
  const scope = els.qtTagsScope?.value || "all";
  try {
    const res = await fetch(`/api/admin/qwen-tools?days=${encodeURIComponent(scope)}&_=${Date.now()}`, {
      credentials: "same-origin",
      headers: { accept: "application/json", "cache-control": "no-cache" }
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data?.ok) {
      renderQtTagsStats({
        remaining: data.empty_tags_pending,
        tagged_count: data.tagged_count,
        total_published: data.total_published,
        skipped_count: data.skipped_count
      });
    }
  } catch {
    // Non-blocking badge.
  }
}

async function runQtOutletsAudit() {
  if (!els.qtOutletsBtn) return;
  els.qtOutletsBtn.disabled = true;
  qtClearResults(els.qtOutletsResults);
  qtSetStatus(els.qtOutletsStatus, "Scanning last 90 days for outlet label mismatches…");
  try {
    const data = await qtPost({ action: "audit_outlets", days: 90 });
    if (els.qtOutletsMeta) els.qtOutletsMeta.textContent = `${data.checked} checked`;
    const flagged = Array.isArray(data.flagged) ? data.flagged : [];
    if (!flagged.length) {
      qtSetStatus(els.qtOutletsStatus, `All clean — checked ${data.checked} items (${data.suspicious || 0} uncertain reviewed by Gemini), 0 mismatches flagged.`);
      return;
    }
    qtSetStatus(els.qtOutletsStatus, `Flagged ${flagged.length} possible mismatch(es) out of ${data.checked} items.`);
    els.qtOutletsResults.hidden = false;
    for (const item of flagged) {
      const meta = `${item.domain} · "${item.source_name}"${item.suggested_label ? ` → "${item.suggested_label}"` : ""} (${item.reason})`;
      els.qtOutletsResults.append(qtMakeRow({
        title: `#${item.id} · ${item.headline || "Untitled"}`,
        meta,
        changed: true,
        actions: [{ label: "Edit item", onClick: () => openLiveEditor(item.id) }]
      }));
    }
  } catch (err) {
    qtSetStatus(els.qtOutletsStatus, `Error: ${err?.message || "Audit failed"}`);
  } finally {
    els.qtOutletsBtn.disabled = false;
  }
}

async function runQtHeadlinesAudit() {
  if (!els.qtHeadlinesBtn) return;
  els.qtHeadlinesBtn.disabled = true;
  qtClearResults(els.qtHeadlinesResults);
  qtSetStatus(els.qtHeadlinesStatus, "Scanning newest 25 headlines with Gemini…");
  try {
    const data = await qtPost({ action: "audit_headlines", days: 30, limit: 25 });
    if (els.qtHeadlinesMeta) els.qtHeadlinesMeta.textContent = `${data.checked} checked`;
    const flagged = Array.isArray(data.flagged) ? data.flagged : [];
    if (!flagged.length) {
      qtSetStatus(els.qtHeadlinesStatus, `All good — checked ${data.checked} headlines, none flagged.`);
      return;
    }
    qtSetStatus(els.qtHeadlinesStatus, `Flagged ${flagged.length} headline(s) for review.`);
    els.qtHeadlinesResults.hidden = false;
    for (const item of flagged) {
      els.qtHeadlinesResults.append(qtMakeRow({
        title: `#${item.id} · ${item.headline || "(empty)"}`,
        meta: item.reason,
        changed: true,
        actions: [{ label: "Edit item", onClick: () => openLiveEditor(item.id) }]
      }));
    }
  } catch (err) {
    qtSetStatus(els.qtHeadlinesStatus, `Error: ${err?.message || "Audit failed"}`);
  } finally {
    els.qtHeadlinesBtn.disabled = false;
  }
}

async function runQtTagsBackfill({ dryRun = true } = {}) {
  if (state.qtTagsRunning) return;
  state.qtTagsRunning = true;
  state.qtTagsAbort = false;

  const scope = els.qtTagsScope?.value || "all";
  const batchSetting = els.qtTagsBatch?.value || "25";
  const maxForRun = dryRun ? 10 : (batchSetting === "all" ? Infinity : Math.max(1, Number(batchSetting) || 25));

  if (els.qtTagsPreviewBtn) els.qtTagsPreviewBtn.disabled = true;
  if (els.qtTagsRunBtn) els.qtTagsRunBtn.disabled = true;
  if (els.qtTagsScope) els.qtTagsScope.disabled = true;
  if (els.qtTagsBatch) els.qtTagsBatch.disabled = true;
  if (els.qtTagsStopBtn) els.qtTagsStopBtn.hidden = dryRun;
  qtClearResults(els.qtTagsResults);
  const scopeLabel = scope === "all" ? "entire database" : `last ${scope} days`;
  qtSetStatus(els.qtTagsStatus, dryRun ? `Previewing 10 untagged items (${scopeLabel})…` : `Tagging up to ${Number.isFinite(maxForRun) ? maxForRun : "all"} items (${scopeLabel})…`);

  let processed = 0;
  let updated = 0;
  let skipIds = [];

  try {
    while (!state.qtTagsAbort && processed < maxForRun) {
      const chunkLimit = Number.isFinite(maxForRun) ? Math.min(10, maxForRun - processed) : 10;
      const data = await qtPost({ action: "backfill_tags", days: scope, limit: chunkLimit, dry_run: dryRun, skip_ids: skipIds });
      processed += Number(data.processed || 0);
      updated += Number(data.updated || 0);
      if (Array.isArray(data.skip_ids) && data.skip_ids.length) {
        skipIds = [...skipIds, ...data.skip_ids];
      }

      const rows = Array.isArray(data.results) ? data.results : [];
      if (rows.length) {
        els.qtTagsResults.hidden = false;
        for (const r of rows) {
          const tagText = r.tags?.length ? r.tags.join(", ") : "(no tags suggested — skipped)";
          els.qtTagsResults.append(qtMakeRow({
            title: `#${r.id} · ${r.headline || "Untitled"}`,
            meta: `${dryRun ? "[preview] " : ""}${tagText}`,
            changed: Boolean(r.changed)
          }));
        }
      }

      renderQtTagsStats({
        remaining: data.remaining,
        tagged_count: data.tagged_count,
        total_published: data.total_published,
        skipped_count: data.skipped_count
      });
      qtSetStatus(
        els.qtTagsStatus,
        dryRun
          ? `Previewed ${processed} items (${formatNumber(data.remaining)} remaining).`
          : `Tagged ${updated} of ${processed} checked · ${formatNumber(data.remaining)} remaining…`
      );
      if (dryRun || !data.processed || !data.remaining) break;
    }
    if (!dryRun) {
      qtSetStatus(
        els.qtTagsStatus,
        state.qtTagsAbort
          ? `Stopped. Tagged ${updated} of ${processed} checked (progress saved).`
          : `Done. Tagged ${updated} of ${processed} checked (progress saved).`
      );
      if (typeof loadItems === "function") loadItems();
    }
  } catch (err) {
    qtSetStatus(els.qtTagsStatus, `Error: ${err?.message || "Tag backfill failed"}`);
  } finally {
    state.qtTagsRunning = false;
    state.qtTagsAbort = false;
    if (els.qtTagsPreviewBtn) els.qtTagsPreviewBtn.disabled = false;
    if (els.qtTagsRunBtn) els.qtTagsRunBtn.disabled = false;
    if (els.qtTagsScope) els.qtTagsScope.disabled = false;
    if (els.qtTagsBatch) els.qtTagsBatch.disabled = false;
    if (els.qtTagsStopBtn) els.qtTagsStopBtn.hidden = true;
  }
}

async function runQtFindRelated() {
  const itemId = Number(els.qtRelatedSelect?.value || 0);
  if (!itemId) {
    qtSetStatus(els.qtRelatedStatus, "Choose a recent story first.");
    return;
  }
  if (els.qtRelatedBtn) els.qtRelatedBtn.disabled = true;
  qtClearResults(els.qtRelatedResults);
  qtSetStatus(els.qtRelatedStatus, `Searching past 14 days for stories related to #${itemId}…`);
  try {
    const data = await qtPost({ action: "find_related", item_id: itemId, days: 14 });
    const matches = Array.isArray(data.matches) ? data.matches : [];
    if (!matches.length) {
      qtSetStatus(els.qtRelatedStatus, `Checked ${data.checked || 0} earlier stories — no genuine follow-up/context match found.`);
      return;
    }
    qtSetStatus(els.qtRelatedStatus, `Found ${matches.length} related story(ies) out of ${data.checked || 0} checked.`);
    els.qtRelatedResults.hidden = false;
    for (const m of matches) {
      els.qtRelatedResults.append(qtMakeRow({
        title: `#${m.id} · ${m.headline || "Untitled"}`,
        meta: `${m.source_name || "Source"} · ${m.reason}`,
        changed: true,
        actions: [{
          label: "Open context picker",
          primary: true,
          onClick: () => openLiveEditor(itemId, { focusLinks: true })
        }]
      }));
    }
  } catch (err) {
    qtSetStatus(els.qtRelatedStatus, `Error: ${err?.message || "Related search failed"}`);
  } finally {
    if (els.qtRelatedBtn) els.qtRelatedBtn.disabled = false;
  }
}

async function runQtCheckDuplicates() {
  const headline = String(els.qtDupHeadline?.value || "").trim();
  const blurb = String(els.qtDupBlurb?.value || "").trim();
  if (!headline && !blurb) {
    qtSetStatus(els.qtDupStatus, "Paste a headline or blurb to check.");
    return;
  }
  if (els.qtDupBtn) els.qtDupBtn.disabled = true;
  qtClearResults(els.qtDupResults);
  qtSetStatus(els.qtDupStatus, "Checking last 40 published stories with Qwen…");
  try {
    const data = await qtPost({ action: "check_duplicates", headline, blurb });
    const matches = Array.isArray(data.matches) ? data.matches : [];
    if (!matches.length) {
      qtSetStatus(els.qtDupStatus, `No semantic duplicates found among the last ${data.checked || 0} stories.`);
      return;
    }
    qtSetStatus(els.qtDupStatus, `Found ${matches.length} possible duplicate(s) out of ${data.checked || 0} checked.`);
    els.qtDupResults.hidden = false;
    for (const m of matches) {
      els.qtDupResults.append(qtMakeRow({
        title: `#${m.id} · ${m.headline || "Untitled"}`,
        meta: `${m.source_name || "Source"} · ${m.source_url || ""}`,
        changed: true,
        actions: [{ label: "Edit item", onClick: () => openLiveEditor(m.id) }]
      }));
    }
  } catch (err) {
    qtSetStatus(els.qtDupStatus, `Error: ${err?.message || "Duplicate check failed"}`);
  } finally {
    if (els.qtDupBtn) els.qtDupBtn.disabled = false;
  }
}

