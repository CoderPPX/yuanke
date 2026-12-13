// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { createServer, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import { echoesKey } from './public-fields.mjs';

const ORIGIN = 'https://course.sjtu.plus';
const MINUTE = 60_000;
const methods = 'GET, OPTIONS';

function integer(value, fallback, min = 1) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  return Number.isSafeInteger(n) ? Math.max(min, n) : fallback;
}

function error(status, message, headers = {}) {
  return { status, body: JSON.stringify({ ok: false, error: message }), headers };
}

function send(res, result) {
  res.writeHead(result.status, { 'Content-Type': 'application/json; charset=utf-8', ...result.headers });
  res.end(result.body);
}

const pagination = ['page', 'page_size'];
const ordered = ['order_by', ...pagination];
const routes = [
  { path: /^courses$/, target: 'course/', query: ['q', 'department', 'categories', ...ordered], priority: 1 },
  { path: /^course\/([^/]+)$/, target: 'course/$1', priority: 0 },
  { path: /^course\/([^/]+)\/reviews$/, target: 'course/$1/review', query: ordered, priority: 0 },
  { path: /^course\/([^/]+)\/trend$/, target: 'course/$1/review/trend', priority: 0 },
  { path: /^teachers$/, target: 'teacher/', query: ['q', ...pagination], priority: 1 },
  { path: /^teacher\/([^/]+)$/, target: 'teacher/$1', priority: 0 },
  { path: /^teacher\/([^/]+)\/courses$/, target: 'teacher/$1/course', query: ordered, priority: 0 },
  { path: /^me$/, target: 'auth/me', priority: 0 },
];

