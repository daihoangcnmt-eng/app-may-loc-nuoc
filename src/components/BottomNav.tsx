import { BarChart3, Building2, CalendarCheck2, Menu, Plus } from 'lucide-react';

export type TabKey = 'today' | 'apartments' | 'new_job' | 'stats' | 'more';

interface BottomNavProps {
  activeTab: TabKey;
  onChange: (tab: TabKey) => void;
  reviewBadge?: number;
}

export function BottomNav({ activeTab, onChange, reviewBadge = 0 }: BottomNavProps) {
  const items: Array<{ key: TabKey; label: string; icon: typeof CalendarCheck2; isPrimary?: boolean }> = [
    { key: 'today', label: 'Hôm nay', icon: CalendarCheck2 },
    { key: 'apartments', label: 'Căn hộ', icon: Building2 },
    { key: 'new_job', label: 'Tạo việc', icon: Plus, isPrimary: true },
    { key: 'stats', label: 'Thống kê', icon: BarChart3 },
    { key: 'more', label: 'Thêm', icon: Menu },
  ];

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur safe-bottom">
      <div className="mx-auto grid max-w-md grid-cols-5 items-end px-1 pt-1.5">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.key;

          if (item.isPrimary) {
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onChange(item.key)}
                className="flex flex-col items-center justify-center pb-1 focus:outline-none"
                aria-label="Tạo việc mới"
              >
                <span
                  className={`flex h-12 w-12 -mt-5 items-center justify-center rounded-2xl shadow-lg transition-transform active:scale-95 ${
                    isActive
                      ? 'bg-sky-700 text-white ring-4 ring-sky-100'
                      : 'bg-sky-600 text-white hover:bg-sky-700'
                  }`}
                >
                  <Icon className="h-7 w-7 stroke-[2.5]" />
                </span>
                <span
                  className={`mt-1 whitespace-nowrap text-[11px] font-semibold ${
                    isActive ? 'text-sky-700' : 'text-slate-600'
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          }

          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onChange(item.key)}
              className={`relative flex min-h-[52px] flex-col items-center justify-center rounded-xl px-1 py-1 transition-colors active:bg-slate-100 ${
                isActive ? 'text-sky-700' : 'text-slate-500'
              }`}
            >
              <Icon className={`h-6 w-6 ${isActive ? 'stroke-[2.4]' : 'stroke-[1.9]'}`} />
              <span className={`mt-0.5 whitespace-nowrap text-[11px] ${isActive ? 'font-bold' : 'font-medium'}`}>
                {item.label}
              </span>
              {item.key === 'more' && reviewBadge > 0 && (
                <span className="absolute right-2.5 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-white">
                  {reviewBadge > 99 ? '99+' : reviewBadge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
