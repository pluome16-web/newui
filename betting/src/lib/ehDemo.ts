import 'server-only';
import { prisma } from './prisma';
import { writeAudit } from './audit';
import {
  EH_DEMO_SWITCH_KEY, parseAdminSwitch, serializeAdminSwitch, ehDemoState,
  type EhDemoState,
} from './ehDemoSpec';

/**
 * EliteHubz 试玩通道后台开关的**读写**(判定口径在 `ehDemoSpec.ts`,那边无 IO、有单测)。
 *
 * 这里只做两件事:把后台开关从库里取出来 / 写回去。**判定一行都不许在这里重写** ——
 * 两处各写一遍的形态是「界面显示试玩、`/start` 实际传的是真钱」,而两边代码单看都对。
 */

/**
 * 读 EliteHubz 当前走哪条通道(总闸 + 后台开关合并)。判定在 `ehDemoSpec.ehDemoState`,**这里一行都不重写**。
 * 三个消费方:`elitehubz/client.ts` 的 `/start`(决定 `Demo` 传什么)、玩家启动页(试玩标识)、
 * 服务状况页(通道那一行)—— 三处必须读同一个函数,否则会出现「页面标着试玩、实际传的是真钱」。
 * 库里没有行 = 后台开关为开(总闸已经是显式动作,不该再让人点第二次)。
 */
export async function ehDemoStateNow(): Promise<EhDemoState> {
  const row = await prisma.systemState
    .findUnique({ where: { key: EH_DEMO_SWITCH_KEY }, select: { value: true } })
    .catch(() => null); // 读不到就按缺省(开)走 —— 安全侧在总闸,不在这一层
  return ehDemoState(process.env, parseAdminSwitch(row?.value));
}

/**
 * 改 EliteHubz 试玩通道的后台开关(平台后台「游戏供应商接入」EliteHubz 卡片,裁决 D-16)。
 * 写 `SystemState` + 写审计(**把「有没有真的生效」一起记下来**:总闸关着时开关点了也不生效,
 * 事后查审计只看到「开了」会误判),返回改完之后的状态给界面。
 * 总闸关着时也允许改 —— 运营可以先设成关,等哪天服务器开了总闸也不会突然放出来。
 */
export async function setEhDemoAdminOn(on: boolean, actorLabel: string): Promise<EhDemoState> {
  const value = serializeAdminSwitch(on);
  await prisma.systemState.upsert({
    where: { key: EH_DEMO_SWITCH_KEY },
    update: { value },
    create: { key: EH_DEMO_SWITCH_KEY, value },
  });
  const next = await ehDemoStateNow();
  await writeAudit({
    tenantId: null, // 平台级配置,不属于任何租户
    actorLabel,
    action: 'eh_demo.switch',
    targetType: 'SystemState',
    targetId: EH_DEMO_SWITCH_KEY,
    metadata: { adminOn: on, effective: next.effective, channel: next.channel, blockedReason: next.blockedReason },
  });
  return next;
}
