/**
 * 游戏目录的**跨模块一致性核对**判据层(纯函数,无 IO,可直接喂数据跑)。
 *
 * ── 为什么需要它(2026-08-29 两级分类 + 游戏状态盘点之后)────────────────────
 * 那次盘点前后一共撞出四个缺陷,而**每一个都不是「某段代码写错了」**——
 * 每个文件单看都对,是两段合起来漂了:
 *
 *  ① 自建二级脱离它的一级:成员关系**存了下来**,而一级可以事后改,没人维护一致性
 *     → 界面显示「原创 / 测试彩票」,而测试彩票挂在彩票下面;**返水按错档结算**。
 *  ② cryptogame 那条同步路径只写 `upstreamEnabled`、不打 `missingSince`
 *     → 那批游戏永远停在「维护中」,升级不到「疑似退市」,状态机断了。
 *  ③ 「批量上架筛选结果」少收四个筛选维度 → 按钮写 399 款、实际动 2361 款。
 *  ④ `ProviderGame` 不在缓存失效清单里 → 平台停用只靠 10s 绝对 TTL 碰巧生效。
 *
 * 四个的**共同形状**是同一个:**同一个事实被记在两个地方,或同一件事有两条路径去做**
 * ——而没有任何东西核对它们是否还一致。静态审查看不见这一类(读代码时两边都合理),
 * 守卫也只挡得住「代码写法变了」,挡不住「数据漂了」。
 *
 * ③④ 属于**代码层**的两份名单,已由守卫钉住(elitehubz.test 的维度清单、
 * gameVendorLevel.test 的失效清单)。①② 属于**数据层**,只有真去查一遍才知道 ——
 * 这一层就是为它们写的,并把同一形状的其余不变量一并收进来。
 *
 * ── 判据在这一层、取数在 `catalogAudit.ts` ────────────────────────────────
 * 与 `ledgerAuditSpec` 同一形态,同一条理由:取数要打库(带 `server-only`),
 * 测试文件 import 它会在 import 阶段整个中止(本仓库 2026-08-05 因此有 14 个测试
 * 文件覆盖为零)。判据留在那边 = 只能 grep 源码,而 grep 证明不了谓词此刻返回什么。
 *
 * ── 写判据的三条口径(与 cronDegraded 文件头同源)──────────────────────────
 * • **只报异常,不报正常状态的一部分**。一页里只要有一行永远亮的,整页就没人看了。
 * • **事实与结论分开**:取数层只回事实,「几条算出事」属于运维口径、会变。
 * • **0 不该被当成「全都对」**。每一类都带一个 `checked` 计数,防的是
 *   「查询写错了、扫到 0 行、于是全绿」—— 那是最坏的形态(纪律 ②:空转比红更糟)。
 */

/**
 * 一次核对取到的**事实**。只放事实,不放结论。
 *
 * 每一项都遵循「**先说扫了多少、再说有几条不对**」:分母缺席时,分子为 0
 * 分不出「真的没问题」和「压根没查」。
 */
export interface CatalogAuditFacts {
  /** ① 自建二级的成员行:扫了多少条。 */
  subMembersChecked: number;
  /**
   * ① 其中**父分类与游戏当前一级不一致**的条数(跨父孤儿)。
   *
   * 写侧已经会在改一级时清掉(`dropOrphanSubCatMembers`),读侧还滤了一道 ——
   * 这里查的是**两道都没兜住的残留**,理论上恒为 0。非 0 = 有一条写入路径绕过了清理。
   */
  subMembersOrphaned: number;
  /**
   * ① 成员行的 `tenantId` 与它所属二级的 `tenantId` 不一致的条数。
   *
   * schema 注释原话是「与所属 GameSubCategory 的 tenantId 一致(**写入方保证一致**)」——
   * 「写入方保证」= 没有任何约束保证。唯一约束是 `(tenantId, gameCode)`,
   * 冗余的那一列写错了不会报错,而它一旦错,「同一侧一款游戏只属于一个二级」
   * 这条约束就形同虚设(同一款游戏能进两个二级,费率解析取到哪个看运气)。
   */
  subMembersSideMismatch: number;

