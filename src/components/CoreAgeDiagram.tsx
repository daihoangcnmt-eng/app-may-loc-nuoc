import type { CoreGroup } from '../types/models';
import type { BaseDateSource } from '../utils/dueEngine';
import type { CoreAgeBar, CoreAgeColor } from '../utils/visualHistoryEngine';

interface CoreAgeDiagramProps {
  bars: CoreAgeBar[];
  /** Chế độ chữ lớn dùng trong "Cho khách xem" (ẩn nguồn mốc kỹ thuật & nút Nhập mốc) */
  largeMode?: boolean;
  onEditMilestone?: (coreGroup: CoreGroup) => void;
}

const SOURCE_LABEL: Record<BaseDateSource, string> = {
  job: 'Qua mình',
  external: 'Người khác (ước tính)',
  purchase: 'Ngày mua (ước tính)',
  none: 'Chưa có mốc',
};

const BAR_STYLES: Record<
  CoreAgeColor,
  { badge: string; fill: string; track: string }
> = {
  green: {
    badge: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    fill: 'bg-emerald-500',
    track: 'bg-emerald-100/70',
  },
  yellow: {
    badge: 'bg-amber-100 text-amber-900 border-amber-300',
    fill: 'bg-amber-500',
    track: 'bg-amber-100/70',
  },
  red: {
    badge: 'bg-rose-100 text-rose-800 border-rose-300',
    fill: 'bg-rose-500',
    track: 'bg-rose-100/70',
  },
  gray: {
    badge: 'bg-slate-100 text-slate-600 border-slate-200',
    fill: 'bg-slate-300',
    track: 'bg-slate-100',
  },
};

export function CoreAgeDiagram({
  bars,
  largeMode = false,
  onEditMilestone,
}: CoreAgeDiagramProps) {
  return (
    <div className={largeMode ? 'space-y-3.5' : 'space-y-2.5'}>
      {bars.map((bar) => {
        const style = BAR_STYLES[bar.statusColor];
        return (
          <div
            key={bar.coreGroup}
            className={`rounded-2xl border border-slate-200 bg-white ${
              largeMode ? 'p-4 space-y-2.5' : 'p-3 space-y-2'
            }`}
          >
            {/* Dòng tiêu đề nhóm lõi + chu kỳ + badge Còn/Quá X ngày */}
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div
                  className={`font-extrabold text-slate-900 ${
                    largeMode ? 'text-lg leading-tight' : 'text-sm'
                  }`}
                >
                  {bar.label}
                </div>
                <div
                  className={`text-slate-500 ${
                    largeMode ? 'text-sm mt-0.5' : 'text-[11px]'
                  }`}
                >
                  Chu kỳ {bar.cycleMonths} tháng
                  {bar.historyDots.length > 0
                    ? ` • ${bar.historyDots.length} mốc ghi nhận`
                    : ''}
                </div>
              </div>
              <span
                className={`shrink-0 rounded-full border font-extrabold ${style.badge} ${
                  largeMode ? 'px-3 py-1 text-sm' : 'px-2.5 py-0.5 text-[11px]'
                }`}
              >
                {bar.statusText}
              </span>
            </div>

            {/* Thanh tiến độ tuổi lõi + chấm đánh dấu lịch sử các lần đã thay */}
            <div className="space-y-1.5">
              <div
                className={`relative w-full overflow-visible rounded-full ${style.track} ${
                  largeMode ? 'h-4' : 'h-3'
                }`}
                aria-label={`${bar.label}: ${bar.statusText} (${bar.progressPercent}%)`}
              >
                <div
                  style={{ width: `${bar.progressPercent}%` }}
                  className={`h-full rounded-full transition-all ${style.fill}`}
                />
                {bar.historyDots.map((dot, idx) => (
                  <span
                    key={`${dot.dateISO}_${idx}`}
                    style={{ left: `${dot.positionPercent}%` }}
                    title={`${dot.dateLabel} (${SOURCE_LABEL[dot.source]})`}
                    className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-slate-900 ${
                      dot.source === 'job' ? 'bg-slate-900' : 'bg-white'
                    } ${largeMode ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5'}`}
                  />
                ))}
              </div>

              {/* Chip ngày các lần đã thay (tối đa 4 mốc gần nhất) */}
              {bar.historyDots.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`font-semibold text-slate-400 ${
                      largeMode ? 'text-xs' : 'text-[10px]'
                    }`}
                  >
                    Các lần thay:
                  </span>
                  {bar.historyDots.slice(-4).map((dot, idx) => (
                    <span
                      key={`${dot.dateISO}_lbl_${idx}`}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold ${
                        dot.source === 'job'
                          ? 'border-slate-300 bg-slate-100 text-slate-800'
                          : 'border-dashed border-slate-300 bg-white text-slate-600'
                      } ${largeMode ? 'text-xs' : 'text-[10px]'}`}
                    >
                      <span
                        className={`inline-block rounded-full border border-slate-800 ${
                          dot.source === 'job' ? 'bg-slate-800' : 'bg-white'
                        } ${largeMode ? 'h-2 w-2' : 'h-1.5 w-1.5'}`}
                      />
                      {dot.dateLabel}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Mốc gần nhất & Hạn tiếp theo (lấy ĐÚNG từ dueEngine) */}
            <div
              className={`grid grid-cols-2 gap-x-2 gap-y-0.5 text-slate-600 ${
                largeMode ? 'text-sm pt-0.5' : 'text-xs'
              }`}
            >
              <div>
                Gần nhất:{' '}
                <strong className="text-slate-900">{bar.baseDateLabel}</strong>
              </div>
              <div className="text-right">
                Hạn tiếp theo:{' '}
                <strong className="text-slate-900">{bar.dueDateLabel}</strong>
              </div>
            </div>

            {!largeMode && onEditMilestone && (
              <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-1.5">
                <span className="text-[11px] text-slate-500">
                  Nguồn mốc:{' '}
                  <strong className="text-slate-700">
                    {SOURCE_LABEL[bar.evaluation.baseSource]}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => onEditMilestone(bar.coreGroup)}
                  className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-bold text-sky-700 active:bg-sky-100"
                >
                  Nhập mốc
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
