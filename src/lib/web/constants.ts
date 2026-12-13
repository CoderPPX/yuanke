export const LS_PREFIX = "yuanke_web_v1:";
export const LS_WATCHLISTS = `${LS_PREFIX}watchlists`;
export const LS_STARS = `${LS_PREFIX}stars`;
export const LS_PICKS = `${LS_PREFIX}picks`; // Record<watchlistId, Record<termId, Record<code, jxbId>>>
export const LS_AI_CFG = `${LS_PREFIX}ai_cfg`;
export const LS_WORKER_BASE = `${LS_PREFIX}worker_base`;
export const LEGACY_WORKER_BASE = ["https://yuanke-api.leolinjenny", "workers", "dev"].join(".");
export const LS_REVIEW_BASE = `${LS_PREFIX}review_base`;
export const LS_JCOURSE_KEY = `${LS_PREFIX}jcourse_key`;
export const LS_SYNCED_CODES = `${LS_PREFIX}synced_codes`; // Record<code, timestampMs>

export const IDB_NAME = "yuanke_web_cache_v1";
export const IDB_VERSION = 3;
export const STORE_PERSONAL = "personal";
export const STORE_CATALOG = "catalog_terms";
export const STORE_COURSES = "courses";
export const STORE_REVIEWS = "reviews";
export const STORE_AI = "ai_summaries";
