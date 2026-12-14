import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  buildOccupancyBoard,
  computeSharedFreeWindows,
  decodeBuddySchedule,
  encodeBuddySchedule,
  generateAutoSchedules,
  lessonConflictsWithBoard,
  lessonConflictsWithSlots,
  matchesGenedModule,
  slotsOverlap,
} from "../src/lib/scheduleEngine.ts";
import {
  buildDisambiguatedPlanLabels,
  buildScheduleGridBlocks,
  conflictsWithHoveredBlock,
  conflictsWithHoveredStack,
  focusForBlock,
  getConflictingCodesFor,
  layoutDayBlocks,
  layoutDayItems,
  matchesHoveredBlock,
  matchesHoveredStack,
  nextStableCourseColors,
} from "../src/lib/timetable.ts";
import { computeReviewOverlapGroups, computeReviewOverlaps } from "../src/lib/planReview.ts";
import { normalizeCatalogLesson } from "../src/lib/catalogParser.ts";
import {
  computeFirstChoicePickSync,
  reorderRankedIds,
  resolveRankedClasses,
} from "../src/lib/rushOrder.ts";
import { computeTrendGeometry, computeYAxis } from "../src/lib/trendGeometry.ts";
import { sanitizeFilenameBase } from "../src/lib/filename.ts";
import { echoesKey } from "../server/public-fields.mjs";
import worker from "../worker/src/index.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

/** Deterministic xorshift32 PRNG for reproducible property-based testing */
function createRng(seed) {
  let s = seed >>> 0;
  return {
    next() {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return (s >>> 0) / 0x100000000;
    },
    int(min, max) {
      return min + Math.floor(this.next() * (max - min + 1));
    },
    pick(arr) {
      return arr[Math.floor(this.next() * arr.length)];
    },
    bool(p = 0.5) {
      return this.next() < p;
    },
  };
}

function randomSlot(rng) {
  const day = rng.int(1, 7);
  const startPeriod = rng.int(1, 13);
  const endPeriod = Math.min(14, startPeriod + rng.int(0, 3));
  const mode = rng.int(0, 3);
  let weekMask = 0;
  if (mode === 0) weekMask = 0xffff; // 1-16
  else if (mode === 1) weekMask = 0x5555; // odd 1-15
  else if (mode === 2) weekMask = 0xaaaa; // even 2-16
  else weekMask = (rng.int(1, 0xffff) >>> 0);
  return { day, startPeriod, endPeriod, weekMask, weeksText: "", location: `东中院${rng.int(1, 4)}-${rng.int(101, 405)}` };
}

function makeLesson(code, jxbId, timeSlots, extra = {}) {
  return {
    termId: "2026-2027_1",
    jxbId,
    jxbmc: `(2026-2027-1)-${code}-${jxbId}`,
    code,
    name: extra.name ?? `课程 ${code}`,
    credit: extra.credit ?? 2,
    department: extra.department ?? "人文学院",
    mainTeacher: extra.mainTeacher ?? "王老师",
    mainTeacherId: null,
    mainTeacherCode: "",
    teachers: extra.mainTeacher ?? "王老师",
    scheduleText: "",
    timeSlots,
    location: "",
    campus: "闵行",
    jxbzc: "",
    courseNature: extra.courseNature ?? "",
    note: extra.note ?? "",
    enrolledCount: 20,
    capacity: 60,
  };
}

// =============================================================================
// Property 1: Bitmask OccupancyBoard Equivalence, Conflict Symmetry & Odd/Even Parity
// =============================================================================
test("property: bitmask board conflict check matches reference slot scanner across 400 random schedules + symmetry & parity", () => {
  const rng = createRng(0x20261211);
  for (let trial = 0; trial < 400; trial++) {
    const occCount = rng.int(0, 18);
    const occupied = Array.from({ length: occCount }, () => randomSlot(rng));
    const board = buildOccupancyBoard(occupied);

    const candSlots = Array.from({ length: rng.int(0, 5) }, () => randomSlot(rng));
    const lesson = makeLesson(`CS${trial}`, `jxb-${trial}`, candSlots);

    const fast = lessonConflictsWithBoard(lesson, board);
    const ref = lessonConflictsWithSlots(lesson, occupied);
    assert.equal(fast, ref, `trial ${trial}: board mismatch`);

    // Symmetry for pairs of slots
    if (occupied.length && candSlots.length) {
      assert.equal(
        slotsOverlap(occupied[0], candSlots[0]),
        slotsOverlap(candSlots[0], occupied[0]),
        `trial ${trial}: symmetry broken`
      );
    }

    // Odd vs Even parity on identical day/periods NEVER conflicts
    const day = rng.int(1, 7);
    const start = rng.int(1, 12);
    const end = start + rng.int(0, 2);
    assert.equal(
      slotsOverlap(
        { day, startPeriod: start, endPeriod: end, weekMask: 0x55555555 },
        { day, startPeriod: start, endPeriod: end, weekMask: 0xaaaaaaaa }
      ),
      false,
      `trial ${trial}: odd and even weeks must never overlap`
    );
  }
});

// =============================================================================
// Property 2: Auto-Scheduler Zero-Conflict & Pinned Preservation Invariant
// =============================================================================
test("property: generateAutoSchedules never emits overlapping plans and always respects kept pinned courses (100 random instances)", () => {
  const rng = createRng(0x51a70001);
  const prefs = { avoidEarly8: true, preferFreeHalfDay: true, preferHighScore: true, avoidLongStreak: true };

  for (let trial = 0; trial < 100; trial++) {
    const keptCount = rng.int(0, 2);
    const activeCount = rng.int(2, 5);
    const entries = [];
    const selectedCodes = new Set();

    for (let k = 0; k < keptCount; k++) {
      const code = `KEPT${k}`;
      const slots = [randomSlot(rng)];
      entries.push({
        code,
        courseName: code,
        credit: 3,
        bestOfferedScore: 4.5,
        totalReviews: 12,
        offeredClasses: [{ lesson: makeLesson(code, `${code}-0`, slots), picked: true, conflictsWith: [], matchedCourse: null }],
      });
    }
    for (let a = 0; a < activeCount; a++) {
      const code = `ACT${a}`;
      selectedCodes.add(code);
      const candCount = rng.int(2, 6);
      const offeredClasses = Array.from({ length: candCount }, (_, idx) => ({
        lesson: makeLesson(code, `${code}-${idx}`, Array.from({ length: rng.int(1, 2) }, () => randomSlot(rng))),
        picked: false,
        conflictsWith: [],
        matchedCourse: { rating: { score: 3 + rng.next() * 2, count: rng.int(1, 40) } },
      }));
      entries.push({ code, courseName: code, credit: 2, bestOfferedScore: 4.2, totalReviews: 10, offeredClasses });
    }

    const res = generateAutoSchedules(entries, selectedCodes, prefs, 5, 4000);
    const keptPicks = entries.slice(0, keptCount).map((e) => e.offeredClasses[0].lesson);

    for (const plan of res.plans) {
      assert.equal(plan.picks.length, activeCount, `trial ${trial}: every selected course must be picked`);
      const allLessons = [...keptPicks, ...plan.picks.map((p) => p.offered.lesson)];
      // Pairwise invariant: ZERO time overlap across every pair of lessons in the generated plan
      for (let i = 0; i < allLessons.length; i++) {
        for (let j = i + 1; j < allLessons.length; j++) {
          assert.equal(
            lessonConflictsWithSlots(allLessons[i], allLessons[j].timeSlots),
            false,
            `trial ${trial}: conflict between ${allLessons[i].code} and ${allLessons[j].code}`
          );
        }
      }
    }
  }
});

// =============================================================================
// Property 3: SLOT-CAT-01 Gen-Ed Classifier Purity (No Compulsory / Engineering Design Leaks)
// =============================================================================
test("property: SLOT-CAT-01 compulsory courses and engineering '设计' courses never leak into Humanities/Social Gen-Ed (300 trials)", () => {
  const rng = createRng(0x5107ca71);
  const engPrefixes = ["CS", "SE", "EE", "ECE", "ME", "AE", "CE", "MSE", "AI", "IS", "MATH", "PHYS", "CHEM", "BIO"];
  const engDesignTitles = ["程序设计", "毕业设计", "数字电路设计", "机械原理课程设计", "编译器设计与实现", "软件系统设计"];
  const humPrefixes = ["ART", "HUM", "HIST", "PHIL", "CHIN", "LIT", "MUS"];
  const humTitles = ["设计思维与创新", "西方音乐鉴赏", "中国古代哲学", "建筑美学导论", "人文经典研读"];

  for (let trial = 0; trial < 300; trial++) {
    // 1) Compulsory non-gened courses must NEVER match any gen-ed module
    const comp = makeLesson(`${rng.pick(engPrefixes)}${rng.int(1000, 4999)}`, `c-${trial}`, [], {
      name: rng.pick(engDesignTitles),
      department: "电子信息与电气工程学院",
      courseNature: "必修",
    });
    for (const mod of ["人文学科", "社会科学", "自然科学", "工程科学与技术", "艺术修养（2022）"]) {
      assert.equal(matchesGenedModule(comp, mod), false, `compulsory course leaked into ${mod}`);
    }

    // 2) Elective engineering '设计' courses (not explicitly labeled 通识/公选) must NEVER leak into Humanities/Social
    const engElective = makeLesson(`${rng.pick(engPrefixes)}${rng.int(1000, 4999)}`, `e-${trial}`, [], {
      name: rng.pick(engDesignTitles),
      department: "计算机学院",
      courseNature: "限选",
    });
    assert.equal(matchesGenedModule(engElective, "人文学科"), false);
    assert.equal(matchesGenedModule(engElective, "艺术修养（2022）"), false);
    assert.equal(matchesGenedModule(engElective, "社会科学"), false);

    // 3) Genuine Humanities Gen-Ed courses MUST match
    const gened = makeLesson(`${rng.pick(humPrefixes)}${rng.int(1000, 4999)}`, `g-${trial}`, [], {
      name: rng.pick(humTitles),
      department: "人文学院",
      courseNature: "通识核心课程",
    });
    assert.equal(matchesGenedModule(gened, "人文学科"), true);
  }
});

// =============================================================================
// Property 4: TrendChart Adaptive Y-Axis, Bounds & Geometry Invariant
// =============================================================================
test("property: TrendChart adaptive Y-axis always bounds all ratings in [1,5] with monotonic ticks and in-bounds SVG coords (300 trials)", () => {
  const rng = createRng(0x74e4d001);
  for (let trial = 0; trial < 300; trial++) {
    const len = rng.int(1, 15);
    const trends = Array.from({ length: len }, (_, i) => ({
      semester: `${2021 + Math.floor(i / 2)}-${(i % 2) + 1}`,
      avg: Math.round((1 + rng.next() * 4) * 100) / 100,
      count: rng.int(1, 120),
    }));

    const { domain, ticks } = computeYAxis(trends);
    assert.equal(domain[1], 5);
    for (let i = 1; i < ticks.length; i++) {
      assert.ok(ticks[i] > ticks[i - 1], `trial ${trial}: ticks not strictly increasing`);
    }
    const minAvg = Math.min(...trends.map((t) => t.avg));
    assert.ok(domain[0] <= minAvg + 1e-9, `trial ${trial}: domain lower ${domain[0]} > minAvg ${minAvg}`);

    const geom = computeTrendGeometry(trends);
    assert.equal(geom.points.length, len);
    for (const pt of geom.points) {
      assert.ok(pt.xPct >= 0 && pt.xPct <= 100, `trial ${trial}: xPct out of bounds ${pt.xPct}`);
      assert.ok(pt.yPct >= 0 && pt.yPct <= 100, `trial ${trial}: yPct out of bounds ${pt.yPct}`);
      assert.ok(Number.isFinite(pt.xSvg) && Number.isFinite(pt.ySvg));
    }
    if (len >= 2) {
      assert.ok(Math.abs(geom.delta - (trends[len - 1].avg - trends[0].avg)) < 1e-9);
    } else {
      assert.equal(geom.delta, null);
    }
  }
});

