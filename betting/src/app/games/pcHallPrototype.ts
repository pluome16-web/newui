// 电脑端分类横幅的固定演示文案。与租户上架分类和厂商清单分开，绝不作为目录数据源。
/** PC 游戏厅原型的六个内置分类横幅。演示阶段按稿固定展示,不代表实时目录或资金规则。 */
export const PC_HALL_PROTOTYPE: Record<string, {
  title: string;
  crumb: string;
  kicker: string;
  glyph: string;
  description: string;
  metrics: readonly (readonly [string, string])[];
}> = {
  live: {
    title: '真人视讯', crumb: '真人视讯', kicker: 'LIVE CASINO', glyph: '🃏',
    description: 'Evolution · AG · DG · WM · SA 五大厂商，百家乐 / 轮盘 / 龙虎 / 骰宝，中文荷官实时开牌。',
    metrics: [['186', '在线桌台'], ['128', '在线荷官'], ['5', '厂商']],
  },
  egame: {
    title: '电子游艺', crumb: '电子游艺', kicker: 'SLOTS', glyph: '🎰',
    description: 'PG · JILI · PP · JDB · CQ9 · Red Tiger，1,242 款老虎机；RTP 公示，试玩免登录。',
    metrics: [['1,242', '款游戏'], ['6', '厂商'], ['96.8%', '平均 RTP']],
  },
  sports: {
    title: '体育', crumb: '体育', kicker: 'SPORTS', glyph: '⚽',
    description: '沙巴体育 · 足球 / 篮球 / 网球 / 电竞，赛前 + 滚球，串关最高 10 串 1。',
    metrics: [['326', '今日赛事'], ['48', '滚球中'], ['1', '厂商']],
  },
  boardcard: {
    title: '棋牌', crumb: '棋牌', kicker: 'CARD GAMES', glyph: '🀄',
    description: '开元 · KingMaker · 乐游，牛牛 / 炸金花 / 斗地主 / 德州，真人实时匹配。',
    metrics: [['64', '款游戏'], ['3', '厂商'], ['3,208', '在线']],
  },
  fishing: {
    title: '捕鱼', crumb: '捕鱼', kicker: 'FISHING', glyph: '🐟',
    description: 'JILI · JDB · CQ9 · KA，千炮捕鱼 / 捕鱼大师，最高 ×1000 倍炮，多人同屏。',
    metrics: [['27', '款游戏'], ['4', '厂商'], ['×1000', '最高倍率']],
  },
  inhouse: {
    title: 'FGG 专题游戏', crumb: 'FGG 专题游戏', kicker: 'FGG ORIGINALS', glyph: 'FGG',
    description: '平台自研专区：加密哈希 / 幸运转盘 / 秒开彩 / Crash / Mines，公平可验证（Provably Fair），只在 NFGG。',
    metrics: [['12', '款自研'], ['0.5%', '抽水'], ['可验证', '公平性']],
  },
  // 线上 FGG 专题页沿用加密指数分类地址；服务端目录为它返回原型演示游戏。
  cryptoindex: {
    title: 'FGG 专题游戏', crumb: 'FGG 专题游戏', kicker: 'FGG ORIGINALS', glyph: 'FGG',
    description: '平台自研专区：加密哈希 / 幸运转盘 / 秒开彩 / Crash / Mines，公平可验证（Provably Fair），只在 NFGG。',
    metrics: [['12', '款自研'], ['0.5%', '抽水'], ['可验证', '公平性']],
  },
};