function applyQuery(url, query, allowed, key) {
  for (const [name, value] of query) {
    if (!allowed.includes(name) || (name !== 'categories' && url.searchParams.has(name))) return false;
    if (value.length > 200 || /[\x00-\x1f\x7f]/.test(value) || value.includes(key)) return false;
    if (name === 'order_by') {
      if (value !== '' && !/^-?[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(value)) return false;
    } else if (name === 'page' || name === 'page_size') {
      const max = name === 'page_size' ? 100 : Number.MAX_SAFE_INTEGER;
      if (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > max) return false;
    }
    url.searchParams.append(name, value);
  }
  if (allowed.includes('page_size') && !url.searchParams.has('page_size')) url.searchParams.set('page_size', '20');
  url.searchParams.sort();
  return true;
}

// Per-Key fair priority scheduler with bounded global concurrency & adaptive upstream backpressure.
// - Interactive routes (priority 0: /me, /course/:id*, /teacher/:id*) jump ahead of bulk search queues (priority 1).
// - When upstream is healthy, each key can run up to perKeyConcurrent (default 2) with low interval (default 60ms),
//   and up to maxConcurrent (default 10) across all users to fully utilize idle server capacity.
// - If upstream returns 429/503, adaptive backpressure automatically tightens per-key concurrency to 1
//   and interval to >= 350ms until pressure subsides.
function upstreamQueue(interval, maxWaiting, maxConcurrent = 10, perKeyConcurrent = 2) {
  const lanes = new Map();
  let globalActive = 0;
  let totalWaiting = 0;
  let backoffUntilMs = 0;

  function keyBucket(key) {
    return createHash('sha256').update(key).digest('hex').slice(0, 16);
  }

  function effectiveLimits(nowMs) {
    if (nowMs < backoffUntilMs) {
      return {
        gap: Math.max(interval, 350),
        keyLimit: 1,
      };
    }
    return { gap: interval, keyLimit: perKeyConcurrent };
  }

  function scheduleWake(lane, wait) {
    if (lane.timer) return;
    lane.timer = setTimeout(() => {
      lane.timer = undefined;
      pump();
    }, Math.max(1, Math.ceil(wait)));
    lane.timer.unref?.();
  }

  function laneQueueSize(lane) {
    return lane.high.size + lane.normal.size;
  }

  function pruneLane(id, lane, nowMs) {
    if (lanes.get(id) !== lane) return;
    if (lane.active === 0 && laneQueueSize(lane) === 0 && !lane.timer && lane.readyAt <= nowMs) {
      lanes.delete(id);
    }
  }

  function tryDispatchFrom(bucketKey, nowMs, gap, keyLimit) {
    let dispatched = false;
    // Snapshot lane order so round-robin rotation during iteration never skips or loops endlessly
    for (const [id, lane] of [...lanes.entries()]) {
      if (globalActive >= maxConcurrent) break;
      const set = bucketKey === 'high' ? lane.high : lane.normal;
      if (!set.size) {
        pruneLane(id, lane, nowMs);
        continue;
      }
      if (lane.active >= keyLimit) continue;
      const wait = lane.readyAt - nowMs;
      if (wait > 0) {
        scheduleWake(lane, wait);
        continue;
      }
      const [next] = set;
      set.delete(next);
      totalWaiting--;
      lane.active++;
      globalActive++;
      // Rotate lane to back of Map for fair round-robin across distinct user keys
      lanes.delete(id);
      lanes.set(id, lane);
      // Pace consecutive starts inside the same key lane
      lane.readyAt = nowMs + gap;
      dispatched = true;
      next().finally(() => {
        lane.active--;
        globalActive--;
        const doneMs = performance.now();
        const { gap: currentGap } = effectiveLimits(doneMs);
        if (lane.active === 0) {
          lane.readyAt = Math.max(lane.readyAt, doneMs + currentGap);
        }
        if (laneQueueSize(lane) > 0) {
          const remain = lane.readyAt - doneMs;
          if (remain > 0) scheduleWake(lane, remain);
        } else if (lane.active === 0) {
          const cleanupTimer = setTimeout(
            () => pruneLane(id, lane, performance.now()),
            Math.max(currentGap, 100) + 50
          );
          cleanupTimer.unref?.();
        }
        pump();
      });
    }
    return dispatched;
  }

  function pump() {
    while (globalActive < maxConcurrent) {
      const nowMs = performance.now();
      const { gap, keyLimit } = effectiveLimits(nowMs);
      const progressed =
        tryDispatchFrom('high', nowMs, gap, keyLimit) ||
        tryDispatchFrom('normal', nowMs, gap, keyLimit);
      if (!progressed) break;
    }
  }

  function enqueue(key, work, signal, priority = 1) {
    signal.throwIfAborted();
    const id = keyBucket(key);
    const nowMs = performance.now();
    const { keyLimit } = effectiveLimits(nowMs);
    let lane = lanes.get(id);
    const canStartImmediately =
      globalActive < maxConcurrent &&
      (!lane || (lane.active < keyLimit && laneQueueSize(lane) === 0 && lane.readyAt <= nowMs));
    if (!canStartImmediately && totalWaiting >= maxWaiting) {
      const { gap } = effectiveLimits(nowMs);
      return Promise.resolve(
        error(503, '当前等候人数较多，请稍后再试', { 'Retry-After': String(Math.max(1, Math.ceil(gap / 1000))) })
      );
    }
    if (!lane) {
      lane = { high: new Set(), normal: new Set(), active: 0, readyAt: 0, timer: undefined };
      lanes.set(id, lane);
    }
    const targetSet = priority === 0 ? lane.high : lane.normal;
    return new Promise((resolve, reject) => {
      async function run() {
        signal.removeEventListener('abort', abort);
        try { resolve(await work()); } catch (cause) { reject(cause); }
      }
      function abort() {
        if (targetSet.delete(run)) {
          totalWaiting--;
          pump();
        }
        reject(signal.reason);
      }
      signal.addEventListener('abort', abort, { once: true });
      targetSet.add(run);
      totalWaiting++;
      pump();
    });
  }

  enqueue.notePressure = (retryAfterSec = 20) => {
    const durationMs = Math.min(60_000, Math.max(5_000, (Number(retryAfterSec) || 20) * 1000));
    backoffUntilMs = Math.max(backoffUntilMs, performance.now() + durationMs);
  };

  enqueue.isBackedOff = () => performance.now() < backoffUntilMs;

  return enqueue;
}

async function fetchPage(url, key, fetchImpl, enqueue, signal, priority = 1) {
  const options = { method: 'GET', redirect: 'manual', cache: 'no-store', headers: {
    Accept: 'application/json', Authorization: 'Bearer ' + key,
  } };
  async function hop(target, allowRedirect) {
    const res = await fetchImpl(target, { ...options, signal });
    if (res.status !== 200) {
      await res.body?.cancel();
      const location = res.headers.get('Location');
      if (allowRedirect && location && [301, 302, 307, 308].includes(res.status)) {
        const canonical = new URL(target);
        canonical.pathname = target.pathname.endsWith('/')
          ? target.pathname.slice(0, -1)
          : target.pathname + '/';
        if (new URL(location, target).href === canonical.href) return { redirect: canonical };
      }
      const status = res.status >= 400 && res.status <= 599 ? res.status : 502;
      const retry = res.headers.get('Retry-After');
      const numericRetry = /^[0-9]{1,10}$/.test(retry ?? '') && !retry.includes(key) ? retry : null;
      if (status === 429 || status === 503) {
        enqueue.notePressure?.(numericRetry ? Number(numericRetry) : 15);
      }
      const headers = status === 429 && numericRetry ? { 'Retry-After': numericRetry } : {};
      return error(status, '上游服务暂时无法提供数据', headers);
    }
    if (res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      await res.body?.cancel();
      enqueue.notePressure?.(10);
      return error(503, '上游暂时触发安全校验，请稍后重试');
    }
    const body = await res.text();
    const parsed = JSON.parse(body);
    // Also catch a key echoed in a JSON-escaped string.
    if (echoesKey(body, parsed, key)) return error(503, '上游响应无效');
    return { status: 200, body };
  }
  try {
    const isReview = url.pathname.endsWith('/review') || url.pathname.endsWith('/review/');
    const first = await enqueue(key, () => hop(url, isReview), signal, priority);
    return first.redirect ? await enqueue(key, () => hop(first.redirect, false), signal, priority) : first;
  } catch (cause) {
    return cause instanceof SyntaxError ? error(503, '上游响应不是有效 JSON，请稍后重试') : error(502, '无法连接上游服务');
  }
}

export function createProxyServer({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  const allowed = env.ALLOWED_ORIGINS?.trim();
  const origins = new Set(allowed?.split(',').map(s => s.trim()));
  const maxWaiting = integer(env.MAX_QUEUE_SIZE, 128, 0);
  const maxConcurrent = Math.min(24, integer(env.MAX_CONCURRENT, 10, 1));
  const perKeyConcurrent = Math.min(4, integer(env.PER_KEY_CONCURRENT, 2, 1));
  const enqueue = upstreamQueue(
    integer(env.UPSTREAM_MIN_INTERVAL_MS, 60, 50),
    maxWaiting,
    maxConcurrent,
    perKeyConcurrent
  );
  const timeout = integer(env.REQUEST_TIMEOUT_MS, 30_000);
  const limit = integer(env.RATE_LIMIT_PER_MIN, 120);
  const maxClients = integer(env.MAX_CLIENTS, 10_000, 64);
  const clients = new Map();
  function retryAfter(req) {
    const forwarded = env.TRUST_PROXY === '1' && req.headers['x-forwarded-for']?.split(',')[0].trim();
    const ip = forwarded && isIP(forwarded) ? forwarded : req.socket.remoteAddress;
    const time = now();
    let window = clients.get(ip);
    if (!window || window.end <= time) {
      if (!window && clients.size >= maxClients) {
        for (const [k, v] of clients) if (v.end <= time) clients.delete(k);
        if (clients.size >= maxClients) return 60;
      }
      window = { count: 0, end: time + MINUTE };
      clients.set(ip, window);
    }
    if (window.count >= limit) return Math.ceil((window.end - time) / 1000);
    window.count++;
    return 0;
  }

  async function handle(req, res) {
    const origin = req.headers.origin;
    const cors = !allowed || allowed === '*' ? '*' : origins.has(origin) ? origin : null;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Jcourse-Key');
    res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    if (cors) res.setHeader('Access-Control-Allow-Origin', cors);
    if (origin !== undefined && !cors) return send(res, error(403, '此来源不在允许列表中'));
    if (req.method !== 'GET' && req.method !== 'OPTIONS') {
      return send(res, error(405, '只支持 GET 和 OPTIONS', { Allow: methods }));
    }
    const retry = retryAfter(req);
    if (retry) return send(res, error(429, '请求过于频繁，请稍后重试', { 'Retry-After': String(retry) }));
    if (req.method === 'OPTIONS') {
      const method = req.headers['access-control-request-method'];
      if (method && method !== 'GET' && method !== 'OPTIONS') return send(res, error(405, '只支持 GET 和 OPTIONS'));
      res.writeHead(204, { 'Access-Control-Max-Age': '86400' });
      return res.end();
    }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/health') {
      return send(res, { status: 200, body: JSON.stringify({
        ok: true, mode: 'review-proxy', uptimeSec: Math.floor(process.uptime()),
      }) });
    }
    const prefix = '/api/jcourse/';
    const path = url.pathname.slice(prefix.length);
    const route = url.pathname.startsWith(prefix) && routes.find(rule => rule.path.test(path));
    if (!route) return send(res, error(404, '接口不存在'));
    const key = req.headers['x-jcourse-key']?.trim();
    if (!key) return send(res, error(401, '请先在偏好设置中填写你的选课社区 API Key'));
    const [, id] = route.path.exec(path);
    if (id !== undefined && (!/^[0-9]+$/.test(id) || id.includes(key))) {
      return send(res, error(400, '课程或教师 ID 格式无效'));
    }

    const upstream = new URL('/api/' + path.replace(route.path, route.target), ORIGIN);
    if (!applyQuery(upstream, url.searchParams, route.query ?? [], key)) return send(res, error(400, '查询参数无效'));
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    const deadline = setTimeout(() => {
      abort();
      if (!res.destroyed) send(res, error(504, '等候时间过长，请稍后再试'));
    }, timeout);
    try {
      const result = await fetchPage(upstream, key, fetchImpl, enqueue, controller.signal, route.priority ?? 1);
      if (!controller.signal.aborted && !res.destroyed) send(res, result);
    } finally {
      clearTimeout(deadline);
      res.off('close', abort);
    }
  }
  function respond(req, res) {
    handle(req, res).catch(() => send(res, error(500, '代理服务暂时无法提供数据')));
  }
  const server = createServer(respond);
  // Node dispatches CONNECT separately from normal HTTP requests.
  server.on('connect', (req, socket) => {
    const res = new ServerResponse(req);
    res.assignSocket(socket);
    res.setHeader('Connection', 'close');
    res.once('finish', () => socket.end());
    respond(req, res);
  });
  const cleanup = setInterval(() => {
    const time = now();
    for (const [ip, window] of clients) if (window.end <= time) clients.delete(ip);
  }, MINUTE);
  cleanup.unref();
  server.once('close', () => clearInterval(cleanup));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createProxyServer().listen(integer(process.env.PORT, 8788), process.env.HOST || '127.0.0.1');
}
