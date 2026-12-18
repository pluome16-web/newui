'use client';
import { useMemo, useState } from 'react';
import { referralRateSumFor, type ReferralRateConfig } from '@/lib/referralDailySpec';
import { App, Alert, Button, Card, Divider, InputNumber, Modal, Segmented, Select, Space, Switch, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { AdminEmpty, AdminPageHeader, AdminTable } from '@/components/admin';
import { ExcludedGamesList } from '@/components/admin/ExcludedGamesList';
import { COL, COL_NAME, COL_NOTE, COL_TEXT } from '@/lib/adminColumnWidths';
import { withExcluded, withoutExcluded } from '@/lib/excludedGamesSpec';
import { RULE_TEXT } from '@/lib/venueOverviewSpec';
import type { VenueRule } from '@/lib/venueSpec';
import { buildVenueTree, venueGroupRowKey, type VenueTreeCategory, type VenueTreeGroup } from '@/lib/venueGroupSpec';
import {
  realtimeVenuesBlockingTiered, rebatePricingOf, isRebateExcluded,
  type RebateBlock, type RebatePricing, type RebateSettleMode,
} from '@/lib/rebateVenueSpec';
import {
  marginOf, maxRebateBps, effectiveCoefBps, allMembersExcluded,
  rebateOverMargin, marginSummary, marginPctText, marginOverText,
  type MarginSource, type MarginVerdict, type VenueMarginFacts,
} from '@/lib/venueMarginSpec';
import {
  matrixFormFromBlock, matrixFormToConfig, tierFormFromBlock, tierFormToConfig,
  capFormFromBlock, capFormToConfig, centsToUsd, usdToCents, pctToBps, bpsToPct,
  pricingStatus, PRICING_LABEL,
  type MatrixForm, type TierForm,
} from '@/lib/rebateRulesFormSpec';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';

const { Paragraph, Text } = Typography;

// 返水规则页的界面。骨架照原型 `docs/prototypes/2026-09-07-rebate-three-knobs-split.html`
// 的「返水费率」一节:定价模式二选一 → 网格(矩阵 / 阶梯)→ 日封顶页脚 → 领取门槛 → 排除名单。
// 原型作为静态稿没有的两样,这里补上:**每行的结算方式**(PRD §3.3 要求按场馆行配)与
// **返水总开关**(PRD D-1)。
//
// ⚠️ **换算与判定都不在这个文件里**:% ↔ bps、$ ↔ 分在 `rebateRulesFormSpec`(纯层、有单测),
//    「能不能切成阶梯」在 `rebateVenueSpec.realtimeVenuesBlockingTiered`。
//    在这里重写一遍的形态是页面放行、保存之后计提按另一套算,而两处代码单看都对。

interface VenueOpt {
  key: string; name: string; categoryKey: string; sortOrder: number;
  rule: VenueRule; enabled: boolean; autoManaged: boolean;
}
interface LevelOpt { level: number; name: string }
interface GameOpt { code: string; name: string }

/**
 * 表是一棵树:一级类别为父行,展开看这个厅下面的场馆(2026-09-09 PO 实机提,与场馆页同形)。
 * 每个 `render` 都要先判 `isGroup`,否则父行会被画成一个「什么都没配的场馆」——
 * 十个等级格里各摆一个能输入的框,而它根本没有价目。
 */
type GroupRow = VenueTreeGroup<VenueOpt>;
type TreeRow = GroupRow | VenueOpt;
const isGroup = (r: TreeRow): r is GroupRow => (r as GroupRow).kind === 'group';

export function RebateRulesClient({ initialRebate, initialClaimMinCents, vipOn, levels, venues, categories, marginFacts, referralRates }: {
  initialRebate: RebateBlock;
  initialClaimMinCents: number;
  vipOn: boolean;
  levels: LevelOpt[];
  venues: VenueOpt[];
  categories: VenueTreeCategory[];
  /** 每行场馆的利润空间取数料(服务端首屏算好,PRD 2026-09-17-venue-margin §5)。 */
  marginFacts: Record<string, VenueMarginFacts>;
  /** 推广比例(已保存的)。超额判定要把推广各级合计一起算进去(PRD 2026-09-17-referral-turnover-commission §3.6)。 */
  referralRates: ReferralRateConfig;
}) {
  const { message, modal } = App.useApp();
  const venueKeys = useMemo(() => venues.map((v) => v.key), [venues]);
  const levelNums = useMemo(() => levels.map((l) => l.level), [levels]);

  const [saving, setSaving] = useState(false);
  // 未配 = 开(与 checkinEnabled / referralEnabled 同一惯例,存量租户零回填)。
  const [enabled, setEnabled] = useState(initialRebate.enabled !== false);
  const [mode, setMode] = useState<RebatePricing>(rebatePricingOf(initialRebate));
  const [matrix, setMatrix] = useState<MatrixForm>(() => matrixFormFromBlock(initialRebate, venueKeys, levelNums));
  const [tiers, setTiers] = useState<TierForm>(() => tierFormFromBlock(initialRebate, venueKeys));
  const [settle, setSettle] = useState<Record<string, RebateSettleMode>>(() => ({ ...(initialRebate.settleMode ?? {}) }));
  const [caps, setCaps] = useState<number[]>(() => capFormFromBlock(initialRebate, levelNums));
  const [excluded, setExcluded] = useState<string[]>(() => [...(initialRebate.excluded ?? [])]);
  /**
   * 场馆利润空间(PRD 2026-09-17-venue-margin)。**只装非自动行**,值是百分比;`null` = 未填(留空不存),
   * 填 0 就是 0。自动行(全自研)的值来自庄家优势,不进表单、不提交 —— 接口收到了也会丢掉。
   */
  const [margins, setMargins] = useState<Record<string, number | null>>(() => Object.fromEntries(
    venues
      .filter((v) => (marginFacts[v.key]?.autoBps ?? null) === null)
      .map((v) => {
        const src = marginOf(initialRebate, v.key, null);
        return [v.key, src.kind === 'set' ? bpsToPct(src.bps) : null];
      }),
  ));
  /**
   * **此刻真正生效的那份配置**(服务端直出的原始块;保存成功后换成刚存进去的那份)。
   *
   * ⚠️ **凡是要回答「现在到底按什么在跑」的地方,都必须读它,不能读表单值。**
   * 这一页的表单与生效状态天生会分叉:切模式时两套数据都提交、只有一套生效
   * (PRD §3.3「方便来回试」),而 `matrixFormFromBlock` 又会把没配过的格子填成 0
   * —— 表单里永远是满的、永远是「已选中某个模式」。它现在有两个消费方:
   *
   * ① **哪些行真的进过价目表**(`pricedKeys`,2026-09-08 PRD)。矩阵模式下
   *    「从没配过」和「每格都填 0」在界面上长得一模一样,而行为完全不同 ——
   *    前者 `venueRateConfig` 返回 null、一行计提都不产生(玩家的「今日已打」也不算
   *    这一档,阶梯定档的底数会跟着少);后者会计提一行、返水 0。阶梯那一侧本来就有
   *    「未定档」提示,矩阵这一侧一直没有,而它的默认方向更狠。
   * ② **当前生效的定价模式**(`pricing`,2026-09-09 PO 实机提)。
   *
   * 保存成功时整块换新:矩阵每格都写(含 0),所以那一批行随之都算进过价目表 ——
   * 不换的话运营刚配完还看着「未定价」。两个消费方共用这一份,不许各存各的
   * (各存各的形态是保存后一处更新了、另一处还停在旧值)。
   */
  const [savedBlock, setSavedBlock] = useState<RebateBlock>(initialRebate);
  const pricedKeys = useMemo(() => new Set(Object.keys(savedBlock.matrix ?? {})), [savedBlock]);
  const [claimMin, setClaimMin] = useState(centsToUsd(initialClaimMinCents));
  // 排除名单的下拉要遍历整份目录(2000+ 款),所以点开时才取 —— 首屏不等它。
  const [games, setGames] = useState<GameOpt[] | null>(null);
  /** 上面那个下拉此刻挑中的那一款(**只是「要加哪一款」,不是名单本身**)。 */
  const [pick, setPick] = useState<string | null>(null);

  const nameOf = (k: string) => venues.find((v) => v.key === k)?.name ?? k;
  const settleOf = (k: string): RebateSettleMode => (settle[k] === 'realtime' ? 'realtime' : 'daily');

  async function loadGames() {
    if (games) return;
    try {
      // **要全部游戏,不是一页**:接口默认分页(2026-08-14),不显式说的话这里会静默
      // 只剩 20 个选项,而运营只会以为「怎么找不到那款」。
      const j = await fetch('/api/admin/games?all=1').then((r) => r.json());
      setGames(j.ok ? (j.data.games ?? []).map((g: GameOpt) => ({ code: g.code, name: g.name })) : []);
    } catch { setGames([]); }
  }

  /**
   * 切定价模式:**两个方向都直接切,不拦**(PO 2026-09-10 拍板 A+C,推翻 PRD 审查 #5「切换时拒绝」)。
   *
   * 为什么切换不拦:切换只改表单,配置一个字都不动 —— 拦切换等于不让运营看阶梯表。
   * **真正会改变玩家体验的动作是保存**(阶梯 + 实时行存进去,那些行的玩家从「下注即到账」
   * 变成「次日到账」,而后台一个字都不说),所以拦截长在 `save()` 里,接口同一份判据再拦一次。
   * 阶梯视图里实时行挂橙色标记 + 表格上方一条 Alert,运营切过来就看得见要改哪几行。
   */
  function switchMode(next: RebatePricing) {
    setMode(next);
  }

  /**
   * 阶梯模式下**还配着实时结算的行**(PRD D-5:阶梯只支持日结)。三处消费:
   * 阶梯视图格内的橙色标记 · 表格上方的 Alert · `save()` 的拦截。
   * 判据取自**当前表单**而不是已存配置:运营先把那几行改成日结、再保存,读旧配置会让他
   * 改完仍然被拒,而页面上明明已经全是日结。
   * 第二个参数是**这一页列得出来的行** —— 不传的话孤儿键会被当成拦截项列出来,
   * 运营看到一个页面上不存在的编号,无从下手(2026-09-08 实撞)。
   */
  const tieredBlockers = useMemo(
    () => (mode === 'tiered' ? realtimeVenuesBlockingTiered({ settleMode: settle }, venueKeys) : []),
    [mode, settle, venueKeys],
  );

  /** 表单里填了的利润空间(万分比)—— 既喂判定,也原样提交(只含非自动行)。 */
  const formMarginBps = useMemo(() => Object.fromEntries(
    Object.entries(margins)
      .filter(([, pct]) => pct !== null && pct !== undefined)
      .map(([k, pct]) => [k, pctToBps(pct)]),
  ) as Record<string, number>, [margins]);

  /**
   * 每行的利润空间来源与超额判定。**判据取当前表单**(与本页其它「保存前提示」同一惯例),
   * 算法全在纯层 `venueMarginSpec`,这里只把表单换算成万分比喂进去 —— 接口与第 3 项佣金约束调的是同一份。
   */
  const marginRows = useMemo(() => {
    const isExcl = (code: string) => isRebateExcluded({ excluded }, code);
    const out = new Map<string, { source: MarginSource; verdict: MarginVerdict | null }>();
    for (const v of venues) {
      const f = marginFacts[v.key];
      const source = marginOf({ venueMarginBps: formMarginBps }, v.key, f?.autoBps ?? null);
      const maxBps = mode === 'matrix'
        ? maxRebateBps({
          pricing: 'matrix',
          matrixRow: Object.fromEntries(Object.entries(matrix[v.key] ?? {}).map(([lv, pct]) => [lv, pctToBps(pct)])),
        }, levelNums)
        : maxRebateBps({ pricing: 'tiered', tierRow: (tiers[v.key] ?? []).map((t) => ({ bps: pctToBps(t.pct) })) }, levelNums);
      const coefBps = effectiveCoefBps(f?.rowCoefBps ?? 10_000, f?.exceptions ?? [], isExcl);
      const verdict = allMembersExcluded(f?.members ?? null, isExcl)
        ? null
        : rebateOverMargin({ maxRebateBps: maxBps, coefBps, margin: source, referralPerWan: referralRateSumFor(referralRates, v.key, v.categoryKey) });
      out.set(v.key, { source, verdict });
    }
    return out;
  }, [venues, marginFacts, formMarginBps, excluded, mode, matrix, tiers, levelNums, referralRates]);

  /** 顶部两条汇总:未填不计禁用行与自动行;超额只不计禁用行(含自动行)。口径在纯层。 */
  const marginCounts = useMemo(() => marginSummary(venues.map((v) => {
    const m = marginRows.get(v.key);
    return { enabled: v.enabled, source: m?.source ?? { kind: 'unset' as const }, over: !!m?.verdict?.over };
  })), [venues, marginRows]);

  async function save() {
    // **保存时拦**:阶梯 + 有实时行 → 不发请求,列出是哪几行。接口(tenant PUT)用同一个
    // 纯函数再拦一次,绕过页面直接 PUT 同样被拒 —— 这里拦的价值是运营当场看到行名。
    const blockers = realtimeVenuesBlockingTiered({ settleMode: settle }, venueKeys);
    if (mode === 'tiered' && blockers.length > 0) {
      modal.warning({
        title: '这些场馆还配着实时结算,阶梯模式下不能保存',
        content: (
          <div>
            <Paragraph>
              打码阶梯要等一天打完才知道落哪一档,所以只支持日结。请先把下面这些行的结算方式改成「日结」,再保存。
            </Paragraph>
            <Space size={[4, 4]} wrap>{blockers.map((k) => <Tag key={k} color="orange">{nameOf(k)}</Tag>)}</Space>
          </div>
        ),
        okText: '知道了',
      });
      return;
    }
    setSaving(true);
    try {
      const rebate: RebateBlock = {
        enabled,
        mode,
        // **两套数据都提交**:切模式后另一套要保留不生效(PRD §3.3「方便来回试」)。
        // 只提交当前模式那一套的话,接口按键整块替换,另一套当场被清空 ——
        // 而运营切回去时会发现自己那张表没了,且没有任何提示。
        matrix: matrixFormToConfig(matrix),
        tiers: tierFormToConfig(tiers),
        settleMode: settle,
        dailyCapByLevel: capFormToConfig(caps),
        excluded,
        // 场馆利润空间:只含非自动行、只含填了的行(留空 = 不存键 = 未填)。按键整块替换,
        // 所以清空一格再保存,那一行就回到「未填」。
        venueMarginBps: formMarginBps,
      };
      // `vip` 只带**这一个键**:接口对 config.vip 是按键浅合并、且整个读改写在行锁内完成
      // (`updateTenantConfig`),所以这里不会碰到等级表 / 礼金打码 / 开关那些格子。
      const res = await fetch('/api/admin/tenant', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rebate, vip: { rebateClaimMinCents: usdToCents(claimMin) } }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      notifyTenantSave(json.data, '已保存', () => window.location.reload());
      // 存进去的这一份从此就是「生效的那一份」:未定价提示与「当前生效的定价模式」
      // 都读它,所以这里整块换新,而不是各自补一处。
      setSavedBlock(rebate);
    } catch (e) { notifyTenantSaveError(e); }
    finally { setSaving(false); }
  }

  /**
   * 把挑中的那一款加进排除名单。**已经在里面就说一句**,不静默什么都不做 ——
   * 运营点了没反应会以为界面坏了(判定在 `excludedGamesSpec.withExcluded`:
   * 已在名单里就原样返回同一个数组)。
   */
  function addPicked() {
    if (!pick) return;
    const next = withExcluded(excluded, pick);
    if (next === excluded) { message.info('这款已经在名单里了'); return; }
    setExcluded([...next]);
    setPick(null);
  }

  /**
   * **当前生效的定价模式**(PO 2026-09-09 实机提:「页面里要看得出当前生效的是哪一种」)。
   * 第一个参数必须是 `savedBlock`(已存配置),第二个才是表单选的那个 —— 见 `savedBlock`
   * 的注释与 `pricingStatus` 的文件内说明。
   */
  const pricing = pricingStatus(savedBlock, mode);

  const setCell = (venue: string, level: number, pct: number) =>
    setMatrix((p) => ({ ...p, [venue]: { ...(p[venue] ?? {}), [String(level)]: pct } }));
  const setTierRow = (venue: string, i: number, patch: Partial<{ fromUsd: number; pct: number }>) =>
    setTiers((p) => ({ ...p, [venue]: (p[venue] ?? []).map((r, j) => (j === i ? { ...r, ...patch } : r)) }));

  /**
   * 两张网格都是**树**:一级类别为父行,展开看这个厅下面的场馆(2026-09-09 PO 实机提
   * 「配置列表要和场馆页一样的样式」)。
   *
   * 分组、排序与**装配**都在 `venueGroupSpec`(纯层、三页共用)—— **这一页一样都不重算**。
   * 装配 2026-09-09(T09)从这一页的纯层搬去了 `venueGroupSpec`:它此前在三个页面里
   * 各有一份(其中一份就是这里的 `rebateVenueTree`),改树的形态要改三遍而漏改不会红。
   * 承重的那条断言是「进去几行出来几行」:丢一行在这一页
   * 比在场馆页更贵 —— 那一行的价目从此没人配得到,而计提侧照样当它没定价、一分不发,
   * 两边都不报错,页面看起来还完全正常。
   */
  const tree = useMemo(() => buildVenueTree(venues, categories), [venues, categories]);
  const allGroupKeys = useMemo(() => tree.map((g) => venueGroupRowKey(g.categoryKey)), [tree]);
  /**
   * **默认全部展开**(与场馆页同一取舍):这是一张要逐格填数的表,默认折叠的话
   * 打开页面只剩几行厅名,运营得先点开才能开始配 —— 那是拿能力换分组。
   * `null` = 还没人动过展开状态,跟随默认;不能用「当前全部 key 的数组」代替,
   * 那样新同步出来的厅会是收起的,而运营根本不知道多了一个厅。
   */
  const [expanded, setExpanded] = useState<readonly string[] | null>(null);
  const expandedKeys = expanded ?? allGroupKeys;
  const rowKeyOf = (r: TreeRow) => (isGroup(r) ? venueGroupRowKey(r.categoryKey) : r.key);
  const expandable = {
    expandedRowKeys: [...expandedKeys],
    onExpandedRowsChange: (keys: readonly React.Key[]) => setExpanded(keys.map(String)),
  };
  const foldButton = (
    <Button size="small" onClick={() => setExpanded(expandedKeys.length === 0 ? null : [])}>
      {expandedKeys.length === 0 ? '全部展开' : '全部收起'}
    </Button>
  );

  // 列宽一律走档位(`adminColumnWidths`),`scroll.x` = 各列宽之和(admin-design)。
  // 等级列数随租户等级表变,所以这里写成 `cell × 等级数`,不是一串手抄的常量。
  // 「一级类别」那一列随树一起撤掉了 —— 父行就是它,子行再写一遍是同一件事在一屏里
  // 说两遍(场馆页 2026-09-08 同样的取舍;信息没丢,折叠着也看得见厅名)。
  // `settleTiered`:阶梯视图下结算方式那一格要装「下拉 + 橙色标记」(2026-09-10 T104),
  // 矩阵视图那一格只装下拉,所以两张表各自一档 —— 标记文案 16 个字,`COL.tag` 装不下。
  // 量过:竖排后格内最宽 194px + 两侧内边距 16 = 210,`COL_TEXT`(240)装得下。
  // `margin`:利润空间一格竖排「输入框或自动值 + 红标 / 未填 / 占位」,红标文案最长约 210px,`COL_TEXT`(240)装得下。
  const W = { venue: COL_NAME, code: COL.shortId, note: COL_NOTE, settle: COL.tag, settleTiered: COL_TEXT, cell: COL.num, tier: COL_NOTE, ops: COL.ops(1), margin: COL_TEXT } as const;
  const matrixScrollX = W.venue + W.code + W.note + W.settle + W.margin + W.cell * levels.length;
  const tierScrollX = W.venue + W.code + W.settleTiered + W.margin + W.tier + W.ops;

  /**
   * 父行在「没有汇总意义」的格里恒定给一个「—」,不留空(留空 = 行高逐行不同)。
   * 行高 26px 与下面 `line` 同值:父行的厅名走 `line`,「—」不带的话同一行里差 2px。
   */
  const dash = <div style={{ lineHeight: '26px' }}><Text type="secondary">—</Text></div>;

  const venueCell = (v: VenueOpt) => (
    <span>
      {v.name}
      {!v.enabled && <Tag color="red" style={{ marginLeft: 4 }}>已禁用</Tag>}
    </span>
  );

  /**
   * 场馆编码**独立成列**(与场馆页 2026-09-08 同一取舍)。它不是名字的注解:
   * 生效值总览、打码贡献、结算方式三处都按它做键,运营要拿它去对另外几张表 ——
   * 挤在名字后面既扫不齐,也会被名字的省略号一起截掉(改成树之后缩进又吃掉一截,
   * 2026-09-09 实机上「电子 × Evolution G…」当场被截断)。
   * 父行没有编码,给「—」而不是留空(一格里元素的个数不许随行变)。
   */
  const codeCell = (r: TreeRow) => (isGroup(r) ? dash : (
    <Text type="secondary" style={{ fontSize: 12 }}>{r.key}</Text>
  ));

  /**
   * 结算方式那一格,**两种视图下都是同一个可编辑下拉**(PO 2026-09-10 A+C)。
   * 此前阶梯视图把它画成一行不可改的灰字「日结 · 阶梯只支持日结」—— 保存改成在阶梯下拦之后,
   * 那样运营会被拒了却改不了,只能切回矩阵视图去改,「切换自由」就白做了。
   *
   * **一格恒定两个元素**(admin-design「一格里元素的数量不许随数据变」):下拉 + 一个标记位。
   * 实时行在阶梯视图下标记位是橙色 Tag「阶梯不支持实时 · 保存前改成日结」,其余情况标记位
   * 是一个同高的占位 —— 少了占位,实时行比日结行高出一截,行节奏就乱了。
   * 阶梯视图下标记**竖排在下拉下面**(实测横排要 298px,`COL_NOTE` 去掉格内边距只剩 296,
   * 屏幕一窄就溢出);阶梯那张表的行本来就被逐档输入框撑到 50px 以上,竖排不抬行高。
   * 矩阵视图下标记位恒为占位、横排,格子仍是单行。
   */
  const settleCell = (v: VenueOpt) => {
    const flagged = mode === 'tiered' && tieredBlockers.includes(v.key);
    return (
      <Space size={4} direction={mode === 'tiered' ? 'vertical' : 'horizontal'}>
        <Select size="small" style={{ width: 100 }} value={settleOf(v.key)}
          onChange={(m: RebateSettleMode) => setSettle((p) => ({ ...p, [v.key]: m }))}
          options={[{ value: 'daily', label: '日结' }, { value: 'realtime', label: '实时' }]} />
        {flagged
          ? <Tag color="orange" style={{ marginInlineEnd: 0 }}>阶梯不支持实时 · 保存前改成日结</Tag>
          : <span aria-hidden style={{ display: 'inline-block', height: 22, width: 0 }} />}
      </Space>
    );
  };

  /**
   * 这一行此刻的**生效说明**(2026-09-08 加)。与打码贡献页那一列同形 —— 那边一直有
   * 「未定价 —— 按 100% 计」,返水这边一直没有,而两边的默认方向相反:
   * 打码不配 = 满额推进(看得见),返水不配 = **一分不发**(看不见)。
   *
   * 新场馆行(目录同步自动建的)在运营配一次之前就处在这一档 —— 页面上五行齐齐整整、
   * 一切正常,而玩家一分返水拿不到,没有任何地方说得出缺了什么。这一列就是那个出口。
   *
   * **恒定渲染一个元素**(admin-design:一格里元素的个数随数据变 = 行高逐行不同 = 整页看着乱)。
   */
  const rateNote = (v: VenueOpt) => {
    if (!v.enabled) return <Text type="danger">已禁用 —— 这批游戏算未归属,不返水</Text>;
    if (!pricedKeys.has(v.key)) return <Text type="warning">未定价 —— 这一行还没进价目表,不返水</Text>;
    return <Text type="secondary">已定价</Text>;
  };

  /**
   * 父行的场馆格:厅名 + 这个厅下面有几行(与场馆页同形)。
   */
  const groupCell = (g: GroupRow) => (
    <span>
      <b>{g.name}</b>{' '}
      <Text type="secondary" style={{ fontSize: 12 }}>{g.children.length} 行</Text>
    </span>
  );

  /**
   * 父行的生效说明格。**把这个厅下面「还没进价目表」的行数汇总上来** ——
   * 树可以折叠,而折叠之后那几行「未定价 = 一分不发」的警告就整个看不见了。
   * 恒定渲染一个元素(admin-design:一格里元素的个数随数据变 = 行高逐行不同)。
   */
  /**
   * 利润空间那一格(PRD 2026-09-17-venue-margin §3.4)。**恒定两个元素**:上面是自动值或输入框,
   * 下面是红标 / 灰色「未填」/ 同高占位(admin-design:一格元素数不随数据变)。
   * 禁用的行不判、不显示「未填」,给「—」。
   */
  const marginCell = (v: VenueOpt) => {
    if (!v.enabled) return dash;
    const m = marginRows.get(v.key);
    const src = m?.source;
    const top = src?.kind === 'auto'
      ? line(<Text>{marginPctText(src.bps)} · 自研庄家优势</Text>)
      : (
        <InputNumber size="small" min={0} max={100} step={0.01} precision={2} suffix="%" style={{ width: 120 }}
          placeholder="未填" value={margins[v.key] ?? null}
          onChange={(x) => setMargins((p) => ({ ...p, [v.key]: x === null || x === undefined ? null : Number(x) }))} />
      );
    const verdict = m?.verdict;
    const slot = verdict?.over
      ? <Tag color="red" style={{ marginInlineEnd: 0 }}>{marginOverText(verdict)}</Tag>
      : src?.kind === 'unset'
        ? <Text type="secondary" style={{ lineHeight: '22px' }}>未填</Text>
        : <span aria-hidden style={{ display: 'inline-block', height: 22, width: 0 }} />;
    return <Space direction="vertical" size={4}>{top}{slot}</Space>;
  };

  const groupNote = (g: GroupRow) => {
    const n = g.children.filter((v) => v.enabled && !pricedKeys.has(v.key)).length;
    return n > 0
      ? <Text type="warning">{n} 行还没定价,这些行不返水</Text>
      : <Text type="secondary">—</Text>;
  };

  /**
   * 两张网格的格子一律**顶端对齐**(2026-09-17 PO 实机指出「利润空间」的输入框与同行其它输入框不在一条线上)。
   * 利润空间一格竖排两个元素(输入框 + 红标 / 未填 / 占位),而格子默认垂直居中 —— 居中的是整块,
   * 于是它的输入框比同行单个输入框高出半个标记位。顶端对齐后各列第一行共用同一条上沿,行高不变;
   * 阶梯视图里结算方式与逐档输入框本来也是竖排,同理。
   * 挂在行上而不是逐列 `onCell`:td 的 vertical-align 默认继承 tr,antd 没有在格子上另设。
   * ⚠️ 别改成「没有标记时去掉占位」来凑居中:一格元素数随数据变 = 有红标的那几行照样对不齐(admin-design)。
   */
  const topAlignRow = () => ({ style: { verticalAlign: 'top' as const } });

  /**
   * 纯文字格加一层行高,让文字与同行输入框里的字落在同一条线上(2026-09-17 PO 定:
   * 顶端对齐后文字比输入框里的字高约 3 像素)。顶端对齐只对齐了上沿,而文字默认一行 22px。
   * **26 是量出来的,不是 24**:小号控件 24px 高,但框里的字比框的几何中线低约 1px
   * (实测 1920 宽:24px 行高仍高 1~1.7px,26px 与输入框里的字差 ≤0.5px)。
   * 用块级 div 而不是 flex 居中:场馆 / 编码两列开着 `ellipsis`,省略号只对块级文字生效。
   */
  const line = (node: React.ReactNode) => <div style={{ lineHeight: '26px' }}>{node}</div>;

  const matrixColumns = [
    {
      title: '场馆', dataIndex: 'name', width: W.venue, ellipsis: true,
      render: (_: unknown, r: TreeRow) => line(isGroup(r) ? groupCell(r) : venueCell(r)),
    },
    { title: '场馆编码', key: 'code', width: W.code, ellipsis: true, render: (_: unknown, r: TreeRow) => line(codeCell(r)) },
    {
      title: '生效说明', key: 'note', width: W.note,
      render: (_: unknown, r: TreeRow) => line(isGroup(r) ? groupNote(r) : rateNote(r)),
    },
    {
      title: '结算方式', key: 'settle', width: W.settle,
      render: (_: unknown, r: TreeRow) => (isGroup(r) ? dash : settleCell(r)),
    },
    {
      title: '利润空间', key: 'margin', width: W.margin,
      render: (_: unknown, r: TreeRow) => (isGroup(r) ? dash : marginCell(r)),
    },
    ...levels.map((l) => ({
      title: `VIP${l.level}`,
      key: `lv${l.level}`,
      width: W.cell,
      align: 'right' as const,
      render: (_: unknown, r: TreeRow) => (isGroup(r) ? dash : (
        <InputNumber size="small" min={0} max={100} step={0.1} style={{ width: '100%' }} suffix="%"
          value={matrix[r.key]?.[String(l.level)] ?? 0}
          onChange={(x) => setCell(r.key, l.level, Number(x ?? 0))} />
      )),
    })),
  ];

  const tierColumns = [
    {
      title: '场馆', dataIndex: 'name', width: W.venue, ellipsis: true,
      render: (_: unknown, r: TreeRow) => line(isGroup(r) ? groupCell(r) : venueCell(r)),
    },
    { title: '场馆编码', key: 'code', width: W.code, ellipsis: true, render: (_: unknown, r: TreeRow) => line(codeCell(r)) },
    // 阶梯视图也要能改结算方式(T104):保存在阶梯下被拦之后,运营得在这张表里就把实时行改成日结,
    // 而不是切回矩阵视图去改 —— 那样「切换自由」等于白做。
    {
      title: '结算方式', key: 'settle', width: W.settleTiered,
      render: (_: unknown, r: TreeRow) => (isGroup(r) ? dash : settleCell(r)),
    },
    {
      title: '当日该场馆有效投注 → 费率', key: 'tiers', width: W.tier,
      render: (_: unknown, r: TreeRow) => {
        if (isGroup(r)) return dash;
        const v = r;
        const rows = tiers[v.key] ?? [];
        if (rows.length === 0) return line(<Text type="secondary">未定档 —— 这一行在阶梯模式下不返水</Text>);
        return (
          <Space direction="vertical" size={4} style={{ width: '100%' }}>
            {rows.map((r, i) => (
              <Space key={i} size={4}>
                <InputNumber size="small" min={0} step={100} style={{ width: 110 }} prefix="$"
                  value={r.fromUsd} onChange={(x) => setTierRow(v.key, i, { fromUsd: Number(x ?? 0) })} />
                <Text type="secondary">起 →</Text>
                <InputNumber size="small" min={0} max={100} step={0.1} style={{ width: 90 }} suffix="%"
                  value={r.pct} onChange={(x) => setTierRow(v.key, i, { pct: Number(x ?? 0) })} />
                <Button type="link" size="small" danger
                  onClick={() => setTiers((p) => ({ ...p, [v.key]: (p[v.key] ?? []).filter((_x, j) => j !== i) }))}>删除</Button>
              </Space>
            ))}
          </Space>
        );
      },
    },
    {
      title: '利润空间', key: 'margin', width: W.margin,
      render: (_: unknown, r: TreeRow) => (isGroup(r) ? dash : marginCell(r)),
    },
    {
      title: '操作', key: 'ops', width: W.ops, fixed: 'right' as const,
      render: (_: unknown, r: TreeRow) => (isGroup(r) ? dash : (
        <Button type="link" size="small"
          onClick={() => setTiers((p) => ({ ...p, [r.key]: [...(p[r.key] ?? []), { fromUsd: 0, pct: 0 }] }))}>加一档</Button>
      )),
    },
  ];

  const empty = (
    <AdminEmpty text="还没有任何场馆行,所以没有可以定价的对象。类别 × 厂商的行会在游戏目录同步时自动建出来;要单独给一个自建分类或几款游戏定价,去「游戏管理 · 场馆」页新建。" />
  );

  return (
    <div>
      <AdminPageHeader
        title="返水规则"
        desc="行是场馆,两种定价模式全站二选一。每一格都是显式的数,不再有「留空就继承上一层」——一款游戏归不到任何场馆就不返水。"
        extra={<Button type="primary" loading={saving} onClick={() => void save()}>保存返水规则</Button>}
      />
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <Switch checked={enabled} onChange={setEnabled} checkedChildren="发放中" unCheckedChildren="已停止" />
          <Paragraph type="secondary" style={{ margin: 0 }}>
            返水有<b>自己的开关</b>,与 VIP 总开关无关:关掉 VIP 不会连带停返水,关掉这个开关也不影响 VIP 的礼金与等级。
            关闭的语义只有<b>停止新计提</b> —— 玩家已经攒下、还没领走的返水照常显示、照常领取。
            关闭期间的投注,重新打开后也不补计提。
          </Paragraph>
        </div>

        {!vipOn && (
          <Alert
            type="warning" showIcon style={{ marginBottom: 12 }}
            message="本站没有开启 VIP,等级不会变动"
            description="没升过级的玩家一律按 VIP0 那一列取费率与日封顶;曾经升上去的玩家停在当前等级、按那一列取值。要让等级重新流动,去「用户管理 · VIP 会员」开启 VIP。"
          />
        )}

        <Divider orientation="left">定价模式(全站二选一)</Divider>
        <Paragraph type="secondary">
          <b>按等级矩阵</b>:列是 VIP 等级,费率取玩家结算时那一档。
          <b>按打码阶梯</b>:每个场馆各自一套档位,门槛按<b>当日该场馆的有效投注</b>算,达到的最高档全额适用、不分段,一个场馆一天只落一档。
          切换后<b>另一套数据保留不生效</b>,可以来回试。
        </Paragraph>
        <Space size={12} wrap>
          <Segmented
            value={mode}
            onChange={(v) => switchMode(v as RebatePricing)}
            options={(['matrix', 'tiered'] as RebatePricing[]).map((m) => ({ value: m, label: PRICING_LABEL[m] }))}
          />
          {/* ⚠️ 「当前生效」取的是**已存配置**(`savedBlock`),不是上面那个 Segmented。
              两者天生会分叉:切模式时矩阵与阶梯两套数据都提交、只有一套生效
              (PRD §3.3「方便来回试」),所以 Segmented 显示的是**表单**状态。
              拿表单值当「当前生效」的形态是:运营切了模式没保存,页面写着
              「当前生效:按打码阶梯」,而计提侧还在按矩阵算 —— 两处代码单看都对。
              判定在 `rebateRulesFormSpec.pricingStatus`(纯层、有单测),
              它收的是配置块不是模式字符串,所以这个错在类型上就写不出来。 */}
          <Tag color={pricing.dirty ? 'orange' : 'blue'}>
            当前生效:{PRICING_LABEL[pricing.effective]}
          </Tag>
        </Space>
        {pricing.dirty && (
          <Alert
            type="warning" showIcon style={{ marginTop: 8 }}
            message={`改成「${PRICING_LABEL[mode]}」还没保存`}
            description={`现在计提仍然按「${PRICING_LABEL[pricing.effective]}」算 —— 点右上角「保存返水规则」之后新模式才生效。`}
          />
        )}
        {/* 阶梯 + 还有实时行:保存会被拒(页面与接口同一份判据)。数字从同一个纯函数的返回长度取,
            不在这里另数一遍 —— 各数各的形态是 Alert 说 2 行、弹窗列 3 行。 */}
        {mode === 'tiered' && tieredBlockers.length > 0 && (
          <Alert
            type="warning" showIcon style={{ marginTop: 8 }}
            message={`${tieredBlockers.length} 行还配着实时结算,阶梯模式下保存会被拒 —— 改成日结再保存`}
            description="打码阶梯要等一天打完才知道落哪一档,所以只支持日结。下面表格里带橙色标记的行就是这几行,把结算方式改成「日结」后再点「保存返水规则」。"
          />
        )}

        <Divider orientation="left">利润空间</Divider>
        <Paragraph type="secondary">
          <b>利润空间</b>:平台在这个场馆每收 $1 注额,扣掉场馆费之后期望留下多少。
          计算:(1 − 返还率 RTP)×(1 − 场馆费率),例:RTP 96%、场馆费 15% → 4% × 85% = 3.40%。
          <b>一个场馆里有多款游戏时,按返还率最高(利润最薄)的那款算</b>;六合彩按赔率最高的玩法算。不确定就填偏小的数 —— 偏大会让返水和佣金配得过高。
          全是平台自研游戏的场馆自动取庄家优势,不用填。在下面表格的「利润空间」列里填。
        </Paragraph>
        {marginCounts.unset > 0 && (
          <Alert
            type="info" showIcon style={{ marginTop: 8 }}
            message={`${marginCounts.unset} 个场馆未填利润空间 —— 无法判断返水与推广佣金是否超出。这些场馆照常计返水与推广佣金,不受影响。`}
          />
        )}
        {marginCounts.over > 0 && (
          <Alert
            type="warning" showIcon style={{ marginTop: 8 }}
            message={`${marginCounts.over} 个场馆的返水与推广佣金合计超过利润空间(下表红色标记),不影响保存,建议调整。`}
            description="超额 = (返水最高档 + 推广各级比例合计)× 有效投注系数 > 利润空间。只标红提示,不拦保存,也不改变现在的返水。推广比例在「返佣设置」页调。不含活动加成。"
          />
        )}

        <Divider orientation="left">费率网格</Divider>
        {venues.some((v) => !v.enabled) && (
          <Alert
            type="info" showIcon style={{ marginBottom: 12 }}
            message="被禁用的场馆行也列在下面,费率保留但不生效"
            description="禁用 = 这批游戏整体摘出经济规则(不返水、打码贡献 0%)。行上的数留着,重新启用即恢复。"
          />
        )}
        <div style={{ marginBottom: 8 }}>{foldButton}</div>
        {/* ⚠️ 两张表都**显式关掉分页**(`pagination={false}`),这是对全站
            「每页 20 条」规范的一次例外,理由是**树 + 分页会把父子切断**:
            父行落在这一页、它的场馆行落在下一页,运营看到一个点开是空的厅。
            而且这一页是要逐格填完再一次保存的,翻页填 = 上一页填的还在表单里、
            却看不见,自查都没法自查。
            ⚠️ **别靠肉眼判断这一条做没做** —— antd 的树形表格**分页只数父行**,
            当前一级类别不到 20 个,不关分页也看不出分页;等哪天类别多起来
            才会突然分页,而那时没人记得这条需求。守卫在
            `test/rebateVenueSpec.test.ts` 逐表各钉一条。 */}
        {mode === 'matrix' ? (
          <AdminTable<TreeRow>
            ghost rowKey={rowKeyOf} columns={matrixColumns}
            onRow={topAlignRow}
            dataSource={tree} expandable={expandable} pagination={false}
            scroll={{ x: matrixScrollX }} locale={{ emptyText: empty }}
          />
        ) : (
          <AdminTable<TreeRow>
            ghost rowKey={rowKeyOf} columns={tierColumns}
            onRow={topAlignRow}
            dataSource={tree} expandable={expandable} pagination={false}
            scroll={{ x: tierScrollX }} locale={{ emptyText: empty }}
          />
        )}
        <Paragraph type="secondary" style={{ marginTop: 8 }}>
          {/* ⚠️ 这里的分隔符**必须写成真的 `>` 字符**,不是 HTML 实体 `&gt;`。
              它在 JS 字符串里(`.join()` 的入参),React 会把整串当**文本**渲染 ——
              实体不会被解码,运营看到的是字面的「&gt;」。与 admin-design 那条
              「常量里的 markdown `**` 进 antd 会显示成字面星号」是同一族:
              **JSX 标记里的转义规则,不适用于当作值传进去的字符串**。
              2026-09-07 实机当场撞到,typecheck 与 3719 条单测全绿。 */}
          成员规则:{(['games', 'subcat', 'vendor'] as VenueRule[]).map((r) => RULE_TEXT[r]).join(' > ')}(前面的赢)。
          一款游戏恰好落一行;<b>归不到任何场馆的游戏不返水</b>,在「<b>生效值总览</b>」页里标红。
        </Paragraph>

        <Divider orientation="left">日返上限(按 VIP 等级,全场馆合计)</Divider>
        <Paragraph type="secondary">
          一个玩家一天内<b>所有场馆合计</b>最多计提多少返水,超出部分作废、<b>不顺延</b>。<b>配 0 = 不限。</b>
          它 2026-09-07 从「VIP 会员 · 等级表」搬到这里 —— 它按等级配,而这一页本来就有等级这根轴。
          <b>没配过的档位显示的是平台默认值</b>,保存一次之后就成为本站的显式配置。
        </Paragraph>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(160px,1fr))', gap: 12 }}>
          {levels.map((l, i) => (
            <div key={l.level}>
              <Text type="secondary">VIP{l.level} · {l.name}</Text><br />
              <InputNumber min={0} step={10} prefix="$" style={{ width: '100%' }}
                value={caps[i] ?? 0}
                onChange={(x) => setCaps((p) => p.map((c, j) => (j === i ? Number(x ?? 0) : c)))} />
            </div>
          ))}
        </div>

        <Divider orientation="left">返水领取</Divider>
        <Paragraph type="secondary">
          玩家的返水<b>先计提、后领取</b>:下注产生的返水攒在账上(不进余额),玩家在返水中心手动领走。
          这里配的是<b>领取的最低金额</b> —— 攒够才让领,攒不够就继续攒、不过期。<b>配 0 = 无门槛。</b>
          <b>整站一个值,不分等级、不分场馆。</b>
        </Paragraph>
        <div>
          <Text type="secondary">返水最低领取金额</Text><br />
          <InputNumber min={0} step={1} value={claimMin} onChange={(v) => setClaimMin(Number(v ?? 0))} prefix="$" addonAfter="满额可领" />
        </div>

        <Divider orientation="left">返水排除名单</Divider>
        <Paragraph type="secondary">
          名单里的游戏<b>照算流水</b>(打码进度、VIP 成长照推),但<b>不参与返水</b> ——
          它的流水也不会算进阶梯的当日门槛,否则一款「不返水」的游戏反而会把玩家顶进更高一档。
          逐游戏只有「排除」这一档,没有百分比;想让某款返得更多,那是活动,不进这张表。
          <b>这份名单和打码贡献的排除名单是两份</b>,各管各的。
          <b>排除的游戏同时不计推广佣金</b>(推广的有效投注沿用这份名单)。
        </Paragraph>
        {/* 上面这个下拉**只负责「加」**(2026-09-09 T101,与场馆页「游戏例外」同形)。
            此前它是多选框、名单本身也靠它的标签显示 —— 而标签上的名字要拿游戏码去目录里查,
            目录又是点开下拉才加载的。⚠️ **勘误(2026-09-09)**:这里原写「目录没加载或那款
            已下架时,那条排除在框里**看不见**」——**实测是假的**,rc-select 会拿值本身当标签,
            显示成一个裸码。真正的毛病是**那个裸码没有身份也没有说明**:「还没加载」与
            「已经不在目录里」长得一模一样,而后者要运营动手(那条排除仍然在生效)。
            取证与另外两条毛病见 `lib/excludedGamesSpec` 的文件头。
            名单现在一律看下面那张表,它从**值**渲染、每行都说得出自己是哪一档。
            ⚠️ 别改回多选:那样「共 N 款」与框里的标签就又是两个来源了。 */}
        <Space wrap style={{ marginBottom: 12 }}>
          <Select
            showSearch allowClear optionFilterProp="label" style={{ width: 360 }}
            placeholder={games === null ? '点开加载游戏目录…' : '挑一款游戏加进名单'}
            value={pick}
            onChange={(v: string | null) => setPick(v ?? null)}
            onOpenChange={(open) => { if (open) void loadGames(); }}
            loading={games === null}
            options={(games ?? []).map((g) => ({ value: g.code, label: `${g.name}(${g.code})` }))}
          />
          <Button type="primary" disabled={!pick} onClick={addPicked}>加进名单</Button>
          <Text type="secondary">加完 / 移除之后要点右上角「保存返水规则」才生效。</Text>
        </Space>
        <ExcludedGamesList
          codes={excluded}
          games={games}
          onRemove={(c) => setExcluded(withoutExcluded(excluded, c))}
          // ⚠️ 这句话**只属于这一页**:返水这边是「照算流水,但不返水,而且流水不进阶梯的
          // 当日门槛」,打码那边是「返水照返,只是不推打码」。合并成一句通用的,必然有一页在说谎。
          effectNote={<Text type="secondary">照算流水(打码进度、VIP 成长照推),但不参与返水;它的流水也<b>不进阶梯的当日门槛</b></Text>}
          emptyText="返水排除名单是空的 —— 所有游戏的有效投注都按上面的费率参与返水。要让某一款完全不返水,在上面挑一款加进名单。"
        />
      </Card>
    </div>
  );
}