// =============================================================================
// Property 5: SYNC-LABEL-01 Plan Label Disambiguation Injectivity
// =============================================================================
test("property: SYNC-LABEL-01 buildDisambiguatedPlanLabels produces 100% unique labels even with duplicates & adversarial names (200 trials)", () => {
  const rng = createRng(0x57ac1ab1);
  const names = [
    "我的选课方案",
    "方案 1",
    "方案 1（未选学期）",
    "方案 1（2026-2027 第1学期）",
    "保研备选",
  ];
  const terms = [null, "", "2026-2027_1", "2026-2027_2", "2025-2026_2"];

  for (let trial = 0; trial < 200; trial++) {
    const count = rng.int(1, 14);
    const plans = Array.from({ length: count }, (_, i) => ({
      id: `wl-${trial}-${i}`,
      name: rng.pick(names),
      termId: rng.pick(terms),
    }));
    const labels = buildDisambiguatedPlanLabels(plans);
    assert.equal(labels.size, count);
    const uniqueLabels = new Set(labels.values());
    assert.equal(uniqueLabels.size, count, `trial ${trial}: duplicate label generated: ${[...labels.values()].join(", ")}`);
  }
});

// =============================================================================
// Property 6: Delete-Jitter Stable Session Color Preservation Invariant
// =============================================================================
test("property: deleting arbitrary courses never shifts palette colors of surviving courses (200 trials)", () => {
  const rng = createRng(0xc0104001);
  for (let trial = 0; trial < 200; trial++) {
    const initialCodes = Array.from({ length: rng.int(3, 14) }, (_, i) => ({ code: `C${trial}_${i}` }));
    let state = nextStableCourseColors({ watchlistId: "", map: new Map() }, `wl-${trial}`, initialCodes);
    const baseline = new Map(state.map);

    let current = [...initialCodes];
    for (let step = 0; step < 6 && current.length > 1; step++) {
      // Delete a random course
      current.splice(rng.int(0, current.length - 1), 1);
      // Optionally add a new course
      if (rng.bool(0.4)) {
        const added = { code: `NEW${trial}_${step}` };
        current.push(added);
      }
      state = nextStableCourseColors(state, `wl-${trial}`, current);
      for (const item of current) {
        if (baseline.has(item.code)) {
          assert.equal(
            state.map.get(item.code),
            baseline.get(item.code),
            `trial ${trial} step ${step}: surviving course ${item.code} changed color!`
          );
        }
      }
    }
  }
});

// =============================================================================
// Property 7: YK1 Buddy Schedule Round-Trip & Fuzz Resilience
// =============================================================================
test("property: YK1 buddy schedule encode/decode is lossless and never throws on arbitrary fuzz inputs (200 trials)", () => {
  const rng = createRng(0x6add7001);
  const nicks = ["交大小明", "Alice", "搭子🎓", "   ", "超长昵称测试超过十六个字符会被截断保留安全长度"];

  for (let trial = 0; trial < 200; trial++) {
    const slots = Array.from({ length: rng.int(0, 12) }, () => randomSlot(rng));
    const nick = rng.pick(nicks);
    const token = encodeBuddySchedule(nick, "2026-2027_1", slots);
    assert.ok(token.startsWith("YK1:"));
    const decoded = decodeBuddySchedule(token);
    assert.ok(decoded !== null);
    assert.equal(decoded.termId, "2026-2027_1");

    // Shared free windows agree identically with reference check
    const windows = computeSharedFreeWindows(slots, decoded.slots);
    for (const w of windows) {
      for (const s of slots) {
        assert.equal(
          slotsOverlap({ day: w.day, startPeriod: w.startPeriod, endPeriod: w.endPeriod, weekMask: 0xffffff }, s),
          false,
          `trial ${trial}: free window overlapped with occupied slot`
        );
      }
    }

    // Random corrupted strings never throw
    const garbage = "YK1:" + Array.from({ length: rng.int(0, 60) }, () => String.fromCharCode(rng.int(32, 126))).join("");
    assert.doesNotThrow(() => decodeBuddySchedule(garbage));
  }
});

// =============================================================================
// Property 8: Pure BYOK Key-Echo Detection & Worker Public vs Private Cache Policy
// =============================================================================
test("property: echoesKey catches plaintext & JSON-escaped keys across 200 random keys; Worker enforces public catalog cache vs private no-store", async (t) => {
  const rng = createRng(0xb70c0001);
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";

  for (let trial = 0; trial < 200; trial++) {
    const len = rng.int(12, 32);
    let key = "";
    for (let i = 0; i < len; i++) key += alphabet[rng.int(0, alphabet.length - 1)];

    const plainBody = JSON.stringify({ nested: [{ msg: `prefix-${key}-suffix` }] });
    assert.equal(echoesKey(plainBody, JSON.parse(plainBody), key), true);

    const escapedChar = `\\u${key.charCodeAt(0).toString(16).padStart(4, "0")}${key.slice(1)}`;
    const escapedBody = `{"msg":"${escapedChar}"}`;
    assert.equal(echoesKey(escapedBody, JSON.parse(escapedBody), key), true);

    const safeBody = JSON.stringify({ ok: true, count: trial, items: [{ name: "高等数学" }] });
    assert.equal(echoesKey(safeBody, JSON.parse(safeBody), key), false);
  }

  // Worker cache policy invariant: /api/catalog/* 200 is cacheable, /api/jcourse/* is ALWAYS no-store
  const kv = t.mock.fn(async () => JSON.stringify([{ year: "2026-2027", semester: "1", secretField: "strip-me" }]));
  const env = { YUANKE_SNAPSHOT: { get: kv } };
  const catRes = await worker.fetch(new Request("https://worker.test/api/catalog/index"), env, {});
  assert.equal(catRes.status, 200);
  assert.match(catRes.headers.get("cache-control") ?? "", /^public,/);
  assert.deepEqual(await catRes.json(), [{ year: "2026-2027", semester: "1" }]);

  const privRes = await worker.fetch(new Request("https://worker.test/api/jcourse/me"), env, {});
  assert.equal(privRes.status, 401);
  assert.equal(privRes.headers.get("cache-control"), "no-store");
});

// =============================================================================
// Property 9: Layout Day Blocks Non-Overlapping Column Invariant
// =============================================================================
test("property: layoutDayBlocks assigns non-overlapping columns for every overlapping block pair (200 trials)", () => {
  const rng = createRng(0x1a700001);
  for (let trial = 0; trial < 200; trial++) {
    const count = rng.int(1, 14);
    const blocks = Array.from({ length: count }, (_, i) => {
      const start = rng.int(1, 13);
      const end = Math.min(14, start + rng.int(0, 3));
      return {
        key: `k-${i}`,
        code: `C${i}`,
        courseName: `Course ${i}`,
        day: 1,
        startPeriod: start,
        endPeriod: end,
        weeksText: "1-16周",
        weekMask: 0xffff,
        location: "",
        pickedTeacher: null,
        teacherCount: 1,
        bestScore: null,
        totalReviews: 0,
        isPicked: true,
        slotMode: "picked",
        hasConflict: false,
        entry: null,
      };
    });
    const positioned = layoutDayBlocks(blocks);
    assert.equal(positioned.length, count);
    for (let i = 0; i < positioned.length; i++) {
      const a = positioned[i];
      assert.ok(a.colIndex >= 0 && a.colIndex < a.colCount);
      for (let j = i + 1; j < positioned.length; j++) {
        const b = positioned[j];
        const periodOverlap = a.startPeriod <= b.endPeriod && b.startPeriod <= a.endPeriod;
        if (periodOverlap) {
          assert.notEqual(a.colIndex, b.colIndex, `trial ${trial}: overlapping blocks placed in same column!`);
        }
      }
    }

    // Conflict-stack collapse invariant: NO single rendered card ever exceeds colCount=2,
    // and total blocks across singles + stacks is 100% conserved (zero dropped courses)
    const items = layoutDayItems(blocks, 2);
    let conserved = 0;
    for (const item of items) {
      if (item.kind === "single") {
        assert.ok(item.block.colCount <= 2, `trial ${trial}: single card squeezed to ${item.block.colCount} columns!`);
        conserved += 1;
      } else {
        assert.ok(item.blocks.length >= 3, `trial ${trial}: stack should only form for 3+ overlapping blocks`);
        assert.ok(item.startPeriod <= item.endPeriod);
        conserved += item.blocks.length;
      }
    }
    assert.equal(conserved, count, `trial ${trial}: block conservation violated`);
  }
});

