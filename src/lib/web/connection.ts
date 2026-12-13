import { LEGACY_WORKER_BASE, LS_JCOURSE_KEY, LS_REVIEW_BASE, LS_WORKER_BASE } from "./constants.ts";

export interface StoredJcourseKey {
  key: string;
  origin: string;
  userId: number | null;
  username: string | null;
  role: string | null;
  fingerprint: string;
}

export const MISSING_JCOURSE_KEY_MSG = "请先在偏好设置中填写你的选课社区 API Key。";

export function serviceUrl(path: string) {
  try {
    const url = new URL(path, globalThis.location?.href ?? "https://same-origin.local");
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) throw new Error();
    return url;
  } catch {
    throw new Error("服务地址无效，请填写完整的网址。");
  }
}

export function validateServiceBase(base: string) {
  if (!base.trim()) return;
  const url = serviceUrl(base.trim());
  if (url.search || !/^(https?:\/\/|\/(?!\/))/i.test(base.trim())) {
    throw new Error("请填写服务网址，例如 https://example.com，也可以留空使用默认地址。");
  }
}

export function communityOrigin() {
  try { return serviceUrl(reviewApiUrl("/api/jcourse/me")).origin; }
  catch { return ""; } // Older installations can contain an invalid, editable address.
}

export function keyFingerprint(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}••••`;
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function loadStoredJcourseKey(origin = communityOrigin()): StoredJcourseKey | null {
  try {
    const raw = localStorage.getItem(LS_JCOURSE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredJcourseKey>;
    if (typeof parsed?.key !== "string" || !parsed.key.trim() || typeof parsed.origin !== "string") {
      return null;
    }
    if (!origin || parsed.origin !== origin) return null;
    return {
      key: parsed.key.trim(),
      origin: parsed.origin,
      userId: typeof parsed.userId === "number" ? parsed.userId : null,
      username: typeof parsed.username === "string" ? parsed.username : null,
      role: typeof parsed.role === "string" ? parsed.role : null,
      fingerprint: typeof parsed.fingerprint === "string" ? parsed.fingerprint : keyFingerprint(parsed.key),
    };
  } catch {
    return null;
  }
}

export function hasWebJcourseKey(): boolean {
  return loadStoredJcourseKey() !== null;
}

export function requireWebJcourseKey(): string {
  const stored = loadStoredJcourseKey();
  if (!stored) throw new Error(MISSING_JCOURSE_KEY_MSG);
  return stored.key;
}

export function getWebWorkerBaseUrl(): string {
  const saved = localStorage.getItem(LS_WORKER_BASE);
  if (saved?.replace(/\/+$/, "").toLowerCase() === LEGACY_WORKER_BASE) {
    localStorage.removeItem(LS_WORKER_BASE);
    return "";
  }
  if (saved?.trim()) return saved;
  const envBase = (
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE
  )?.trim();
  if (envBase) return envBase.replace(/\/+$/, "");
  return "";
}

const DEFAULT_CN_REVIEW_ORIGINS = new Set([
  "https://yuanke-4qi.pages.dev",
  "https://yuanke-app.xyz",
  "https://www.yuanke-app.xyz",
]);
const DEFAULT_CN_REVIEW_BASE = "https://api.yuanke-app.xyz";

export function getWebReviewApiBaseUrl(): string {
  const saved = localStorage.getItem(LS_REVIEW_BASE)?.trim();
  if (saved) return saved.replace(/\/+$/, "");
  const envBase = (
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_REVIEW_API_BASE
  )?.trim();
  if (envBase) return envBase.replace(/\/+$/, "");
  if (typeof window !== "undefined" && DEFAULT_CN_REVIEW_ORIGINS.has(window.location.origin)) {
    return DEFAULT_CN_REVIEW_BASE;
  }
  return "";
}

function joinApiPath(base: string, path: string): string {
  const root = base.trim().replace(/\/+$/, "");
  return root + (root.endsWith("/api") && path.startsWith("/api/") ? path.slice(4) : path);
}

export function apiUrl(path: string): string {
  return joinApiPath(getWebWorkerBaseUrl(), path);
}

export function reviewApiUrl(path: string): string {
  const base = getWebReviewApiBaseUrl() || getWebWorkerBaseUrl();
  return joinApiPath(base, path);
}

export function createConnection() {
  let communitySession = new AbortController();
  let validationAttempt = 0;
  const connectionListeners = new Set<() => void>();

  function beginValidation() {
    return ++validationAttempt;
  }

  function renewCommunitySession() {
    communitySession = new AbortController();
  }

  function connectionChanged() {
    validationAttempt++;
    communitySession.abort();
    renewCommunitySession();
    for (const notify of connectionListeners) notify();
  }

  function onWebConnectionChange(notify: () => void) {
    connectionListeners.add(notify);
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === null ||
          [LS_JCOURSE_KEY, LS_WORKER_BASE, LS_REVIEW_BASE].includes(event.key))) connectionChanged();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      connectionListeners.delete(notify);
      window.removeEventListener("storage", onStorage);
    };
  }

  function setWebWorkerBaseUrl(url: string): void {
    const previous = communityOrigin();
    const cleaned = url.trim();
    if (cleaned) localStorage.setItem(LS_WORKER_BASE, cleaned);
    else localStorage.removeItem(LS_WORKER_BASE);
    if (previous !== communityOrigin()) connectionChanged();
  }

  function setWebReviewApiBaseUrl(url: string): void {
    const previous = communityOrigin();
    const cleaned = url.trim().replace(/\/+$/, "");
    if (cleaned) {
      validateServiceBase(cleaned);
      const target = serviceUrl(cleaned);
      if (!/^https?:\/\//i.test(cleaned) ||
          (target.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(target.hostname))) {
        throw new Error("课评服务地址必须使用 HTTPS，仅允许本机使用 HTTP。");
      }
      localStorage.setItem(LS_REVIEW_BASE, cleaned);
    } else localStorage.removeItem(LS_REVIEW_BASE);
    if (previous !== communityOrigin()) connectionChanged();
  }

  return {
    get session() { return communitySession; },
    get validationAttempt() { return validationAttempt; },
    beginValidation, renewCommunitySession, connectionChanged,
    onWebConnectionChange, setWebWorkerBaseUrl, setWebReviewApiBaseUrl,
  };
}

export type WebConnection = ReturnType<typeof createConnection>;
