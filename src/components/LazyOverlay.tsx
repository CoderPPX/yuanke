import { Component, Suspense, type ReactNode } from "react";
import {
  checkWebVersion,
  isChunkLoadError,
  notifyWebUpdateAvailable,
} from "@/lib/webVersionCheck";

interface LazyRegionProps {
  children: ReactNode;
  fallback: ReactNode;
  overlay?: boolean;
  onClose?: () => void;
}

interface LazyRegionState {
  failed: boolean;
  newVersionConfirmed: boolean;
}

export class LazyRegion extends Component<LazyRegionProps, LazyRegionState> {
  state: LazyRegionState = {
    failed: false,
    newVersionConfirmed: false,
  };

  private mounted = false;

  componentDidMount() {
    this.mounted = true;
  }

  componentWillUnmount() {
    this.mounted = false;
  }

  static getDerivedStateFromError(): Partial<LazyRegionState> {
    return {
      failed: true,
    };
  }

  componentDidCatch(error: unknown) {
    if (!isChunkLoadError(error)) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const buildId = typeof __APP_BUILD_ID__ === "string" ? __APP_BUILD_ID__ : "";
    if (!buildId) return;
    void checkWebVersion(buildId).then((res) => {
      if (res === "available") {
        notifyWebUpdateAvailable();
        if (this.mounted) this.setState({ newVersionConfirmed: true });
      }
    });
  }

  private handleDismiss = () => {
    this.setState({ failed: false, newVersionConfirmed: false });
    this.props.onClose?.();
  };

  render() {
    if (this.state.failed) {
      const showNewVersion = this.state.newVersionConfirmed;
      return (
        <div
          className={
            this.props.overlay
              ? "fixed inset-0 z-50 grid place-items-center bg-black/35 p-4"
              : ""
          }
          onMouseDown={(e) => {
            if (this.props.overlay && e.target === e.currentTarget && this.props.onClose) {
              this.handleDismiss();
            }
          }}
        >
          <div
            role="alert"
            className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 text-sm shadow-xl"
          >
            <p className="font-semibold text-foreground">
              {showNewVersion ? "源课刚发布了新版本" : "这部分内容暂时打不开"}
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-secondary">
              {showNewVersion
                ? "你的课表方案和已选数据都已安全保存在本地。点击「立即刷新」即可打开新版功能。"
                : "请检查网络连接后刷新页面，你的课表与已选数据都已保存在本地。"}
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              {this.props.onClose && (
                <button
                  type="button"
                  onClick={this.handleDismiss}
                  className="rounded-lg border border-border bg-surface-subtle px-3 py-1.5 text-xs font-medium text-secondary hover:text-foreground cursor-pointer transition-colors"
                >
                  稍后再说
                </button>
              )}
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover cursor-pointer transition-colors"
              >
                立即刷新
              </button>
            </div>
          </div>
        </div>
      );
    }
    return <Suspense fallback={this.props.fallback}>{this.props.children}</Suspense>;
  }
}

export function LazyOverlay({
  children,
  onClose,
}: {
  children: ReactNode;
  onClose?: () => void;
}) {
  return (
    <LazyRegion
      overlay
      onClose={onClose}
      fallback={
        <div role="status" className="fixed inset-0 z-50 grid place-items-center bg-black/15">
          <span className="rounded-xl bg-surface px-4 py-3 text-sm text-secondary shadow-sm">
            正在打开…
          </span>
        </div>
      }
    >
      {children}
    </LazyRegion>
  );
}
