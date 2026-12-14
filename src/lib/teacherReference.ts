import type { CourseItem } from "../types/ipc.ts";

export interface TeacherCandidateItem {
  id: number;
  name: string;
  department: string;
  title: string;
}

/** Courses with fewer than this many reviews auto-expand the teacher's other-course reference. */
export const LOW_REVIEW_THRESHOLD = 5;

export interface OtherTeacherCoursesSummary {
  /** Only other courses that actually have at least 1 review (`rating.count > 0`). */
  courses: CourseItem[];
  /** Total distinct other courses taught by this teacher (including 0-review ones). */
  totalOtherCourses: number;
  scoredCount: number;
  totalReviews: number;
  weightedAvg: number | null;
}

/**
 * Filter out `currentCourseId` and zero-review courses, sort by review volume then rating,
 * and compute a review-weighted average strictly across the teacher's OTHER reviewed courses.
 */
export function summarizeOtherTeacherCourses(
  courses: CourseItem[] | undefined | null,
  currentCourseId: number
): OtherTeacherCoursesSummary {
  const seen = new Set<number>();
  let totalOtherCourses = 0;
  const reviewed: CourseItem[] = [];
  for (const c of courses ?? []) {
    if (!c || c.id === currentCourseId || seen.has(c.id)) continue;
    seen.add(c.id);
    totalOtherCourses += 1;
    if (c.rating.count > 0) reviewed.push(c);
  }
  reviewed.sort((a, b) => {
    if (b.rating.count !== a.rating.count) return b.rating.count - a.rating.count;
    if (b.rating.score !== a.rating.score) return b.rating.score - a.rating.score;
    return a.id - b.id;
  });

  let scoredCount = 0;
  let totalReviews = 0;
  let weightedSum = 0;
  for (const c of reviewed) {
    const val = c.rating.avg > 0 ? c.rating.avg : c.rating.score;
    if (c.rating.count > 0 && val > 0) {
      scoredCount += 1;
      totalReviews += c.rating.count;
      weightedSum += val * c.rating.count;
    }
  }
  return {
    courses: reviewed,
    totalOtherCourses,
    scoredCount,
    totalReviews,
    weightedAvg: totalReviews > 0 ? weightedSum / totalReviews : null,
  };
}

const DEPT_ALIASES: ReadonlyArray<[string, string]> = [
  ["机动", "机械与动力工程"],
  ["电院", "电子信息与电气工程"],
  ["船建", "船舶海洋与建筑工程"],
  ["安泰", "经济与管理"],
  ["经管", "经济与管理"],
  ["生医工", "生物医学工程"],
  ["密院", "密西根"],
  ["凯原", "法"],
  ["农生", "农业与生物"],
];

function normalizeDepartment(raw: string | null | undefined): string {
  let s = (raw ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s()（）\-—_·/学院系部中心]+/g, "");
  for (const [alias, target] of DEPT_ALIASES) {
    if (s === alias) {
      s = target;
      break;
    }
  }
  return s;
}

function departmentMatchRank(candidateDept: string, preferredDept: string): number {
  const a = normalizeDepartment(candidateDept);
  const b = normalizeDepartment(preferredDept);
  if (!a || !b) return 0;
  if (a === b) return 2;
  if (a.includes(b) || b.includes(a)) return 1;
  return 0;
}

/**
 * Pick the safest default candidate when looking up a teacher by name:
 * 1) Exact name matches precede fuzzy matches and are NEVER truncated away.
 * 2) Among homonym teachers, rank exact department match > partial/alias match > other.
 * 3) If NO exact name matches, do NOT auto-select an unrelated fuzzy candidate (`defaultId: null`)
 *    so the user explicitly chooses from the candidate list.
 */
export function pickPreferredTeacherCandidate<T extends TeacherCandidateItem>(
  items: T[],
  exactName: string,
  preferredDepartment?: string | null
): { orderedCandidates: T[]; defaultId: number | null; exactMatch: boolean } {
  const exact = items.filter((t) => t.name === exactName);
  const exactMatch = exact.length > 0;
  const base = exactMatch ? exact : items.slice(0, 8);
  if (!base.length) return { orderedCandidates: [], defaultId: null, exactMatch: false };

  const dept = preferredDepartment?.trim();
  const ordered = dept
    ? [...base].sort((a, b) => departmentMatchRank(b.department, dept) - departmentMatchRank(a.department, dept))
    : [...base];

  return {
    orderedCandidates: ordered,
    defaultId: exactMatch ? (ordered[0]?.id ?? null) : null,
    exactMatch,
  };
}
