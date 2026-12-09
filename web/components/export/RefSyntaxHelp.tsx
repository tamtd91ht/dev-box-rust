'use client';

// Tooltip "Dùng dữ liệu tab / biến khác — viết thế nào?": ba chỗ, ba cách viết, kèm ví dụ theo ĐÚNG các phép nối
// đang khai. Dùng chung ở khung nối (JoinEditor) và khung hàm của cột (ColumnMapper › FillEditor).

import HelpTip from '../HelpTip';
import type { JoinRefInfo } from '@/lib/exportRefs';

export default function RefSyntaxHelp({ joins = [], label = '📖 Viết tham chiếu thế nào?' }: { joins?: JoinRefInfo[]; label?: string }) {
  const ex = joins[0];
  const a = ex?.alias ?? 'thread';
  const src = ex?.label ?? 'tab @zaloapi_threads';
  return (
    <HelpTip label={label} title="Dùng dữ liệu của tab / biến / bảng khác — viết thế nào?" width={640}>
      <p>Ba chỗ dùng <b>ba cách viết khác nhau</b> — viết nhầm chỗ là lỗi hay gặp nhất:</p>
      <table className="qv-syntax"><tbody>
        <tr><td><b>Ô query</b><br /><small>filter Mongo · body ES · SQL</small></td>
          <td><code>{'{{@tên_tab.field}}'}</code> · <code>{'{{q1.field}}'}</code><br />
            <small>vd. <code>{'{"threadId": {"$in": {{@zaloapi_threads.threadId}}}}'}</code> — lọc theo kết quả tab khác</small></td></tr>
        <tr><td><b>Field code của cột xuất</b></td>
          <td><code>~tên_ngắn.field</code><br /><small>vd. <code>~{a}.name</code> — một cột lấy thẳng field của {src}</small></td></tr>
        <tr><td><b>Hàm của cột</b> (ƒ)</td>
          <td><code>~tên_ngắn.field</code> (không có <code>{'{{ }}'}</code>, không có <code>@</code>)<br />
            <small>vd. <code>if (~{a}.name != null) return ~{a}.name; return threadId;</code></small></td></tr>
      </tbody></table>
      <p><b>“Tên ngắn”</b> là ô <i>Tên ngắn</i> trong khung nối bên dưới — <b>không phải tên tab / tên biến</b>. Muốn dùng tab 2 trong
        file xuất của tab 1:</p>
      <ol className="qv-notes">
        <li>Bấm <b>🔗</b> ở cột khoá (vd. <code>tenantId</code>) → ô “Tra trong” chọn tab 2. Hoặc chọn tab 2 ở “+ Lấy cột từ biến / tab…”.</li>
        <li>Ghép khoá hai bên (vd. <code>tenantId</code> = <code>_id</code>) — dòng “Thử trên 20 dòng đầu” phải ra xanh.</li>
        <li>Chọn field + <b>✓ Áp dụng</b> (không cần hàm), hoặc dùng <code>~tên_ngắn.field</code> trong field code / hàm.</li>
      </ol>
      {joins.length > 0 && (
        <>
          <p><b>Đang nối trong file này:</b></p>
          <ul className="qv-notes">
            {joins.map((j) => <li key={j.alias}><code>~{j.alias}.…</code> = {j.label}</li>)}
          </ul>
        </>
      )}
      <ul className="qv-notes">
        <li>Mỗi dòng của file lấy <b>bản ghi khớp đầu tiên</b>; không khớp thì <code>~{a}.x</code> là <code>null</code>. Cần mọi bản ghi: <code>all.{a}</code> (mảng).</li>
        <li>Field của chính dòng đang xuất viết tên trần: <code>threadId</code>, <code>profile.phone</code>.</li>
      </ul>
    </HelpTip>
  );
}
