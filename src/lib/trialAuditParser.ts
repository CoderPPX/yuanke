import type { CatalogLesson, LotteryAuditState, TrialSnapshot as TrialPlanSnapshot } from "../types/ipc.ts";
import { previewExtractCourseCodes } from "./courseParser.ts";

interface ParsedAudit {
  matchedCodes: { code: string; exactClass: boolean }[];
  switchedItems: { code: string; actualJxbId: string; teacher: string; scheduleText: string }[];
  missingCodes: string[];
  extraCodes: string[];
  unresolvedCodes?: string[];
}

// Consume the whole identifier before extracting bare codes, including graduate class suffixes.
const CLASS_NAME = /(?:\(\d{4}-\d{4}-\d+\)-|\b)([A-Z]{2,6}\d{3,4}[A-Z0-9]{0,4})-[A-Z0-9_]+(?:[-=][A-Z0-9_]*)*\p{Script=Han}*/gu;
const normalize = (value: string) => value.normalize("NFKC").toUpperCase();

export function parseLotteryAuditText(
  rawText: string, snapshot: TrialPlanSnapshot, catalogLessons: CatalogLesson[],
): ParsedAudit {
  const byName = new Map<string, CatalogLesson | null>();
  const knownCodes = new Set<string>();
  for (const lesson of catalogLessons) {
    if (lesson.termId && lesson.termId !== snapshot.termId) continue;
    const name = normalize(lesson.jxbmc.trim());
    // Some published class names refer to two distinct teachers and IDs.
    if (!byName.has(name)) byName.set(name, lesson);
    else if (byName.get(name)?.jxbId !== lesson.jxbId) byName.set(name, null);
    knownCodes.add(normalize(lesson.code));
  }

  const classes = new Map<string, CatalogLesson[]>();
  const mentioned = new Set<string>();
  const remaining = normalize(rawText).replace(CLASS_NAME, (name, code: string) => {
    const lesson = byName.has(name) ? byName.get(name) : byName.get(name.replace(/\p{Script=Han}+$/u, ""));
    if (lesson) {
      const key = normalize(lesson.code);
      const list = classes.get(key) ?? [];
      list.push(lesson);
      classes.set(key, list);
      mentioned.add(key);
    } else if (previewExtractCourseCodes(code).length) {
      // A class outside the supplied catalog can still identify an extra course.
      mentioned.add(code);
    }
    return " ";
  });
  const bare = new Set(previewExtractCourseCodes(remaining));
  for (const code of bare) mentioned.add(code);

  const parsed: ParsedAudit = { matchedCodes: [], switchedItems: [], missingCodes: [], extraCodes: [] };
  for (const { code, pickedJxbId } of snapshot.entries) {
    const key = normalize(code);
    const hasIdentifier = mentioned.delete(key);
    const lessons = classes.get(key);
    // A planned class takes priority. Leave conflicting alternatives for manual review.
    if (lessons?.some(lesson => lesson.jxbId === pickedJxbId)) {
      parsed.matchedCodes.push({ code, exactClass: true });
    } else if (lessons?.length && lessons.every(item => item.jxbId === lessons[0].jxbId)) {
      const lesson = lessons[0];
      parsed.switchedItems.push({
        code, actualJxbId: lesson.jxbId, teacher: lesson.mainTeacher || lesson.teachers,
        scheduleText: lesson.scheduleText,
      });
    } else if (bare.has(key)) {
      parsed.matchedCodes.push({ code, exactClass: false });
    } else if (hasIdentifier) {
      // Never drop a mentioned course just because its section could not be verified.
      (parsed.unresolvedCodes ??= []).push(code);
    } else {
      parsed.missingCodes.push(code);
    }
  }
  // The modal only has lessons for courses in the plan. Accept standard codes outside it.
  parsed.extraCodes = [...mentioned].filter(code =>
    knownCodes.has(code) || /^[A-Z]{2,6}\d{3,4}(?:[A-Z]\d{0,2})?$/.test(code)
  ).sort();
  return parsed;
}

export function applyParsedAuditToDraft(
  draft: LotteryAuditState, parsed: ParsedAudit, options: { markMissingAsDropped: boolean },
): LotteryAuditState {
  const items = { ...draft.items };
  for (const { code } of parsed.matchedCodes) {
    items[code] = { ...items[code], status: "matched", actualJxbId: null };
  }
  for (const { code, actualJxbId } of parsed.switchedItems) {
    items[code] = { ...items[code], status: "switched", actualJxbId };
  }
  if (options.markMissingAsDropped) {
    for (const code of parsed.missingCodes) {
      items[code] = { ...items[code], status: "dropped", actualJxbId: null };
    }
  }
  return {
    ...draft, items, updatedAt: new Date().toISOString(),
    extraCodes: [...new Set([...draft.extraCodes, ...parsed.extraCodes])],
  };
}