  /** ② 三方游戏目录:扫了多少行。 */
  providerGamesChecked: number;
  /**
   * ② **对方已下架、却没有时间锚**的行数(`upstreamEnabled=false` + `missingSince=null`)。
   *
   * 非 0 = 那些游戏的状态机卡死在「维护中」,永远升级不到「疑似退市」,
   * 于是永远不会有人去确认退市。cryptogame 那条路径就是这么漏的。
   * (已人工确认退市的行不算 —— 它们已经走完流程,时间锚没有意义。)
   */
  missingAnchorMissing: number;
  /**
   * ② **停用了却没填原因**的行数。停用是必填原因的(界面与接口都拦),
   * 非 0 = 有一条写入路径绕过了那道校验,而三个月后没人知道为什么停的。
   */
  disabledWithoutReason: number;
  /**
   * ② **启用着却还留着停用痕迹**的行数(`enabled=true` 但 reason/at/by 任一非空)。
   *
   * 启用时要把痕迹清干净 —— 留着的话下次看到 `disabledReason` 会以为它还停着。
   */
  enabledWithDisableTrace: number;
  /** ② **确认了退市却没记是谁按的**的行数。这个动作不可逆,没有操作人就无从追责。 */
  delistedWithoutActor: number;

  /** ③ 分类指派:扫了多少条(平台级 + 租户覆盖)。 */
  categoryAssignsChecked: number;
  /**
   * ③ **指向了别家租户私有分类**的条数。
   *
   * 平台指派只能用平台级分类、租户只能用平台的或自己的 —— 接口层两侧都拦了。
   * 非 0 = 隔离被穿了:某个租户会看到一个不属于自己的分类名。
   */
  categoryAssignsCrossTenant: number;

  /** 这一轮扫了多久(毫秒)。数据量长上来之前就给出信号。 */
  durationMs: number;
}

/** 单条发现:给运营看的一句话 + 它属于哪一类(便于以后分渠道)。 */
export interface CatalogAuditFinding {
  key: string;
  /** `critical` = 已经在错算钱或穿隔离;`warn` = 状态机/留痕坏了,不直接错钱。 */
  severity: 'critical' | 'warn';
  text: string;
}

/**
 * 扫得太慢也是信号(与 `ledgerAuditSpec` 的 SLOW_MS 同一条理由):
 * 这几条查询都走索引,目录 2366 行时应当是几十毫秒级。超过这个数说明
 * 要么数据量长上来了、要么某条查询退化成了全表扫。
 */
export const CATALOG_AUDIT_SLOW_MS = 5_000;

/**
 * 事实 → 结论。
 *
 * ⚠️ **`checked` 为 0 时报「空转」而不是「全都对」**。这是本模块最要紧的一条:
 * 一个查错了范围、扫到 0 行的核对会永远绿,而绿得比真的没问题还理直气壮。
 */
