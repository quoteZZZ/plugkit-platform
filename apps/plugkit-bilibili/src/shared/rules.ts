// PCDN 统计模式 —— 单一真源：域名列表见 pcdn-patterns.json。
// 拦截真源是 public/rules_base.json 与 public/rules_aggressive.json（浏览器内核 DNR 执行），
// 二者由 scripts/sync-rules.mjs 从同一份 pcdn-patterns.json 自动生成。
// 以后改域名只需改 pcdn-patterns.json 一处，再跑 `pnpm sync-rules`。
import pcdnPatterns from './pcdn-patterns.json' with { type: 'json' };

/** 基础档：明确以 P2P/PCDN 为主业的域名 */
export const BASE_PATTERNS = [...pcdnPatterns.base, ...pcdnPatterns.telemetry];

/** 激进档：覆盖全部视频分发/加速域名（含可能误伤 CDN 的域名） */
export const AGGRESSIVE_PATTERNS = pcdnPatterns.aggressive;

/** 全部拦截域名（激进档用） */
export const ALL_PATTERNS = [...BASE_PATTERNS, ...AGGRESSIVE_PATTERNS];

export function normalizeDomains(domains: string[]): string[] {
  return [...new Set(domains.map((domain) => domain.trim().toLowerCase().replace(/\.$/, '')))]
    .filter((domain) => domain.length <= 253 &&
      domain.split('.').length > 1 &&
      domain.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)));
}

export function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export const REQUEST_TYPES = ['xmlhttprequest', 'media', 'websocket', 'other', 'ping'] as const;

/** 判断 URL 是否命中 PCDN 模式（按当前档位） */
export function matchesPcdn(url: string, aggressive: boolean, allowlist: string[]): boolean {
  try {
    const host = new URL(url).hostname.replace(/\.$/, '');
    const patterns = aggressive ? ALL_PATTERNS : BASE_PATTERNS;
    return patterns.some((domain) => matchesDomain(host, domain)) &&
      !allowlist.some((domain) => matchesDomain(host, domain));
  } catch {
    return false;
  }
}

/** webRequest 监听器过滤的 URL 模式（由域名真源生成；需与 wxt.config 的 host_permissions 保持一致） */
export const WEB_REQUEST_FILTER = {
  urls: (() => {
    const candidates = [...new Set(ALL_PATTERNS)];
    // 去掉已被更宽泛域覆盖的子域（如 mcdn.bilivideo.cn ⊂ bilivideo.cn），保持 filter 精简
    const tops = candidates.filter(
      (d) => !candidates.some((o) => o !== d && d.endsWith(`.${o}`)),
    );
    return tops.map((d) => `*://*.${d}/*`);
  })(),
  types: [...REQUEST_TYPES],
};
