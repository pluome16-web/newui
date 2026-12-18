// 自研彩票的**码本**(纯层:无 IO、无 `server-only`,所以能真跑单测)。
//
// ── 为什么从 `games.ts` 搬出来(2026-09-07,战役「返水按场馆定价」T01)──────────
// `isLotteryMeteringCode` 只有三行、纯得不能再纯,但它原来住在 `games.ts` 里 ——
// 而那个文件的引用链上有 `prisma` 与整个游戏目录面。场馆归属纯层 `venueSpec.ts`
// 要按 `lotteryCode` 归并六合彩各玩法,引它就等于把数据库拉进纯层,断言从此要连库跑。
// 所以**只搬不改**:码本挪到这里,`games.ts` 从这里 re-export,对外签名一个字不变。
// 与 `fundsMath.ts` 是同一个动作(纪律 ②ᶜ:先问「是没人写测试,还是写了跑不起来」)。
//
// ⚠️ **勘误(2026-09-07,本单开工时实测)**:T01 派单说搬的理由是「`games.ts` 带
// `import 'server-only'`,tsx 下 import 即抛、整个测试文件零断言」。**那条机制今天不成立** ——
// 本仓库 2026-08-05 起把 `server-only` vendor 成了空实现(`package.json` 里
// `"server-only": "file:vendor/server-only"`,`vendor/` 已跟踪进仓库,干净检出也是空实现),
// 实测 `npx tsx -e "import('./src/lib/gameCategories.ts')"` 打印 IMPORT OK。
// 搬运本身仍然是对的,只是**理由是上面那条(纯层不许拉 IO),不是 abort**。
//
// **不许在别处再写一份归并/识别判定** —— 两份判定必漂,而漂了之后「玩家在返水页
// 看到的行」与「计提真正落的桶」会对不上,两处代码单看都对。

// 自研彩票的大厅目录条目(不进 GameDef 注册表——那会被 /games/[game] 即时结算页当游戏处理;
// PRD 复审 G1/G2)。玩法计量码 <code>:<play> 不入目录,仅作 gamePlane/返水/事件键。一期只 hk6。
export const LOTTERIES: { code: string; name: string; emoji: string; description: string }[] = [
  { code: 'hk6', name: '香港六合彩', emoji: '🎯', description: '投注池 · 定时开奖 · 特码/正码/连码' },
];
export const LOTTERY_CODES = new Set(LOTTERIES.map((l) => l.code));

/** 计量码(`{彩种}:{玩法}`,如 `hk6:tema`)→ 是不是彩票。
 *  这类码**不入游戏目录**(games.ts 顶部注释),只作 gamePlane / 返水 / 事件键;
 *  分类解析必须靠前缀识别,否则会落进「原创」组 —— 见 gameCategories.resolveCategory。 */
export function isLotteryMeteringCode(code: string): boolean {
  const i = code.indexOf(':');
  return i > 0 && LOTTERY_CODES.has(code.slice(0, i));
}
