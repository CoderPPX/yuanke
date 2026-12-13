import React from "react";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Loader2,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import type { ReviewOverlapGroup } from "@/lib/planReview";
import { cn, extractErrorMessage } from "@/lib/utils";
import { Badge, Button, Card } from "@/components/ui/primitives";

export interface RemovedCourseSnapshot {
  code: string;
  pickedJxbId: string | null;
  rushClassRanks?: string[];
  rushOrderIdx?: number;
  rushLocked?: boolean;
  rushDone?: boolean;
  rushExcluded?: boolean;
}

export interface GuideUndoStep {
  kind: "choose" | "keep_all";
  groupId: string;
  keptCode?: string;
  removedCodes: string[];
  snapshots?: RemovedCourseSnapshot[];
}

export function OverlapGuideInspector({
  inSheet = false,
  groupName,
  groups,
  skippedGroupIds,
  colors,
  busy,
  undoStack,
  onSkipGroup,
  onChooseCourse,
  onUndo,
  onHoverCode,
  onAddCourse,
  onClose,
}: {
  inSheet?: boolean;
  groupName: string;
  groups: ReviewOverlapGroup[];
  skippedGroupIds: string[];
  colors: Map<string, number>;
  busy: boolean;
  undoStack: GuideUndoStep[];
  onSkipGroup: (groupId: string) => void;
  onChooseCourse: (groupId: string, keepCode: string, removeCodes: string[]) => Promise<void>;
  onUndo: () => Promise<void>;
  onHoverCode: (code: string | null) => void;
  onAddCourse?: () => void;
  onClose: () => void;
}) {
  const [error, setError] = React.useState<string | null>(null);
  const skippedSet = React.useMemo(() => new Set(skippedGroupIds), [skippedGroupIds]);
  const pendingGroups = React.useMemo(
    () => groups.filter((g) => !skippedSet.has(g.id)),
    [groups, skippedSet]
  );
  const activeGroup = pendingGroups[0] ?? null;

  React.useEffect(() => {
    return () => onHoverCode(null);
  }, [onHoverCode]);

  const handleChoose = async (keepCode: string, collidingCodes: string[]) => {
    if (!activeGroup || busy || collidingCodes.length === 0) return;
    setError(null);
    onHoverCode(null);
    try {
      await onChooseCourse(activeGroup.id, keepCode, collidingCodes);
    } catch (e) {
      setError(extractErrorMessage(e));
    }
  };

  const handleUndoClick = async () => {
    if (busy || undoStack.length === 0) return;
    setError(null);
    onHoverCode(null);
    try {
      await onUndo();
    } catch (e) {
      setError(extractErrorMessage(e));
    }
  };

  return (
    <Card
      className={cn(
        "flex flex-col overflow-hidden border-accent/25",
        !inSheet && "max-h-[min(640px,calc(100dvh-4.25rem))]"
      )}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-border bg-accent-soft/25 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-4 w-4 shrink-0 text-accent" />
            <h3 className="text-sm font-semibold text-foreground">
              挑出这学期要上的课
            </h3>
            {pendingGroups.length > 0 && (
              <Badge tone="accent">剩 {pendingGroups.length} 组</Badge>
            )}
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-secondary">
            {groupName ? `按「${groupName}」载入时，` : "按专业载入时，"}
            会把不同方向、分级（荣誉/普通）或限选模块的课一起带进来。点选你要上的，同组冲突的会自动移出，随时可撤回。
          </p>
        </div>
        <button
          type="button"
          aria-label="关闭选课引导"
          onClick={onClose}
          className="rounded-md p-1 text-muted hover:bg-surface hover:text-foreground transition-colors cursor-pointer shrink-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Body */}
      <div
        className={cn(
          "p-4 space-y-3",
          !inSheet && "min-h-0 flex-1 overflow-y-auto overscroll-contain"
        )}
      >
        {error && (
          <div className="rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
            {error}
          </div>
        )}

        {activeGroup ? (
          <>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-foreground">
                这 {activeGroup.entries.length} 门课时间重叠，你上哪一门？
              </span>
            </div>
            <div className="inline-flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-accent">
              {activeGroup.times.slice(0, 3).map((t) => (
                <span
                  key={t}
                  className="rounded-md bg-accent-soft px-2 py-0.5"
                >
                  {t}
                </span>
              ))}
              {activeGroup.times.length > 3 && (
                <span className="text-muted">等 {activeGroup.times.length} 处</span>
              )}
            </div>

            <div className="space-y-2">
              {activeGroup.entries.map((entry) => {
                const cIdx = colors.get(entry.code) ?? 0;
                const collidingCodes = activeGroup.conflictsByCode[entry.code] ?? [];
                return (
                  <button
                    key={entry.code}
                    type="button"
                    disabled={busy}
                    onMouseEnter={() => onHoverCode(entry.code)}
                    onMouseLeave={() => onHoverCode(null)}
                    onFocus={() => onHoverCode(entry.code)}
                    onBlur={() => onHoverCode(null)}
                    onClick={() => void handleChoose(entry.code, collidingCodes)}
                    className="group/opt flex w-full items-center justify-between gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 text-left transition-[border-color,background-color,box-shadow] duration-150 hover:border-accent/55 hover:bg-accent-soft/25 hover:shadow-xs disabled:opacity-60 cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: `var(--course-${cIdx}-fill)` }}
                        />
                        <span className="truncate text-xs font-semibold text-foreground">
                          {entry.courseName || entry.code}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4 text-[11px] text-muted">
                        <span className="font-mono text-secondary">{entry.code}</span>
                        {entry.credit > 0 && <span>{entry.credit} 学分</span>}
                        {entry.department && (
                          <span className="truncate max-w-[140px]">{entry.department}</span>
                        )}
                      </div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-surface-subtle px-2.5 py-1 text-[11px] font-medium text-secondary transition-colors group-hover/opt:border-accent group-hover/opt:bg-accent group-hover/opt:text-white">
                      {busy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Check className="h-3 w-3" />
                      )}
                      选这门
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
              <button
                type="button"
                disabled={busy}
                onClick={() => onSkipGroup(activeGroup.id)}
                className="text-secondary hover:text-foreground hover:underline cursor-pointer disabled:opacity-50"
              >
                这组先都留着
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="text-muted hover:text-foreground cursor-pointer disabled:opacity-50"
              >
                先自己看课表
              </button>
            </div>
          </>
        ) : (
          <div className="rounded-xl border border-ok/30 bg-ok-soft/45 p-3.5 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-ok">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              已挑完！现在课表清爽无固定冲突
            </div>
            <p className="text-[11.5px] leading-relaxed text-secondary">
              接下来可以直接点课表里的课程选老师，或者点空白格挑通识课。
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {onAddCourse && (
                <Button size="sm" variant="outline" onClick={onAddCourse}>
                  <Plus className="h-3.5 w-3.5" />
                  补一门课
                </Button>
              )}
              <Button size="sm" variant="primary" onClick={onClose}>
                <Check className="h-3.5 w-3.5" />
                完成
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Footer with Undo */}
      {undoStack.length > 0 && (
        <div className="flex items-center justify-between gap-2 border-t border-border bg-surface-subtle/40 px-4 py-2.5 text-xs">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void handleUndoClick()}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            撤回上一步
          </Button>
          <span className="text-[11px] text-muted">
            已处理 {undoStack.length} 步
          </span>
        </div>
      )}
    </Card>
  );
}
