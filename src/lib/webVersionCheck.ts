type VersionResult = "current" | "available" | "unavailable";

const updateListeners = new Set<() => void>();

export function onWebUpdateAvailable(listener: () => void): () => void {
  updateListeners.add(listener);
  return () => {
    updateListeners.delete(listener);
  };
}

export function notifyWebUpdateAvailable(): void {
  for (const listener of updateListeners) {
    try {
      listener();
    } catch {
      // Ignore individual subscriber errors.
    }
  }
}

export function isChunkLoadError(error: unknown): boolean {
  const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "");
  return /dynamically imported module|importing a module script|ChunkLoadError|Unable to preload CSS|error loading dynamically imported module/i.test(
    msg
  );
}

/**
 * Fire-and-forget chunk prefetch for hover/focus handlers.
 * Always attaches a rejection handler so a stale chunk across deployments
 * never produces an unhandled promise rejection (`pageerror`).
 */
export function prefetchChunk(loader: () => Promise<unknown>, buildId?: string): void {
  void loader().catch((err) => {
    if (!buildId || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
    if (!isChunkLoadError(err)) return;
    void checkWebVersion(buildId).then((res) => {
      if (res === "available") notifyWebUpdateAvailable();
    });
  });
}

export async function checkWebVersion(buildId: string, fetcher = fetch): Promise<VersionResult> {
  try {
    const response = await fetcher("/version.json", {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return "unavailable";
    const info = await response.json();
    if (typeof info?.version !== "string" || !info.version.trim() ||
        typeof info.buildId !== "string" || !info.buildId.trim()) return "unavailable";
    return info.buildId === buildId ? "current" : "available";
  } catch {
    return "unavailable";
  }
}

export function startWebVersionMonitor(
  page: Document, check: () => Promise<VersionResult>, notify: () => void,
) {
  let lastCheck = -Infinity;
  let pending = false;
  let stopped = false;
  const poll = async () => {
    if (pending || Date.now() - lastCheck < 5 * 60_000) return;
    pending = true;
    lastCheck = Date.now();
    try {
      if (await check() === "available" && !stopped) notify();
    } finally {
      pending = false;
    }
  };
  const onVisible = () => { if (page.visibilityState === "visible") void poll(); };
  page.addEventListener("visibilitychange", onVisible);
  onVisible();
  const timer = setInterval(onVisible, 30 * 60_000);
  return () => {
    stopped = true;
    page.removeEventListener("visibilitychange", onVisible);
    clearInterval(timer);
  };
}

/**
 * Controlled handler for Vite's `vite:preloadError` when an open tab references a
 * hashed chunk superseded by a newer deployment:
 * - Never forces an unprompted page reload behind the user's back.
 * - Deliberately does NOT call `event.preventDefault()`: in Vite 6's `__vitePreload`,
 *   canceling the event resolves the dynamic import promise to `undefined`, turning a
 *   clean chunk rejection into `TypeError: Cannot read properties of undefined`.
 *   Preserving the rejection lets `prefetchChunk`, `React.lazy` + `LazyRegion`, and
 *   imperative `try/catch` handlers recover cleanly with 0 unhandled errors.
 * - Probes `/version.json` and notifies the controlled in-app update banner so
 *   the user refreshes on their own terms with all local data safely preserved.
 */
export function handlePreloadError(
  _event: Event,
  buildId: string,
  _page?: Window,
  opts?: {
    check?: (id: string) => Promise<VersionResult>;
    notify?: () => void;
  }
) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const check = opts?.check ?? checkWebVersion;
  const notify = opts?.notify ?? notifyWebUpdateAvailable;
  void check(buildId).then((res) => {
    if (res === "available") notify();
  }).catch(() => {});
}
