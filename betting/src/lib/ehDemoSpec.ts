/**
 * **EliteHubz 试玩通道的开关判定**(纯函数,无 IO —— 可被单测直接喂数据跑)。
 *
 * ── 为什么是两道闸,而不是一个开关 ────────────────────────────────────────
 *
 *   总闸(服务器 `.env` 的 `ELITEHUBZ_DEMO`)= 「这台服务器**允许不允许**走试玩通道」
 *   后台开关(数据库)                      = 「现在**开着没有**」
 *
 * 试玩通道 = `/start` 传 `Demo: true`,走的是**对方自己的 Demo 通道**:
 * 不经无缝钱包、不产生任何账本流水。开着 = 玩家在真实站点里以为在真玩,
 * 余额不动、零提示 —— 所以总闸留在服务器上,后台被误点也开不起来;
 * 后台开关的价值是**出事时不用登服务器就能立刻切回真钱**。
 *
 * ── 「假配置面」在这里是必须防的 ──────────────────────────────────────────
 * 两道闸的代价是:总闸关着时,后台那个开关**点了不会有任何效果**。
 * 这正是本项目反复出事的形态(字段在、开关在、没人读,而界面看起来一切正常)。
 * 所以本模块把**「为什么关着」也算进产出**(`blockedReason`)——
 * 界面只负责渲染这句话,不许自己判断。判定与文案同源,就不可能出现
 * 「界面说能开、实际开不了」或者反过来。
 *
 * ── 历史:这套形状原来是给「内置 PP 演示厅」写的 ───────────────────────────
 * 本文件曾叫 `ppDemoSpec.ts`,里面住着两家。PP 电子(我方直连的那个模拟器)已于
 * 2026-09-04 整家退役,PP 那一半连同两道闸一起删除,只剩 EliteHubz 这一半。
 * 两者**从来不是一回事**,危险方向正好相反 —— 那个已删的演示厅是我方自建的假 RGS、
 * 走真实账本、玩家能赢真钱;试玩通道是对方的 Demo,一分钱都不动。
 */
import { providerGamesAvailable } from './deploymentMode';

/**
 * 数据库里存的值 → 布尔。**没有行 = 开**(保持总闸放行时的既有行为)。
 * 只有显式存了 `'off'` 才算关 —— 存坏了的值一律当开,与「总闸才是安全侧」一致。
 */
export function parseAdminSwitch(raw: string | null | undefined): boolean {
  return (raw ?? '').trim() !== 'off';
}

/** 布尔 → 数据库值。 */
export function serializeAdminSwitch(on: boolean): string {
  return on ? 'on' : 'off';
}

// ── EliteHubz 试玩通道(2026-09-04,供应商接入面 task-07;盘点 #2)──────────────
//
// 盘点时的形态:接入时又写了一份裸读 env 的 `ehDemo()`,全仓只有它一个读方,
// 后台与服务状况页都不显示,玩家页面也没有任何标识 —— 于是「租户上架 222 款、
// 30 天 25 次启动、钱包流水为 0」这件事没人读得出走的是哪条通道。
//
// 拦截原因只有两档:试玩走的是真供应商自己的通道,不存在「绕过真供应商自签自结」那一类风险。

export type EhDemoBlockedReason = 'instance' | 'envOff';
/** 启动实际走的通道。给玩家页标识与服务状况页那一行用 —— **两处都从这里取词,不许各写一遍**。 */
export type EhChannel = 'demo' | 'real';

export interface EhDemoState {
  serverAllows: boolean;
  adminOn: boolean;
  /** 两道闸都开才算开 = `/start` 传 `Demo: true`。 */
  effective: boolean;
  blockedReason: EhDemoBlockedReason | null;
  /** `effective` 的另一种说法:`demo` = 试玩通道,`real` = 真钱通道。 */
  channel: EhChannel;
}

/** 每种拦截原因给运营看的一句话。**与判定同源**,界面不许另写一份。 */
export const EH_DEMO_BLOCKED_TEXT: Record<EhDemoBlockedReason, string> = {
  instance: '这是自建部署,本来就不提供第三方游戏,试玩通道无从谈起。',
  envOff: '本服务器未开放 EliteHubz 试玩通道,启动一律走真钱。要用它,需在服务器 .env 里设 ELITEHUBZ_DEMO=1 并重启;开放之后这个开关才管用。',
};

/** 通道给人看的词。玩家页的标识、服务状况页那一行、后台文案都从这里取。 */
export const EH_CHANNEL_LABEL: Record<EhChannel, string> = { demo: '试玩', real: '真钱' };

/**
 * 总闸:**这台服务器允不允许**走试玩通道。`env` 只读两个键:部署形态与 `ELITEHUBZ_DEMO`。
 * `ELITEHUBZ_DEMO` 必须恰好 `=1`(带空白算数);空串 / 未设 / 其它值一律真钱。
 */
export function ehDemoServerGate(env: Record<string, string | undefined>): EhDemoBlockedReason | null {
  if (!providerGamesAvailable(env as NodeJS.ProcessEnv)) return 'instance';
  if ((env.ELITEHUBZ_DEMO ?? '').trim() !== '1') return 'envOff';
  return null;
}

/**
 * 合起来算最终状态。
 *
 * `adminOn` 的缺省是**开**(见 `parseAdminSwitch`):总闸已经是一个显式动作了,
 * 配了 `ELITEHUBZ_DEMO=1` 却还要再去后台点一次,只会让人以为「配了没生效」。
 */
export function ehDemoState(env: Record<string, string | undefined>, adminOn: boolean): EhDemoState {
  const blockedReason = ehDemoServerGate(env);
  const serverAllows = blockedReason === null;
  const effective = serverAllows && adminOn;
  return { serverAllows, adminOn, effective, blockedReason, channel: effective ? 'demo' : 'real' };
}

/** 后台开关在数据库里的键。 */
export const EH_DEMO_SWITCH_KEY = 'ehDemo.adminOn';
