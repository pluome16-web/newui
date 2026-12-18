/**
 * 「这个租户能不能开张」—— **纯判定,无 IO**,平台列表 / 租户详情 / 开户成功弹窗
 * 三处共用同一份。
 *
 * 为什么要有这个模块:2026-08-27 逐模块盘点实测,平台开完户只弹一句
 * 「已创建租户 X,管理员账号:Y」—— 读起来像已经能用了,而实际上**两步必做动作
 * 一步都没做**,且平台侧没有任何地方看得出来:
 *
 *  ① **没绑域名 = 那个租户的管理员无处可登**。生产开着后台域名分离
 *    (`PLATFORM_ADMIN_HOST`),租户运营只能在**自己租户已绑定的域名**上登录 ——
 *    没绑域名时 `adminHostContext()` 对任何 Host 都判不出这个租户,于是
 *    `operatorMatchesContext` 恒 false。实测:给未绑域名租户的管理员签一个**有效**会话,
 *    四个域名全部 307 回登录页;对照组(已绑域名的租户)在自己域名下 200。
 *  ② **一款游戏都没授权**(2026-08-27 起 `ensureTenantGames` 落的是 `allowed: false`),
 *    租户在自己后台上不了架;就算授权了,还要租户自己上架,玩家才看得到 ——
 *    两道闸都开才可见,而它们分属两方。
 *
 * 判据故意只有这两条 —— 它们是「玩家进得来 + 有东西可玩」的最小集合,
 * 各自不满足时的失败形态都是**静默的**(没人报错,只是没人能用)。
 * 品牌名、Logo、主色这些不进来:缺了只是难看,不是打不开。
 */

export interface TenantLaunchState {
  /** 已绑定的域名数 */
  domains: number;
  /** **平台已授权**(allowed)的游戏数 */
  allowedGames: number;
  /** **租户已上架**(published)的游戏数 */
  publishedGames: number;
}

export interface LaunchStep {
  // ⚠️ 下面这些字符串会直接进 antd 的 <Text>/<Alert>。**不许写 markdown 星号** ——
  // antd 不解析 markdown,`**x**` 会原样显示成字面星号(仓库为此栽过一次,
  // 见 docs/operations.md「已按此法验收过的页面」第一行)。要强调就在渲染处包 <strong>。
  key: 'domain' | 'grant' | 'publish';
  /** 运营该去做的那件事 */
  label: string;
  /** 不做会怎样 —— 说后果,不说「请配置」 */
  why: string;
  /**
   * 详情页里对应那一段所在的 **Tab key**(2026-08-27 从锚点改过来)。
   * 页面拆成 Tab 之后锚点不再可用 —— 目标可能在一个没渲染的 Tab 里,点了什么都不会发生。
   */
  tab: string;
}

/** 还**没做**的开张步骤。空数组 = 已开张。 */
export function pendingLaunchSteps(s: TenantLaunchState): LaunchStep[] {
  const steps: LaunchStep[] = [];
  if (s.domains <= 0) {
    steps.push({
      key: 'domain',
      label: '绑定访问域名',
      why: '没有域名,玩家进不来 —— 而且这个租户的管理员也登不进后台(后台按域名分离,租户运营只能在自己租户的域名上登录)。',
      // 「基础配置」2026-08-28 并进了「概览与配置」。指向一个不存在的 key 时
      // antd 的 Tabs 会渲染出一个**空白面板**(不报错),这一步的链接就废了。
      tab: 'overview',
    });
  }
  // **授权在上架之前**:2026-08-27 起新租户开出来时一款都没授权(用户拍板),
  // 租户在自己后台根本上不了架。顺序反了的话,清单会让平台去催一件对方做不到的事。
  if (s.allowedGames <= 0) {
    steps.push({
      key: 'grant',
      label: '授权游戏',
      why: '新租户开出来时一款游戏都没授权,租户在自己后台上不了架。用「游戏授权」里的筛选按来源或品类圈出范围,批量授权。',
      tab: 'games',
    });
  }
  if (s.publishedGames <= 0) {
    steps.push({
      key: 'publish',
      label: '等租户上架',
      // ⚠️ 这一步**不是平台能做的** —— 上架归租户。列在这里是让平台看得见「对方还没动」,
      // 好去催;点进去只能看到授权状态,平台改不了上架。措辞必须说清是谁的事,
      // 否则平台会在授权 Tab 里找一个并不存在的「上架」开关。
      why: '授权之后,租户还要在自己后台把游戏上架,玩家才看得到。这一步归租户做,平台只能看到进度。',
      tab: 'games',
    });
  }
  return steps;
}

export function isLaunched(s: TenantLaunchState): boolean {
  return pendingLaunchSteps(s).length === 0;
}

/** 列表里那一格的短标签,如「缺:域名、上架」。已开张返回 null。 */
export function launchGapLabel(s: TenantLaunchState): string | null {
  const steps = pendingLaunchSteps(s);
  if (steps.length === 0) return null;
  const short: Record<LaunchStep['key'], string> = { domain: '域名', grant: '授权', publish: '上架' };
  return `缺:${steps.map((x) => short[x.key]).join('、')}`;
}
