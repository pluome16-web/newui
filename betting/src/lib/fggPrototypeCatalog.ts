import 'server-only';
import type { BrowseGame } from './gameBrowse';

// The PC prototype is a demonstration catalogue. These entries are served by the
// backend browse path and lead to the prototype demo; none can place a wager.
const GAMES = [
  ['hash-baccarat', '哈希百家乐', '🃏'],
  ['hash-odd-even', '哈希单双', '🔐'],
  ['hash-banker-player', '哈希庄闲', '🔐'],
  ['lucky-wheel', '幸运转盘', '🎡'],
  ['instant-lottery', '秒开彩', '⏱'],
  ['crash', 'Crash 火箭', '🚀'],
  ['mines', 'Mines 扫雷', '💣'],
  ['plinko', 'Plinko 弹珠', '🔵'],
  ['dice', 'Dice 骰子', '🎲'],
  ['limbo', 'Limbo', '🌌'],
  ['keno', 'Keno 快乐彩', '🎱'],
  ['hilo', 'Hilo 高低', '📈'],
] as const;

const HUES = [350, 45, 210, 265, 160, 330, 30, 190, 120, 280, 350, 45] as const;

export function fggPrototypeCatalog(category: { id: string; label: string; sortOrder: number }): BrowseGame[] {
  return GAMES.map(([slug, name, emoji], index) => {
    const popularity = 1000 - index * 37;
    return {
      code: `fgg-demo:${slug}`,
      name,
      emoji,
      description: 'FGG 自研 · 原型演示',
      kind: 'inhouse',
      provider: 'inhouse',
      categoryId: category.id,
      categoryLabel: category.label,
      categorySort: category.sortOrder,
      href: `/fgg-demo.html?g=${encodeURIComponent(name)}`,
      imageUrl: null,
      pcImageUrl: null,
      maskLabel: null,
      subCatId: null,
      prototypeDemo: true,
      prototypeHue: `hsl(${HUES[index]} 80% 55%)`,
      prototypeBadge: index % 5 === 0 ? 'hot' : index % 3 === 0 ? 'new' : null,
      prototypeHeat: popularity > 800 ? '火爆' : popularity > 400 ? '热门' : '常规',
    };
  });
}
