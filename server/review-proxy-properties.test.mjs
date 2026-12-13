// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { createProxyServer } from './review-proxy.mjs';

function random(seed) {
  return n => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
}

// Advance the scheduler's monotonic clock and timers together. Drain promise
// reactions between callbacks so a completion can pump the queue at that instant.
function clock(t) {
  let now = 0;
  const timers = new Set();
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    const timer = { at: now + ms, callback, unref() {} };
    timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', timer => timers.delete(timer));
  return async ms => {
    const end = now + ms;
    await flush();
    while (timers.size) {
      const next = [...timers].sort((a, b) => a.at - b.at)[0];
      if (next.at > end) break;
      timers.delete(next);
      now = next.at;
      next.callback();
      await flush();
    }
    now = end;
  };
}

const key = user => 'private-test-credential-' + user;
function client(server, user, path) {
  const res = new EventEmitter();
  res.setHeader = () => {};
  res.writeHead = (status, headers) => Object.assign(res, { status, headers });
  res.end = body => { res.body = JSON.parse(body); };
  res.disconnect = () => {
    res.destroyed = true;
    res.emit('close');
  };
  server.emit('request', { method: 'GET', url: '/api/jcourse/' + path,
    headers: { 'x-jcourse-key': key(user) }, socket: {} }, res);
  return res;
}

function proxy(t, env, fetchImpl) {
  const server = createProxyServer({ env: { UPSTREAM_MIN_INTERVAL_MS: 50, ...env }, fetchImpl });
  t.after(() => server.close());
  return server;
}

test('E: saturated multi-user bursts isolate credentials and prioritize eligible interactive work', async t => {
  const advance = clock(t);
  const rand = random(505);
  const limits = { MAX_CONCURRENT: 2, PER_KEY_CONCURRENT: 2 };
  for (let round = 0; round < 12; round++) {
    const users = 4 + rand(3);
    const count = 12 + rand(9);
    const me = round % 2 ? 3 : 4;
    const jobs = [];
    const starts = [];
    const active = new Map();
    let peak = 0, peakKey = 0, running = 0;
    const server = proxy(t, limits, async (url, { headers, signal }) => {
      // /me occurs once per burst. All other IDs travel independently of the key.
      const id = url.pathname === '/api/auth/me' ? me
        : Number(url.searchParams.get('q') ?? url.pathname.split('/')[3]);
      const auth = headers.Authorization;
      const user = Array.from({ length: users }, (_, i) => i).find(i => auth === 'Bearer ' + key(i));
      starts.push({ id, auth, path: url.pathname, signal });
      active.set(auth, (active.get(auth) ?? 0) + 1);
      peakKey = Math.max(peakKey, active.get(auth));
      peak = Math.max(peak, ++running);
      try {
        await new Promise(resolve => {
          const timer = setTimeout(resolve, jobs[id].delay);
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
        return Response.json({ user, id });
      } finally {
        running--;
        active.set(auth, active.get(auth) - 1);
      }
    });

    // Fill both slots, then queue eligible bulk before an interactive request.
    // Keep user 2 bulk-only so a later trend cannot jump ahead within that
    // lane and obscure the cross-lane priority check.
    for (let id = 0; id < count; id++) {
      const user = id < users ? id : rand(users);
      const trend = id === 3 || id === 4 || (user !== 2 && id > 4 && rand(2));
      const path = id === me ? 'me' : trend ? 'course/' + id + '/trend' : 'courses?q=' + id;
      const upstream = id === me ? '/api/auth/me' : trend ? '/api/course/' + id + '/review/trend' : '/api/course/';
      const job = { user, upstream, delay: 5 + rand(21) };
      jobs.push(job);
      job.res = client(server, user, path);
    }
    assert.deepEqual(starts.map(s => s.id), [0, 1]);
    const cancelled = new Set([rand(2), 5 + rand(count - 5)]);
    for (let i = 5; i < count; i++) if (!rand(5)) cancelled.add(i);
    for (const i of cancelled) jobs[i].res.disconnect();
    await advance(2000);
    assert.equal(starts[2].id, 3);
    assert.ok(starts.findIndex(s => s.id === 2) > 2);
    assert.equal(peak, limits.MAX_CONCURRENT);
    assert.ok(peakKey <= limits.PER_KEY_CONCURRENT);
    assert.equal(running, 0);
    assert.equal(new Set(starts.map(s => s.id)).size, starts.length);
    for (const { id, auth, path, signal } of starts) {
      assert.equal(auth, 'Bearer ' + key(jobs[id].user));
      assert.equal(path, jobs[id].upstream);
      assert.equal(signal.aborted, cancelled.has(id));
      if (cancelled.has(id)) assert.ok(id < 2);
    }
    for (const [id, { user, res }] of jobs.entries()) {
      if (cancelled.has(id)) {
        assert.equal(res.status, undefined);
      } else {
        assert.equal(res.status, 200);
        assert.deepEqual(res.body, { user, id });
      }
    }
  }
});

test('F: 429 and 503 serialize paced retries, overflow and disconnects conserve queue capacity', async t => {
  const advance = clock(t);
  const rand = random(606);
  for (const status of [429, 503]) {
    const starts = [];
    const limit = 2 + rand(4);
    const server = proxy(t, { MAX_CONCURRENT: 4, PER_KEY_CONCURRENT: 2, MAX_QUEUE_SIZE: limit },
      (url, { signal }) => {
        const { promise, resolve } = Promise.withResolvers();
        starts.push({ at: performance.now(), id: Number(url.searchParams.get('q')), signal,
          finish: (code = 200) => resolve(Response.json({}, { status: code })) });
        return promise;
      });
    const send = id => client(server, 0, 'courses?q=' + id);
    const overflow = async () => {
      const res = send(999);
      await advance(0);
      assert.equal(res.status, 503);
      assert.match(res.headers['Retry-After'], /^[1-9]\d*$/);
    };
    const first = send(0);
    const second = send(1);
    const waiting = Array.from({ length: limit - 1 }, (_, i) => send(i + 2));
    await advance(50);
    assert.deepEqual(starts.map(s => s.id), [0, 1]);
    waiting.push(send(limit + 1));
    await advance(100);
    assert.equal(starts.length, 2, 'healthy lane must stop at two active requests');
    await overflow();
    starts[0].finish(status);
    await advance(0);
    assert.equal(first.status, status);
    // Even after the gap expires the second active request blocks the lane.
    await advance(400);
    assert.equal(starts.length, 2);
    const survivors = waiting.map((res, i) => ({ res, id: i + 2 }));
    for (let i = 0; i < 3; i++) {
      await overflow();
      const [victim] = survivors.splice(rand(survivors.length), 1);
      victim.res.disconnect();
      const id = 100 + i;
      survivors.push({ res: send(id), id });
      await overflow();
    }
    starts[1].finish();
    await advance(0);
    assert.equal(second.status, 200);
    for (const [i, { res, id }] of survivors.entries()) {
      await advance(350);
      assert.equal(starts.length, i + 3);
      const current = starts.at(-1);
      assert.equal(current.id, id);
      assert.ok(current.at - starts.at(-2).at >= 350);
      if (!i) {
        await advance(400);
        assert.equal(starts.length, 3, 'a long request must remain alone under pressure');
      }
      current.finish();
      await advance(0);
      assert.equal(res.status, 200);
    }
    assert.ok(starts.every(s => !s.signal.aborted));
  }
});
