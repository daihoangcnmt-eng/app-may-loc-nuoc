import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Check, Copy, Home, RotateCcw } from 'lucide-react';
import { APP_VERSION_LABEL } from '../utils/appVersion';
import { formatFriendlyErrorVN } from '../utils/friendlyError';

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string | number;
  screenName?: string;
  onGoHome?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorDetail: string;
  copied: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    errorDetail: '',
    copied: false,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    const friendly = formatFriendlyErrorVN(
      error,
      'Màn hình này vừa gặp sự cố bất ngờ. Dữ liệu của bạn vẫn an toàn.'
    );
    const detail = [
      `Phiên bản: ${APP_VERSION_LABEL}`,
      `Thời điểm: ${new Date().toISOString()}`,
      `Lỗi: ${error?.name || 'Error'}: ${error?.message || String(error)}`,
      error?.stack ? `Chi tiết:\n${error.stack.slice(0, 1200)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    return {
      hasError: true,
      errorMessage: friendly,
      errorDetail: detail,
      copied: false,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const componentStack = info?.componentStack ? `\nComponent:${info.componentStack.slice(0, 800)}` : '';
    this.setState((prev) => ({
      errorDetail: `${prev.errorDetail}${componentStack}`,
    }));
    // Vẫn giữ log console để hỗ trợ chẩn đoán khi cần
    console.error('[ErrorBoundary]', error, info);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '', errorDetail: '', copied: false });
    }
  }

  private handleCopyDetail = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(this.state.errorDetail);
      } else {
        const ta = document.createElement('textarea');
        ta.value = this.state.errorDetail;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 2500);
    } catch {
      // ignore clipboard errors
    }
  };

  private handleReload = () => {
    this.setState({ hasError: false, errorMessage: '', errorDetail: '', copied: false });
    window.location.reload();
  };

  private handleGoHome = () => {
    this.setState({ hasError: false, errorMessage: '', errorDetail: '', copied: false });
    this.props.onGoHome?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="mx-auto my-4 max-w-md rounded-3xl border border-rose-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-100 text-rose-600">
            <AlertTriangle className="h-6 w-6" />
          </span>
          <div>
            <h2 className="text-base font-extrabold text-slate-900">
              Có lỗi ở màn này{this.props.screenName ? ` (${this.props.screenName})` : ''}
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-600">
              {this.state.errorMessage || 'Dữ liệu của bạn vẫn an toàn. Hãy thử quay về Hôm nay hoặc tải lại trang.'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          {this.props.onGoHome && (
            <button
              type="button"
              onClick={this.handleGoHome}
              className="flex min-h-11 items-center justify-center gap-1.5 rounded-2xl bg-sky-600 px-3 py-2.5 text-sm font-extrabold text-white active:bg-sky-700"
            >
              <Home className="h-4 w-4 shrink-0" />
              Về Hôm nay
            </button>
          )}
          <button
            type="button"
            onClick={this.handleReload}
            className={`flex min-h-11 items-center justify-center gap-1.5 rounded-2xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-bold text-slate-800 active:bg-slate-100 ${
              this.props.onGoHome ? '' : 'col-span-2'
            }`}
          >
            <RotateCcw className="h-4 w-4 shrink-0" />
            Tải lại
          </button>
        </div>

        <button
          type="button"
          onClick={() => void this.handleCopyDetail()}
          className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold text-slate-700 active:bg-slate-100"
        >
          {this.state.copied ? (
            <>
              <Check className="h-4 w-4 text-emerald-600" />
              Đã chép chi tiết lỗi
            </>
          ) : (
            <>
              <Copy className="h-4 w-4" />
              Chép chi tiết lỗi
            </>
          )}
        </button>
      </div>
    );
  }
}
