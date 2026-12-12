import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BookOpen,
  ExternalLink,
  Loader2,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import { getAiAvailability, runKnowledgeQaAI } from '../ai/aiActions';
import type { KnowledgeQaResult } from '../ai/schemas';
import type { KnowledgeSnippet } from '../utils/knowledgeSearchEngine';

interface KnowledgeQaModalProps {
  onOpenApartment?: (apartmentId: string) => void;
  onOpenNotebook?: () => void;
  onOpenMaterials?: () => void;
  onOpenMachineCatalog?: () => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const SAMPLE_QUESTIONS = [
  'Máy KAQ-U95 lõi số 5 là lõi gì, giá bao nhiêu?',
  'Căn A2.23.08 lần trước thay gì?',
  'Lõi RO Mỹ Filmtec giá tham khảo bao nhiêu?',
  'Máy chạy liên tục không ngắt thường do nguyên nhân gì?',
];

export function KnowledgeQaModal({
  onOpenApartment,
  onOpenNotebook,
  onOpenMaterials,
  onOpenMachineCatalog,
  onClose,
  onNotify,
}: KnowledgeQaModalProps) {
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ qa: KnowledgeQaResult; citedSnippets: KnowledgeSnippet[] } | null>(
    null
  );

  const aiAvail = getAiAvailability(settings, 'knowledge_qa');

  async function handleAsk(qOverride?: string) {
    const q = (qOverride ?? question).trim();
    if (!q) return;
    if (qOverride) setQuestion(qOverride);
    if (!aiAvail.available) {
      onNotify(aiAvail.reason || 'Chưa cấu hình AI.');
      return;
    }
    setBusy(true);
    setAnswer(null);
    try {
      const res = await runKnowledgeQaAI({ question: q });
      setAnswer(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi hỏi đáp sổ tay.');
    } finally {
      setBusy(false);
    }
  }

  function handleOpenCitation(sn: KnowledgeSnippet) {
    if (sn.sourceType === 'apartment' && onOpenApartment) {
      onClose();
      onOpenApartment(sn.targetId);
    } else if (sn.sourceType === 'notebook' && onOpenNotebook) {
      onClose();
      onOpenNotebook();
    } else if (sn.sourceType === 'material' && onOpenMaterials) {
      onClose();
      onOpenMaterials();
    } else if (sn.sourceType === 'machine_product' && onOpenMachineCatalog) {
      onClose();
      onOpenMachineCatalog();
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-100">
      <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 shadow-xs">
        <div className="flex items-center gap-2">
          <BookOpen className="h-5 w-5 text-sky-600" />
          <div>
            <h2 className="text-base font-extrabold text-slate-900">Hỏi đáp Sổ tay & Kỹ thuật</h2>
            <p className="text-[11px] text-slate-500">
              Chỉ trả lời dựa trên Sổ tay, danh mục & lịch sử thật — không bịa
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl bg-slate-100 p-2 text-slate-600"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-2.5">
          <div className="flex gap-2">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleAsk();
              }}
              placeholder="Hỏi về sổ tay, giá lõi, model máy, lịch sử căn..."
              className="h-11 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm font-semibold"
            />
            <button
              type="button"
              disabled={!aiAvail.available || busy || !question.trim()}
              onClick={() => void handleAsk()}
              className="flex h-11 items-center justify-center gap-1 rounded-xl bg-sky-600 px-4 text-xs font-extrabold text-white active:bg-sky-700 disabled:opacity-45"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
              Hỏi
            </button>
          </div>
          {!aiAvail.available && (
            <p className="text-[11px] font-semibold text-rose-600">{aiAvail.reason}</p>
          )}

          <div className="flex flex-wrap gap-1.5">
            {SAMPLE_QUESTIONS.map((sq) => (
              <button
                key={sq}
                type="button"
                disabled={!aiAvail.available || busy}
                onClick={() => void handleAsk(sq)}
                className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 active:bg-sky-50 disabled:opacity-50"
              >
                {sq}
              </button>
            ))}
          </div>
        </div>

        {answer && (
          <div
            className={`rounded-2xl border p-4 space-y-3 ${
              answer.qa.found
                ? 'border-sky-200 bg-white'
                : 'border-amber-200 bg-amber-50'
            }`}
          >
            <div className="flex items-start gap-2">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-900">
                {answer.qa.answer}
              </p>
            </div>

            {answer.citedSnippets.length > 0 && (
              <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
                <p className="text-[11px] font-extrabold uppercase text-slate-500">
                  Nguồn trích dẫn trong app (bấm để mở):
                </p>
                {answer.citedSnippets.map((sn) => (
                  <button
                    key={sn.sourceKey}
                    type="button"
                    onClick={() => handleOpenCitation(sn)}
                    className="flex w-full items-start justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left active:bg-sky-50"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold text-sky-800">{sn.title}</p>
                      <p className="mt-0.5 text-[11px] text-slate-600 line-clamp-2">{sn.excerpt}</p>
                    </div>
                    <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-600" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
