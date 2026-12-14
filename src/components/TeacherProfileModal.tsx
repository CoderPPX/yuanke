import React from "react";
import { CommunityKeyGuide } from "@/components/CommunityKeyGuide";
import { ExternalLink, Loader2, Star, User } from "lucide-react";
import { api, openExternalSafe } from "@/lib/tauri";
import { extractErrorMessage } from "@/lib/utils";
import { pickPreferredTeacherCandidate, summarizeOtherTeacherCourses } from "@/lib/teacherReference";
import type { CourseItem, TeacherCoursesPayload } from "@/types/ipc";
import { Badge, Button, Card, Modal } from "@/components/ui/primitives";
import { MiniDistributionBar, RatingBadge } from "@/components/RatingBadge";

export interface TeacherLookupTarget {
  name: string;
  teacherId?: number | null;
  department?: string | null;
}

export function TeacherProfileModal({
  target,
  hasJcourseKey,
  onClose,
  onOpenCourse,
  onOpenSettings,
}: {
  target: TeacherLookupTarget | null;
  hasJcourseKey: boolean;
  onClose: () => void;
  onOpenCourse: (courseId: number) => void;
  onOpenSettings: () => void;
}) {
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [payload, setPayload] = React.useState<TeacherCoursesPayload | null>(null);
  const [candidates, setCandidates] = React.useState<
    Array<{ id: number; name: string; department: string; title: string }>
  >([]);
  const [selectedId, setSelectedId] = React.useState<number | null>(null);
  const [attempt, retry] = React.useReducer((n: number) => n + 1, 0);

  // Reset manual homonym override whenever the opened teacher target changes
  React.useEffect(() => {
    setSelectedId(null);
    setCandidates([]);
  }, [target?.name, target?.teacherId, target?.department]);

  React.useEffect(() => {
    setPayload(null);
    setError(null);
    if (!target || !hasJcourseKey) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    async function load() {
      let id = selectedId ?? target!.teacherId;
      if (!id) {
        const name = target!.name.split(/[,，、;；/]+/)[0]?.replace(/[（(].*[)）]/g, "").trim();
        if (!name) throw new Error("未能识别老师姓名。");
        const { items } = await api.searchTeachers(name, 1, signal);
        signal.throwIfAborted();
        const { orderedCandidates, defaultId } = pickPreferredTeacherCandidate(
          items,
          name,
          target!.department
        );
        setCandidates(orderedCandidates);
        if (!orderedCandidates.length) throw new Error(`选课社区暂未收录「${name}」老师的授课记录。`);
        if (!defaultId) return;
        id = defaultId;
      }
      const detail = await api.getTeacherCourses(id, signal);
      if (!signal.aborted) setPayload(detail);
    }
    void load().catch(e => {
      if (!signal.aborted) setError(extractErrorMessage(e));
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [target, selectedId, attempt, hasJcourseKey]);

  const summary = React.useMemo(() => {
    const agg = summarizeOtherTeacherCourses(payload?.courses, -1);
    return {
      totalCourses: agg.totalOtherCourses,
      reviewedCount: agg.courses.length,
      scoredCount: agg.scoredCount,
      totalReviews: agg.totalReviews,
      weightedAvg: agg.weightedAvg,
      reviewedCourses: agg.courses,
    };
  }, [payload]);
  const reviewedCourses = summary.reviewedCourses;

  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      title={payload ? `${payload.teacher.name} 老师` : `${target?.name || ""} 老师`}
      subtitle={
        payload
          ? [payload.teacher.department, payload.teacher.title].filter(Boolean).join(" · ") ||
            "选课社区历史授课评分"
          : "选课社区历史授课评分"
      }
      maxWidth="max-w-2xl"
    >
      <div className="space-y-3.5">
        {!hasJcourseKey && <CommunityKeyGuide teacherId={target?.teacherId} onOpenSettings={onOpenSettings} />}
        {hasJcourseKey && (candidates.length > 1 || (candidates.length > 0 && !payload && !loading)) && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted">
              {!payload && !loading ? "未找到完全同名教师，请手动确认：" : "同名教师："}
            </span>
            {candidates.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedId(c.id)}
                className={`rounded-lg border px-2.5 py-1 text-xs cursor-pointer transition-colors ${
                  payload?.teacher.id === c.id
                    ? "border-accent bg-accent-soft text-accent font-medium"
                    : "border-border bg-surface-subtle/50 text-secondary hover:text-foreground"
                }`}
              >
                {c.name}
                {c.department ? `（${c.department}）` : ""}
              </button>
            ))}
          </div>
        )}

        {hasJcourseKey && loading && (
          <div className="flex h-40 flex-col items-center justify-center gap-2 text-xs text-muted">
            <Loader2 className="h-5 w-5 animate-spin text-accent" />
            正在获取该老师的全部课程评分…
          </div>
        )}

        {hasJcourseKey && error && !loading && (
          <Card className="border-warn/30 bg-warn-soft/40 p-4 text-xs text-warn space-y-2">
            <p>{error}</p>
            <Button size="sm" onClick={retry}>重新查看</Button>
          </Card>
        )}

        {hasJcourseKey && payload && !loading && (
          <>
            <Card className="flex flex-wrap items-center justify-between gap-3 bg-surface-subtle/40 px-4 py-3 text-xs">
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                  <User className="h-4 w-4 text-accent" />
                  <span className="font-semibold text-foreground">
                    {summary.reviewedCount > 0
                      ? `${summary.reviewedCount} 门有评课程`
                      : `共收录 ${summary.totalCourses} 门课`}
                  </span>
                </div>
                {summary.totalCourses > summary.reviewedCount && summary.reviewedCount > 0 && (
                  <span className="text-muted">
                    已隐藏 {summary.totalCourses - summary.reviewedCount} 门暂无评价课
                  </span>
                )}
                <span className="text-secondary">
                  累计 <strong className="font-mono text-foreground">{summary.totalReviews}</strong> 条点评
                </span>
                {summary.weightedAvg !== null && (
                  <Badge tone={summary.weightedAvg >= 4.2 ? "ok" : summary.weightedAvg >= 3.3 ? "warn" : "bad"}>
                    加权均分 {summary.weightedAvg.toFixed(2)}
                  </Badge>
                )}
              </div>
              {summary.reviewedCount > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    openExternalSafe(`https://course.sjtu.plus/teacher/${payload.teacher.id}`)
                  }
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  原站主页
                </Button>
              )}
            </Card>

            {reviewedCourses.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted">
                {summary.totalCourses > 0
                  ? `该老师收录的 ${summary.totalCourses} 门课程目前均暂无评价，暂无可参考评分。`
                  : "该老师在选课社区暂无课程评价记录。"}
              </div>
            ) : (
              <div className="max-h-[380px] overflow-y-auto divide-y divide-border rounded-xl border border-border bg-surface">
                {reviewedCourses.map((c: CourseItem) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenCourse(c.id);
                    }}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-surface-subtle/60 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                        <span className="font-mono text-xs font-semibold text-accent shrink-0">
                          {c.code}
                        </span>
                        <span className="min-w-0 whitespace-normal break-words text-[13px] font-medium text-foreground">
                          {c.name}
                        </span>
                        {c.starred && <Star className="h-3.5 w-3.5 fill-warn text-warn shrink-0" />}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted">
                        <span>{c.department || "未知院系"}</span>
                        {c.credit > 0 && <span>· {c.credit} 学分</span>}
                        {c.lastSemester && <span className="whitespace-nowrap">· 最近 {c.lastSemester}</span>}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5">
                      <div className="hidden sm:block">
                        <MiniDistributionBar rating={c.rating} />
                      </div>
                      <div className="text-right">
                        <RatingBadge score={c.rating.score} count={c.rating.count} size="sm" />
                        <div className="mt-0.5 text-[10.5px] text-muted">
                          {c.rating.count} 条点评
                        </div>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
