'use client';

// Tab con TEAM (trong tab Công việc): dashboard CAM KẾT của cả team trên một trục
// thời gian — mỗi người một hàng — để trước khi nhận việc mới biết ngay có đụng cam
// kết nào không.
//
//   · Đơn vị là CAM KẾT (người × dự án × mốc), không phải task hằng ngày: 'việc có
//     mốc' (ngày công + hạn), 'chỉ có hạn' (deadline, không ước ngày công — không tính
//     tải) hoặc 'sprint' (% thời gian suốt một khoảng).
//   · Mỗi hàng: dải TẢI THEO TUẦN ở trên (so với sức chứa đã trừ dự phòng cho việc
//     chen ngang), bên dưới là các thanh cam kết; ◆ = hạn.
//   · Cảnh báo tính ở lib/workTeamCore: quá hạn, dự báo trễ, tuần quá tải, mốc dồn.
//   · Bấm tên người → ngăn chi tiết (cảnh báo bằng chữ + cam kết gom theo dự án —
//     cũng là "bảng số liệu" của biểu đồ). Bấm thanh → sửa. Bấm đúp vào khoảng
//     trống của một người → thêm cam kết bắt đầu từ ngày đó.
//
// Ba đường đưa việc vào: "＋ Thêm công việc" (nhập tay), "🤖 Giao việc" (gõ đoạn chữ,
// trợ lý AI tách thành việc cho từng người — xem TeamAssignModal) và "🎯 Đồng bộ Trọng
// tâm" (Nhiệm vụ trọng tâm → việc chỉ có hạn). Đồng bộ Jira, quét nhóm Zalo là các
// bước sau — xem CHANGELOG.
//
// Lưu: Mongo nếu tab Công việc đã cấu hình, không thì file local (lib/workTeam).

import { useCallback, useEffect, useMemo, useState, type MouseEvent as RMouseEvent } from 'react';
import {
  addDays, dstr, mondayOf, parseDate, dayDemand, weekLoad, loadLevel, warnings, simulate, slipDays, remaining, isOpen, toWorkday,
  type TeamCommit, type TeamMember, type TeamStatus, type TeamWarning, type WeekLoad,
} from '@/lib/workTeamCore';
import { isoWeek } from '@/lib/workFocusCore';
import { STATUS_META } from './FocusModal';
import { CommitModal, MembersModal, blankCommit, draftOfCommit, dayLabel, fmtDays, slipText, type CommitDraft } from './TeamModals';
import { AssignModal, FocusSyncModal, type FocusSyncResult } from './TeamAssignModal';
import { confirmDialog } from '@/lib/dialog';
import { projectVar, useProjectHex } from './projects';

interface Storage { mode: 'mongo' | 'local'; label: string }
interface ListResult { members: TeamMember[]; commits: TeamCommit[]; storage: Storage; localPending: number }

const WEEKS_KEY = 'devbox.work.team.weeks';
const WEEK_OPTS = [4, 8, 12] as const;
const LANE_H = 24;

const dm = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
const dDiff = (a: string, b: string): number => {
  const x = parseDate(a); const y = parseDate(b);
  if (!x || !y) return 0;
  x.setHours(12); y.setHours(12);
  return Math.round((y.getTime() - x.getTime()) / 86_400_000);
};

/** Chữ trên thanh: cờ + ⏰ (chỉ có hạn) + % sprint + dự án + tên việc. */
function barLabel(c: TeamCommit, bad: boolean): string {
  return `${bad ? '⚠ ' : ''}${c.interrupt ? '⚡ ' : ''}${c.firm ? '🔒 ' : ''}${c.kind === 'due' ? '⏰ ' : ''}${c.kind === 'sprint' ? `${c.allocPct}% · ` : ''}${c.project ? `${c.project} · ` : ''}${c.title}`;
}

/** Ngày cuối để VẼ: việc mở đã quá hạn thì kéo tới hôm nay — không thì nó trôi khỏi màn hình trong khi vẫn chưa xong. */
const drawEnd = (c: TeamCommit, today: string) => (isOpen(c) && c.end < today ? today : c.end);

