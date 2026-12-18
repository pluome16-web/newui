/**
 * 后台的**两侧**:平台后台与租户后台各占一个地址前缀。
 *
 * ── 为什么要有这一层(PRD `2026-08-12-admin-url-split`)──────────────────────
 * 改动前两侧共用 `/admin/*`,靠一张 `TENANT_ONLY_PATHS` 清单区分 —— 而那张清单
 * **在 `src/` 里零消费者**:注释与测试都写着「平台超管访问会被重定向」,实测那个重定向
 * 不存在,24 条里只有 2 个页面自己挡了一下。**加一页忘了登记不会红,登记了没人执行也不会红。**
 *
 * 换成地址前缀之后,「这一页属于哪一侧」变成**目录结构**,挡不住的话页面根本不在那儿。
 *
 * ── 与域名分离(`adminHost.ts`)的关系:正交,谁也替代不了谁 ────────────────
 * · **域名管「人」**:谁能在这台主机上用后台(平台操作员只在平台域名,租户操作员只在自己租户的域名)。
 * · **前缀管「页面」**:哪些页面属于哪一侧。
 * ⚠️ 勘误(2026-09-01 盘点 #7):原写「配了域名之后,平台操作员在平台域名上访问
 * 勘误 `/admin/users`(一个租户页面)**仍然进得去** —— host 判定只验人、不验页」。
 * 勘误 那句话的**后半截是错的**,而它当时被用来论证「两层都要留」。
 *
 * 实际行为(2026-09-01 实机复核,平台超管在 `admin.localhost` 上):
 * `/admin/users` → **307 重定向到 `/platform`**。挡住它的正是下面 `accessVerdict` 这一层。
 * 「host 只验人、不验页」这半句仍然成立 —— 错在由此推出「所以进得去」,它漏掉了前缀层也在挡。
 *
 * **结论不变,论据换了**:两层仍然谁也替代不了谁 —— 前缀判定替代不了域名分离,
 * 因为同一个域名下它只是应用层的一段代码,而域名分离让请求**根本到不了**。
 * **别把其中一个当成另一个的理由砍掉**,尤其别因为"反正进得去"就删掉 `accessVerdict`
 * —— 那个前提从来就不成立。`test/adminSides.test.ts` 已钉住这条结论。
 *
 * ── 本模块必须保持「纯」──────────────────────────────────────────────────
 * 不 import `server-only`、不碰 prisma、不读 headers。原因见纪律 ②ᶜ:
 * 引用链上有 `server-only` 的模块,测试文件 import 它会**整个中止**,而汇总只报 fail 数,
 * 看不出来 —— 那等于零覆盖且不报错。判定住在这里,IO 留在调用方。
 */

export type AdminSide = 'platform' | 'tenant';

/** 两侧的地址前缀。**改这里 = 改地址**,其余地方一律从这里取,不许再写字面量。 */
export const ADMIN_PREFIX: Readonly<Record<AdminSide, string>> = {
  platform: '/platform',
  tenant: '/admin',
};

export const ADMIN_SIDES: readonly AdminSide[] = ['platform', 'tenant'];

/**
 * 前缀匹配**必须精确到路径段**:`/admin` 本身,或 `/admin/` 开头。
 *
 * 裸 `startsWith('/admin')` 会连 `/administrators` 一起吃掉。现在没有这样的路由,
 * 所以它今天不是缺陷 —— 但这正是「玩家端规范里那条『先问这个名字是不是别的名字的前缀』」
 * 说的形状:等真有那个路由的那天,失败形态是**那一页被当成后台**(不渲染玩家外壳、
 * 不记获客),而没有任何东西会响。判定收进一处时顺手写对,比以后去找便宜。
 */
function underPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** 这个地址属于哪一侧?都不属于则 `null`(玩家端 / 接口 / 静态资源)。 */
export function sideOfPath(pathname: string): AdminSide | null {
  for (const side of ADMIN_SIDES) {
    if (underPrefix(pathname, ADMIN_PREFIX[side])) return side;
  }
  return null;
}

/**
 * **「这个地址是后台」的唯一判据。**
 *
 * 改动前这句话在三个地方各写了一遍,而且写法还不一致(两处裸 `startsWith`、
 * 一处精确匹配)。三处的失败形态各不相同,且**都只有肉眼或数据对账才看得见**:
 *   · 根布局的 `isBare` 漏了 → 后台被套上玩家端外壳(极光背景 / 顶栏三行 / 底部 Tab);
 *   · 根布局的 metadata 漏了 → 后台标签页显示玩家端站点标题;
 *   · 获客判定漏了 → **运营点自己的后台被记成获客流量**,污染渠道效果报表。
 * 第三条尤其阴:不报错、不难看,只是报表里悄悄多出一批"访问"。
 */