// =============================================================================
// Property 10: Project-Wide Structural Red-Line & Zero-Regression Invariants
// =============================================================================
test("property: project red-lines, landing zero-blur/circular-dots, Rust release profile, and zero recharts/transition-all", () => {
  // 1. Keychain service name MUST stay edu.sjtu.coursestudio
  const secretsRs = fs.readFileSync(path.join(ROOT, "src-tauri/src/secrets.rs"), "utf8");
  assert.match(secretsRs, /edu\.sjtu\.coursestudio/);

  // 2. Pages _routes.json strictly /api/*
  const routesJson = JSON.parse(fs.readFileSync(path.join(ROOT, "public/_routes.json"), "utf8"));
  assert.deepEqual(routesJson, { version: 1, include: ["/api/*"], exclude: [] });

  // 3. Landing page: zero filter: blur(, zero workers.dev, ICP intact, no SVG <circle inside stretched trend plot
  const landing = fs.readFileSync(path.join(ROOT, "server/landing/index.html"), "utf8");
  assert.doesNotMatch(landing, /(?:^|[^\w-])filter:\s*blur\(/);
  assert.doesNotMatch(landing, /workers\.dev/);
  assert.match(landing, /渝ICP备2026032714号-1/);
  assert.match(landing, /源课开发笔记/);
  const trendSvg = landing.match(/<svg class="t-svg"[\s\S]*?<\/svg>/)?.[0] ?? "";
  assert.ok(trendSvg.length > 0);
  assert.doesNotMatch(trendSvg, /<circle\b/);

  // 4. Caddyfile & deploy-ecs.sh enable zstd/gzip compression
  const caddy = fs.readFileSync(path.join(ROOT, "server/Caddyfile"), "utf8");
  const deployEcs = fs.readFileSync(path.join(ROOT, "server/deploy-ecs.sh"), "utf8");
  assert.match(caddy, /encode zstd gzip/);
  assert.match(deployEcs, /encode zstd gzip/);

  // 5. Cargo.toml has release profile optimization & narrowed tokio features
  const cargoToml = fs.readFileSync(path.join(ROOT, "src-tauri/Cargo.toml"), "utf8");
  assert.match(cargoToml, /\[profile\.release\]/);
  assert.match(cargoToml, /strip\s*=\s*true/);
  assert.doesNotMatch(cargoToml, /tokio\s*=\s*\{[^}]*"full"/);

  // 6. package.json & src/ have ZERO recharts and ZERO transition-all
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies.recharts, undefined);

  const walk = (dir) => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walk(p));
      else if (/\.(ts|tsx|css)$/.test(ent.name)) out.push(p);
    }
    return out;
  };
  for (const file of walk(path.join(ROOT, "src"))) {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /\btransition-all\b/, `transition-all found in ${file}`);
    assert.doesNotMatch(text, /from\s+["']recharts["']/, `recharts import found in ${file}`);
  }

  // 7. Windows Edge native wheel-scroll & Windows audit invariants:
  //    - html/body/#root must NEVER lock overflow: hidden, overflow-x: clip, or scrollbar-gutter on root
  //    - html:has([aria-modal="true"]) must NOT be used (replaced by ref-counted html.yuanke-overlay-open)
  //    - .view-enter must not retain a forwards transform layer
  //    - .course-stack-split must define explicit border & background (no invisible non-conflict stack)
  //    - Windows fonts (Segoe UI / Microsoft YaHei) must be present
  //    - Every overflow-x-auto in src/ must pair with overflow-y-hidden to avoid Windows scrollbar traps
  //    - src-tauri/src/secrets.rs must NOT use raw fs::rename (fails on Windows overwrite)
  const indexCss = fs.readFileSync(path.join(ROOT, "src/index.css"), "utf8");
  assert.doesNotMatch(indexCss, /html,\s*body,\s*#root\s*\{[^}]*overflow:\s*hidden/);
  assert.doesNotMatch(indexCss, /body\s*\{[^}]*overflow-x:\s*clip/);
  assert.doesNotMatch(indexCss, /html\s*\{[^}]*scrollbar-gutter:/);
  assert.doesNotMatch(indexCss, /html:has\(\[aria-modal/);
  assert.match(indexCss, /html\.yuanke-overlay-open\s*\{[^}]*overflow:\s*hidden/);
  assert.match(indexCss, /\.view-enter\s*\{[^}]*backwards/);
  assert.match(indexCss, /\.course-stack-split\s*\{[^}]*border:[^}]*background-color:/);
  assert.match(indexCss, /"Segoe UI"/);
  assert.match(indexCss, /"Microsoft YaHei"/);
  assert.doesNotMatch(secretsRs, /\bfs::rename\(/);
  assert.match(secretsRs, /NamedTempFile/);

  for (const file of walk(path.join(ROOT, "src"))) {
    const text = fs.readFileSync(file, "utf8");
    for (const line of text.split("\n")) {
      if (/\b(?:[a-z]+:)?overflow-x-auto\b/.test(line)) {
        assert.match(
          line,
          /\b(?:[a-z]+:)?overflow-y-hidden\b/,
          `overflow-x-auto without overflow-y-hidden in ${file}: ${line.trim()}`
        );
      }
    }
  }

  // 8. Collapsed sidebar inert focus-trap protection & cross-manifest version lockstep
  const appTsx = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8");
  assert.match(appTsx, /data-plan-sidebar[\s\S]{0,120}inert=\{sidebarCollapsed\}/);
  assert.match(appTsx, /yuanke-overlay-open/, "Ctrl/Cmd+B must respect open modal overlays");
  assert.match(appTsx, /window\.confirm/, "Deleting a non-empty plan must require confirmation");
  const watchlistTsx = fs.readFileSync(path.join(ROOT, "src/pages/WatchlistPage.tsx"), "utf8");
  assert.doesNotMatch(watchlistTsx, /bottom-18\s+md:bottom-5/, "Floating bar must not overlap tablet bottom nav");
  assert.doesNotMatch(landing, /\.t-note\s*\{\s*display:\s*none/, "Landing Key disclosure caption must remain visible on mobile");
  const tauriConf = JSON.parse(fs.readFileSync(path.join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));
  const cargoVersion = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  assert.equal(tauriConf.version, pkg.version, "tauri.conf.json version must match package.json");
  assert.equal(cargoVersion, pkg.version, "Cargo.toml version must match package.json");
});

// =============================================================================
// Property 11: Same-Course Overlapping Sub-Slot Merging & Exact Conflict Fidelity
// =============================================================================
test("property: buildScheduleGridBlocks merges same-course overlapping periods without false stacks or false conflicts (200 trials)", () => {
  const rng = createRng(0x5ab10001);

  // Exact regression for 2023机械工程 Friday 1-4: FL4604P (11-13周) + PE4401P (5-8周 with overlapping sub-slots)
  const makeEntry = (code, name, slots) => ({
    code,
    courseName: name,
    credit: 3,
    department: "机械",
    courseNature: "必修",
    pickedJxbId: null,
    allCachedCourses: [],
    bestOfferedScore: null,
    totalReviews: 0,
    offeredClasses: [
      {
        picked: false,
        conflictsWith: [],
        matchedCourse: null,
        lesson: {
          termId: "2026-2027_1",
          jxbId: `${code}-1`,
          jxbName: `${code}-01`,
          code,
          name,
          teachers: "张老师",
          mainTeacher: "张老师",
          scheduleText: "",
          location: "",
          campus: "闵行",
          credit: 3,
          department: "机械",
          courseNature: "必修",
          jxbzc: "2023机械工程",
          capacity: 60,
          enrolledCount: 30,
          timeSlots: slots,
        },
      },
    ],
  });

  const mechFri = buildScheduleGridBlocks({
    watchlistId: "wl-mech",
    termId: "2026-2027_1",
    termUpdatedAt: "",
    groupName: "2023机械工程",
    catalogSynced: true,
    entries: [
      makeEntry("FL4604P", "欧洲经济学概论", [
        { day: 5, startPeriod: 1, endPeriod: 4, weekMask: 0b111 << 10, weeksText: "11-13周", location: "" },
      ]),
      makeEntry("PE4401P", "工程流体动力学与传热", [
        { day: 5, startPeriod: 1, endPeriod: 4, weekMask: 0b1111 << 4, weeksText: "5-8周", location: "" },
        { day: 5, startPeriod: 1, endPeriod: 2, weekMask: 1 << 7, weeksText: "8周", location: "" },
        { day: 5, startPeriod: 3, endPeriod: 4, weekMask: 0b111 << 5, weeksText: "6-8周", location: "" },
      ]),
    ],
  });
  const friItems = layoutDayItems(mechFri.filter((b) => b.day === 5), 2);
  assert.equal(friItems.length, 2, "2 non-conflicting courses with sub-slots must render as 2 side-by-side single cards");
  assert.ok(friItems.every((it) => it.kind === "single" && !it.block.hasConflict));

  // Exact conflict fidelity: A has p1-4 {1-4周} + p1-2 {5-8周}; B has p3-4 {5-8周} -> NO real conflict!
  const noFalseConflict = buildScheduleGridBlocks({
    watchlistId: "wl-exact",
    termId: "2026-2027_1",
    termUpdatedAt: "",
    groupName: "",
    catalogSynced: true,
    entries: [
      makeEntry("A100", "课程A", [
        { day: 1, startPeriod: 1, endPeriod: 4, weekMask: 0x000f, weeksText: "1-4周", location: "" },
        { day: 1, startPeriod: 1, endPeriod: 2, weekMask: 0x00f0, weeksText: "5-8周", location: "" },
      ]),
      makeEntry("B100", "课程B", [
        { day: 1, startPeriod: 3, endPeriod: 4, weekMask: 0x00f0, weeksText: "5-8周", location: "" },
      ]),
    ],
  });
  assert.ok(noFalseConflict.every((b) => !b.hasConflict), "merging visual sub-blocks must never fabricate a conflict");

  // Randomized 200 trials:
  // (a) same-course blocks on the same day with same location & overlapping weeks never overlap in periods
  // (b) layoutDayItems NEVER emits a stack with <= 2 distinct courses (e.g. 1 multi-room course or 2 courses)
  for (let trial = 0; trial < 200; trial++) {
    const nCourses = rng.int(1, 5);
    const entries = Array.from({ length: nCourses }, (_, c) => {
      const nSlots = rng.int(1, 6);
      const slots = Array.from({ length: nSlots }, () => randomSlot(rng));
      return makeEntry(`C${trial}_${c}`, `课${c}`, slots);
    });
    const blocks = buildScheduleGridBlocks({
      watchlistId: `wl-${trial}`,
      termId: "2026-2027_1",
      termUpdatedAt: "",
      groupName: "",
      catalogSynced: true,
      entries,
    });
    for (let i = 0; i < blocks.length; i++) {
      for (let j = i + 1; j < blocks.length; j++) {
        const a = blocks[i];
        const b = blocks[j];
        if (
          a.code === b.code &&
          a.day === b.day &&
          a.location === b.location &&
          ((a.weekMask & b.weekMask) >>> 0) !== 0
        ) {
          assert.equal(
            a.startPeriod <= b.endPeriod && b.startPeriod <= a.endPeriod,
            false,
            `trial ${trial}: same course ${a.code} emitted overlapping same-location same-week blocks on day ${a.day}`
          );
        }
      }
    }
    for (let day = 1; day <= 7; day++) {
      const items = layoutDayItems(blocks.filter((b) => b.day === day), 2);
      for (const it of items) {
        if (it.kind === "stack") {
          assert.ok(it.uniqueCourseCount >= 3, `trial ${trial}: stack emitted with only ${it.uniqueCourseCount} unique courses`);
        } else {
          assert.ok(it.block.colCount <= 2, `trial ${trial}: single block squeezed to ${it.block.colCount} columns`);
        }
      }
    }
  }
});

// =============================================================================
// Property 12: Windows NTFS Filename Sanitization Invariant
// =============================================================================
test("property: sanitizeFilenameBase guarantees valid Windows/macOS filenames for all reserved & adversarial inputs (200 trials)", () => {
  const reserved = ["CON", "prn", "Aux", "NUL", "COM1", "com9", "LPT1", "lpt9"];
  for (const name of reserved) {
    const out = sanitizeFilenameBase(name);
    assert.ok(!/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(out), `reserved name leaked: ${out}`);
  }
  assert.equal(sanitizeFilenameBase("我的课表... "), "我的课表");
  assert.equal(sanitizeFilenameBase("..."), "我的课表");
  assert.equal(sanitizeFilenameBase('a\\b/c:d*e?f"g<h>i|j'), "a b c d e f g h i j");

  const rng = createRng(0xf11e0001);
  const chars = 'abcABC123课表\\/:*?"<>|.\t\n\0 ';
  for (let trial = 0; trial < 200; trial++) {
    const len = rng.int(0, 90);
    let raw = "";
    for (let i = 0; i < len; i++) raw += chars[rng.int(0, chars.length - 1)];
    const out = sanitizeFilenameBase(raw);
    assert.ok(out.length >= 1 && out.length <= 65);
    assert.doesNotMatch(out, /[\\/:*?"<>|\x00-\x1f]/);
    assert.ok(!out.endsWith(".") && !out.endsWith(" "));
    assert.ok(!/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(out));
  }
});

// =============================================================================
// Property 13: Multi-Option Stack Collapse & Transient 4+ Pattern Preview Isolation
// =============================================================================
test("property: persistent 2-3 option courses collapse cleanly into stacks while transient 4+ previews never invalidate stack IDs (200 trials)", () => {
  const rng = createRng(0x09710013);
  const mkEntry = (code, patterns, picked = false) => ({
    code,
    courseName: `课${code}`,
    credit: 3,
    department: "学院",
    courseNature: "必修",
    pickedJxbId: picked ? `${code}-0` : null,
    allCachedCourses: [],
    bestOfferedScore: 4.5,
    totalReviews: 10,
    offeredClasses: patterns.map((timeSlots, i) => ({
      picked: picked && i === 0,
      conflictsWith: [],
      matchedCourse: null,
      lesson: makeLesson(code, `${code}-${i}`, timeSlots),
    })),
  });

  for (let trial = 0; trial < 200; trial++) {
    const fixedEntries = Array.from({ length: rng.int(3, 5) }, (_, i) =>
      mkEntry(`FX${i}`, [[{ day: 1, startPeriod: rng.int(1, 3), endPeriod: rng.int(3, 5), weekMask: rng.pick([0xffff, 0x5555, 0xaaaa]), weeksText: "", location: "" }]])
    );
    const optCount = rng.int(2, 3);
    const optEntry = mkEntry(
      "OPT",
      Array.from({ length: optCount }, (_, i) => [
        { day: 1, startPeriod: 1 + i, endPeriod: 2 + i, weekMask: 0xffff, weeksText: "", location: "" },
      ])
    );
    const bigEntry = mkEntry(
      "BIG",
      Array.from({ length: rng.int(4, 7) }, (_, i) => [
        { day: 1, startPeriod: 1 + (i % 4), endPeriod: 2 + (i % 4), weekMask: 1 << i, weeksText: "", location: "" },
      ])
    );

    const baseSchedule = {
      watchlistId: `wl-${trial}`,
      termId: "2026-2027_1",
      termUpdatedAt: "",
      groupName: "",
      catalogSynced: true,
      entries: [...fixedEntries, optEntry, bigEntry],
    };

    const baseDay1 = buildScheduleGridBlocks(baseSchedule, null).filter((b) => b.day === 1);
    const baseItems = layoutDayItems(baseDay1, 2);
    const baseStackIds = baseItems.filter((it) => it.kind === "stack").map((it) => it.id).sort();

    // Persistent blocks without transient preview never squeeze any card > 2 columns
    for (const it of baseItems) {
      if (it.kind === "single") {
        assert.ok(it.block.colCount <= 2, `trial ${trial}: persistent card squeezed to ${it.block.colCount} cols`);
      }
    }

    // Focusing BIG (transient 4+ pattern preview) must preserve the EXACT stack IDs of underlying courses
    const focusedDay1 = buildScheduleGridBlocks(baseSchedule, "BIG").filter((b) => b.day === 1);
    const focusedItems = layoutDayItems(focusedDay1, 2);
    const focusedStackIds = focusedItems.filter((it) => it.kind === "stack").map((it) => it.id).sort();
    assert.deepEqual(focusedStackIds, baseStackIds, `trial ${trial}: transient 4+ preview mutated underlying stack IDs`);
  }
});

// =============================================================================
// Property 14: Review Overlap Groups Cluster Equivalence, Symmetry & Safe "只留这门"
// =============================================================================
test("property: computeReviewOverlapGroups partitions all genuine collisions symmetrically and 'keep-only' leaves keep 100% conflict-free (300 trials)", () => {
  const rng = createRng(0x64009014);
  const mkEntry = (code, slots) => ({
    code,
    courseName: `课${code}`,
    credit: 2,
    department: "学院",
    courseNature: "必修",
    pickedJxbId: null,
    allCachedCourses: [],
    bestOfferedScore: null,
    totalReviews: 0,
    offeredClasses: [{ picked: false, conflictsWith: [], matchedCourse: null, lesson: makeLesson(code, `${code}-0`, slots) }],
  });

  for (let trial = 0; trial < 300; trial++) {
    const n = rng.int(2, 8);
    const entries = Array.from({ length: n }, (_, i) => {
      const slotCount = rng.int(1, 3);
      return mkEntry(`G${i}`, Array.from({ length: slotCount }, () => randomSlot(rng)));
    });
    const schedule = { watchlistId: `wl-${trial}`, termId: "2026-2027_1", termUpdatedAt: "", groupName: "", catalogSynced: true, entries };
    const pairs = computeReviewOverlaps(schedule);
    const groups = computeReviewOverlapGroups(schedule);

    // Every code appears in at most 1 connected cluster
    const codeToGroup = new Map();
    for (const g of groups) {
      assert.ok(g.entries.length >= 2);
      assert.ok(g.times.length >= 1);
      for (const e of g.entries) {
        assert.ok(!codeToGroup.has(e.code), `trial ${trial}: code ${e.code} duplicated across clusters`);
        codeToGroup.set(e.code, g);
      }
      // Symmetry & non-reflexivity of conflictsByCode
      for (const a of g.entries) {
        const list = g.conflictsByCode[a.code] ?? [];
        assert.ok(!list.includes(a.code), `trial ${trial}: self-conflict in conflictsByCode`);
        for (const bCode of list) {
          assert.ok((g.conflictsByCode[bCode] ?? []).includes(a.code), `trial ${trial}: asymmetric conflictsByCode`);
        }
        // Simulating "只留这门" (removing conflictsByCode[a.code]) leaves `a` 0-conflict with all survivors in group
        const removed = new Set(list);
        const survivors = g.entries.filter((x) => !removed.has(x.code));
        const afterPairs = computeReviewOverlaps({ ...schedule, entries: survivors });
        assert.ok(
          !afterPairs.some((p) => p.left.code === a.code || p.right.code === a.code),
          `trial ${trial}: keep-only left remaining conflict for ${a.code}`
        );
      }
    }

    // Every overlapping pair from computeReviewOverlaps MUST belong to the exact same cluster and link in conflictsByCode
    for (const p of pairs) {
      const ga = codeToGroup.get(p.left.code);
      const gb = codeToGroup.get(p.right.code);
      assert.ok(ga && ga === gb, `trial ${trial}: overlapping pair ${p.left.code}/${p.right.code} split across clusters`);
      assert.ok(ga.conflictsByCode[p.left.code].includes(p.right.code));
      assert.ok(ga.conflictsByCode[p.right.code].includes(p.left.code));
    }
  }
});

// =============================================================================
// Property 15: ConflictStack getConflictingCodesFor Symmetry & Odd/Even Preservation
// =============================================================================
test("property: getConflictingCodesFor is exact, symmetric, and never flags odd/even coexisting courses (200 trials)", () => {
  const rng = createRng(0x57ac0015);
  for (let trial = 0; trial < 200; trial++) {
    const count = rng.int(3, 7);
    const entries = Array.from({ length: count }, (_, i) => {
      const start = rng.int(1, 3);
      const end = start + rng.int(1, 2);
      const mask = rng.pick([0xffff, 0x5555, 0xaaaa, 0x00ff, 0xff00]);
      return {
        code: `S${i}`,
        courseName: `课S${i}`,
        credit: 2,
        department: "学院",
        courseNature: "必修",
        pickedJxbId: null,
        allCachedCourses: [],
        bestOfferedScore: null,
        totalReviews: 0,
        offeredClasses: [{
          picked: false,
          conflictsWith: [],
          matchedCourse: null,
          lesson: makeLesson(`S${i}`, `S${i}-0`, [{ day: 2, startPeriod: start, endPeriod: end, weekMask: mask, weeksText: "", location: "" }]),
        }],
      };
    });
    const blocks = buildScheduleGridBlocks({ watchlistId: `wl-${trial}`, termId: "2026-2027_1", termUpdatedAt: "", groupName: "", catalogSynced: true, entries });
    const items = layoutDayItems(blocks.filter((b) => b.day === 2), 2);
    for (const it of items) {
      if (it.kind !== "stack") continue;
      for (const a of it.blocks) {
        const hit = getConflictingCodesFor(it, a.code);
        assert.ok(!hit.includes(a.code));
        for (const b of it.blocks) {
          if (a.code === b.code) continue;
          const exact = (a.rawSlots ?? [a]).some((sa) => (b.rawSlots ?? [b]).some((sb) => slotsOverlap(sa, sb)));
          assert.equal(hit.includes(b.code), exact, `trial ${trial}: getConflictingCodesFor mismatch ${a.code} vs ${b.code}`);
        }
      }
    }
  }
});

// =============================================================================
// Property 16: Hovered 4+ Pattern Class & Picked-Course Alternative Hover Preview
// =============================================================================
test("property: hovering any class of a 4+ pattern course or picked course renders its live preview without mutating occupied slots (150 trials)", () => {
  const rng = createRng(0x407e0016);
  for (let trial = 0; trial < 150; trial++) {
    const patternCount = rng.int(8, 16);
    const bigClasses = Array.from({ length: patternCount }, (_, i) => ({
      picked: false,
      conflictsWith: [],
      matchedCourse: null,
      lesson: makeLesson("MARX", `MARX-${i}`, [{ day: (i % 5) + 1, startPeriod: 1 + (i % 6), endPeriod: 2 + (i % 6), weekMask: 1 << (i % 16), weeksText: "", location: "" }]),
    }));
    const pickedClasses = [
      { picked: true, conflictsWith: [], matchedCourse: null, lesson: makeLesson("CS100", "CS100-0", [{ day: 1, startPeriod: 1, endPeriod: 2, weekMask: 0xffff, weeksText: "", location: "" }]) },
      { picked: false, conflictsWith: [], matchedCourse: null, lesson: makeLesson("CS100", "CS100-1", [{ day: 3, startPeriod: 3, endPeriod: 4, weekMask: 0xffff, weeksText: "", location: "" }]) },
    ];
    const schedule = {
      watchlistId: `wl-${trial}`,
      termId: "2026-2027_1",
      termUpdatedAt: "",
      groupName: "",
      catalogSynced: true,
      entries: [
        { code: "MARX", courseName: "思政", credit: 3, department: "马院", courseNature: "必修", pickedJxbId: null, allCachedCourses: [], bestOfferedScore: null, totalReviews: 0, offeredClasses: bigClasses },
        { code: "CS100", courseName: "编程", credit: 4, department: "电院", courseNature: "必修", pickedJxbId: "CS100-0", allCachedCourses: [], bestOfferedScore: null, totalReviews: 0, offeredClasses: pickedClasses },
      ],
    };

    // Hover any random class beyond the 7-pattern cap
    const targetIdx = rng.int(7, patternCount - 1);
    const targetId = `MARX-${targetIdx}`;
    const blocksBig = buildScheduleGridBlocks(schedule, "MARX", { hoveredJxbId: targetId });
    assert.ok(blocksBig.some((b) => b.candidateJxbId === targetId), `trial ${trial}: hovered class ${targetId} missing from preview`);
    // Picked CS100 block remains completely untouched
    const csBlock = blocksBig.find((b) => b.code === "CS100" && b.slotMode === "picked");
    assert.ok(csBlock && csBlock.day === 1 && csBlock.startPeriod === 1);

    // Hover alternative class of an already-picked course
    const blocksPickedHover = buildScheduleGridBlocks(schedule, "CS100", { hoveredJxbId: "CS100-1" });
    assert.ok(blocksPickedHover.some((b) => b.candidateJxbId === "CS100-1" && b.day === 3 && b.isAlternative));
  }
});

// =============================================================================
// Property 17: Catalog Parser Multi-Segment Parity, Room Alignment & Fuzz Resilience
// =============================================================================
test("property: normalizeCatalogLesson preserves odd/even bitmasks, aligns rooms safely, and never throws on fuzz inputs (200 trials)", () => {
  const rng = createRng(0xca7a0017);
  const days = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const parities = ["", "(单)", "(双)"];

  for (let trial = 0; trial < 200; trial++) {
    const segCount = rng.int(1, 3);
    const segs = [];
    const rooms = [];
    const expectedMasks = [];
    for (let s = 0; s < segCount; s++) {
      const d = rng.int(1, 7);
      const p1 = rng.int(1, 12);
      const p2 = Math.min(14, p1 + rng.int(0, 2));
      const w1 = rng.int(1, 8);
      const w2 = rng.int(Math.min(16, w1 + 1), 16);
      const par = rng.pick(parities);
      segs.push(`${days[d - 1]}${p1 === p2 ? p1 : `${p1}-${p2}`}节{${w1}-${w2}周${par}}`);
      rooms.push(`东上院${100 + s}`);
      let mask = 0;
      for (let w = w1; w <= w2; w++) {
        if (par === "(单)" && w % 2 === 0) continue;
        if (par === "(双)" && w % 2 === 1) continue;
        mask |= 1 << (w - 1);
      }
      expectedMasks.push(mask >>> 0);
    }
    const parsed = normalizeCatalogLesson(
      { kch: `TST${trial}`, jxbmc: `TST${trial}-01`, sksj: segs.join(";"), jxdd: rooms.join(";") },
      "2026-2027_1"
    );
    assert.equal(parsed.timeSlots.length, segCount);
    for (let s = 0; s < segCount; s++) {
      assert.equal(parsed.timeSlots[s].weekMask >>> 0, expectedMasks[s], `trial ${trial} seg ${s}: weekMask mismatch`);
      assert.equal(parsed.timeSlots[s].location, rooms[s], `trial ${trial} seg ${s}: room alignment mismatch`);
    }

    // Adversarial/malformed inputs must never throw
    assert.doesNotThrow(() =>
      normalizeCatalogLesson(
        {
          kch: `FUZZ${trial}`,
          sksj: rng.pick([null, undefined, "", "待定", "周八99-100节{0-99周}", ";;;", "周一1-2节{单}"]),
          jxdd: rng.pick([null, "", "甲;乙;丙;丁", ";"]),
          xqj: rng.pick([null, 0, 99, "bad"]),
          jc: rng.pick([null, -1, 0, 1 << 20]),
          zcd: rng.pick([null, -1, 0, "nan"]),
        },
        "2026-2027_1"
      )
    );
  }
});

// =============================================================================
// Property 18: Rush List Drag-Reorder & Bidirectional #1 First-Choice <-> Timetable Sync
// =============================================================================
test("property: Rush List #1 always mirrors timetable pick, lock protects #1, and dragging #1 syncs pick cleanly (300 trials)", () => {
  const rng = createRng(0x40540018);
  for (let trial = 0; trial < 300; trial++) {
    const classCount = rng.int(2, 8);
    const pickedIdx = rng.bool(0.75) ? rng.int(0, classCount - 1) : -1;
    const pickedId = pickedIdx >= 0 ? `J${pickedIdx}` : null;
    const entry = {
      code: `R${trial}`,
      courseName: `课R${trial}`,
      credit: 3,
      department: "学院",
      courseNature: "必修",
      pickedJxbId: pickedId,
      allCachedCourses: [],
      bestOfferedScore: 4.5,
      totalReviews: 10,
      offeredClasses: Array.from({ length: classCount }, (_, i) => ({
        picked: i === pickedIdx,
        conflictsWith: rng.bool(0.25) ? ["CS100"] : [],
        matchedCourse: { rating: { score: 2 + rng.next() * 3, count: rng.int(0, 40) } },
        lesson: makeLesson(`R${trial}`, `J${i}`, []),
      })),
    };

    // 1) Even with an arbitrary saved order (possibly outdated or missing pickedId), pickedId is ALWAYS #1
    const shuffled = Array.from({ length: classCount }, (_, i) => `J${i}`).sort(() => rng.next() - 0.5);
    const saved = rng.bool(0.7) ? shuffled.slice(0, rng.int(1, classCount)) : undefined;
    const resolved = resolveRankedClasses(entry, saved);
    if (pickedId) {
      assert.equal(resolved[0]?.lesson.jxbId, pickedId, `trial ${trial}: picked class must always be #1`);
    }
    // No duplicate jxbIds
    assert.equal(new Set(resolved.map((o) => o.lesson.jxbId)).size, resolved.length);

    // 2) Reorder invariants: permutation conservation + lock protects index 0
    const ids = resolved.map((o) => o.lesson.jxbId);
    if (ids.length >= 2) {
      const from = rng.int(0, ids.length - 1);
      const to = rng.int(0, ids.length - 1);
      const lockedNext = reorderRankedIds(ids, from, to, true);
      assert.equal(lockedNext[0], ids[0], `trial ${trial}: locked #1 must never move or be displaced`);
      assert.deepEqual([...lockedNext].sort(), [...ids].sort());

      const unlockedNext = reorderRankedIds(ids, from, to, false);
      assert.deepEqual([...unlockedNext].sort(), [...ids].sort());
      assert.equal(unlockedNext[to], ids[from]);

      // 3) Sync invariant: promoting a new #1 when unlocked MUST request timetable pick update; locked NEVER does
      const lockSync = computeFirstChoicePickSync(pickedId, lockedNext, true, true);
      assert.equal(lockSync.shouldUpdatePick, false);

      const promoteNext = reorderRankedIds(ids, ids.length - 1, 0, false);
      const promoteSync = computeFirstChoicePickSync(pickedId, promoteNext, false, true);
      if (promoteNext[0] !== pickedId) {
        assert.equal(promoteSync.shouldUpdatePick, true);
        assert.equal(promoteSync.nextPickJxbId, promoteNext[0]);
      }

      // Reordering backups (#2/#3) when #1 is already picked must NOT trigger unnecessary pick writes
      if (ids.length >= 3 && pickedId === ids[0]) {
        const backupSwap = reorderRankedIds(ids, 1, 2, false);
        const backupSync = computeFirstChoicePickSync(pickedId, backupSwap, false, false);
        assert.equal(backupSync.shouldUpdatePick, false);
      }
    }
  }
});

// =============================================================================
// Property 19 (B1-02): ConflictStack.hasConflict Ignores Preview-Only Overlaps
// =============================================================================
test("property: layoutDayItems stack hasConflict is false when only multi_preview options overlap fixed courses (200 trials)", () => {
  const rng = createRng(0xb1020019);
  const mkEntry = (code, patterns, picked = false) => ({
    code,
    courseName: `课${code}`,
    credit: 3,
    department: "船建学院",
    courseNature: "必修",
    pickedJxbId: picked ? `${code}-0` : null,
    allCachedCourses: [],
    bestOfferedScore: 4.2,
    totalReviews: 8,
    offeredClasses: patterns.map((timeSlots, i) => ({
      picked: picked && i === 0,
      conflictsWith: [],
      matchedCourse: null,
      lesson: makeLesson(code, `${code}-${i}`, timeSlots),
    })),
  });

  for (let trial = 0; trial < 200; trial++) {
    // 1 fixed course on Tue 2-4 + 2 multi_preview courses each having 2-3 options including Tue 2-4
    const fixed = mkEntry("FX0", [
      [{ day: 2, startPeriod: 2, endPeriod: 4, weekMask: 0xffff, weeksText: "1-16周", location: "" }],
    ]);
    const previews = Array.from({ length: rng.int(2, 3) }, (_, i) =>
      mkEntry(`PR${i}`, [
        [{ day: 2, startPeriod: 2, endPeriod: 4, weekMask: 0xffff, weeksText: "1-16周", location: "" }],
        [{ day: rng.pick([1, 3, 4, 5]), startPeriod: rng.int(6, 9), endPeriod: 10, weekMask: 0xffff, weeksText: "1-16周", location: "" }],
      ])
    );
    const schedule = {
      watchlistId: `wl-b102-${trial}`,
      termId: "2026-2027_1",
      termUpdatedAt: "",
      groupName: "",
      catalogSynced: true,
      entries: [fixed, ...previews],
    };
    assert.equal(computeReviewOverlapGroups(schedule).length, 0);
    const day2 = buildScheduleGridBlocks(schedule, null).filter((b) => b.day === 2);
    const items = layoutDayItems(day2, 2);
    const stacks = items.filter((it) => it.kind === "stack");
    assert.ok(stacks.length >= 1, `trial ${trial}: expected preview+fixed overlap to form a stack`);
    for (const s of stacks) {
      assert.equal(
        s.hasConflict,
        false,
        `trial ${trial}: preview-only stack must NOT be flagged red hasConflict when 0 real courses conflict`
      );
    }
  }
});

// =============================================================================
// Property 20 (B2-02): Gen-Ed Heuristic Rejects STEM, Coding & Graduate Courses
// =============================================================================
test("property: matchesGenedModule never leaks STEM/coding/graduate courses into Humanities/Arts/Social (300 trials)", () => {
  const rng = createRng(0xb2020020);
  const leakedCases = [
    { code: "PHY3751", name: "物理文化导论", department: "物理与天文学院", courseNature: "限选", note: "" },
    { code: "PHY6006", name: "高等物理(研)", department: "物理与天文学院", courseNature: "选修", note: "" },
    { code: "ICE4404P", name: "编程语言理论", department: "电子信息与电气工程学院", courseNature: "专业选修", note: "" },
    { code: "BUSS3602", name: "MATLAB编程与建模", department: "安泰经济与管理学院", courseNature: "限选", note: "" },
  ];
  for (const c of leakedCases) {
    const lesson = { ...makeLesson(c.code, `${c.code}-1`, []), ...c };
    for (const mod of ["人文学科", "艺术修养（2022）", "中华优秀传统文化（2022）", "社会科学"]) {
      assert.equal(matchesGenedModule(lesson, mod), false, `${c.code} ${c.name} leaked into ${mod}`);
    }
  }

  const stemPrefixes = ["PHY", "PHYS", "ICE", "CS", "EE", "NAOE", "BME", "ME", "MATH", "CHEM", "BIO", "STAT", "PE", "MARX"];
  const codingWords = ["编程", "MATLAB", "Python", "C++", "算法", "机器学习", "实验", "动力学", "量子"];
  const decoyWords = ["语言", "文化", "设计", "经济", "管理", "传播"];
  for (let trial = 0; trial < 300; trial++) {
    const isGrad = rng.bool(0.4);
    const prefix = isGrad ? rng.pick(["HUM", "ART", "ECON", "LAW", ...stemPrefixes]) : rng.pick(stemPrefixes);
    const num = isGrad ? rng.int(5000, 8999) : rng.int(1001, 4999);
    const name = `${rng.pick(codingWords)}与${rng.pick(decoyWords)}${isGrad ? "(研)" : ""}`;
    const lesson = {
      ...makeLesson(`${prefix}${num}`, `J-${trial}`, []),
      name,
      department: rng.pick(["物理与天文学院", "安泰经济与管理学院", "人文学院"]),
      courseNature: rng.pick(["限选", "专业选修", "任选", ""]),
      note: "",
    };
    for (const mod of ["人文学科", "艺术修养（2022）", "中华优秀传统文化（2022）", "社会科学"]) {
      assert.equal(
        matchesGenedModule(lesson, mod),
        false,
        `trial ${trial}: ${lesson.code} ${lesson.name} leaked into ${mod}`
      );
    }
  }

  // Genuine undergraduate Humanities & Social Gen-Ed courses MUST still match
  const validHum = {
    ...makeLesson("HUM1201", "HUM-1", []),
    name: "西方艺术史导论",
    department: "人文学院",
    courseNature: "通识核心课程",
    note: "",
  };
  const validSoc = {
    ...makeLesson("ECON1101", "ECON-1", []),
    name: "微观经济学原理",
    department: "安泰经济与管理学院",
    courseNature: "任选",
    note: "",
  };
  assert.equal(matchesGenedModule(validHum, "人文学科"), true);
  assert.equal(matchesGenedModule(validSoc, "社会科学"), true);
});

// =============================================================================
// Property 21 (B4-VIEW-01): Hidden Tooltips Never Inflate Horizontal scrollWidth
// =============================================================================
test("structural invariant: desktop tooltips in primitives.tsx remain display:none until hovered/focused", () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, "..", "src/components/ui/primitives.tsx"), "utf8");
  const tooltipBlocks = src.match(/role="tooltip"[\s\S]{0,700}>/g) ?? [];
  assert.ok(tooltipBlocks.length >= 2, "expected ActionTooltip and SegmentedControl tooltips");
  for (const block of tooltipBlocks) {
    assert.ok(
      !block.includes("hidden md:block"),
      `tooltip must stay display:none until hovered/focused (found 'hidden md:block'): ${block}`
    );
    assert.ok(
      block.includes("group-hover/") && block.includes(":block"),
      `tooltip must toggle display via group-hover: ${block}`
    );
  }
});

// =============================================================================
// Property 22 (Hover Spotlight): Exact Own-Option Stack Matching & Zero False Preview Conflicts
// =============================================================================
test("property: hover spotlight matches all own sessions inside stacks and NEVER flags unpicked multi_preview options as conflicts (200 trials)", () => {
  const rng = createRng(0x59070022);
  const mkEntry = (code, patterns, picked = false) => ({
    code,
    courseName: `课${code}`,
    credit: 3,
    department: "机械动力学院",
    courseNature: "必修",
    pickedJxbId: picked ? `${code}-0` : null,
    allCachedCourses: [],
    bestOfferedScore: 4.5,
    totalReviews: 10,
    offeredClasses: patterns.map((timeSlots, i) => ({
      picked: picked && i === 0,
      conflictsWith: [],
      matchedCourse: null,
      lesson: makeLesson(code, `${code}-${i}`, timeSlots),
    })),
  });

  for (let trial = 0; trial < 200; trial++) {
    // Course A has 2 options, BOTH touching Thu 9-10 (plus distinct Mon slots),
    // alongside unpicked multi_preview courses B & C that also touch Mon 3-4 / Thu 9-10,
    // and optional fixed course F on Thu 9-10.
    const includeFixedCollision = rng.bool(0.5);
    const entryA = mkEntry("CS2001", [
      [
        { day: 1, startPeriod: 3, endPeriod: 4, weekMask: 0xffff, weeksText: "1-16周", location: "东上院408" },
        { day: 4, startPeriod: 9, endPeriod: 10, weekMask: 0xffff, weeksText: "1-16周", location: "东上院408" },
      ],
      [
        { day: 1, startPeriod: 9, endPeriod: 10, weekMask: 0xffff, weeksText: "1-16周", location: "东上院211" },
        { day: 4, startPeriod: 9, endPeriod: 10, weekMask: 0x5555, weeksText: "1-15单", location: "东上院211" },
      ],
    ]);
    const entryB = mkEntry("CS1001", [
      [
        { day: 1, startPeriod: 3, endPeriod: 4, weekMask: 0xffff, weeksText: "1-16周", location: "东中院2-103" },
        { day: 4, startPeriod: 9, endPeriod: 10, weekMask: 0xffff, weeksText: "1-16周", location: "东中院2-103" },
      ],
      [
        { day: 1, startPeriod: 9, endPeriod: 10, weekMask: 0xffff, weeksText: "1-16周", location: "东中院2-303" },
      ],
    ]);
    const entryC = mkEntry("EE1001", [
      [{ day: 4, startPeriod: 9, endPeriod: 10, weekMask: 0xffff, weeksText: "1-16周", location: "东上院102" }],
      [{ day: 5, startPeriod: rng.pick([1, 3, 7]), endPeriod: rng.pick([2, 4, 8]), weekMask: 0xffff, weeksText: "1-16周", location: "东上院102" }],
    ]);
    const entries = [entryA, entryB, entryC];
    if (includeFixedCollision) {
      entries.push(
        mkEntry("FX9001", [
          [{ day: 4, startPeriod: 9, endPeriod: 10, weekMask: 0xffff, weeksText: "1-16周", location: "上院101" }],
        ])
      );
    }

    const schedule = {
      watchlistId: `wl-hover-${trial}`,
      termId: "2026-2027_1",
      termUpdatedAt: "",
      groupName: "2025机械动力类",
      catalogSynced: true,
      entries,
    };

    const blocks = buildScheduleGridBlocks(schedule, null);
    const monItems = layoutDayItems(blocks.filter((b) => b.day === 1), 2);
    const thuItems = layoutDayItems(blocks.filter((b) => b.day === 4), 2);

    // Pick either option 0 or option 1 of CS2001 as the hovered target
    const optIdx = rng.int(0, 1);
    const targetCls = entryA.offeredClasses[optIdx];
    const hovered = {
      code: entryA.code,
      jxbId: targetCls.lesson.jxbId,
      patternKey: blocks.find((b) => b.candidateJxbId === targetCls.lesson.jxbId)?.patternKey ?? null,
      timeSlots: targetCls.lesson.timeSlots,
    };

    // 1) Unpicked multi_preview blocks of OTHER courses (like CS1001 on Mon 3-4) MUST NEVER be flagged as hover conflicts
    for (const item of monItems) {
      if (item.kind === "single" && item.block.code === "CS1001") {
        assert.equal(
          conflictsWithHoveredBlock(hovered, item.block),
          false,
          `trial ${trial}: unpicked multi_preview CS1001 must NEVER flash red when hovering CS2001`
        );
      }
      if (item.kind === "single" && item.block.candidateJxbId === targetCls.lesson.jxbId) {
        assert.equal(matchesHoveredBlock(hovered, item.block), true);
      }
    }

    // 2) On Thu 9-10 stack, BOTH option 0 AND option 1 of CS2001 sit inside the same stack —
    //    matchesHoveredStack MUST still return true for whichever option is hovered!
    const thuStack = thuItems.find((it) => it.kind === "stack");
    assert.ok(thuStack, `trial ${trial}: expected Thu 9-10 stack`);
    assert.equal(
      matchesHoveredStack(hovered, thuStack),
      true,
      `trial ${trial}: Thu 9-10 stack must match hovered option ${targetCls.lesson.jxbId} via rawBlocks`
    );
    // 3) conflictsWithHoveredStack MUST be true IF AND ONLY IF real fixed course FX9001 is present!
    assert.equal(
      conflictsWithHoveredStack(hovered, thuStack),
      includeFixedCollision,
      `trial ${trial}: stack conflict must equal includeFixedCollision (${includeFixedCollision})`
    );
  }
});

// =============================================================================
// Property 23 (B1-HOVER-02): Timetable card CSS lives in @layer components so
// Tailwind v4 utility rings (ring-2 ring-bad / ring-foreground) are NEVER shadowed
// =============================================================================
test("property: .course-card-picked and sibling card rules are inside @layer components so ring-bad renders on picked cards", () => {
  const css = fs.readFileSync(path.join(ROOT, "src/index.css"), "utf8");
  const layerMatch = css.match(/@layer\s+components\s*\{([\s\S]*)\}/);
  assert.ok(layerMatch, "src/index.css must declare @layer components");
  const layerBody = layerMatch[1];
  for (const selector of [
    ".course-card-picked",
    ".course-card-pending",
    ".course-card-conflict",
    ".course-stack-split",
    ".course-card-selected",
  ]) {
    assert.ok(layerBody.includes(selector), `${selector} must live inside @layer components`);
  }
  const outsideLayer = css.replace(layerMatch[0], "");
  assert.ok(
    !outsideLayer.includes(".course-card-picked"),
    ".course-card-picked must not be declared outside @layer components (unlayered box-shadow breaks Tailwind v4 ring-2 ring-bad)"
  );
});

// =============================================================================
// Property 24 (B1-HOVER-01 + Own-Major Grid Scoping):
// 1) When schedule.groupName matches own-major classes, buildScheduleGridBlocks scopes
//    unpicked slots to own-major classes so other-college schedules never clutter the grid.
// 2) When a course has multiple own-major (or ungrouped) options, focusForBlock preserves
//    candidateJxbId for option 1/2 & 2/2 and switches cleanly between options.
// =============================================================================
test("property: buildScheduleGridBlocks scopes unpicked slots to own major and focusForBlock preserves candidateJxbId (100 trials)", () => {
  const rng = createRng(0x61000402);
  for (let trial = 0; trial < 100; trial++) {
    const groupName = "2025机械动力类";
    const otherCls = {
      picked: false,
      conflictsWith: [],
      matchedCourse: null,
      lesson: {
        ...makeLesson("CS0502", `other-${trial}`, [
          { day: 1, startPeriod: 3, endPeriod: 4, weekMask: 0xffff, weeksText: "1-16周", location: "东中院2-103" },
        ]),
        mainTeacher: "潘理",
        jxbzc: "2025材料科学与工程",
      },
    };
    const majorCls = {
      picked: false,
      conflictsWith: [],
      matchedCourse: null,
      lesson: {
        ...makeLesson("CS0502", `major-${trial}`, [
          { day: 1, startPeriod: 9, endPeriod: 10, weekMask: 0xffff, weeksText: "1-16周", location: "东中院2-303" },
        ]),
        mainTeacher: "罗欣剑",
        jxbzc: `2025工业工程;${groupName}`,
      },
    };
    const offeredClasses = rng.bool(0.5) ? [otherCls, majorCls] : [majorCls, otherCls];
    const groupedSchedule = {
      watchlistId: `wl-focus-${trial}`,
      termId: "2026-2027_1",
      termUpdatedAt: "",
      groupName,
      catalogSynced: true,
      entries: [
        {
          code: "CS0502",
          courseName: "计算机科学导论",
          credit: 3,
          department: "计算机学院",
          courseNature: "必修,限选",
          pickedJxbId: null,
          allCachedCourses: [],
          bestOfferedScore: null,
          totalReviews: 0,
          offeredClasses,
        },
      ],
    };

    // With groupName set, only own-major fixed slot renders on the default grid (zero other-college noise)
    const groupedBlocks = buildScheduleGridBlocks(groupedSchedule, null);
    assert.equal(groupedBlocks.length, 1);
    assert.equal(groupedBlocks[0].slotMode, "fixed");
    assert.equal(groupedBlocks[0].startPeriod, 9);
    // Hovering the other-college class while focused renders its transient preview cleanly
    const hoverPreview = buildScheduleGridBlocks(groupedSchedule, "CS0502", { hoveredJxbId: `other-${trial}` });
    assert.equal(hoverPreview.length, 2);
    assert.ok(hoverPreview.some((b) => b.isAlternative && b.candidateJxbId === `other-${trial}`));

    // Without groupName (or with 2 own-major options), both options render and focusForBlock preserves candidateJxbId
    const ungroupedBlocks = buildScheduleGridBlocks({ ...groupedSchedule, groupName: "" }, null);
    assert.equal(ungroupedBlocks.length, 2);
    const opt1 = ungroupedBlocks.find((b) => b.optionIndex === 1);
    const opt2 = ungroupedBlocks.find((b) => b.optionIndex === 2);
    assert.ok(opt1 && opt2);

    // Clicking Option 1/2 OR Option 2/2 from unfocused state ALWAYS preserves candidateJxbId
    assert.deepEqual(focusForBlock({ activeCode: null }, opt1), {
      activeCode: "CS0502",
      candidateJxbId: opt1.candidateJxbId,
    });
    assert.deepEqual(focusForBlock({ activeCode: null }, opt2), {
      activeCode: "CS0502",
      candidateJxbId: opt2.candidateJxbId,
    });
    // Switching from Option 1/2 to Option 2/2 switches candidateJxbId instead of closing
    const afterOpt1 = focusForBlock({ activeCode: null }, opt1);
    assert.deepEqual(focusForBlock(afterOpt1, opt2), {
      activeCode: "CS0502",
      candidateJxbId: opt2.candidateJxbId,
    });
    // Clicking the same Option 2/2 twice toggles closed
    const afterOpt2 = focusForBlock(afterOpt1, opt2);
    assert.deepEqual(focusForBlock(afterOpt2, opt2), {
      activeCode: null,
      candidateJxbId: undefined,
    });
  }
});

// =============================================================================
// Property 25 (B4-VIEW-03): Mobile Rush List stacks actions below teacher details
// =============================================================================
test("property: RushListPanel stacks teacher info above action buttons below sm breakpoint", () => {
  const src = fs.readFileSync(path.join(ROOT, "src/components/RushListPanel.tsx"), "utf8");
  assert.ok(
    src.includes("flex flex-col gap-2 px-2.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"),
    "RushListPanel row must stack vertically on mobile (<640px) to prevent 35px vertical text crushing"
  );
  assert.ok(
    src.includes("relative w-full sm:flex-1 sm:max-w-xs"),
    "RushListPanel search box must span full width on mobile (<640px)"
  );
});

// =============================================================================
// Property 26 (B2-GE-01): Unconnected Gen-Ed fallback blocks STEM courses even when
// courseNature is 通识核心课程 / 新生研讨课, while preserving real humanities courses
// =============================================================================
test("property: matchesGenedModule excludes STEM gen-ed/seminar courses from humanities & social sciences", () => {
  const mkLesson = (code, name, courseNature, department = "", note = "") => ({
    termId: "2026-2027_1",
    jxbId: `${code}-01`,
    jxbmc: `${code}-01`,
    code,
    name,
    credit: 2,
    department,
    mainTeacher: "测试教师",
    teachers: "测试教师",
    scheduleText: "",
    timeSlots: [],
    location: "",
    campus: "闵行",
    jxbzc: "",
    courseNature,
    note,
    enrolledCount: 0,
    capacity: 60,
  });

  const bannedSamples = [
    mkLesson("MATH1009", "中国传统文化中的数学算法", "通识核心课程", "数学科学学院"),
    mkLesson("ECOL0102", "农业有害生物防控的基因设计", "新生研讨课", "农业与生物学院", "生态文化"),
    mkLesson("AE0101", "航空航天技术历史与展望", "新生研讨课", "航空航天学院"),
  ];
  for (const mod of ["人文学科", "艺术修养（2022）", "中华优秀传统文化（2022）", "社会科学"]) {
    for (const sample of bannedSamples) {
      assert.equal(
        matchesGenedModule(sample, mod),
        false,
        `${sample.code} ${sample.name} (${sample.courseNature}) must be excluded from ${mod}`
      );
    }
  }

  // Genuine humanities / social-science courses must still match
  assert.equal(
    matchesGenedModule(mkLesson("HIS1003", "科学技术史", "通识核心课程", "人文学院"), "人文学科"),
    true
  );
  assert.equal(
    matchesGenedModule(mkLesson("CHN1023", "中国文学与自然科学", "通识核心课程", "人文学院"), "人文学科"),
    true
  );
  assert.equal(
    matchesGenedModule(mkLesson("PHIL1504", "科学哲学", "限选", "人文学院"), "人文学科"),
    true
  );
  assert.equal(
    matchesGenedModule(mkLesson("MUSI1001", "交响音乐鉴赏", "通识核心课程", "人文学院"), "艺术修养（2022）"),
    true
  );
  assert.equal(
    matchesGenedModule(mkLesson("LAW1003", "刑法与生活", "通识核心课程", "凯原法学院"), "社会科学"),
    true
  );
});

// =============================================================================
// Property 27 (B4-BYOK-LIVE-01): Key verification tolerates slow cold-start networks
// and never conflates timeout with invalid credentials
// =============================================================================
test("property: BYOK key verification uses >=15s timeout, clear non-auth timeout copy, and >=1h CORS preflight cache", () => {
  const webApiSrc = fs.readFileSync(path.join(ROOT, "src/lib/webApi.ts"), "utf8");
  const timeoutMatch = webApiSrc.match(/timeoutMs:\s*(\d+)/);
  assert.ok(timeoutMatch && Number(timeoutMatch[1]) >= 15000, "saveJcourseKey timeoutMs must be >= 15000ms");
  assert.ok(
    webApiSrc.includes("这不代表访问码无效"),
    "BYOK timeout message must explicitly clarify that timeout does not mean the key is invalid"
  );
  const proxySrc = fs.readFileSync(path.join(ROOT, "server/review-proxy.mjs"), "utf8");
  const maxAgeMatch = proxySrc.match(/Access-Control-Max-Age['"]:\s*['"](\d+)['"]/);
  assert.ok(maxAgeMatch && Number(maxAgeMatch[1]) >= 3600, "review-proxy CORS Max-Age must be >= 3600s");
});

// =============================================================================
// Property 28 (B1-LANDING-01): Mobile landing page keeps 01-04 act numbers & 闵行校区 visible
// =============================================================================
test("property: landing page retains 01-04 stage numbers and 闵行校区 on 390px mobile", () => {
  const html = fs.readFileSync(path.join(ROOT, "server/landing/index.html"), "utf8");
  assert.ok(
    !/\.act-num\s*\{\s*display:\s*none/.test(html),
    "server/landing/index.html must not hide .act-num on mobile"
  );
  assert.ok(
    html.includes('<span class="win-foot-campus">闵行校区</span>'),
    "server/landing/index.html must show 闵行校区 in mobile stage footer"
  );
});

// =============================================================================
// Property 29: 2026-2027_2 unlabeled major courses (empty kcxzmc) & shorthand group search
// =============================================================================
test("property: matchesCatalogGroupQuery matches SJTU shorthands like 25机动钱学森班 and 2026-2027_2 keeps unlabeled major courses", async () => {
  const { matchesCatalogGroupQuery } = await import("../src/lib/webApi.ts");
  const target = "2025机械与能源动力类(钱学森工程科学试点班)";
  for (const q of ["25机动钱学森班", "25钱学森", "25 钱学森", "2025机械与能源动力类", "钱学森"]) {
    assert.equal(matchesCatalogGroupQuery(target, q), true, `query "${q}" must match "${target}"`);
  }
  assert.equal(matchesCatalogGroupQuery("2025电子信息类", "25电院"), true);
  assert.equal(matchesCatalogGroupQuery("2025电子信息类", "电院信息类"), true);
  assert.equal(matchesCatalogGroupQuery("2026经济管理试验班", "2026经管试验班"), true);
  assert.equal(matchesCatalogGroupQuery("2026经济管理试验班", "26安泰"), true);
  assert.equal(matchesCatalogGroupQuery("2025机械与能源动力类(钱学森工程科学试点班)", "２５机动钱学森班"), true);
  assert.equal(matchesCatalogGroupQuery("2024机械动力类", "25机动钱学森班"), false);

  const rows = JSON.parse(fs.readFileSync(path.join(ROOT, "public/catalog/2026-2027_2.json"), "utf8"));
  const qianCourses = new Set(
    rows
      .filter((r) => String(r.jxbzc || "").split(/[;；]/).map((s) => s.trim()).includes(target))
      .filter((r) => {
        const nat = String(r.kcxzmc || "").trim();
        return nat === "" || nat.includes("必修") || nat.includes("限选");
      })
      .map((r) => r.kch)
  );
  assert.ok(qianCourses.size >= 8, `expected >= 8 major courses for ${target}, got ${qianCourses.size}`);

  // Verify buildScheduleGridBlocks renders all 8 courses directly on the timetable with ZERO false conflicts
  // (matching real SJTU JWC recommended timetable: PE2202, ME2234, ME2220, MECH2502, ME1010, EE2906, MARX1204, MARX1205)
  const { parseCatalogRows } = await import("../src/lib/catalogParser.ts");
  const allLessons = [...parseCatalogRows(rows, "2026-2027_2").values()];
  const entries = [...qianCourses].map((code) => {
    const offered = allLessons.filter((l) => l.code === code);
    return {
      code,
      courseName: offered[0]?.name ?? code,
      credit: offered[0]?.credit ?? 0,
      department: offered[0]?.department ?? "",
      courseNature: offered[0]?.courseNature ?? "",
      pickedJxbId: null,
      allCachedCourses: [],
      bestOfferedScore: null,
      totalReviews: 0,
      offeredClasses: offered.map((lesson) => ({
        picked: false,
        conflictsWith: [],
        matchedCourse: null,
        lesson,
      })),
    };
  });
  const grid = buildScheduleGridBlocks({
    watchlistId: "wl-qian-2026-2",
    termId: "2026-2027_2",
    termUpdatedAt: "2026-12-13",
    groupName: target,
    catalogSynced: true,
    entries,
  });
  const shownCodes = new Set(grid.map((b) => b.code));
  for (const code of ["PE2202", "ME2234", "ME2220", "MECH2502", "ME1010", "EE2906", "MARX1204", "MARX1205"]) {
    assert.ok(shownCodes.has(code), `expected ${code} to render directly on the weekly grid for ${target}`);
  }
  assert.equal(grid.filter((b) => b.hasConflict).length, 0, "real 2025钱学森班 own-major grid must have 0 false conflicts");
  // ME2234 must appear only once on Mon 3-4 (no duplicate other-college Wed odd-week option!)
  assert.equal(grid.filter((b) => b.code === "ME2234" && b.day === 1).length, 1);
  assert.equal(grid.filter((b) => b.code === "ME2234" && b.day === 3).length, 1);

  // Also verify 2025机械动力类: EE2906 has 4 own-major lab time slots, stays deferred on the shelf when unfocused,
  // reports 4 own-major patterns via countCourseTimePatterns, and renders all 4 own-major lab slots on focus.
  const { countCourseTimePatterns } = await import("../src/lib/timetable.ts");
  const meGroup = "2025机械动力类";
  const meCourses = new Set(
    rows
      .filter((r) => String(r.jxbzc || "").split(/[;；]/).map((s) => s.trim()).includes(meGroup))
      .filter((r) => {
        const nat = String(r.kcxzmc || "").trim();
        return nat === "" || nat.includes("必修") || nat.includes("限选");
      })
      .map((r) => r.kch)
  );
  const meEntries = [...meCourses].map((code) => {
    const offered = allLessons.filter((l) => l.code === code);
    return {
      code,
      courseName: offered[0]?.name ?? code,
      credit: offered[0]?.credit ?? 0,
      department: offered[0]?.department ?? "",
      courseNature: offered[0]?.courseNature ?? "",
      pickedJxbId: null,
      allCachedCourses: [],
      bestOfferedScore: null,
      totalReviews: 0,
      offeredClasses: offered.map((lesson) => ({
        picked: false,
        conflictsWith: [],
        matchedCourse: null,
        lesson,
      })),
    };
  });
  const meSchedule = {
    watchlistId: "wl-me-2026-2",
    termId: "2026-2027_2",
    termUpdatedAt: "2026-12-13",
    groupName: meGroup,
    catalogSynced: true,
    entries: meEntries,
  };
  const eeEntry = meEntries.find((e) => e.code === "EE2906");
  assert.ok(eeEntry, "2025机械动力类 must include EE2906");
  assert.equal(countCourseTimePatterns(eeEntry, meGroup).patternCount, 4, "EE2906 must report 4 own-major time slots");
  const meGrid = buildScheduleGridBlocks(meSchedule);
  assert.equal(meGrid.filter((b) => b.code === "EE2906").length, 0, "4-slot EE2906 stays on the amber shelf when unfocused");
  assert.equal(meGrid.filter((b) => b.hasConflict).length, 0, "2025机械动力类 own-major grid must have 0 false conflicts");
  const meGridFocused = buildScheduleGridBlocks(meSchedule, "EE2906");
  assert.equal(meGridFocused.filter((b) => b.code === "EE2906").length, 4, "focusing EE2906 renders all 4 own-major lab slots");
});

test("property: auto-scheduler, rush-list defaults, inspector conflicts & multi-pattern hover respect own-major scoping (audit #1, #10, #11, #12)", async () => {
  const { parseCatalogRows } = await import("../src/lib/catalogParser.ts");
  const { effectiveConflictsForClass, lessonMatchesGroup } = await import("../src/lib/scheduleEngine.ts");
  const { defaultRankedClasses } = await import("../src/lib/rushOrder.ts");

  const rows = JSON.parse(fs.readFileSync(path.join(ROOT, "public/catalog/2026-2027_2.json"), "utf8"));
  const allLessons = [...parseCatalogRows(rows, "2026-2027_2").values()];
  const buildEntries = (groupName) => {
    const codes = new Set(
      rows
        .filter((r) => String(r.jxbzc || "").split(/[;；]/).map((s) => s.trim()).includes(groupName))
        .filter((r) => {
          const nat = String(r.kcxzmc || "").trim();
          return nat === "" || nat.includes("必修") || nat.includes("限选");
        })
        .map((r) => r.kch)
    );
    return [...codes].map((code) => {
      const offered = allLessons.filter((l) => l.code === code);
      return {
        code,
        courseName: offered[0]?.name ?? code,
        credit: offered[0]?.credit ?? 0,
        department: offered[0]?.department ?? "",
        courseNature: offered[0]?.courseNature ?? "",
        pickedJxbId: null,
        allCachedCourses: [],
        bestOfferedScore: null,
        totalReviews: 0,
        offeredClasses: offered.map((lesson) => ({
          picked: false,
          conflictsWith: [],
          matchedCourse: null,
          lesson,
        })),
      };
    });
  };

  // #1 + #11: 2025生物科学(强基计划) — auto-scheduling BIO2206 MUST avoid fixed own-major courses and pick own-major section
  const bioGroup = "2025生物科学(强基计划)";
  const bioEntries = buildEntries(bioGroup);
  const autoRes = generateAutoSchedules(
    bioEntries,
    new Set(["BIO2206"]),
    { avoidEarly8: false, preferFreeHalfDay: false, preferHighScore: false, avoidLongStreak: false },
    5,
    12000,
    { groupName: bioGroup }
  );
  assert.equal(autoRes.status, "found", "auto-scheduler must find a conflict-free own-major plan for BIO2206");
  const chosenBio = autoRes.plans[0].picks.find((p) => p.code === "BIO2206");
  assert.ok(chosenBio && lessonMatchesGroup(chosenBio.offered.lesson.jxbzc, bioGroup), "chosen BIO2206 must belong to own major");
  assert.deepEqual(
    effectiveConflictsForClass(chosenBio.offered.lesson, bioEntries, bioGroup),
    [],
    "chosen BIO2206 must have 0 effective conflicts against fixed own-major courses"
  );
  // Conversely, other-major BIO2206-02 collides with fixed own-major courses and MUST be flagged by effectiveConflictsForClass
  const bioEntry = bioEntries.find((e) => e.code === "BIO2206");
  const conflictingOther = bioEntry.offeredClasses.find((c) => !lessonMatchesGroup(c.lesson.jxbzc, bioGroup) && effectiveConflictsForClass(c.lesson, bioEntries, bioGroup).length > 0);
  assert.ok(conflictingOther, "effectiveConflictsForClass must catch other-major BIO2206 colliding with unpicked fixed courses");

  // #10 + B2-RUSH-01: Rush list defaults for 2025钱学森班 ME2234 (3 own-major) and ME2220 (2 own-major)
  // MUST include ONLY own-major sections (never auto-padding #3 with an unrelated other-college section!)
  const qianGroup = "2025机械与能源动力类(钱学森工程科学试点班)";
  const qianEntries = buildEntries(qianGroup);
  const me2234 = qianEntries.find((e) => e.code === "ME2234");
  const rankedMe2234 = defaultRankedClasses(me2234, qianGroup);
  assert.equal(rankedMe2234.length, 3);
  assert.ok(
    rankedMe2234.every((c) => lessonMatchesGroup(c.lesson.jxbzc, qianGroup)),
    "all 3 default rush-list picks for ME2234 must be own-major sections"
  );
  const me2220 = qianEntries.find((e) => e.code === "ME2220");
  const rankedMe2220 = defaultRankedClasses(me2220, qianGroup);
  assert.equal(rankedMe2220.length, 2, "ME2220 only has 2 own-major sections; must NOT pad #3 with other-college section");
  assert.ok(
    rankedMe2220.every((c) => lessonMatchesGroup(c.lesson.jxbzc, qianGroup)),
    "all default rush-list picks for ME2220 must be own-major sections"
  );

  // #12: Multi-pattern course (2025电子与计算机工程 MARX1205) hovering an other-major class MUST render a transient preview block
  const eceGroup = "2025电子与计算机工程";
  const eceEntries = buildEntries(eceGroup);
  const marx1205 = eceEntries.find((e) => e.code === "MARX1205");
  const otherMarx = marx1205.offeredClasses.find(
    (c) => c.lesson.timeSlots.length > 0 && !lessonMatchesGroup(c.lesson.jxbzc, eceGroup)
  );
  assert.ok(otherMarx, "expected an other-major MARX1205 class");
  const hoveredBlocks = buildScheduleGridBlocks(
    {
      watchlistId: "wl-ece-2026-2",
      termId: "2026-2027_2",
      termUpdatedAt: "2026-12-13",
      groupName: eceGroup,
      catalogSynced: true,
      entries: eceEntries,
    },
    "MARX1205",
    { hoveredJxbId: otherMarx.lesson.jxbId }
  );
  assert.ok(
    hoveredBlocks.some((b) => b.code === "MARX1205" && b.candidateJxbId === otherMarx.lesson.jxbId),
    "hovering an other-major section of a multi-pattern course must render a transient preview block"
  );
});

test("property: summarizeOtherTeacherCourses and pickPreferredTeacherCandidate are safe, deduplicated, and homonym-aware", async () => {
  const {
    LOW_REVIEW_THRESHOLD,
    summarizeOtherTeacherCourses,
    pickPreferredTeacherCandidate,
  } = await import("../src/lib/teacherReference.ts");

  assert.equal(LOW_REVIEW_THRESHOLD, 5);
  const mkCourse = (id, code, count, avg, score) => ({
    id,
    code,
    name: `课程${id}`,
    credit: 3,
    department: "机械与动力工程学院",
    language: "中文",
    lastSemester: "2026-2027-1",
    targetYears: [],
    categories: [],
    mainTeacher: { id: 99, name: "张伟", title: "教授", department: "机械与动力工程学院" },
    rating: { count, avg, score, distribution: [0, 0, 0, 0, count] },
    moderatorRemark: "",
    starred: false,
    cachedReviewCount: 0,
  });

  // Excludes currentCourseId AND 0-review courses from display list, deduplicates IDs, sorts by review count desc,
  // records totalOtherCourses, and computes weighted average strictly over other reviewed courses
  const summary = summarizeOtherTeacherCourses(
    [
      mkCourse(10, "ME1001", 1, 2.0, 2.0), // current course -> MUST be excluded from weightedAvg
      mkCourse(20, "ME2001", 10, 4.8, 4.7),
      mkCourse(20, "ME2001", 10, 4.8, 4.7), // duplicate -> deduplicated
      mkCourse(30, "ME3001", 30, 4.4, 4.3),
      mkCourse(40, "ME4001", 0, 0, 0), // zero-review course -> hidden from courses list, counted in totalOtherCourses
    ],
    10
  );
  assert.deepEqual(summary.courses.map((c) => c.id), [30, 20]);
  assert.equal(summary.totalOtherCourses, 3);
  assert.equal(summary.scoredCount, 2);
  assert.equal(summary.totalReviews, 40);
  assert.ok(Math.abs(summary.weightedAvg - (10 * 4.8 + 30 * 4.4) / 40) < 1e-9);

  // When ALL other courses have 0 reviews, courses is empty and totalOtherCourses tracks count for plain-text notice
  const allEmpty = summarizeOtherTeacherCourses([mkCourse(10, "ME1001", 0, 0, 0), mkCourse(40, "ME4001", 0, 0, 0)], 10);
  assert.deepEqual(allEmpty.courses, []);
  assert.equal(allEmpty.totalOtherCourses, 1);
  assert.equal(allEmpty.weightedAvg, null);

  // Homonym resolution prefers matching college (including SJTU shorthands like 机动), preserves ALL exact homonyms,
  // and refuses to auto-select an unrelated fuzzy match when no exact name matches.
  const homonyms = [
    { id: 1, name: "张伟", department: "电子信息与电气工程学院", title: "副教授" },
    { id: 2, name: "张伟", department: "机械与动力工程学院", title: "教授" },
    { id: 3, name: "张伟明", department: "机械与动力工程学院", title: "讲师" },
  ];
  const resolved = pickPreferredTeacherCandidate(homonyms, "张伟", "机动");
  assert.equal(resolved.exactMatch, true);
  assert.equal(resolved.defaultId, 2);
  assert.deepEqual(resolved.orderedCandidates.map((c) => c.id), [2, 1]);
  // Without preferredDepartment, preserves upstream order among exact matches
  const fallback = pickPreferredTeacherCandidate(homonyms, "张伟", "");
  assert.equal(fallback.defaultId, 1);
  assert.deepEqual(fallback.orderedCandidates.map((c) => c.id), [1, 2]);
  // Non-exact fuzzy match MUST NOT auto-select an unrelated teacher
  const fuzzyOnly = pickPreferredTeacherCandidate([homonyms[2]], "张伟", "机械与动力工程学院");
  assert.equal(fuzzyOnly.exactMatch, false);
  assert.equal(fuzzyOnly.defaultId, null);
  assert.deepEqual(fuzzyOnly.orderedCandidates.map((c) => c.id), [3]);
});
