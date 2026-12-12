import type {
  Apartment,
  Contact,
  Job,
  Machine,
  MachineProduct,
  Material,
  NotebookEntry,
  TroubleshootingLog,
} from '../types/models.ts';
import { MACHINE_MODEL_PRESETS } from '../data/machinePresets.ts';
import { formatDateVN, formatMoney } from './format.ts';
import { stripVietnameseAccents } from './templatesNotebookLogic.ts';

export type KnowledgeSourceType =
  | 'notebook'
  | 'troubleshooting'
  | 'material'
  | 'machine_product'
  | 'apartment';

export interface KnowledgeSnippet {
  sourceKey: string; // Ví dụ: "notebook:<id>", "apartment:<id>", "material:<id>"
  sourceType: KnowledgeSourceType;
  targetId: string;
  title: string;
  excerpt: string;
  score: number;
}

const STOP_WORDS = new Set([
  'la',
  'gi',
  'bao',
  'nhieu',
  'may',
  'can',
  'cho',
  'hoi',
  'cua',
  'co',
  'khong',
  'nhung',
  'nao',
  'lan',
  'truoc',
  'thay',
  'gia',
  'tien',
  'trong',
  'voi',
  'va',
  'thi',
  'bi',
  'cai',
  'bo',
  'loi',
]);

function extractQueryTokens(question: string): string[] {
  const clean = stripVietnameseAccents(question)
    .toLowerCase()
    .replace(/[^a-z0-9.\s-]+/g, ' ');
  const parts = clean.split(/\s+/).filter((t) => t.length >= 2);
  const meaningful = parts.filter((t) => !STOP_WORDS.has(t));
  return meaningful.length > 0 ? meaningful : parts;
}

function scoreTextMatch(haystackRaw: string, tokens: string[], fullQueryClean: string): number {
  const hay = stripVietnameseAccents(haystackRaw).toLowerCase();
  const hayCompact = hay.replace(/[\s.\-_]+/g, '');
  let score = 0;

  for (const tok of tokens) {
    const tokCompact = tok.replace(/[\s.\-_]+/g, '');
    if (hay.includes(tok)) {
      score += tok.length >= 4 ? 15 : 8;
    } else if (tokCompact.length >= 2 && hayCompact.includes(tokCompact)) {
      score += 12;
    }
  }
  if (fullQueryClean.length >= 4 && hay.includes(fullQueryClean)) {
    score += 25;
  }
  return score;
}

/**
 * Tìm kiếm CHÍNH XÁC các mục có thật trong Sổ tay, Sổ tay sự cố, Vật tư, Máy bán, và Lịch sử căn hộ
 * để cung cấp làm căn cứ cho AI trả lời (tuyệt đối không bịa ngoài danh sách này!).
 */
