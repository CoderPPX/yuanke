import type { ScheduleCourseEntry, WatchlistSchedulePayload } from "../types/ipc.ts";
import { slotsOverlap } from "./scheduleEngine.ts";
import { buildScheduleGridBlocks, DAYS, weekRanges } from "./timetable.ts";

export interface ReviewOverlapPair {
  left: ScheduleCourseEntry;
  right: ScheduleCourseEntry;
  times: string[];
}

export interface ReviewOverlapGroup {
  id: string;
  entries: ScheduleCourseEntry[];
  times: string[];
  /** For each course code in this group, the list of other codes in this group that genuinely collide with it. */
  conflictsByCode: Record<string, string[]>;
}

export function computeReviewOverlaps(schedule: WatchlistSchedulePayload): ReviewOverlapPair[] {
  const blocks = buildScheduleGridBlocks(schedule).filter(b => b.slotMode !== "multi_preview");
  const pairs = new Map<string, { left: ScheduleCourseEntry; right: ScheduleCourseEntry; times: Set<string> }>();
  for (const [i, left] of blocks.entries()) {
    for (const right of blocks.slice(i + 1)) {
      if (left.code === right.code || !slotsOverlap(left, right)) continue;
      for (const a of left.rawSlots ?? [left]) for (const b of right.rawSlots ?? [right]) {
        if (!slotsOverlap(a, b)) continue;
        const key = JSON.stringify([left.code, right.code].sort());
        const pair = pairs.get(key) ?? { left: left.entry, right: right.entry, times: new Set<string>() };
        const start = Math.max(a.startPeriod, b.startPeriod);
        const end = Math.min(a.endPeriod, b.endPeriod);
        pair.times.add(`${DAYS[a.day - 1]} 第${start === end ? start : start + "-" + end}节（${weekRanges(a.weekMask & b.weekMask)}）`);
        pairs.set(key, pair);
      }
    }
  }
  return [...pairs.values()].map(({ left, right, times }) => ({ left, right, times: [...times] }));
}

/**
 * Group colliding courses into connected clusters so 3+ courses in the same slot
 * can be resolved together in a single card instead of N*(N-1)/2 repetitive pairs.
 */
export function computeReviewOverlapGroups(schedule: WatchlistSchedulePayload): ReviewOverlapGroup[] {
  const pairs = computeReviewOverlaps(schedule);
  if (pairs.length === 0) return [];

  const entryMap = new Map<string, ScheduleCourseEntry>();
  const adj = new Map<string, Set<string>>();
  const edgeTimes = new Map<string, string[]>();

  for (const pair of pairs) {
    entryMap.set(pair.left.code, pair.left);
    entryMap.set(pair.right.code, pair.right);
    if (!adj.has(pair.left.code)) adj.set(pair.left.code, new Set());
    if (!adj.has(pair.right.code)) adj.set(pair.right.code, new Set());
    adj.get(pair.left.code)!.add(pair.right.code);
    adj.get(pair.right.code)!.add(pair.left.code);
    const ek = [pair.left.code, pair.right.code].sort().join("|");
    edgeTimes.set(ek, pair.times);
  }

  const visited = new Set<string>();
  const groups: ReviewOverlapGroup[] = [];

  for (const startCode of entryMap.keys()) {
    if (visited.has(startCode)) continue;
    const queue = [startCode];
    const codes: string[] = [];
    visited.add(startCode);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      codes.push(cur);
      for (const next of adj.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    codes.sort();
    const times = new Set<string>();
    const conflictsByCode: Record<string, string[]> = {};
    for (const c of codes) {
      conflictsByCode[c] = [...(adj.get(c) ?? [])].filter(other => codes.includes(other)).sort();
    }
    for (let i = 0; i < codes.length; i++) {
      for (let j = i + 1; j < codes.length; j++) {
        const ek = `${codes[i]}|${codes[j]}`;
        for (const t of edgeTimes.get(ek) ?? []) times.add(t);
      }
    }
    groups.push({
      id: codes.join("|"),
      entries: codes.map(c => entryMap.get(c)!),
      times: [...times],
      conflictsByCode,
    });
  }

  return groups;
}
