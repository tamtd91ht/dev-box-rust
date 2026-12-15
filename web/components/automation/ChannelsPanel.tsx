'use client';

// Tab "Kênh gửi" của Automation: sức khoẻ từng kênh gửi trong phiên này + cấu hình kênh dự phòng.
// Logic ở lib/automation/channelHealth.ts (thuần) và runtime.ts (ghi kết quả, gửi dự phòng).

import { useState } from 'react';
import { automation } from '@/lib/automation/runtime';
import { DEFAULT_CHANNEL_DOWN_AFTER, FALLBACK_TYPES, type ChannelHealth } from '@/lib/automation/channelHealth';
import type { AutomationConfig } from '@/lib/automation/types';
import ActionCard, { defaultAction } from './ActionCard';
import { Empty, Field, Num, Section } from './parts';

function ago(ms: number | null): string {
  if (!ms) return '—';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s} giây trước`;
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`;
  return new Date(ms).toLocaleString('vi-VN');
}

export default function ChannelsPanel({
  config,
  channels,
  onChange,
}: {
  config: AutomationConfig;
  channels: ChannelHealth[];
  onChange: (c: AutomationConfig) => void;
}) {
  const [open, setOpen] = useState(true);
  const fb = config.fallbackAction;
  const rows = [...channels].sort((a, b) => Number(b.down) - Number(a.down) || b.streak - a.streak || a.label.localeCompare(b.label));
  const down = rows.filter((h) => h.down).length;

  return (
    <div className="auto-logpanel panel">
      <Section
        title={`Sức khoẻ kênh gửi${down ? ` · ${down} kênh hỏng` : ''}`}
        extra={
          rows.length ? (
            <button type="button" className="ghost sm" onClick={() => automation.resetChannels()} title="Quên trạng thái mọi kênh, đếm lại từ lần gửi tới">
              Đặt lại
            </button>
          ) : null
        }
        blurb={
          <>
            Mỗi lần một quy tắc gửi thật (Telegram, gọi API, Zalo, Kafka) được ghi vào kênh tương ứng. Lỗi{' '}
            <b>{config.channelDownAfter ?? DEFAULT_CHANNEL_DOWN_AFTER}</b> lần liên tiếp → kênh <b>hỏng</b>: hiện toast khẩn và báo qua
            kênh dự phòng. Trạng thái chỉ giữ trong phiên này: mở lại app là đếm lại.
          </>
        }
      >
        {rows.length ? (
          <div className="rmd-table-wrap">
            <table className="mon-mini">
              <thead>
                <tr>
                  <th>Kênh</th>
                  <th>Tình trạng</th>
                  <th className="r">Lỗi liên tiếp</th>
                  <th>Gửi được lần cuối</th>
                  <th>Lỗi gần nhất</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((h) => (
                  <tr key={h.key} className={h.down ? 'lv-down' : h.streak ? 'lv-warn' : ''}>
                    <td><code>{h.label}</code></td>
                    <td>{h.down ? <span className="esd-crit">hỏng từ {ago(h.downSince)}</span> : h.streak ? 'đang lỗi' : 'bình thường'}</td>
                    <td className="r">{h.streak}</td>
                    <td>{ago(h.lastOkAt)}</td>
                    <td title={h.lastError}>{h.lastError ? `${h.lastError.slice(0, 120)}${h.lastError.length > 120 ? '…' : ''} · ${ago(h.lastFailAt)}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon="📮" text="Chưa có lần gửi nào trong phiên này." />
        )}
      </Section>

      <Section
        title="Kênh dự phòng"
        blurb={
          <>
            Dùng khi (1) một kênh vừa hỏng hoặc vừa gửi được lại: gửi tin báo; (2) <b>mọi</b> hành động gửi của một quy tắc đều lỗi: gửi
            cùng sự kiện qua đây, để cảnh báo vẫn tới được ai đó. Nên chọn kênh <b>khác loại</b> với kênh chính (vd chính là Zalo thì dự
            phòng là Telegram). Bấm <b>Lưu</b> ở trên sau khi sửa.
          </>
        }
      >
        <div className="auto-grid">
          <Field label="Coi kênh là hỏng sau" hint="số lần gửi lỗi liên tiếp (1–20)">
            <Num
              value={config.channelDownAfter ?? DEFAULT_CHANNEL_DOWN_AFTER}
              min={1}
              onChange={(v) => onChange({ ...config, channelDownAfter: Math.min(20, Math.max(1, Math.round(v) || DEFAULT_CHANNEL_DOWN_AFTER)) })}
            />
          </Field>
        </div>
        {fb ? (
          <ActionCard
            action={fb}
            allowed={FALLBACK_TYPES}
            open={open}
            onToggle={() => setOpen((v) => !v)}
            onChange={(a) => onChange({ ...config, fallbackAction: a })}
            onRemove={() => {
              const next = { ...config };
              delete next.fallbackAction;
              onChange(next);
            }}
          />
        ) : (
          <button type="button" className="sm" onClick={() => onChange({ ...config, fallbackAction: defaultAction('telegram') })}>
            + Đặt kênh dự phòng
          </button>
        )}
      </Section>
    </div>
  );
}