export function catalogAuditFindings(f: CatalogAuditFacts): CatalogAuditFinding[] {
  const out: CatalogAuditFinding[] = [];

  // 空转检查放最前:后面所有「=0 即正常」的判断都建立在「真的扫过」之上。
  // 目录恒有 2000+ 行,扫到 0 只可能是查询写错了范围。
  if (f.providerGamesChecked === 0) {
    out.push({
      key: 'catalog-audit-idle',
      severity: 'critical',
      text: '目录一致性核对扫到 0 行三方游戏 —— 这个核对此刻在空转,它的「全部正常」不作数。'
        + '通常是查询范围写错了,或目录同步从没成功跑过',
    });
    return out; // 空转时后面的 0 全无意义,不再往下报
  }

  if (f.subMembersOrphaned > 0) {
    out.push({
      key: 'subcat-orphan',
      severity: 'critical',
      text: `${f.subMembersOrphaned} 条自建二级的归属挂在了别的一级分类下 —— `
        + '这些游戏在列表里会显示一个不属于当前分类的二级名,返水也会按那个二级的档结算。'
        + '写侧本该在改一级时自动清掉,残留说明有一条写入路径绕过了清理',
    });
  }
  if (f.subMembersSideMismatch > 0) {
    out.push({
      key: 'subcat-side-mismatch',
      severity: 'critical',
      text: `${f.subMembersSideMismatch} 条二级成员行的归属侧(平台/租户)与它所属的二级对不上 —— `
        + '「同一侧一款游戏只属于一个二级」这条约束因此失效,费率解析会取到两个里的随机一个',
    });
  }
  if (f.categoryAssignsCrossTenant > 0) {
    out.push({
      key: 'category-cross-tenant',
      severity: 'critical',
      text: `${f.categoryAssignsCrossTenant} 条分类指派指向了别家租户的私有分类 —— `
        + '租户隔离被穿了,会有人看到一个不属于自己的分类名',
    });
  }

  if (f.missingAnchorMissing > 0) {
    out.push({
      key: 'state-anchor-missing',
      severity: 'warn',
      text: `${f.missingAnchorMissing} 款游戏对方已下架、却没有记下是哪天消失的 —— `
        + '它们的状态会永远停在「维护中」,升级不到「疑似退市」,于是永远不会有人去确认退市。'
        + '通常是某条同步路径只写了开关、没打时间锚',
    });
  }
  if (f.disabledWithoutReason > 0) {
    out.push({
      key: 'disabled-no-reason',
      severity: 'warn',
      text: `${f.disabledWithoutReason} 款游戏被停用却没填原因 —— 停用是必填原因的,`
        + '说明有一条写入路径绕过了校验;三个月后没人知道能不能启用回来',
    });
  }
  if (f.enabledWithDisableTrace > 0) {
    out.push({
      key: 'enabled-stale-trace',
      severity: 'warn',
      text: `${f.enabledWithDisableTrace} 款游戏已启用、却还留着停用痕迹(原因/时间/操作人)—— `
        + '后台看到那些字段会以为它还停着',
    });
  }
  if (f.delistedWithoutActor > 0) {
    out.push({
      key: 'delist-no-actor',
      severity: 'warn',
      text: `${f.delistedWithoutActor} 款游戏被确认退市却没记是谁按的 —— 这个动作不可逆,没有操作人无从追溯`,
    });
  }

  if (f.durationMs > CATALOG_AUDIT_SLOW_MS) {
    out.push({
      key: 'catalog-audit-slow',
      severity: 'warn',
      text: `目录一致性核对跑了 ${Math.round(f.durationMs / 1000)} 秒(阈值 ${CATALOG_AUDIT_SLOW_MS / 1000} 秒)—— `
        + '要么数据量长上来了、要么某条查询退化成了全表扫',
    });
  }
  return out;
}

/** 有没有到「必须有人管」的程度。`critical` 走告警通道,`warn` 只进服务状况页。 */
export function catalogAuditLevel(fs: CatalogAuditFinding[]): 'ok' | 'warn' | 'critical' {
  if (fs.some((x) => x.severity === 'critical')) return 'critical';
  return fs.length > 0 ? 'warn' : 'ok';
}

/** 一句话汇总(告警正文 / 服务状况页那一行)。无发现时说清「查了什么」,不是空字符串。 */
export function catalogAuditDetail(f: CatalogAuditFacts, fs: CatalogAuditFinding[]): string {
  if (fs.length === 0) {
    return `目录一致性正常:${f.providerGamesChecked} 款三方游戏、`
      + `${f.subMembersChecked} 条二级归属、${f.categoryAssignsChecked} 条分类指派全部自洽`;
  }
  return fs.map((x) => x.text).join(';');
}
