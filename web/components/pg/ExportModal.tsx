'use client';

// 📡 Gửi webhook (Tìm nhanh + ô SQL) và xuất Excel (Tìm nhanh). Webhook lấy cả kết quả trong một lần chạy bằng cursor
// phía server (PgWebhookModal ở cuối file); phần dưới đây nói về đường Excel.
//
// Xuất kết quả PG quick-find ra .xlsx — dùng hộp thoại chung (components/export/ExportDialog: khai cột, cột thời gian
// theo pattern, nối cột từ bảng/index khác, lưu cấu hình).
//
// Chạy lại CHÍNH mệnh đề WHERE đã tham số hoá, lật từng trang (200 dòng/trang), chỉ SELECT các cột được nhắc tới.
// Cột jsonb chứa mảng object khai được dạng "deviceInfos.deviceId" (xem collectByPath ở lib/mongoReport).
//
// PHÂN TRANG: vẫn LIMIT/OFFSET — quick-find PG chưa có khoá sort ổn định để đi keyset.

import { pgQuickFind, pgQuickCount, pgExportRows, pgExportCount, type PgExportSource, type PgQuickEntry, type PgSortKey } from '@/lib/pg';
import { runExport, parseRows } from '../export/exportRun';
import ExportDialog from '../export/ExportDialog';
import WebhookDialog from '../export/webhook/WebhookDialog';

const PAGE = 200;

export interface ExportModalProps {
  connectionId: string;
  db: string;
  schema: string;
  table: string;
  /** Điều kiện của lần chạy đang xuất (tham số hoá ở server). */
  entries: PgQuickEntry[];
  /** Sort của LẦN CHẠY vừa rồi — file xuất cùng thứ tự bảng đang nhìn. */
  sort?: PgSortKey[];
  sortSummary?: string;
  querySummary: string;
  /** Gợi ý cột (từ information_schema). */
  fieldSuggestions: string[];
  defaultTitle: string;
  onClose: () => void;
  onDone: (rows: number, filename: string) => void;
}

export default function ExportModal(props: ExportModalProps) {
  const { connectionId, db, schema, table, entries, sort } = props;
  return (
    <ExportDialog
      target={`${db}.${schema}.${table}`}
      querySummary={props.querySummary}
      sortSummary={props.sortSummary}
      fieldSuggestions={props.fieldSuggestions}
      defaultTitle={props.defaultTitle}
      placeholder="column (vd. created_at)"
      allowJoin
      joinDefaults={{ connectionId, kind: 'pg', db }}
      countRows={async () => (await pgQuickCount(connectionId, db, { schema, table, entries })).count}
      fetchRows={({ paths, max, onProgress }) =>
        runExport<number>({
          max,
          onProgress,
          fetchPage: async (offset) => {
            const at = offset ?? 0;
            // Cột jsonb khai dạng "doc.field" → SELECT vẫn phải lấy cột GỐC ("doc"); `paths` đã là field cấp 1.
            const page = await pgQuickFind(connectionId, db, {
              schema, table, entries, limit: PAGE, offset: at, columns: paths.length ? paths : undefined, sort: sort?.length ? sort : undefined,
            });
            return { rows: parseRows(page.rows), next: page.hasMore ? at + PAGE : null };
          },
        })}
      onClose={props.onClose}
      onDone={props.onDone}
    />
  );
}

export interface PgWebhookModalProps {
  connectionId: string;
  db: string;
  /** Nguồn hiển thị, cũng là khoá nhớ cấu hình: "db.schema.table". */
  target: string;
  source: PgExportSource;
  querySummary: string;
  /** Câu người dùng gõ (còn `{{biến}}`) — để đề nghị nối dữ liệu từ biến. */
  queryText?: string;
  /** Tên biến của chính tab đang gửi. */
  selfVar?: string;
  /** Số dòng của lần chạy vừa rồi, khi biết chắc là đủ — khỏi đếm lại. */
  knownCount?: number;
  /** Lưu ý về phạm vi dữ liệu, hiện cạnh nút Tiếp tục. */
  scopeNote?: string;
  fieldSuggestions: string[];
  onClose: () => void;
}

export function PgWebhookModal(props: PgWebhookModalProps) {
  const { connectionId, db, source, knownCount } = props;
  return (
    <WebhookDialog
      target={props.target}
      querySummary={props.querySummary}
      scopeNote={props.scopeNote}
      fieldSuggestions={props.fieldSuggestions}
      defaultTitle={props.target}
      allowExplode
      allowJoin
      queryText={props.queryText}
      selfVar={props.selfVar}
      joinDefaults={{ connectionId, kind: 'pg', db }}
      countRows={async () => knownCount ?? (await pgExportCount(connectionId, db, source)).count}
      fetchRows={async ({ max, onProgress }) => {
        const r = await pgExportRows(connectionId, db, source, max);
        const rows = parseRows(r.rows);
        onProgress(rows.length);
        return { rows, capped: r.capped };
      }}
      onClose={props.onClose}
      onDone={() => {}}
    />
  );
}