export function retrieveKnowledgeSnippets(params: {
  question: string;
  notebook: NotebookEntry[];
  troubleshootingLogs: TroubleshootingLog[];
  materials: Material[];
  machineProducts: MachineProduct[];
  apartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  jobs: Job[];
  limit?: number;
}): KnowledgeSnippet[] {
  const qClean = stripVietnameseAccents(params.question).toLowerCase().trim();
  if (!qClean) return [];
  const tokens = extractQueryTokens(params.question);
  if (tokens.length === 0) return [];

  const snippets: KnowledgeSnippet[] = [];

  // 1. Sổ tay
  for (const n of params.notebook) {
    if (n.deleted) continue;
    const text = `${n.title} ${n.content}`;
    const score = scoreTextMatch(text, tokens, qClean);
    if (score > 0) {
      snippets.push({
        sourceKey: `notebook:${n.id}`,
        sourceType: 'notebook',
        targetId: n.id,
        title: `Sổ tay: ${n.title}`,
        excerpt: n.content.slice(0, 320),
        score: score + 4,
      });
    }
  }

  // 2. Sổ tay sự cố (6B)
  for (const t of params.troubleshootingLogs) {
    if (t.deleted) continue;
    const text = `${t.brand || ''} ${t.model || ''} ${(t.symptoms ?? []).join(' ')} ${t.actualCause} ${t.resolution || ''} ${(t.materialsUsed ?? []).join(' ')}`;
    const score = scoreTextMatch(text, tokens, qClean);
    if (score > 0) {
      snippets.push({
        sourceKey: `trouble:${t.id}`,
        sourceType: 'troubleshooting',
        targetId: t.id,
        title: `Sổ tay sự cố (${formatDateVN(t.date)}): ${[t.brand, t.model].filter(Boolean).join(' ') || 'Máy RO'}`,
        excerpt: `Triệu chứng: ${(t.symptoms ?? []).join(', ')} | Nguyên nhân: ${t.actualCause}${t.materialsUsed?.length ? ` | Vật tư: ${t.materialsUsed.join(', ')}` : ''}`,
        score: score + 3,
      });
    }
  }

  // 3. Danh mục vật tư
  for (const m of params.materials) {
    if (m.deleted || !m.active) continue;
    const text = `${m.name} ${m.group} ${m.notes || ''}`;
    const score = scoreTextMatch(text, tokens, qClean);
    if (score > 0) {
      snippets.push({
        sourceKey: `material:${m.id}`,
        sourceType: 'material',
        targetId: m.id,
        title: `Vật tư: ${m.name}`,
        excerpt: `Giá tham khảo: ${formatMoney(m.refPrice)} | Giá nhập: ${formatMoney(m.importPrice)}${m.notes ? ` | Ghi chú: ${m.notes}` : ''}`,
        score,
      });
    }
  }

  // 4. Danh mục Máy bán + Presets
  for (const p of params.machineProducts) {
    if (p.deleted) continue;
    const text = `${p.brand} ${p.model} ${p.fullName} ${p.specs || ''} ${p.notes || ''}`;
    const score = scoreTextMatch(text, tokens, qClean);
    if (score > 0) {
      snippets.push({
        sourceKey: `product:${p.id}`,
        sourceType: 'machine_product',
        targetId: p.id,
        title: `Máy bán: ${p.brand} ${p.model}`,
        excerpt: `Giá bán: ${formatMoney(p.sellingPrice)} | Số lõi: ${p.coreCount ?? '?'} | Bảo hành: ${p.warranty || '—'} | Thông số: ${p.specs || '—'}`,
        score: score + 2,
      });
    }
  }

  // Nếu hỏi đúng model trong preset mà chưa có trong machineProducts
  for (const pr of MACHINE_MODEL_PRESETS) {
    const score = scoreTextMatch(`${pr.brand} ${pr.model}`, tokens, qClean);
    if (score >= 12 && !snippets.some((s) => s.title.toLowerCase().includes(pr.model.toLowerCase()))) {
      snippets.push({
        sourceKey: `preset:${pr.model}`,
        sourceType: 'machine_product',
        targetId: pr.model,
        title: `Thông số model: ${pr.brand} ${pr.model}`,
        excerpt: `Hãng ${pr.brand}, model ${pr.model}, loại ${pr.machineType}, số lõi mặc định: ${pr.coreCount ?? '?'}`,
        score,
      });
    }
  }

  // 5. Lịch sử căn hộ & máy
  const ctMap = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const jobsByApt = new Map<string, Job[]>();
  for (const j of params.jobs) {
    if (j.deleted || j.status === 'huy') continue;
    const list = jobsByApt.get(j.apartmentId) ?? [];
    list.push(j);
    jobsByApt.set(j.apartmentId, list);
  }
  const macsByApt = new Map<string, Machine[]>();
  for (const m of params.machines) {
    if (m.deleted) continue;
    const list = macsByApt.get(m.apartmentId) ?? [];
    list.push(m);
    macsByApt.set(m.apartmentId, list);
  }

  for (const apt of params.apartments) {
    if (apt.deleted) continue;
    const owner = apt.ownerContactId ? ctMap.get(apt.ownerContactId) : undefined;
    const tenant = apt.currentTenantContactId ? ctMap.get(apt.currentTenantContactId) : undefined;
    const aptMacs = macsByApt.get(apt.id) ?? [];
    const headerText = `${apt.normalizedUnitCode} ${apt.unitCode} ${apt.project} ${owner?.name || ''} ${tenant?.name || ''}`;
    const score = scoreTextMatch(headerText, tokens, qClean);
    if (score >= 8) {
      const aptJobs = (jobsByApt.get(apt.id) ?? [])
        .sort((a, b) => (b.executionDate || b.contactDate || '').localeCompare(a.executionDate || a.contactDate || ''))
        .slice(0, 4);
      const jobSummary =
        aptJobs.length > 0
          ? aptJobs
              .map(
                (j) =>
                  `[${formatDateVN(j.executionDate || j.contactDate)}] ${(j.items ?? []).map((i) => `${i.name} x${i.quantity}`).join(', ') || j.coreGroupsReplaced?.join(', ') || j.notes || 'Bảo trì'} (${formatMoney(j.collectedAmount)})`
              )
              .join(' ; ')
          : 'Chưa có lịch sử làm việc';
      const macSummary = aptMacs.map((m) => `${m.brand} ${m.model}`.trim()).join(', ') || 'Chưa rõ máy';

      snippets.push({
        sourceKey: `apartment:${apt.id}`,
        sourceType: 'apartment',
        targetId: apt.id,
        title: `Căn ${apt.normalizedUnitCode || apt.unitCode || apt.detailAddress} (${apt.project})`,
        excerpt: `Khách: ${tenant?.name || owner?.name || '—'} | Máy: ${macSummary} | Lịch sử gần nhất: ${jobSummary}`,
        score: score + 5,
      });
    }
  }

  return snippets.sort((a, b) => b.score - a.score).slice(0, params.limit ?? 8);
}
