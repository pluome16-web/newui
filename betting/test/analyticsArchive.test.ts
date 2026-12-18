import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EVENT_TYPES, isPlayerVisible, isArchivableDespiteTier, type EventType } from '../src/lib/eventTypes';
import { archivableTypes } from '../src/lib/analyticsArchive';

const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
const ALL = Object.keys(EVENT_TYPES) as EventType[];

// 归档是**唯一**挡住事件表无限增长的东西,也是全仓唯一会**删事件行**的地方。
// 它删错一型的后果不是"少一点统计",是某个界面的数据源没了 —— 而事件表只追加、
// 删了就回不来(ADR-18)。所以「什么能删」这个判定必须钉死。

test('可删清单派生自注册表,不是手抄的', () => {
  // 手抄的后果有两个方向,都很糟:漏一型 = 那型永远不删(表白长);
  // 多抄一型 = 删掉一份别人的事实源。派生就让这两件事都不可能。
  const src = strip(readFileSync('src/lib/analyticsArchive.ts', 'utf8'));
  assert.match(src, /Object\.keys\(EVENT_TYPES\)/, '可删清单不再派生自注册表 —— 一旦手抄,漏一型/多一型都不会红');
});

test('**玩家端直接读的型永远不许被归档删掉**', () => {
  // 2026-09-02 盘点实撞:`rebate.settled` 是 telemetry 档(这个判定是对的,它不触发
  // 任何订阅者),同时是玩家「返水明细」页的**唯一数据源** —— 计提不写账本分录,
  // `RebateAccrualLog` 只存幂等锚、没有金额。两个判定各自都对,合起来是
  // 「90 天后玩家的返水明细每天丢掉最老的一天,永久且静默」。
  //
  // 判据不是「rebate.settled 不许删」(那是手抄一型的变体),是
  // **「玩家端直接读的都不许删」** —— 新增一型时这个问题会自己冒出来。
  const del = new Set(archivableTypes());
  const visible = ALL.filter((t) => isPlayerVisible(t));
  assert.ok(visible.length > 0, '没有任何型标着 playerVisible —— 这条守卫在空转');
  for (const t of visible) {
    assert.ok(!del.has(t),
      `${t} 标了 playerVisible 却在可删清单里 —— 玩家页面上那份数据到期会静默消失`);
  }
});

test('trigger 档一律不删 —— 那是钱的账(除非它自己显式表过态)', () => {
  // ⚠️ **判据在 2026-09-19(积木台批 4)改过一次,改的理由写在这里。**
  //
  // 原来这条是「只要不是 telemetry 就不许删」。那是拿**投递等级**当**保留策略**的代理,
  // 而两件事在本批分叉了:`user.login` / `user.registered` / `wallet.bound` 升到 trigger
  // (要承载注册送、当日首次登录送、绑定送),但它们的事实源仍然在别的表上
  // (`LoginEvent` / `User.createdAt` / `WithdrawalAddress`),玩家页也不读它们。
  // 照旧判的话,登录事件从升档那一刻起**再也不会被归档**:事件表按登录量无限长,
  // 而 `UserDayStat.logins` 从此不再增加 —— 两件事都零报错。
  //
  // 新判据:**不是 telemetry、又没有在注册表上显式表过态的,一律不许删。**
  // 「表态」是 `archivableDespiteTier`,而表了态的型仍然要过下面那条
  // 「事实源另有其表」的守卫 —— 两条一起才挡得住「随手标一个字段把钱的账删掉」。
  const del = new Set(archivableTypes());
  for (const t of ALL) {
    if (EVENT_TYPES[t].tier !== 'telemetry' && !isArchivableDespiteTier(t)) {
      assert.ok(!del.has(t), `${t} 不是 telemetry 档、也没显式表态,却在可删清单里 —— 这条红了就是在删钱的账`);
    }
  }
});

