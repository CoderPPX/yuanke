import React from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ListChecks,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { api } from "@/lib/tauri";
import { computeReviewOverlapGroups } from "@/lib/planReview";
import { extractErrorMessage } from "@/lib/utils";
import type { ScheduleCourseEntry, WatchlistSchedulePayload } from "@/types/ipc";
import { Badge, Button, Modal } from "@/components/ui/primitives";

interface ReviewSnapshot {
  removed: string[];
  keptGroupIds: string[];
  groupIdx: number;
}

export function ImportReviewModal({
  open,
  schedule,
  onClose,
  onAddCourse,
  onCompleted,
}: {
  open: boolean;
  schedule: WatchlistSchedulePayload | null;
  onClose: () => void;
  onAddCourse: () => void;
  onCompleted: () => Promise<void>;
}) {
  const [removed, setRemoved] = React.useState<string[]>([]);
  const [keptGroupIds, setKeptGroupIds] = React.useState<string[]>([]);
  const [groupIdx, setGroupIdx] = React.useState(0);
  const [history, setHistory] = React.useState<ReviewSnapshot[]>([]);
  const [showAll, setShowAll] = React.useState(false);
  const [confirmStep, setConfirmStep] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setRemoved([]);
    setKeptGroupIds([]);
    setGroupIdx(0);
    setHistory([]);
    setShowAll(false);
    setConfirmStep(false);
    setError(null);
  }, [open, schedule?.watchlistId]);

  const entries = schedule?.entries ?? [];
  const overlapGroups = React.useMemo(
    () => (schedule ? computeReviewOverlapGroups(schedule) : []),
    [schedule]
  );

  const removedSet = React.useMemo(() => new Set(removed), [removed]);
  const keptSet = React.useMemo(() => new Set(keptGroupIds), [keptGroupIds]);

  // Keep only clusters that still have at least one genuine unresolved collision
  const pendingGroups = React.useMemo(
    () =>
      overlapGroups.filter((group) => {
        if (keptSet.has(group.id)) return false;
        const alive = group.entries.filter((e) => !removedSet.has(e.code));
        if (alive.length < 2) return false;
        const aliveSet = new Set(alive.map((e) => e.code));
        return alive.some((e) =>
          (group.conflictsByCode[e.code] ?? []).some((other) => aliveSet.has(other))
        );
      }),
    [overlapGroups, removedSet, keptSet]
  );

  const activeGroup =
    pendingGroups.length > 0
      ? pendingGroups[groupIdx % pendingGroups.length]
      : null;

  const affectedEntries = entries.filter((e) => removedSet.has(e.code));

  const pushHistory = () => {
    setHistory((prev) => [
      ...prev.slice(-29),
      { removed, keptGroupIds, groupIdx },
    ]);
  };

  const handleUndo = () => {
    if (history.length === 0 || saving) return;
    const last = history[history.length - 1];
    setHistory((prev) => prev.slice(0, -1));
    setRemoved(last.removed);
    setKeptGroupIds(last.keptGroupIds);
    setGroupIdx(last.groupIdx);
    setConfirmStep(false);
    setError(null);
  };

  const toggleDelete = (code: string) => {
    setError(null);
    setConfirmStep(false);
    pushHistory();
    setRemoved((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  };

  const handleKeepOnly = (keepCode: string, collidingCodes: string[]) => {
    if (collidingCodes.length === 0) return;
    setError(null);
    setConfirmStep(false);
    pushHistory();
    setRemoved((prev) => {
      const next = new Set(prev);
      next.delete(keepCode);
      for (const c of collidingCodes) {
        if (c !== keepCode) next.add(c);
      }
      return Array.from(next);
    });
    setGroupIdx(0);
  };

  const handleKeepAllInGroup = (groupId: string) => {
    setError(null);
    setConfirmStep(false);
    pushHistory();
    setKeptGroupIds((prev) => (prev.includes(groupId) ? prev : [...prev, groupId]));
    setGroupIdx(0);
  };

  const handleFinish = async () => {
    if (!schedule) {
      onClose();
      return;
    }
    if (removed.length > 0 && !confirmStep) {
      setConfirmStep(true);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      if (removed.length > 0) {
        await api.removeCodesFromWatchlist(
          schedule.watchlistId,
          removed,
          schedule.termId || null
        );
        await onCompleted();
      }
      onClose();
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  if (!schedule) return null;

  const renderCourseRow = (
    entry: ScheduleCourseEntry,
    opts?: { collidingAlive?: string[] }
  ) => {
    const isRemoved = removedSet.has(entry.code);
    const collidingAlive = opts?.collidingAlive ?? [];
    return (
      <div
        key={entry.code}
        className="flex flex-wrap items-center justify-between gap-2.5 py-2.5"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={
                isRemoved
                  ? "text-sm text-muted line-through"
                  : "text-sm font-medium text-foreground"
              }
            >
              {entry.courseName || entry.code}
            </span>
            <span className="font-mono text-xs text-muted">{entry.code}</span>
            {entry.pickedJxbId && !isRemoved && <Badge tone="ok">已选定</Badge>}
          </div>
          {entry.department && (
            <div className="text-[11px] text-muted">{entry.department}</div>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {!isRemoved && collidingAlive.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => handleKeepOnly(entry.code, collidingAlive)}
            >
              <Check className="h-3.5 w-3.5 text-accent" />
              只留这门
            </Button>
          )}
          <Button
            size="sm"
            variant={isRemoved ? "outline" : "ghost"}
            disabled={saving}
            onClick={() => toggleDelete(entry.code)}
            className={isRemoved ? "" : "text-muted hover:text-bad"}
          >
            {isRemoved ? (
              <>
                <RotateCcw className="h-3.5 w-3.5" />
                撤销
              </>
            ) : (
              <>
                <Trash2 className="h-3.5 w-3.5" />
                移出
              </>
            )}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="有几门课时间撞在一起"
      subtitle={`已载入 ${entries.length} 门课${schedule.groupName ? `（${schedule.groupName}）` : ""}，对照教务推荐课表把不需要的移出即可。`}
      maxWidth="max-w-xl"
      footer={
        <>
          <div className="flex items-center gap-1.5">
            {history.length > 0 && !confirmStep && (
              <Button variant="outline" size="sm" disabled={saving} onClick={handleUndo}>
                <ArrowLeft className="h-3.5 w-3.5" />
                上一步
              </Button>
            )}
            <Button variant="ghost" disabled={saving} onClick={onClose}>
              稍后再看
            </Button>
          </div>
          <div className="flex items-center gap-2">
            {confirmStep && (
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => setConfirmStep(false)}
              >
                返回修改
              </Button>
            )}
            <Button
              variant="primary"
              disabled={saving}
              onClick={handleFinish}
            >
              <Check className="h-3.5 w-3.5" />
              {saving
                ? "正在保存…"
                : confirmStep
                  ? `确认移出 ${removed.length} 门`
                  : removed.length > 0
                    ? `完成（移出 ${removed.length} 门）`
                    : "完成"}
            </Button>
          </div>
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-xl border border-bad/30 bg-bad-soft px-3.5 py-2.5 text-xs text-bad">
            {error}
          </div>
        )}

        {confirmStep ? (
          <div className="space-y-3 rounded-xl border border-warn/35 bg-warn-soft/50 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <AlertTriangle className="h-4 w-4 text-warn shrink-0" />
              确认从当前课表移出这 {affectedEntries.length} 门课？
            </div>
            <p className="text-xs leading-relaxed text-secondary">
              还没点确认前不会改课表，随时可点撤销。
            </p>
            <div className="divide-y divide-border rounded-lg border border-border bg-surface px-3">
              {affectedEntries.map((entry) => (
                <div
                  key={entry.code}
                  className="flex items-center justify-between gap-2 py-2 text-xs"
                >
                  <div>
                    <span className="font-medium text-foreground">
                      {entry.courseName || entry.code}
                    </span>
                    <span className="ml-2 font-mono text-muted">{entry.code}</span>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => toggleDelete(entry.code)}
                  >
                    撤销
                  </Button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <>
            {activeGroup ? (
              (() => {
                const aliveEntries = activeGroup.entries.filter(
                  (e) => !removedSet.has(e.code)
                );
                const aliveSet = new Set(aliveEntries.map((e) => e.code));
                return (
                  <div className="rounded-xl border border-accent/25 bg-surface-subtle/55 p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <ListChecks className="h-4 w-4 text-accent" />
                        这 {aliveEntries.length} 门课时间重叠
                      </div>
                      <Badge tone="accent">剩余 {pendingGroups.length} 组</Badge>
                    </div>
                    <p className="text-xs font-medium text-accent">
                      {activeGroup.times.slice(0, 3).join(" / ")}
                      {activeGroup.times.length > 3 ? ` 等 ${activeGroup.times.length} 处` : ""}
                    </p>
                    <div className="divide-y divide-border rounded-lg border border-border bg-surface px-3">
                      {aliveEntries.map((entry) => {
                        const collidingAlive = (
                          activeGroup.conflictsByCode[entry.code] ?? []
                        ).filter((c) => aliveSet.has(c));
                        return renderCourseRow(entry, { collidingAlive });
                      })}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-xs text-muted">
                        教务推荐课表里都要留着？
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleKeepAllInGroup(activeGroup.id)}
                        >
                          都保留
                        </Button>
                        {pendingGroups.length > 1 && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setGroupIdx((n) => n + 1)}
                          >
                            下一组
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()
            ) : (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-ok/30 bg-ok-soft/50 px-3.5 py-3 text-xs text-foreground">
                <span>
                  {overlapGroups.length === 0
                    ? "当前课表没有固定时间冲突，直接对照周课表微调即可。"
                    : "撞课已全部处理完，点「完成」保存修改。"}
                </span>
                {history.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={saving}
                    onClick={handleUndo}
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    撤回上一步
                  </Button>
                )}
              </div>
            )}

            {/* Quick actions */}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll ? "收起课程名单" : `查看全部课程（${entries.length} 门）`}
              </Button>
              <Button size="sm" variant="outline" onClick={onAddCourse}>
                <Plus className="h-3.5 w-3.5" />
                补一门课
              </Button>
              {removed.length > 0 && (
                <span className="ml-auto text-xs text-warn">
                  待移出 {removed.length} 门
                </span>
              )}
            </div>

            {showAll && (
              <div className="max-h-64 overflow-y-auto overscroll-contain divide-y divide-border rounded-xl border border-border bg-surface px-3">
                {entries.map((entry) => renderCourseRow(entry))}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
