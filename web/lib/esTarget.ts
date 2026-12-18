// Đích truy vấn của tab Dữ liệu (ES): một index, một alias, wildcard (`logs-*`)
// hoặc một danh sách các thứ đó cách nhau dấu phẩy, đúng cú pháp phần
// `<target>` trong `GET <target>/_search`. Server (requireIndex ở esClient) đã
// nhận chuỗi này; file này chỉ lo phía UI: tách, chuẩn hoá và giải ra các index
// cụ thể để hiện "alias → 5 index · 1.2M docs" và tab Info.

import type { EsAliasInfo, EsIndexInfo } from './es';

export type TargetKind = 'index' | 'alias' | 'wildcard' | 'unknown';

export interface TargetPart {
  name: string;
  kind: TargetKind;
  /** Index cụ thể mà phần này trỏ tới (theo danh sách đã nạp). */
  indices: string[];
}

export interface ResolvedTarget {
  parts: TargetPart[];
  /** Index cụ thể, không trùng, đúng thứ tự xuất hiện. */
  indices: EsIndexInfo[];
  /** Đích đơn giản: đúng một index có thật. */
  single: boolean;
}

/** Tách theo dấu phẩy, bỏ khoảng trắng và phần rỗng. */
export function splitTarget(s: string): string[] {
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

/** `a , b,,a` → `a,b` — chuỗi gửi lên server và lưu vào tab. */
export function normalizeTarget(s: string): string {
  return [...new Set(splitTarget(s))].join(',');
}

function wildcardRe(p: string): RegExp {
  return new RegExp(`^${p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
}

export function resolveTarget(target: string, indices: EsIndexInfo[], aliases: EsAliasInfo[]): ResolvedTarget {
  const byName = new Map(indices.map((i) => [i.name, i]));
  const byAlias = new Map(aliases.map((a) => [a.alias, a]));
  const parts: TargetPart[] = splitTarget(target).map((name) => {
    if (name.includes('*')) {
      const re = wildcardRe(name);
      return { name, kind: 'wildcard', indices: indices.filter((i) => re.test(i.name)).map((i) => i.name) };
    }
    if (byName.has(name)) return { name, kind: 'index', indices: [name] };
    const a = byAlias.get(name);
    if (a) return { name, kind: 'alias', indices: a.indices };
    return { name, kind: 'unknown', indices: [] };
  });
  const seen = new Set<string>();
  const out: EsIndexInfo[] = [];
  for (const p of parts) {
    for (const n of p.indices) {
      const info = byName.get(n);
      if (info && !seen.has(n)) { seen.add(n); out.push(info); }
    }
  }
  return { parts, indices: out, single: parts.length === 1 && parts[0].kind === 'index' };
}

/**
 * Hai đích có "cùng dữ liệu" không — có chung một phần (`a` → `a,b`) hoặc chung
 * một index cụ thể (`logs` alias → `logs-2025-12`). Đúng thì đổi đích vẫn GIỮ
 * body query: thêm một index vào danh sách mà mất query vừa gõ là rất khó chịu.
 */
export function sameData(a: string, b: string, indices: EsIndexInfo[], aliases: EsAliasInfo[]): boolean {
  if (!a || !b) return false;
  const pa = new Set(splitTarget(a));
  if (splitTarget(b).some((x) => pa.has(x))) return true;
  const ia = new Set(resolveTarget(a, indices, aliases).indices.map((i) => i.name));
  return resolveTarget(b, indices, aliases).indices.some((i) => ia.has(i.name));
}
