'use client';

// Ô ✨ của màn MongoDB › Dữ liệu — phần riêng của Mongo cho components/AiAskBar.tsx (giao diện + cách hỏi nằm ở
// đó; ba điều đừng phá ở đầu lib/mongoAi.ts).

import AiAskBar from '../AiAskBar';
import { findMongo, type FieldInfo } from '@/lib/mongo';
import { buildSuggestQuestion, extractJson, parseAiQuery, sampleValuesText, type AiQueryMode, type MongoAiQuery } from '@/lib/mongoAi';

export interface AiQueryState {
  mode: AiQueryMode;
  filter: string;
  projection: string;
  sort: string;
  limit: number;
  pipeline: string;
}

export default function AiQueryBar({ connectionId, db, coll, fields, current, onApply, onRestore }: {
  connectionId: string;
  db: string;
  coll: string;
  fields: FieldInfo[];
  current: AiQueryState;
  /** Điền query đã kiểm vào tab đang xem (KHÔNG chạy). */
  onApply: (q: MongoAiQuery) => void;
  /** Hoàn tác: trả ô query về đúng trạng thái trước lần gợi ý gần nhất. */
  onRestore: (prev: AiQueryState) => void;
}) {
  return (
    <AiAskBar
      screen="MongoDB › Dữ liệu — gợi ý query"
      placeholder="Mô tả điều cần tìm — vd: tenant đang hoạt động, tạo trong 30 ngày qua, mới nhất trước"
      thing="field"
      sampleSource="20 document đầu"
      suggest={async (ask, { samples, askModel }) => {
        let sampleText = '';
        if (samples) {
          try {
            const r = await findMongo(connectionId, db, coll, { filter: '{}', projection: '', sort: '', limit: 20, skip: 0 });
            sampleText = sampleValuesText(r.docs);
          } catch { /* không lấy được mẫu → vẫn gợi ý được bằng tên field */ }
        }
        const prev = { ...current };
        const raw = await askModel(buildSuggestQuestion(ask, {
          db, coll, fields: fields.map((f) => ({ path: f.path, type: f.type })), samples: sampleText, current,
        }));
        const q = parseAiQuery(extractJson(raw));
        onApply(q);
        return { what: q.mode === 'aggregate' ? 'pipeline (Aggregate)' : 'filter (Find)', note: q.note, undo: () => onRestore(prev) };
      }}
    />
  );
}
