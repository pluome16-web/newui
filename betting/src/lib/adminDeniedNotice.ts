import { PLATFORM_MENUS, TENANT_MENUS, canSeeMenu, menuPerms, permissionLabel, type MenuDef } from './permissions';
import { homePathOf, type AdminSide } from './adminSides';

/**
 * **「被挡之后落在哪、说什么」**(TW2,2026-09-21,走查清单 #39 #40 #48)。
 *
 * 后台的准入判定(`pageGuard` 的权限闸 · `AdminRootLayout` 的 `accessVerdict`)原来只会把人静默弹回自己那侧首页,
 * 没权限的人不知道是没权限、是链接过期、还是系统坏了。这里补的**只是那一句话**:
 * 谁能进哪一页、菜单谁可见,**一个字没改** —— 判定仍在原处,本模块只编码「弹回地址上带什么」与「读回来怎么说」。
 *
 * ── 三条边界 ───────────────────────────────────────────────────────────────
 * ① **地址上只放固定枚举与登记表里的路径**:`why` 只有 `permission` / `side`;`denied` 只在被拒地址**恰好**
 *    是本侧菜单登记表里的某一项时才写。不放任何用户数据、不放查询串、不放不在登记表里的路径。
 * ② **读回来绝不渲染参数原文**:`denied` 只用来去登记表里**按 path 精确查**中文名与所需权限,查不到就说「那个页面」。
 *    伪造的 `?denied=<script>` / 超长串 / `//evil.example` 一律走通用话,页面上出现的每个字都来自登记表或本文件的固定话术。
 * ③ **走错门的话术不向租户侧透露平台后台存在**(与 `test/adminSides.test.ts` 那条「租户不知道平台后台存在」同一条口径):
 *    平台账号进租户页,可以直说「属于租户后台」;**反过来租户账号进平台页,只说「你的账号打不开」**,不出现「平台」两个字。
 *
 * 本模块必须保持**纯**(无 `server-only`、无 IO):判定与话术都有单测,接线处只做「拼地址」「读参数」。
 */

/** 弹回原因:权限不够 / 走错门(两侧地址不属于自己)。 */
export type DeniedWhy = 'permission' | 'side';

export const DENIED_WHY_PARAM = 'why';
export const DENIED_PATH_PARAM = 'denied';

const WHY_VALUES: readonly DeniedWhy[] = ['permission', 'side'];

function menusOf(side: AdminSide): readonly MenuDef[] {
  return side === 'platform' ? PLATFORM_MENUS : TENANT_MENUS;
}

/** 按 path **精确**在本侧菜单登记表里找一项。找不到(含任何不是登记路径的串)返回 undefined。 */
function registeredMenu(side: AdminSide, path: unknown): MenuDef | undefined {
  if (typeof path !== 'string') return undefined;
  return menusOf(side).find((m) => m.path === path);
}

/**
 * 弹回地址。`side` 是**被弹回的那个人所在的一侧**(= 落点是哪一侧的首页)。
 *
 * `pathname` 是他想打开的那个地址(`x-pathname`);只有它恰好是本侧菜单登记的路径才会写进地址,
 * 否则只带 `why`(读回来说「那个页面」)。`side` 原因不带路径 —— 话术是固定的。
 */
export function deniedRedirectPath(args: { side: AdminSide; why: DeniedWhy; pathname?: string | null }): string {
  const params = new URLSearchParams();
  params.set(DENIED_WHY_PARAM, args.why);
  if (args.why === 'permission' && registeredMenu(args.side, args.pathname)) {
    params.set(DENIED_PATH_PARAM, args.pathname as string);
  }
  return `${homePathOf(args.side)}?${params.toString()}`;
}

/** 页面 `searchParams` 的形状(Next 给的:值可能是字符串、数组或缺省)。 */
export type DeniedSearchParams = Readonly<Record<string, string | string[] | undefined>>;

function permissionText(side: AdminSide, denied: unknown): string {
  const menu = registeredMenu(side, denied);
  if (!menu) return '你没有权限打开那个页面,请联系管理员开通。';
  const names = menuPerms(menu).map(permissionLabel);
  const need = names.length === 1 ? `「${names[0]}」权限` : `${names.map((n) => `「${n}」`).join('')}中的任一项权限`;
  return `你没有权限打开「${menu.label}」(需要${need}),请联系管理员开通。`;
}

/**
 * 首页顶部那条提示的文字。**没有(或认不出)`why` 参数 = 返回 null = 不渲染,一个像素都不占。**
 *
 * `side` 是**当前首页属于哪一侧**(= 这个人所在的一侧)。返回值里的每个字都来自登记表或这里的固定话术,
 * 绝不含 `searchParams` 的原文。
 */
export function deniedNoticeText(side: AdminSide, searchParams: DeniedSearchParams): string | null {
  const why = searchParams[DENIED_WHY_PARAM];
  if (typeof why !== 'string' || !WHY_VALUES.includes(why as DeniedWhy)) return null;
  if (why === 'permission') return permissionText(side, searchParams[DENIED_PATH_PARAM]);
  return side === 'platform'
    ? '这个页面属于租户后台,平台账号不能打开,已回到平台首页。'
    : '这个页面你的账号打不开,已回到首页。';
}

/** 没有「查看概览」权限的人在首页看到的说明页要用的三样东西。 */
export interface NoDashboardLanding {
  /** 缺的那项权限的中文名(取自权限登记表,不手写)。 */
  permissionName: string;
  /** 他能用的**第一个**菜单项(按菜单登记表的顺序、`canSeeMenu` 判可见,排除首页自己);一项都没有 = null。 */
  landing: { path: string; label: string } | null;
}

export const DASHBOARD_PERMISSION = 'dashboard.view';

export function noDashboardLanding(side: AdminSide, permissions: readonly string[]): NoDashboardLanding {
  const home = homePathOf(side);
  const first = menusOf(side).find((m) => m.path !== home && canSeeMenu(m, permissions));
  return {
    permissionName: permissionLabel(DASHBOARD_PERMISSION),
    landing: first ? { path: first.path, label: first.label } : null,
  };
}