test('表了态才删得掉:`archivableDespiteTier` 不是白名单,是一张要签字的表', () => {
  // 这条守的是上面那条判据放开的那个口子。两个方向都钉:
  //  ① 表过态的型**必须真的进了可删清单** —— 标了却删不掉 = 那个字段是假配置面;
  //  ② 表过态的型**必须不是玩家端直接读的** —— 与最上面那条同一条家法,
  //     而这里要单独再钉一次:上面那条只扫 `playerVisible` 的型,
  //     表态的型若哪天被标上 playerVisible,两条要同时红才说明这张表还在被人读。
  const marked = ALL.filter((t) => isArchivableDespiteTier(t));
  assert.ok(marked.length > 0, '一个表态的型都没有 —— 这条守卫在空转(批 4 应有三型)');
  const del = new Set(archivableTypes());
  for (const t of marked) {
    assert.ok(del.has(t), `${t} 表了态却不在可删清单里 —— archivableDespiteTier 成了没人读的字段`);
    assert.ok(!isPlayerVisible(t), `${t} 既表态可删、又标着玩家端直接读 —— 两者只能取一个`);
  }
});

test('剩下能删的每一型,事实源都另有其表(这是"能删"的真正理由)', () => {
  // 归档的注释一直写着「其余 telemetry 只删不计数,**它们的事实源另有其表**」。
  // 那句话 2026-09-02 之前对 19 型里的 18 型成立 —— 差的那一型就是上面那条守卫。
  //
  // 这里把「另有其表」逐型写出来,而不是让它停留在一句注释里:
  // 新增一个 telemetry 型时,要么在这张表里写清它的事实源,要么标 playerVisible。
  // **两条路之外没有第三条** —— 而在此之前,第三条路(什么都不做)是默认。
  const SOURCE_OF: Record<string, string> = {
    'vip.levelup': 'User.vipLevel',
    'bonus.granted': 'BonusGrant',
    'bonus.resolved': 'BonusGrant',
    'reward.granted': 'RewardGrant',
    'vip.reward.granted': 'VipReward',
    'reward.budget.blocked': 'RewardBudget(额度本身)+ 运维告警',
    'promo.exec.anomaly': '运维告警通道',
    // 被归档删掉之后丢的只是**那一次判定的便利留痕**:「他已领几笔」在 `RewardGrant` 上、
    // 「他有哪些关联账号」由风控的关联检测(会话 + 提现地址)随时重算得出来。
    // 与 `reward.budget.blocked` 同一形状:两样事实都还在,只是不再有那一行现成的答案。
    'promo.identity.blocked': 'RewardGrant(已领几笔)+ 风控关联检测(关联账号,可重算)',
    'reversal.anomaly': '运维告警通道(冲正共用件的自检计数)',
    'user.login': 'LoginEvent',
    'game.launched': 'GameRound / ProviderTransaction',
    'game.launch_failed': '无(纯行为轨迹,按设计可丢;失败没有别的表记着它)',
    'withdraw.requested': 'Transaction',
    'withdraw.resolved': 'Transaction',
    'deposit.initiated': 'DepositOrder',
    'page.viewed': 'UserDayStat(归档时压进去的浏览总数)',
    'session.heartbeat': 'UserDayStat(归档时压进去的心跳数)',
    'user.registered': 'User.createdAt',
    'wallet.bound': 'WithdrawalAddress(行本身 + payload 里的 addressId 就是它的主键)',
    'user.logout': '无(纯行为轨迹,按设计可丢)',
    'password.reset.requested': 'PasswordResetToken + AuditLog',
    'password.reset.completed': 'User.passwordResetAt + AuditLog',
  };
  for (const t of archivableTypes()) {
    assert.ok(SOURCE_OF[t],
      `${t} 会被归档删掉,而这里没写它的事实源在哪 —— 要么补上,要么它其实该标 playerVisible`);
  }
  // 反向:表里不许有已经不在可删清单里的型(删了型或改了档位却忘了清理这张表)
  const del = new Set<string>(archivableTypes());
  for (const t of Object.keys(SOURCE_OF)) {
    assert.ok(del.has(t), `${t} 已经不在可删清单里了,这张表该跟着清理 —— 留着会让下一个人以为它还会被删`);
  }
});