// Ước bề rộng để quyết định chữ nằm TRONG hay NGOÀI thanh. Trục co giãn theo cửa sổ
// nên chỉ ước theo bề rộng tối thiểu của một ngày (84px/tuần) — thà thừa chỗ còn hơn chữ đè nhau.
const DAY_PX = 12;
const CHAR_PX = 6.6;
const LABEL_MAX = 30;

interface Laid { c: TeamCommit; lane: number; end: string; tiny: boolean; label: string }

/**
 * Xếp các thanh vào làn sao cho không chồng nhau (sprint trước, rồi theo ngày bắt đầu).
 * Thanh quá ngắn so với chữ ('tiny') thì chữ nằm bên phải thanh và làn chừa chỗ cho chữ.
 */
function layLanes(list: TeamCommit[], today: string, bad: Map<string, string>): Laid[] {
  const sorted = [...list].sort((a, b) => Number(b.kind === 'sprint') - Number(a.kind === 'sprint') || a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const laneEnd: string[] = [];
  return sorted.map((c) => {
    const end = drawEnd(c, today);
    const full = barLabel(c, bad.has(c.id));
    const label = full.length > LABEL_MAX ? `${full.slice(0, LABEL_MAX - 1)}…` : full;
    const textPx = label.length * CHAR_PX + 22;
    const tiny = (dDiff(c.start, end) + 1) * DAY_PX < textPx;
    const reserve = tiny ? addDays(end, Math.ceil(textPx / DAY_PX)) : end;
    let lane = laneEnd.findIndex((e) => e < c.start);
    if (lane < 0) lane = laneEnd.length;
    laneEnd[lane] = reserve;
    return { c, lane, end, tiny, label };
  });
}

function warnLine(w: TeamWarning, byId: Map<string, TeamCommit>): string {
  const name = (id: string) => `“${byId.get(id)?.title ?? '?'}”`;
  switch (w.type) {
    case 'overdue': return `Quá hạn ${w.days} ngày làm việc: ${name(w.commitId)} (hạn ${dm(byId.get(w.commitId)?.end ?? '')}).`;
    case 'slip': return `Dự báo ${slipText(w.days)}: ${name(w.commitId)}${w.finish ? ` — xếp thực tế thì xong ${dayLabel(w.finish)}` : ''}.`;
    case 'overload': return `Tuần từ ${dm(w.week)} quá tải: ${w.pct}% phần xếp kế hoạch.`;
    case 'dense': return `${w.commitIds.length} mốc dồn vào ${w.from === w.to ? dayLabel(w.from) : `${dm(w.from)}–${dm(w.to)}`}: ${w.commitIds.map(name).join(', ')}.`;
  }
}
const WARN_ICON: Record<TeamWarning['type'], string> = { overdue: '⏰', slip: '⚠', overload: '▲', dense: '◆' };

interface Row {
  m: TeamMember;
  mine: TeamCommit[];
  open: TeamCommit[];
  warns: TeamWarning[];
  loads: (WeekLoad | null)[];
  /** id → số ngày trễ dự báo (≠ 0) hoặc quá hạn. */
  bad: Map<string, string>;
}

export default function TeamPanel({ action, onConfigureMongo }: {
  action: <T>(name: string, params?: Record<string, unknown>) => Promise<T>;
  /** Mở màn cấu hình cụm Mongo của tab Công việc. */
  onConfigureMongo: () => void;
}) {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [commits, setCommits] = useState<TeamCommit[]>([]);
  const [storage, setStorage] = useState<Storage | null>(null);
  const [localPending, setLocalPending] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const today = dstr(new Date());
  const [anchor, setAnchor] = useState(() => mondayOf(dstr(new Date())));
  const [weeks, setWeeks] = useState<number>(8);
  const [projSel, setProjSel] = useState('');
  const [onlyWarn, setOnlyWarn] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [sel, setSel] = useState<string | null>(null);

  const [modal, setModal] = useState<{ editing: TeamCommit | null; initial: CommitDraft } | null>(null);
  const [modalErr, setModalErr] = useState<string | null>(null);
  const [showMembers, setShowMembers] = useState(false);
  const [showAssign, setShowAssign] = useState(false);
  const [showSync, setShowSync] = useState(false);

  // Nhớ độ rộng trục thời gian — đọc SAU mount (đọc lúc render là hydration mismatch).
  useEffect(() => {
    try {
      const w = Number(localStorage.getItem(WEEKS_KEY));
      if ((WEEK_OPTS as readonly number[]).includes(w)) setWeeks(w);
    } catch { /* bỏ qua */ }
  }, []);
  const pickWeeks = (w: number) => { setWeeks(w); try { localStorage.setItem(WEEKS_KEY, String(w)); } catch { /* bỏ qua */ } };

  const load = useCallback(async () => {
    try {
      const r = await action<ListResult>('team-list');
      setMembers(r.members); setCommits(r.commits); setStorage(r.storage); setLocalPending(r.localPending);
      setErr(null);
    } catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  }, [action]);
  useEffect(() => { void load(); }, [load]);

  // ── Trục thời gian ────────────────────────────────────────────────────────
  const totalDays = weeks * 7;
  const lastDay = addDays(anchor, totalDays - 1);
  const weekKeys = useMemo(() => Array.from({ length: weeks }, (_, i) => addDays(anchor, i * 7)), [anchor, weeks]);
  const pos = (s: string) => (dDiff(anchor, s) / totalDays) * 100;
  const thisWeek = mondayOf(today);
  const todayIn = today >= anchor && today <= lastDay;

  // ── Số liệu từng người ────────────────────────────────────────────────────
  const byId = useMemo(() => new Map(commits.map((c) => [c.id, c])), [commits]);
  /** Màu dự án đã cấu hình (tab ⚙ Cấu hình) — tô thanh cam kết và chấm ở ngăn chi tiết. */
  const pjHex = useProjectHex();
  const projects = useMemo(() => [...new Set(commits.map((c) => c.project).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi')), [commits]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of commits) m.set(c.memberId, (m.get(c.memberId) ?? 0) + 1);
    return m;
  }, [commits]);

  const rows = useMemo<Row[]>(() => members
    .map((m) => {
      const mine = commits.filter((c) => c.memberId === m.id);
      const open = mine.filter(isOpen);
      const warns = warnings(m, commits, today);
      const demand = dayDemand(m, commits, today);
      const bad = new Map<string, string>();
      for (const w of warns) {
        if (w.type === 'overdue') bad.set(w.commitId, `quá hạn ${w.days} ngày làm việc`);
        if (w.type === 'slip') bad.set(w.commitId, `dự báo ${slipText(w.days)}`);
      }
      return { m, mine, open, warns, loads: weekKeys.map((wk) => weekLoad(m, demand, wk, today)), bad };
    })
    // Người đã nghỉ vẫn hiện chừng nào còn việc mở — không thì việc đó biến mất khỏi dashboard.
    .filter((r) => r.m.active || r.open.length > 0)
    .sort((a, b) => a.m.name.localeCompare(b.m.name, 'vi')), [members, commits, today, weekKeys]);

  const shown = rows.filter((r) => (!onlyWarn || r.warns.length > 0) && (!projSel || r.mine.some((c) => c.project === projSel)));
  const totalWarn = rows.reduce((n, r) => n + r.warns.length, 0);
  const selRow = rows.find((r) => r.m.id === sel) ?? null;

  // ── Thao tác ──────────────────────────────────────────────────────────────
  const openAdd = (memberId?: string, start?: string) => {
    const m = members.find((x) => x.id === memberId) ?? (sel ? members.find((x) => x.id === sel) : undefined) ?? rows[0]?.m ?? members[0];
    if (!m) { setShowMembers(true); return; }
    setModalErr(null);
    setModal({ editing: null, initial: { ...blankCommit(m.id, start ?? today, m.daysPerWeek), project: projSel } });
  };
  const openEdit = (c: TeamCommit) => { setModalErr(null); setModal({ editing: c, initial: draftOfCommit(c) }); };

  const saveCommit = async (body: Record<string, unknown>) => {
    setBusy(true); setModalErr(null);
    try {
      if (modal?.editing) {
        const r = await action<{ commit: TeamCommit }>('team-commit-update', { id: modal.editing.id, ...body });
        setCommits((xs) => xs.map((x) => (x.id === r.commit.id ? r.commit : x)));
      } else {
        const r = await action<{ commit: TeamCommit }>('team-commit-add', body);
        setCommits((xs) => [...xs, r.commit]);
      }
      setModal(null);
    } catch (e) { setModalErr((e as Error).message); } finally { setBusy(false); }
  };

  /** "Giao việc": lưu một việc trợ lý đề xuất (lỗi ném ra cho hộp thoại hiện ở đúng dòng). */
  const addAssigned = async (body: Record<string, unknown>) => {
    const r = await action<{ commit: TeamCommit }>('team-commit-add', body);
    setCommits((xs) => [...xs, r.commit]);
  };
  const syncFocus = async (memberId: string) => {
    const r = await action<FocusSyncResult>('team-sync-focus', { memberId });
    await load();
    return r;
  };

  const removeCommit = async (c: TeamCommit) => {
    if (!(await confirmDialog(`Xóa cam kết "${c.title}"?`, { danger: true }))) return;
    setBusy(true);
    try {
      await action('team-commit-remove', { id: c.id });
      setCommits((xs) => xs.filter((x) => x.id !== c.id));
      setModal(null);
    } catch (e) { setModalErr((e as Error).message); setErr((e as Error).message); } finally { setBusy(false); }
  };

  const setStatus = async (c: TeamCommit, status: TeamStatus) => {
    if (c.status === status) return;
    setCommits((xs) => xs.map((x) => (x.id === c.id ? { ...x, status } : x))); // lạc quan; lỗi thì tải lại
    try {
      const r = await action<{ commit: TeamCommit }>('team-commit-update', { id: c.id, status });
      setCommits((xs) => xs.map((x) => (x.id === r.commit.id ? r.commit : x)));
    } catch (e) { setErr((e as Error).message); await load(); }
  };

  const [memberErr, setMemberErr] = useState<string | null>(null);
  const memberOp = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true); setMemberErr(null);
    try { await fn(); return true; } catch (e) { setMemberErr((e as Error).message); return false; } finally { setBusy(false); }
  };
  const addMember = (body: Record<string, unknown>) => memberOp(async () => {
    const r = await action<{ member: TeamMember }>('team-member-add', body);
    setMembers((xs) => [...xs, r.member]);
  });
  const updateMember = (id: string, body: Record<string, unknown>) => memberOp(async () => {
    const r = await action<{ member: TeamMember }>('team-member-update', { id, ...body });
    setMembers((xs) => xs.map((x) => (x.id === id ? r.member : x)));
  });
  const removeMember = async (m: TeamMember) => {
    if (!(await confirmDialog(`Xóa thành viên "${m.name}"?`, { danger: true }))) return;
    await memberOp(async () => {
      await action('team-member-remove', { id: m.id });
      setMembers((xs) => xs.filter((x) => x.id !== m.id));
      if (sel === m.id) setSel(null);
    });
  };

  /** Bấm đúp vào khoảng trống của một người → thêm cam kết bắt đầu từ ngày dưới con trỏ. */
  const onLaneDouble = (e: RMouseEvent<HTMLDivElement>, m: TeamMember) => {
    if ((e.target as HTMLElement).closest('.tm-bar')) return;
    const r = e.currentTarget.getBoundingClientRect();
    const day = Math.min(totalDays - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * totalDays)));
    openAdd(m.id, toWorkday(addDays(anchor, day), m.daysPerWeek));
  };

  // ── Hiển thị ──────────────────────────────────────────────────────────────
  const barTitle = (c: TeamCommit, m: TeamMember, badText?: string): string => [
    `${c.project ? `[${c.project}] ` : ''}${c.title}`,
    `${dayLabel(c.start)} → ${dayLabel(c.end)}${c.kind === 'sprint' ? ` · sprint ${c.allocPct}% thời gian` : c.kind === 'due' ? ' · chỉ có hạn (không tính vào tải)' : ` · ${fmtDays(c.effort)} công${isOpen(c) ? ` (còn ~${fmtDays(remaining(c, today, m.daysPerWeek))})` : ''}`}`,
    `${STATUS_META[c.status].label}${c.firm ? ' · 🔒 cam kết cứng' : ' · dự kiến'}${c.interrupt ? ' · ⚡ chen ngang' : ''}`,
    c.moved > 0 ? `Đã dời hạn ${c.moved} lần — hạn gốc ${dayLabel(c.origEnd)}` : '',
    c.source === 'focus' ? '🎯 Đồng bộ từ Nhiệm vụ trọng tâm' : c.source === 'ai' ? '🤖 Tạo từ Giao việc' : '',
    badText ? `⚠ ${badText}` : '',
    'Bấm để sửa',
  ].filter(Boolean).join('\n');

  const loadCell = (l: WeekLoad | null, wk: string, m: TeamMember) => {
    if (!l) return <div key={wk} className="tm-load past" title="Tuần đã qua">—</div>;
    const lv = loadLevel(l.pct);
    const tip = [
      `Tuần từ ${dayLabel(wk)} — còn ${l.days} ngày làm việc`,
      `Đã xếp: ${fmtDays(l.planned)} / sức chứa ${fmtDays(l.cap)} (đã trừ ${m.bufferPct}% dự phòng = ${fmtDays(l.buffer)})`,
      l.interrupt > 0 ? `Việc chen ngang: ${fmtDays(l.interrupt)}${l.interrupt > l.buffer ? ' — vượt phần dự phòng' : ' — nằm trong dự phòng'}` : '',
      lv === 'over' ? 'Quá tải: đang ăn vào phần dự phòng' : lv === 'tight' ? 'Sát sức chứa' : 'Còn nhận thêm được',
    ].filter(Boolean).join('\n');
    return (
      <div key={wk} className={`tm-load lv-${lv}`} title={tip}>
        <span className="tm-load-n">{lv === 'over' ? '⚠ ' : ''}{l.pct > 300 ? '>300' : l.pct}%</span>
        <i className="tm-meter"><b style={{ width: `${Math.min(100, l.pct)}%` }} /></i>
      </div>
    );
  };

  const renderRow = (r: Row) => {
    const visible = r.mine.filter((c) => (showDone || isOpen(c)) && (!projSel || c.project === projSel) && drawEnd(c, today) >= anchor && c.start <= lastDay);
    const laid = layLanes(visible, today, r.bad);
    const lanes = Math.max(1, ...laid.map((x) => x.lane + 1));
    const next = r.open.filter((c) => c.kind !== 'sprint' && c.end >= today).sort((a, b) => a.end.localeCompare(b.end))[0];
    const nProj = new Set(r.open.map((c) => c.project).filter(Boolean)).size;
    return (
      <div key={r.m.id} className={`tm-row${sel === r.m.id ? ' sel' : ''}`}>
        <button className="tm-who" onClick={() => setSel(sel === r.m.id ? null : r.m.id)} aria-expanded={sel === r.m.id}
          title="Bấm để xem chi tiết cam kết và cảnh báo">
          <span className="tm-who-name">
            <b>{r.m.name}</b>{r.m.role && <span className="tm-role">{r.m.role}</span>}
            {!r.m.active && <span className="tm-role">đã nghỉ</span>}
          </span>
          <span className="tm-who-meta">
            {r.open.length} việc{nProj > 0 ? ` · ${nProj} dự án` : ''}{next ? ` · mốc gần ${dm(next.end)}` : ''}
          </span>
          {r.warns.length > 0 && <span className="tm-flag err sm">⚠ {r.warns.length} cảnh báo</span>}
        </button>
        <div className="tm-track">
          <div className="tm-loads">{r.loads.map((l, i) => loadCell(l, weekKeys[i], r.m))}</div>
          <div className="tm-lanes" style={{ height: lanes * LANE_H + 4 }} onDoubleClick={(e) => onLaneDouble(e, r.m)}
            title="Bấm đúp vào khoảng trống để thêm cam kết từ ngày đó">
            {todayIn && <i className="tm-today" style={{ left: `${pos(today)}%` }} aria-hidden />}
            {laid.map(({ c, lane, end, tiny, label }) => {
              const from = c.start < anchor ? anchor : c.start;
              const to = end > lastDay ? lastDay : end;
              const left = pos(from);
              const width = pos(addDays(to, 1)) - left;
              const badText = r.bad.get(c.id);
              const hex = pjHex(c.project);
              const cls = [
                'tm-bar', `k-${c.kind}`, c.firm ? 'firm' : 'soft', `st-${c.status}`,
                c.interrupt ? 'intr' : '', badText ? 'bad' : '', tiny ? 'tiny' : '', hex ? 'pj-c' : '',
                c.start < anchor ? 'cut-l' : '', end > lastDay ? 'cut-r' : '',
              ].filter(Boolean).join(' ');
              return (
                <button key={c.id} className={cls} style={{ left: `${left}%`, width: `${width}%`, top: lane * LANE_H + 2, ...(hex ? projectVar(hex) : null) }}
                  title={barTitle(c, r.m, badText)} onClick={() => openEdit(c)}>
                  {c.kind !== 'sprint' && end === c.end && c.end <= lastDay && <i className="tm-dia" aria-hidden>◆</i>}
                  <span className="tm-bar-txt">{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  const drawer = selRow && (() => {
    const { m } = selRow;
    const sim = simulate(m, commits, today);
    const list = selRow.mine.filter((c) => showDone || isOpen(c)).sort((a, b) => a.end.localeCompare(b.end));
    const groups = new Map<string, TeamCommit[]>();
    for (const c of list) { const k = c.project || '(chưa gắn dự án)'; groups.set(k, [...(groups.get(k) ?? []), c]); }
    return (
      <aside className="tm-drawer" aria-label={`Chi tiết ${m.name}`}>
        <div className="tm-drawer-head">
          <b style={{ flex: 1 }}>{m.name}{m.role ? ` · ${m.role}` : ''}</b>
          <button className="sm" onClick={() => openAdd(m.id)}>＋ Thêm việc</button>
          <button className="ghost sm" onClick={() => setSel(null)} aria-label="Đóng">✕</button>
        </div>
        <span className="small">{m.daysPerWeek} ngày/tuần · dự phòng {m.bufferPct}% cho việc chen ngang</span>
        {selRow.warns.length === 0
          ? <span className="tm-flag ok">✓ Không có xung đột cam kết.</span>
          : selRow.warns.map((w, i) => (
            <span key={i} className={`tm-flag ${w.type === 'dense' ? 'warn' : 'err'}`}>{WARN_ICON[w.type]} {warnLine(w, byId)}</span>
          ))}
        {list.length === 0 && <p className="fc-empty">Chưa có cam kết nào.</p>}
        {[...groups.entries()].map(([proj, cs]) => (
          <section key={proj} className="tm-group">
            <header>
              {pjHex(proj) && <i className="pj-dot" style={projectVar(pjHex(proj)!)} aria-hidden />}
              {proj} <span className="badge">{cs.length}</span>
            </header>
            {cs.map((c) => {
              const badText = selRow.bad.get(c.id);
              const finish = c.kind === 'task' && isOpen(c) ? sim.get(c.id) : undefined;
              const late = finish !== undefined && slipDays(c, finish, m.daysPerWeek) !== 0;
              return (
                <div key={c.id} className={`tm-item st-${c.status}`}>
                  <button className="fc-link" onClick={() => openEdit(c)} title="Sửa">
                    {c.interrupt ? '⚡ ' : ''}{c.firm ? '🔒 ' : ''}{c.title}
                  </button>
                  <span className="tm-item-meta">
                    {c.kind === 'sprint'
                      ? <>▤ sprint {c.allocPct}% · {dm(c.start)} → {dm(c.end)}</>
                      : c.kind === 'due'
                        ? <>⏰ hạn <b>{dayLabel(c.end)}</b> · chỉ có hạn · từ {dm(c.start)}</>
                        : <>◆ hạn <b>{dayLabel(c.end)}</b> · {fmtDays(c.effort)} công · từ {dm(c.start)}</>}
                    {c.source === 'focus' && <span title="Đồng bộ từ Nhiệm vụ trọng tâm"> · 🎯</span>}
                    {c.source === 'ai' && <span title="Tạo từ Giao việc (trợ lý AI)"> · 🤖</span>}
                    {c.moved > 0 && <span title={`Hạn gốc ${dayLabel(c.origEnd)}`}> · ↪ dời {c.moved} lần</span>}
                  </span>
                  {badText && <span className="tm-flag err sm">⚠ {badText}{late && finish ? ` · xong ${dayLabel(finish)}` : ''}</span>}
                  <select className="input sm" value={c.status} aria-label={`Trạng thái của ${c.title}`}
                    onChange={(e) => void setStatus(c, e.target.value as TeamStatus)}>
                    {(Object.keys(STATUS_META) as TeamStatus[]).map((s) => <option key={s} value={s}>{STATUS_META[s].icon} {STATUS_META[s].label}</option>)}
                  </select>
                </div>
              );
            })}
          </section>
        ))}
      </aside>
    );
  })();

  if (loading) return <div className="panel" style={{ margin: 'auto' }}><span className="spinner" /> Đang tải…</div>;

  return (
    <div className="fc tm">
      {/* ── Hàng 1: điều hướng trục thời gian + kho lưu + thêm ── */}
      <div className="fc-bar-top">
        <button className="ghost sm" onClick={() => setAnchor((a) => addDays(a, -7))} title="Lùi một tuần">‹</button>
        <b className="fc-label">{dm(anchor)} – {dm(lastDay)}/{lastDay.slice(0, 4)}</b>
        <button className="ghost sm" onClick={() => setAnchor((a) => addDays(a, 7))} title="Tới một tuần">›</button>
        <button className="ghost sm" disabled={anchor === thisWeek} onClick={() => setAnchor(thisWeek)}>Tuần này</button>
        <div className="wk-subtabs" role="group" aria-label="Độ rộng trục thời gian">
          {WEEK_OPTS.map((w) => (
            <button key={w} className={`wk-subtab${weeks === w ? ' on' : ''}`} aria-pressed={weeks === w} onClick={() => pickWeeks(w)}>{w} tuần</button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        {storage && (
          <span className="badge tm-store" title={`${storage.mode === 'mongo' ? 'Đang lưu trên MongoDB (cụm cấu hình ở tab Công việc)' : 'Chưa cấu hình Mongo nên đang lưu trong file trên máy này'}\n${storage.label}`}>
            {storage.mode === 'mongo' ? '🍃' : '💾'} {storage.label}
          </span>
        )}
        {storage?.mode === 'local' && <button className="ghost sm" onClick={onConfigureMongo} title="Cấu hình cụm Mongo để lưu lên Mongo">⚙ Dùng Mongo</button>}
        <button className="ghost sm" onClick={() => void load()} title="Tải lại">↻</button>
        <button className="ghost sm" onClick={() => { setMemberErr(null); setShowMembers(true); }}>👥 Thành viên ({members.length})</button>
        <button className="ghost sm" onClick={() => setShowSync(true)} disabled={members.length === 0}
          title="Đưa Nhiệm vụ trọng tâm còn mở sang Team thành việc chỉ có hạn; nhiệm vụ đã đồng bộ thì cập nhật theo Trọng tâm">🎯 Đồng bộ Trọng tâm</button>
        <button className="ghost sm" onClick={() => setShowAssign(true)} disabled={members.length === 0}
          title="Gõ nội dung giao việc bằng câu chữ — trợ lý AI tách thành việc cho từng người, bạn xem lại rồi thêm">🤖 Giao việc</button>
        <button className="sm" onClick={() => openAdd()} disabled={members.length === 0}
          title="Nhập một công việc — hộp nhập hiện ngay nó đụng cam kết nào trước khi lưu">＋ Thêm công việc</button>
      </div>

      {storage?.mode === 'mongo' && localPending > 0 && (
        <div className="fc-banner">
          Còn <b>{localPending}</b> mục Team nằm trong file local (lưu từ trước khi dùng Mongo) — chưa có chức năng đưa lên Mongo, các mục đó hiện không hiển thị.
        </div>
      )}
      {err && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap', margin: 0 }}>{err}</pre>}

      {members.length === 0 ? (
        <div className="fc-emptyhero">
          <div style={{ fontSize: 34 }} aria-hidden>👥</div>
          <b>Chưa có thành viên nào</b>
          <span className="small" style={{ color: 'var(--muted)' }}>Thêm các bạn trong team (kể cả bạn) trước, rồi nhập cam kết của từng người.</span>
          <button className="sm" onClick={() => setShowMembers(true)}>＋ Thêm thành viên</button>
        </div>
      ) : (
        <>
          {/* ── Hàng 2: lọc + chú giải ── */}
          <div className="fc-filter">
            {projects.length > 0 && (
              <select className="input" value={projSel} onChange={(e) => setProjSel(e.target.value)} style={{ width: 180 }}
                title="Chỉ hiện thanh của dự án này. Dải tải vẫn tính MỌI dự án của từng người.">
                <option value="">Mọi dự án</option>
                {projects.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            )}
            <button className={`chip-btn${onlyWarn ? ' on' : ''}`} aria-pressed={onlyWarn} onClick={() => setOnlyWarn((v) => !v)}>
              ⚠ Chỉ người có cảnh báo ({totalWarn})
            </button>
            <button className={`chip-btn${showDone ? ' on' : ''}`} aria-pressed={showDone} onClick={() => setShowDone((v) => !v)}>
              {showDone ? 'Ẩn' : 'Hiện'} việc đã xong / đã bỏ
            </button>
            <span style={{ flex: 1 }} />
            <span className="tm-legend" aria-label="Chú giải">
              <span><i className="tm-key firm" /> 🔒 cam kết cứng</span>
              <span><i className="tm-key soft" /> dự kiến</span>
              <span><i className="tm-key due" /> ⏰ chỉ có hạn</span>
              <span><i className="tm-key sprint" /> sprint (% thời gian)</span>
              <span>⚡ chen ngang</span>
              <span>◆ hạn</span>
              <span><i className="tm-key bad" /> ⚠ trễ / quá hạn</span>
            </span>
          </div>

          <div className="tm-body">
            <div className="tm-grid" style={{ ['--tm-weeks' as string]: weeks }}>
              <div className="tm-row tm-head">
                <div className="tm-who head">Thành viên · tải theo tuần</div>
                <div className="tm-track">
                  <div className="tm-loads">
                    {weekKeys.map((wk) => (
                      <div key={wk} className={`tm-wk${wk === thisWeek ? ' now' : ''}`} title={`Tuần ${isoWeek(wk)}: ${dayLabel(wk)} – ${dayLabel(addDays(wk, 6))}`}>
                        T{isoWeek(wk)} · {dm(wk)}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              {shown.map(renderRow)}
              {shown.length === 0 && <p className="fc-empty">Không có ai khớp bộ lọc.</p>}
            </div>
            {drawer}
          </div>
        </>
      )}

      {modal && (
        <CommitModal
          key={modal.editing?.id ?? 'new'}
          initial={modal.initial}
          editing={modal.editing}
          members={members}
          commits={commits}
          today={today}
          busy={busy}
          err={modalErr}
          onSave={(b) => void saveCommit(b)}
          onRemove={() => modal.editing && void removeCommit(modal.editing)}
          onClose={() => setModal(null)}
        />
      )}
      {showAssign && (
        <AssignModal members={members} commits={commits} today={today} onAdd={addAssigned} onClose={() => setShowAssign(false)} />
      )}
      {showSync && (
        <FocusSyncModal members={members} defaultMemberId={sel ?? undefined} onSync={syncFocus} onClose={() => setShowSync(false)} />
      )}
      {showMembers && (
        <MembersModal
          members={[...members].sort((a, b) => a.name.localeCompare(b.name, 'vi'))}
          counts={counts}
          busy={busy}
          err={memberErr}
          onAdd={addMember}
          onUpdate={updateMember}
          onRemove={(m) => void removeMember(m)}
          onClose={() => setShowMembers(false)}
        />
      )}
    </div>
  );
}
