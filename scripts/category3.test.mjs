import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { parseCatalogRows } from "../src/lib/catalogParser.ts";
import { shouldAutoCollapseSidebar } from "../src/lib/timetable.ts";
import { applyParsedAuditToDraft, parseLotteryAuditText } from "../src/lib/trialAuditParser.ts";

const termId = "2026-2027_1";
const snapshot = {
  termId, watchlistId: "plan",
  entries: ["CS0501", "MA1001", "FL2533", "PE001C31"].map(code => ({ code, pickedJxbId: code + "-01" })),
};
const catalog = snapshot.entries.flatMap(({ code }) => ["01", "03"].map(id => ({
  termId, code, jxbId: code + "-" + id, jxbmc: "(2026-2027-1)-" + code + "-" + id,
  mainTeacher: "张老师", teachers: "张老师,王老师", scheduleText: "周一 1-2",
})));
const parse = text => parseLotteryAuditText(text, snapshot, catalog);
const draft = {
  termId, watchlistId: "plan", updatedAt: "old", extraCodes: ["EE1000"],
  items: {
    CS0501: { status: "switched", actualJxbId: "old", note: "备注" },
    PE001C31: { status: "switched", actualJxbId: "other", note: "保留" },
  },
};

test("侧栏只在打开桌面面板且宽度为 1280–1439 时让位", () => {
  for (const width of [1024, 1092, 1279, 1280, 1320, 1366, 1439, 1440]) {
    assert.equal(shouldAutoCollapseSidebar(width, false), false);
    assert.equal(shouldAutoCollapseSidebar(width, true), [1280, 1320, 1366, 1439].includes(width));
  }
});

test("教学班优先于课号，支持全角、大小写、换班和新增课程", () => {
  const before = structuredClone(snapshot);
  const parsed = parse("（2026-2027-1）-cs0501-01 MA1001 (2026-2027-1)-MA1001-03\n外语ＦＬ２５３３，EE1000 ee1000 (2026-2027-1)-AI1234-10");
  assert.deepEqual(parsed, {
    matchedCodes: [{ code: "CS0501", exactClass: true }, { code: "FL2533", exactClass: false }],
    switchedItems: [{ code: "MA1001", actualJxbId: "MA1001-03", teacher: "张老师", scheduleText: "周一 1-2" }],
    missingCodes: ["PE001C31"], extraCodes: ["AI1234", "EE1000"],
  });
  assert.deepEqual(snapshot, before);
});

test("未解析的班号不算匹配或落选，班号后缀和无关文本不生成课号", () => {
  const parsed = parse("HTML123 HTTP404 ISO9001 UTF888 prefixCS0501_suffix abcdefg1234 (2026-2027-1)-CS0501-FL2533");
  assert.deepEqual(parsed.matchedCodes, []);
  assert.deepEqual(parsed.extraCodes, []);
  assert.deepEqual(parsed.unresolvedCodes, ["CS0501"]);
  assert.deepEqual(parsed.missingCodes, ["MA1001", "FL2533", "PE001C31"]);
  assert.deepEqual(applyParsedAuditToDraft(draft, parsed, { markMissingAsDropped: true }).items.CS0501, draft.items.CS0501);
});

test("部分粘贴仅在勾选后标记落选，保留备注、手填课号和原草稿", () => {
  const before = structuredClone(draft);
  const parsed = parse("CS0501 (2026-2027-1)-MA1001-03 EE1000 AI1234");
  for (const markMissingAsDropped of [false, true]) {
    const next = applyParsedAuditToDraft(draft, parsed, { markMissingAsDropped });
    assert.deepEqual(next.items.CS0501, { status: "matched", actualJxbId: null, note: "备注" });
    assert.deepEqual(next.items.MA1001, { status: "switched", actualJxbId: "MA1001-03" });
    assert.deepEqual(next.items.PE001C31, markMissingAsDropped
      ? { status: "dropped", actualJxbId: null, note: "保留" } : draft.items.PE001C31);
    assert.equal(next.items.FL2533?.status, markMissingAsDropped ? "dropped" : undefined);
    assert.deepEqual(next.extraCodes, ["EE1000", "AI1234"]);
    assert.deepEqual(draft, before);
  }
});

test("属性：每门课只归类一次，重复粘贴、顺序和大小写不影响匹配", () => {
  for (let n = 0; n < 256; n++) {
    const tokens = snapshot.entries.map(({ code }, i) =>
      ["", code, catalog[2*i].jxbmc, catalog[2*i+1].jxbmc][(n >> (2*i)) & 3]);
    const parsed = parse(tokens.join(" "));
    assert.deepEqual(parse([...tokens, ...tokens].reverse().join("，").toLowerCase()), parsed);
    const codes = [...parsed.matchedCodes, ...parsed.switchedItems].map(item => item.code);
    assert.deepEqual([...codes, ...parsed.missingCodes].sort(), snapshot.entries.map(e => e.code).sort());
    const next = applyParsedAuditToDraft(draft, parsed, { markMissingAsDropped: false });
    for (const code of parsed.missingCodes) assert.deepEqual(next.items[code], draft.items[code]);
  }
});

test("真实目录中的教学班可单独识别，同名不同 ID 的班次留给学生确认", () => {
  const data = JSON.parse(readFileSync(new URL(`../public/catalog/${termId}.json`, import.meta.url)));
  const lessons = parseCatalogRows(data, termId);
  for (const lesson of lessons.values()) {
    const { code, jxbId: pickedJxbId, jxbmc } = lesson;
    const plan = { termId, entries: [{ code, pickedJxbId }] };
    const parsed = parseLotteryAuditText(jxbmc, plan, [lesson]);
    assert.deepEqual(parsed.matchedCodes, [{ code, exactClass: true }], jxbmc);
  }
  const duplicate = { ...catalog[0], jxbId: "another" };
  const parsed = parseLotteryAuditText(duplicate.jxbmc, snapshot, [...catalog, duplicate]);
  assert.deepEqual(parsed.unresolvedCodes, ["CS0501"]);
  assert.deepEqual(parsed.switchedItems, []);
});

test("生产构建保留独立依赖包、延迟加载与版本信息，所有 JS 小于 500 kB 且无旧服务地址", async () => {
  const dist = new URL("../dist/", import.meta.url);
  if (!existsSync(dist)) {
    const { build } = await import("vite");
    await build({ logLevel: "error" });
  }
  const chunks = [];
  for (const file of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const bytes = readFileSync(file.parentPath + "/" + file.name);
    assert.equal(bytes.includes("workers.dev"), false, file.name);
    if (file.name.endsWith(".js")) {
      assert.ok(bytes.length < 500_000, file.name);
      chunks.push(file.name);
    }
  }
  for (const name of ["vendor-react", "vendor-query", "vendor-icons", "timetableImageExport",
    "icsExport", "planWorkbook", "saveTimetable", "TrialAuditModal", "SearchPage"]) {
    assert.ok(chunks.some(file => file.startsWith(name + "-")), name);
  }
  const version = JSON.parse(readFileSync(new URL("version.json", dist)));
  assert.ok(version.buildId);
  assert.equal(version.version, JSON.parse(readFileSync(new URL("../package.json", dist))).version);
});