export function isAdminSurface(pathname: string): boolean {
  return sideOfPath(pathname) !== null;
}

/**
 * 去掉侧前缀,得到**「这是哪一页」**:`/platform/games` 与 `/admin/games` 都是 `/games`,
 * 两侧首页都是 `/`。
 *
 * 给「**两侧同名、内容也该一样**」的那几张表用 —— 侧栏图标、待办角标。它们描述的是
 * 「游戏目录这一页长什么样」,与谁在看无关。按完整路径做键的话,每加一页就要在两处
 * 各登记一次,而漏掉的那一半**不报错**:那一项在某一侧变成没有图标的光秃条目,
 * 或者角标恒为 0(「有几笔等你审」永远显示没有)。
 */
export function pageKeyOf(pathname: string): string {
  const side = sideOfPath(pathname);
  if (side === null) return pathname;
  const rest = pathname.slice(ADMIN_PREFIX[side].length);
  return rest === '' ? '/' : rest;
}

/** 操作员属于哪一侧 —— 唯一权威仍是「`tenantId` 是不是 null」(与 `adminScope.isPlatform` 同源)。 */
export function sideOfOperator(tenantId: string | null | undefined): AdminSide {
  return tenantId == null ? 'platform' : 'tenant';
}

export function loginPathOf(side: AdminSide): string {
  return `${ADMIN_PREFIX[side]}/login`;
}

export function homePathOf(side: AdminSide): string {
  return ADMIN_PREFIX[side];
}

export function isLoginPath(pathname: string): boolean {
  return ADMIN_SIDES.some((s) => pathname === loginPathOf(s));
}

/**
 * 自助改密页。**两侧各有一个地址**,因为后台外壳是按侧装配的;判定与页面内容共用。
 * 它同时是「首次登录强制改密」唯一放行的落点 —— 强制态下别的后台地址全部弹回这里。
 */
export function changePasswordPathOf(side: AdminSide): string {
  return `${ADMIN_PREFIX[side]}/change-password`;
}

export function isChangePasswordPath(pathname: string): boolean {
  return ADMIN_SIDES.some((s) => pathname === changePasswordPathOf(s));
}

/**
 * 「我的账号安全」页(两步验证的开通入口)。**两侧各有一个地址**,判定与页面内容共用。
 * 它同时是「超管强制绑定两步验证」唯一放行的落点(2026-09-20 T36)—— 强制态下别的后台地址
 * 全部弹回这里;与 `changePasswordPathOf` 是同一个形状,闸也在同一处(`AdminRootLayout`)。
 */
export function securityPathOf(side: AdminSide): string {
  return `${ADMIN_PREFIX[side]}/security`;
}

export type AccessVerdict =
  | { ok: true }
  /** 未登录 —— 去**这一侧**的登录页,不是另一侧的。 */
  | { ok: false; reason: 'unauthenticated'; redirectTo: string }
  /** 登录了但走错门 —— 回自己那一侧的首页,**不登出**(这是我们自己人误点书签的常态)。 */
  | { ok: false; reason: 'wrong-side'; redirectTo: string };

/**
 * 一次判完「这个人能不能看这个地址」。
 *
 * `operatorTenantId`:`undefined` = 未登录;`null` = 平台操作员;字符串 = 租户操作员。
 * **三态不能压成两态** —— 把「未登录」和「平台操作员」都写成 falsy 的话,
 * 未登录访问平台页会被当成平台身份放行。
 */
export function accessVerdict(args: {
  pathname: string;
  operatorTenantId: string | null | undefined;
}): AccessVerdict {
  const side = sideOfPath(args.pathname);
  if (side === null) return { ok: true }; // 不是后台地址,本判定不管

  if (args.operatorTenantId === undefined) {
    return { ok: false, reason: 'unauthenticated', redirectTo: loginPathOf(side) };
  }
  const mine = sideOfOperator(args.operatorTenantId);
  if (mine !== side) {
    return { ok: false, reason: 'wrong-side', redirectTo: homePathOf(mine) };
  }
  return { ok: true };
}
