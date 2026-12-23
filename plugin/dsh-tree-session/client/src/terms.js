// src/terms.js — ```terms fence 内容 → chip 词表。
// 纯函数：零 DSH 运行时依赖。容忍两种生成侧语法整行包裹（@@term@@ / ==term==，
// 容错——现行指令每行一词不加包裹）；空/超长(>60)/重复过滤；硬上限 12 词
// （生成侧指令软约束 3-8 词/条，renderTermsFenceDirective；硬上限只防畸形产出）。
export const TERMS_FENCE_LANG = 'terms';

export function parseTerms(code) {
  const out = [];
  const seen = new Set();
  for (const rawLine of String(code ?? '').split(/\r?\n/)) {
    let t = rawLine.trim();
    if (!t) continue;
    t = t.replace(/^@@\s*([\s\S]+?)\s*@@$/u, '$1').replace(/^==\s*([\s\S]+?)\s*==$/u, '$1').trim();
    if (!t || t.length > 60) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= 12) break;
  }
  return out;
}