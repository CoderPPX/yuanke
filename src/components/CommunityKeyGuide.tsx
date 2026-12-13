import React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Eye, KeyRound, Loader2, Lock, ShieldCheck } from "lucide-react";
import { api, isTauriRuntime, openExternalSafe } from "@/lib/tauri";
import { useViewSignal } from "@/lib/useViewSignal";
import { refreshCommunityQueries } from "@/lib/watchlistQueries";
import { cn, extractErrorMessage } from "@/lib/utils";
import { Button, Card, Input, Modal } from "@/components/ui/primitives";

const JCOURSE_KEY_URL = "https://course.sjtu.plus/api-key";

export function buildCommunitySiteUrl(opts?: {
  courseId?: number;
  teacherId?: number | null;
  searchQuery?: string;
}): string {
  if (opts?.courseId) return `https://course.sjtu.plus/course/${opts.courseId}`;
  if (opts?.teacherId) return `https://course.sjtu.plus/teacher/${opts.teacherId}`;
  if (opts?.searchQuery?.trim()) {
    return `https://course.sjtu.plus/search?q=${encodeURIComponent(opts.searchQuery.trim())}`;
  }
  return "https://course.sjtu.plus";
}

function CommunityKeyConnectBody({
  site,
  contextLabel,
  onConnected,
  onOpenSettings,
  compact = false,
}: {
  site: string;
  contextLabel?: string;
  onConnected?: () => void;
  onOpenSettings?: () => void;
  compact?: boolean;
}) {
  const queryClient = useQueryClient();
  const viewSignal = useViewSignal();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [hasInput, setHasInput] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [slowHint, setSlowHint] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const desktop = isTauriRuntime();

  React.useEffect(() => {
    if (!busy) {
      setSlowHint(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowHint(true), 2500);
    return () => window.clearTimeout(timer);
  }, [busy]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = inputRef.current?.value.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.saveJcourseKey(trimmed, viewSignal.current);
      if (viewSignal.current?.aborted) return;
      if (!res.valid) {
        setError(res.message || "个人访问码校验未通过，请确认复制完整后重试。");
        return;
      }
      if (inputRef.current) inputRef.current.value = "";
      setHasInput(false);
      if (desktop) refreshCommunityQueries(queryClient);
      await queryClient.invalidateQueries({ queryKey: ["app-status"] });
      onConnected?.();
    } catch (err) {
      if (!viewSignal.current?.aborted) setError(extractErrorMessage(err));
    } finally {
      if (!viewSignal.current?.aborted) setBusy(false);
    }
  };

  return (
    <div className={cn("space-y-3.5", compact && "space-y-3")}>
      <p className="text-xs leading-relaxed text-secondary">
        {contextLabel ? `${contextLabel}来自交大选课社区。` : ""}
        用你自己的社区访问码实时查询，排课和查撞课无需连接。
      </p>

      {/* 3 crisp, factually accurate privacy guarantees */}
      <div className="grid grid-cols-1 gap-1.5 rounded-xl border border-border bg-surface-subtle/45 p-3 text-xs">
        <div className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" />
          <span className="text-secondary leading-relaxed">
            <strong className="font-medium text-foreground">无需交大 jAccount 密码</strong>
            ：不接触教务账号与密码
          </span>
        </div>
        <div className="flex items-start gap-2">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" />
          <span className="text-secondary leading-relaxed">
            <strong className="font-medium text-foreground">仅保存在当前设备</strong>
            ：{desktop ? "存入本机钥匙串" : "仅存本机浏览器"}，不上传，随时可清除
          </span>
        </div>
        <div className="flex items-start gap-2">
          <Eye className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" />
          <span className="text-secondary leading-relaxed">
            <strong className="font-medium text-foreground">只读看评分，不代操作</strong>
            ：仅查评分与评价，不会替你发帖或点赞
          </span>
        </div>
      </div>

      {/* 2-step in-place connect */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => openExternalSafe(JCOURSE_KEY_URL)}
          >
            <ExternalLink className="h-3.5 w-3.5 text-accent" />
            ① 前往选课社区获取个人访问码
          </Button>
          <span className="text-[11px] text-muted">
            登录后复制页面里的个人 API Key
          </span>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <KeyRound className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <Input
              ref={inputRef}
              type="password"
              autoComplete="off"
              spellCheck={false}
              readOnly={busy}
              onChange={(e) => {
                setHasInput(Boolean(e.target.value.trim()));
                if (error) setError(null);
              }}
              placeholder="② 粘贴个人访问码（API Key）"
              className="pl-8 text-xs"
            />
          </div>
          <Button type="submit" size="sm" variant="primary" disabled={busy || !hasInput}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {busy ? "验证中…" : "验证并开启"}
          </Button>
        </form>

        {busy && slowHint && (
          <div role="status" className="rounded-lg border border-border bg-surface-subtle/60 px-3 py-2 text-xs text-secondary">
            首次连接网络较慢，正在等待选课社区响应…
          </div>
        )}

        {error && (
          <div role="status" className="rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
            {error}
          </div>
        )}
      </div>

      {/* Direct fallback to original community site */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs">
        <a
          href={site}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-secondary hover:text-accent hover:underline"
          onClick={(event) => {
            if (desktop) {
              event.preventDefault();
              void openExternalSafe(site);
            }
          }}
        >
          <ExternalLink className="h-3.5 w-3.5" />
          暂不连接，前往选课社区原站查看
        </a>
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="text-[11px] text-muted hover:text-foreground cursor-pointer"
          >
            在偏好设置中管理
          </button>
        )}
      </div>
    </div>
  );
}

export function CommunityKeyGuide({
  onOpenSettings,
  onConnected,
  courseId,
  teacherId,
  searchQuery,
  contextLabel,
}: {
  onOpenSettings?: () => void;
  onConnected?: () => void;
  courseId?: number;
  teacherId?: number | null;
  searchQuery?: string;
  contextLabel?: string;
}) {
  const site = buildCommunitySiteUrl({ courseId, teacherId, searchQuery });
  return (
    <Card className="p-4 space-y-3">
      <div className="text-sm font-semibold text-foreground">
        连接选课社区，查看评分与趋势
      </div>
      <CommunityKeyConnectBody
        site={site}
        contextLabel={contextLabel}
        onConnected={onConnected}
        onOpenSettings={onOpenSettings}
        compact
      />
    </Card>
  );
}

export function CommunityKeyModal({
  open,
  onClose,
  onConnected,
  onOpenSettings,
  courseId,
  teacherId,
  searchQuery,
  contextLabel,
}: {
  open: boolean;
  onClose: () => void;
  onConnected: () => void;
  onOpenSettings?: () => void;
  courseId?: number;
  teacherId?: number | null;
  searchQuery?: string;
  contextLabel?: string;
}) {
  const site = buildCommunitySiteUrl({ courseId, teacherId, searchQuery });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="连接选课社区，查看评分与趋势"
      subtitle="粘贴个人访问码（API Key），即可在课表内实时查看评分与评价"
      maxWidth="max-w-lg"
    >
      <CommunityKeyConnectBody
        site={site}
        contextLabel={contextLabel}
        onConnected={onConnected}
        onOpenSettings={onOpenSettings}
      />
    </Modal>
  );
}
