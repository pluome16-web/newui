'use client';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useIsomorphicLayoutEffect } from '@/components/admin/isomorphicLayoutEffect';
import {
  App, Alert, Button, Card, Divider, Form, Input, InputNumber, Modal, Popconfirm, Select, Space,
  Switch, Tag, theme, Tooltip, Typography,
} from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { AdminEmpty, AdminPageHeader, AdminTable } from '@/components/admin';
import { COL, COL_NAME, COL_TEXT } from '@/lib/adminColumnWidths';
import { buildVenueTree, venueGroupRowKey, type VenueTreeGroup } from '@/lib/venueGroupSpec';
import { RULE_TEXT, type LostMember } from '@/lib/venueOverviewSpec';
import { COEF_FULL_BPS } from '@/lib/turnoverCoef';
import { rateBpsPct } from '@/lib/playerRewardsSpec';
import type { VenueRule } from '@/lib/venueSpec';

const { Paragraph, Text } = Typography;

// 场馆表的界面。骨架照原型 `docs/prototypes/2026-09-07-rebate-three-knobs-split.html`
// 的「场馆」一节:场馆 · 一级类别 · 成员规则 · 游戏数,加上原型作为静态稿没有的
// **状态**与**操作**两列(原型不可点,所以它那张表没有这两列)。
//
// 判定与拒绝理由全在 `venues.ts` / `venueSpec.ts`,这一页只负责显示和收表单 ——
// 重叠、跨一级、自动行不可删这些**一个字都不在前端重判**:前端拦一遍会跟服务端漂,
// 而漂了之后运营看到的是「前端说能建、保存报另一个错」。前端只把服务端的话原样显示。

interface CategoryOpt { key: string; id: string; label: string; sortOrder: number }

/** 服务层 `VenueRecord` 的可序列化形状。`vendorKey` / `subCategoryId` 跟着它 ——
 *  收窄成 `string | null` 会在服务端直出那一处编译不过(那边是 `?: string | null`)。 */
interface VenueRow {
  id: string; key: string; name: string; categoryKey: string; rule: VenueRule;
  vendorKey?: string | null; subCategoryId?: string | null;
  sortOrder: number; enabled: boolean; autoManaged: boolean; gameCodes: string[];
  /** 场馆费率(游戏商收取),万分比;null = 未填。只给「游戏报表」估算场馆费,不影响返水。 */
  feeRateBps: number | null;
}

/**
 * 树里的**父行**(一个一级类别)。与 `VenueRow` 是联合关系,靠 `kind` 分辨 ——
 * 每个 `render` 都要先判它,否则父行会被当成一个「什么都没填的场馆」画出来
 * (成员规则空、状态空、还带三个点得动的按钮)。
 *
 * ⚠️ **父行不带 `key` 字段**:那一列的 `dataIndex` 是 `key`,父行取到 undefined
 * 才会显示「—」。给父行塞一个 `cat:egame` 进去的话,「场馆编码」列会画出一个
 * 根本不存在的编码,而运营会拿它去别的表里对 —— 对不上,还查不出为什么。
 * 行键由 `rowKey` 函数给(见 `venueGroupRowKey`)。
 */
type GroupRow = VenueTreeGroup<VenueRow> & {
  /** **这一页自己的**统计(共用件只装配公共那四格,各页的统计由 `extra` 回调喂)。 */
  enabledCount: number;
  disabledCount: number;
};
type TreeRow = GroupRow | VenueRow;
const isGroup = (r: TreeRow): r is GroupRow => (r as GroupRow).kind === 'group';

/**
 * 一条**逐游戏例外**(下方例外板块的一行)。四样缺一不可(PRD §3.4 块二):
 * 游戏名 · 归属哪个场馆 · **那一行的行价** · 这一款的例外值 ——
 * 只显示游戏和数值的话,运营看不出自己在偏离什么。
 *
 * `inCatalog=false` = 这个码已经不在目录里(平台撤授权 / 对方下架)。**不过滤掉**:
 * 藏起来的话「例外 M 款」与列出来的行数对不上,运营会以为界面坏了。
 */
interface CoefException {
  code: string; name: string | null; bps: number;
  venueKey: string | null; inCatalog: boolean; rowBps: number | null; effectiveBps: number;
}

/** 系数那一块的读侧视图(`api/admin/turnover-coef` 的 GET)。 */
interface CoefView {
  /** **只含真的定过价的行**:键在 = 运营显式配过,键不在 = 从没配过(两者行为一样,
   *  但「谁定过价」是运营唯一能据以下手的信息,所以界面上不许长得一样)。 */
  byVenue: Record<string, number>;
  items: CoefException[];
  /** 每一行下面压着几款例外(PRD §7 风险⑩)—— 行价定完了,得知道谁没跟着走。 */
  exceptionsByVenue: Record<string, number>;
}

interface VendorOpt { key: string; label: string }
interface SubCatOpt { id: string; label: string; parentCategoryId: string }
interface GameOpt { code: string; name: string; kind: string }

const RULE_COLOR: Record<VenueRule, string> = { games: 'purple', subcat: 'blue', game: 'cyan', vendor: 'default' };

export function VenuesClient({ initialVenues, categories, keyedCount, totalCount }: {
  initialVenues: VenueRow[]; categories: CategoryOpt[]; keyedCount: number; totalCount: number;
}) {
  const { message } = App.useApp();
  // 父行底色取自 antd 的设计令牌,**不写裸十六进制** ——
  // 后台的主色与骨架色只在 `AdminProviders` 定义,页面里拍一个颜色出来必然与别页漂。
  const { token } = theme.useToken();
  // 首屏由服务端直出(见 page.tsx);这里只在增删改之后重新拉。
  const [rows, setRows] = useState<VenueRow[]>(initialVenues);
  const [loading, setLoading] = useState(false);
  /**
   * 每行**实际收着几款游戏**,来自归属总览接口。
   *
   * ⚠️ **不显示 `gameCodes.length`**:那是「名单里写了几个」,而运营问的是
   * 「这一行现在真的收着几款」—— 名单里的游戏可能已经不在目录里、或一级被改过
   * 而不再匹配。两个数不一样时显示前者,就会写出「这一行 12 款」而总览里只数得出 9 款。
   * 计数与生效值总览走**同一次归属**(`venueOverviewSpec`),不另数一遍。
   *
   * 它比场馆表本身慢(要遍历整份目录),所以**分开取**:表格先出来,计数后填 ——
   * 等它一起出的话运营要盯着空白页等几秒。`null` = 还没回来,显示「…」而不是 0
   * (显示 0 会被读成「这一行是空的」,那是另一回事)。
   */
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  const [unassigned, setUnassigned] = useState<number | null>(null);
  /**
   * 手工行(`rule='games'`)名单里**已经掉出这一行一级**的成员(战役 T06,2026-09-09)。
   *
   * PO 拍板 B:**不自动改手工行的一级**(那是运营明确指定的一批游戏,悄悄换它的一级
   * 等于替运营改了他的分组),改成把掉出去的那几款**标出来**让运营自己决定。
   *
   * ⚠️ 掉出去比未归属更糟:优先级是 `games > subcat > game > vendor`,所以那一款多半
   * 被下一档接住了 —— **按另一个价继续发钱**,而未归属至少还会在总览里标红。
   *
   * 判定在纯层(`venueOverviewSpec.lostGamesRowMembers`),与「收着几款」同一次归属
   * 算出来 —— **这一页不重算一遍**。`null` = 还没回来。
   */
  const [lost, setLost] = useState<Record<string, LostMember[]> | null>(null);
  const [vendors, setVendors] = useState<VendorOpt[]>([]);
  const [subCats, setSubCats] = useState<SubCatOpt[]>([]);
  const [games, setGames] = useState<GameOpt[]>([]);
  const [editing, setEditing] = useState<VenueRow | null>(null);
  const [creating, setCreating] = useState(false);
  /**
   * 有效投注系数(PRD `2026-09-08-turnover-coef-by-venue` §3.4,战役 T03)。
   * **这是「运营能改它的地方」那一半** —— 纯层已经能按场馆行取值,少了这一块
   * 就是「代码在读、没人改得了」(合入清单第 3 条)。
   *
   * `null` = 还没回来:那一列显示「…」而不是「未设置」——「我还不知道」和
   * 「运营没配过」是两件事,显示成后者会让人以为定价丢了。
   */
  const [coef, setCoef] = useState<CoefView | null>(null);
  const [coefBusy, setCoefBusy] = useState(false);
  /** 正在改哪一行的行价(弹窗只有一个、长在表格外面 —— 见 `CoefModal` 的注释)。 */
  const [coefEdit, setCoefEdit] = useState<VenueRow | null>(null);
  /** 正在改哪一款的例外(`code` 为空 = 不开)。`before` 是它此刻的**生效值**。 */
  const [exEdit, setExEdit] = useState<{ code: string; label: string; before: number; bps: number } | null>(null);
  /** 例外板块「挑一款游戏」那个下拉当前选中的码。 */
  const [pick, setPick] = useState<string | null>(null);

  /**
   * **表是一棵树:一级类别一行,展开看这个厅下面的场馆**(2026-09-08 用户拍板)。
   *
   * 分组、排序与**装配**都在 `venueGroupSpec`(纯层、有单测)—— **这里一样都不重算**。
   * 装配 2026-09-09(T09)收成一份:此前场馆页/返水页/打码页各写了一遍同一段
   * `.map`,「改树的形态要改三遍,而漏改一处不会红」。
   * 承重的那条断言是「进去几行出来几行」:最贵的失败不是排得难看,是某一行
   * 落进缝里从树上消失,而页面看起来完全正常(其余行都在、也不报错),
   * 运营只会以为那一行还没建。
   *
   * 组间用的是**一级类别自己的 `sortOrder`**(玩家端顶栏品类条同一个序),
   * 不是类别名的字典序 —— 各排各的话,后台这张表的厅顺序会和玩家看到的对不上。
   * 父行上的启用/禁用数是**这一页自己的**统计,所以走 `extra` 回调喂进去,
   * 不并进共用件(另两页父行挂的是别的东西)。
   */
  const tree = useMemo(
    () => buildVenueTree(rows, categories, (g) => ({
      enabledCount: g.enabledCount,
      disabledCount: g.disabledCount,
    })),
    [rows, categories],
  );

  /**
   * **默认全部展开**。这是刻意的:改成树之前运营一屏能看到二十行,默认折叠的话
   * 打开页面只剩几行厅名,要点好几次才回到原来看得到的东西 —— 那是拿能力换分组。
   * 树在这里是**加法**(多了分组头、多了可以收起某个厅),不是把内容藏起来。
   * 只想看一个厅的,点「全部收起」一次收完,再点开要看的那个。
   *
   * `null` = **还没人动过展开状态**,跟随默认(全展开)。这一档不能用「全部 key 的数组」
   * 代替:那样的话新同步出来的厅会是收起的,而运营根本不知道多了一个厅
   * —— 表面上一切正常,只是少了一行。
   */
  const [expanded, setExpanded] = useState<readonly string[] | null>(null);
  const allGroupKeys = useMemo(() => tree.map((g) => venueGroupRowKey(g.categoryKey)), [tree]);
  const expandedKeys = expanded ?? allGroupKeys;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await fetch('/api/admin/venues').then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '加载失败');
      setRows(j.data.venues ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally { setLoading(false); }
  }, [message]);

  const loadCounts = useCallback(async () => {
    try {
      const j = await fetch('/api/admin/game-plane/effective').then((r) => r.json());
      if (!j.ok) return;
      setCounts(j.data.venueCounts ?? {});
      setUnassigned(j.data.unassignedCount ?? 0);
      setLost(j.data.lostByVenue ?? {});
    } catch { /* 计数取不到只是那一列显示「…」,不该挡住场馆表本身 */ }
  }, []);

  const loadCoef = useCallback(async () => {
    try {
      const j = await fetch('/api/admin/turnover-coef').then((r) => r.json());
      if (j.ok) setCoef({ byVenue: j.data.byVenue ?? {}, items: j.data.items ?? [], exceptionsByVenue: j.data.exceptionsByVenue ?? {} });
    } catch { /* 取不到只是那一列显示「…」,不该挡住场馆表本身 */ }
  }, []);

  /**
   * 写系数。**两种 scope 走同一条路由、由请求里的判别式分开**(不由服务端猜)——
   * 行价写 `byVenue`、例外写 `byGame`,而两块住在同一个配置键里:意图分不清的代价
   * 是运营配行价的动作被当成配例外,两边还都返回成功(PRD §7 风险⑤)。
   *
   * **失败必须透出服务端那句话**:静默失败在这条路径上的形态是「运营以为改了、
   * 而计提照旧按老值走」,后台看着一切正常。只持 `settings.manage` 的运营在这里
   * 会看到 403 的原因,而不是什么都没发生。
   */
  const saveCoef = useCallback(async (body: { scope: 'venue'; venueKey: string; bps: number } | { scope: 'game'; gameCode: string; bps: number }) => {
    setCoefBusy(true);
    try {
      const res = await fetch('/api/admin/turnover-coef', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error || '保存失败');
      setCoef({ byVenue: j.data.byVenue ?? {}, items: j.data.items ?? [], exceptionsByVenue: j.data.exceptionsByVenue ?? {} });
      message.success(`已把${body.scope === 'venue' ? '这一行' : '这一款'}的投注系数设为 ${body.bps / 100}%`);
      return true;
    } catch (e) {
      // **不往上抛**:调用方是弹窗的 onOk(同步),抛出去只会变成一条未捕获的
      // Promise 拒绝落进 console,而「干净加载零 console 报错」是这一页的验收判据之一。
      message.error(e instanceof Error ? e.message : '保存失败');
      return false;
    } finally { setCoefBusy(false); }
  }, [message]);

  useEffect(() => {
    // **不在这里再拉一次场馆表** —— 首屏已经是服务端直出的内容,挂载后再拉一次
    // 只会让刚画好的表格闪一下,而且多一个往返(`test/adminFirstPaint.test.ts` ⑦)。
    void loadCounts();
    // 下拉的选项面。取不到就只是没有选项,不挡住已有的行。
    fetch('/api/admin/game-vendors').then((r) => r.json()).then((j) => {
      if (!j.ok) return;
      const seen = new Map<string, string>();
      for (const list of Object.values(j.data.tree ?? {}) as Array<Array<{ id: string; label: string }>>) {
        for (const v of list) seen.set(v.id, v.label);
      }
      setVendors([...seen.entries()].map(([key, label]) => ({ key, label })));
    }).catch(() => { /* 同上 */ });
    fetch('/api/admin/game-subcategories').then((r) => r.json()).then((j) => {
      if (j.ok) setSubCats(j.data.subCategories ?? []);
    }).catch(() => { /* 同上 */ });
    // **要全部游戏,不是一页**:接口默认分页(2026-08-14),不显式说的话这里会静默
    // 只剩 20 个选项,而运营只会以为「怎么找不到那款」。
    fetch('/api/admin/games?all=1').then((r) => r.json()).then((j) => {
      if (j.ok) setGames((j.data.games ?? []).map((g: GameOpt) => ({ code: g.code, name: g.name, kind: g.kind })));
    }).catch(() => { /* 同上 */ });
  }, [loadCounts]);

  // 系数**单独一个副作用**:它与上面那批下拉选项没有先后关系,而且合进去就要动
  // 那一个的依赖数组 —— 那条数组正是「首屏直出、挂载不再拉场馆表」那条守卫的锚点。
  useEffect(() => { void loadCoef(); }, [loadCoef]);

  async function call(method: 'POST' | 'PATCH' | 'DELETE', body?: unknown, qs = '') {
    const res = await fetch(`/api/admin/venues${qs}`, {
      method,
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const j = await res.json();
    // 服务端的拒绝理由**原样透出**(`VenueError extends DomainError`,说得出「被谁占了」)。
    // 换成一句自己编的「保存失败」等于把唯一有用的信息扔掉。
    if (!j.ok) throw new Error(j.error || '操作失败');
    return j.data;
  }

  async function toggle(row: VenueRow, enabled: boolean) {
    try {
      await call('PATCH', { key: row.key, enabled });
      message.success(enabled ? `已启用「${row.name}」` : `已禁用「${row.name}」—— 这批游戏暂时不返水、打码 0%、也不涨经验`);
      await load(); await loadCounts();
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
  }

  async function remove(row: VenueRow) {
    try {
      await call('DELETE', undefined, `?key=${encodeURIComponent(row.key)}`);
      message.success(`已删除「${row.name}」`);
      await load(); await loadCounts();
    } catch (e) { message.error(e instanceof Error ? e.message : '删除失败'); }
  }

  const ruleDetail = useCallback((r: VenueRow) => {
    if (r.rule === 'vendor') return vendors.find((v) => v.key === r.vendorKey)?.label ?? r.vendorKey ?? '—';
    if (r.rule === 'subcat') return subCats.find((s) => s.id === r.subCategoryId)?.label ?? r.subCategoryId ?? '—';
    // 单游戏行给「—」不给游戏名(2026-09-08 PRD D-12):场馆名本身就是游戏名,
    // 再写一遍就是一行里说两遍;要对码的话「场馆编码」列已经是 `g:dice`。
    if (r.rule === 'game') return '—';
    return `${r.gameCodes.length} 款在名单里`;
  }, [vendors, subCats]);

  const columns = useMemo(() => [
    {
      // 父行显示一级类别的名字 + 这个厅下面有几行;子行显示场馆名。
      // **「一级类别」那一列随树一起撤掉了** —— 父行就是它,子行再重复一遍,
      // 是同一件事在一屏里说两遍(信息没丢:折叠着也看得见厅名)。
      title: '场馆', dataIndex: 'name', width: COL_NAME, ellipsis: true,
      render: (n: string, r: TreeRow) => (isGroup(r)
        ? <span><b>{n}</b> <Text type="secondary" style={{ fontSize: 12 }}>{r.children.length} 行</Text></span>
        : n),
    },
    {
      // **编码独立成列**(2026-09-08 用户拍板)。它原来跟在场馆名后面当一小行灰字,
      // 而它不是名字的注解:费率网格、结算模式、打码贡献三块配置都按它做键,
      // 运营要拿它去对另外几张表 —— 挤在名字后面既扫不齐,也会被名字的省略号一起截掉。
      title: '场馆编码', dataIndex: 'key', width: COL.shortId, ellipsis: true,
      render: (k: string | undefined) => (k
        ? <Text type="secondary" style={{ fontSize: 12 }}>{k}</Text>
        : <Text type="secondary">—</Text>),
    },
    {
      title: '成员规则', width: COL_NAME, ellipsis: true,
      render: (_: unknown, r: TreeRow) => (isGroup(r)
        // 父行恒定渲染一个元素(「—」),不是留空:一格里元素的个数随数据变,
        // 行高就会逐行不同,整页看着乱(admin-design 点名的头号根因)。
        ? <Text type="secondary">—</Text>
        : <span><Tag color={RULE_COLOR[r.rule]}>{RULE_TEXT[r.rule]}</Tag><Text type="secondary" style={{ fontSize: 12 }}>{ruleDetail(r)}</Text></span>),
    },
    {
      // 「归属原因」在场馆这一侧就是**这一行凭什么收下游戏** = 成员规则那一列;
      // 逐款游戏的归属原因在「生效值总览」页(旧名「游戏返水规则」「打码与经验」「经验比例」都已退役)。
      // 父行给的是**这个厅的合计**,与展开后逐行相加必须相等 —— 两个数对不上比不显示更糟。
      title: '收着几款', width: COL.num, align: 'right' as const,
      render: (_: unknown, r: TreeRow) => {
        if (counts === null) return <Text type="secondary">…</Text>;
        const n = isGroup(r)
          ? r.children.reduce((sum, c) => sum + (counts[c.key] ?? 0), 0)
          : counts[r.key] ?? 0;
        return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{n}</span>;
      },
    },
    {
      // ── 掉出名单(战役 T06,2026-09-09 PO 拍板①)────────────────────────────
      // 手工行的名单是**存下来的**,而游戏的一级可以事后改 —— 改完那一款就悄悄掉出
      // 这一行。**不自动改行的一级**(PO 选 B),所以这一列是运营唯一能看见它的地方。
      // **0 也照写**(与「例外」那一列同一条):一格里元素的个数随数据变 = 行高逐行不同。
      // 非手工行给「—」:它们的成员是推出来的,没有"名单"这回事。
      title: (
        <Tooltip title="手工的「指定游戏」行,名单里有几款的一级类别已经被改到别处、于是掉出了这一行。掉出去的那几款会落到下一档能收它的场馆行上,按另一个价继续发钱 —— 到「生效值总览」页能查到是哪几款。">
          <span>掉出名单</span>
        </Tooltip>
      ),
      key: 'lost', width: COL.num, align: 'right' as const,
      render: (_: unknown, r: TreeRow) => {
        if (lost === null) return <Text type="secondary">…</Text>;
        if (isGroup(r)) {
          const n = r.children.reduce((sum, c) => sum + (lost[c.key]?.length ?? 0), 0);
          return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{n}</span>;
        }
        if (r.rule !== 'games') return <Text type="secondary">—</Text>;
        const n = lost[r.key]?.length ?? 0;
        return n > 0
          ? <Text type="danger" strong style={{ fontVariantNumeric: 'tabular-nums' }}>{n}</Text>
          : <span style={{ fontVariantNumeric: 'tabular-nums' }}>0</span>;
      },
    },
    {
      // ── 投注系数 · 行价(PRD §3.4 块一,战役 T03)───────────────────────────
      // 这一列配的是**流水基数**(这笔注算多少流水),返水费率与打码贡献两页配的是
      // 「按这个基数出多少钱 / 推多少码」—— 三者相乘才是玩家最后拿到的。
      //
      // ⚠️ **「从没配过」与「配了 100%」不许长得一样**(返水规则页 2026-09-08 那条):
      // 库里只存非 100% 的行(改回 100% = 删键),所以键在不在就是「有没有人定过价」。
      // 两者行为相同,但「谁定过价」是运营唯一能据以下手的信息 —— 一行显示「50%」、
      // 另一行显示「默认 100%」,运营才知道哪几行还没轮到。
      // 表头带一句人话(PRD §3.4):这一页与「返水费率」「打码贡献」两页配的**不是同一样东西**,
      // 而三张表长得像、行也一样 —— 不说的话运营会以为这里也是在配「发多少钱」。
      title: (
        <Tooltip title="这一列配的是「这笔注算多少流水」,也就是计算基数;「返水费率」「打码贡献」两页配的是按这个基数出多少钱、推多少码。三者相乘才是玩家最后拿到的。">
          <span>投注系数</span>
        </Tooltip>
      ),
      key: 'coef', width: COL.money,
      render: (_: unknown, r: TreeRow) => (isGroup(r)
        // 父行恒定渲染一个元素(「—」):一格里元素的个数随数据变 = 行高逐行不同。
        ? <Text type="secondary">—</Text>
        : <CoefCell bps={coef === null ? undefined : coef.byVenue[r.key]} loading={coef === null}
          busy={coefBusy} onEdit={() => setCoefEdit(r)} />),
    },
    {
      // 「这一行下面压着几款例外」(PRD §7 风险⑩)。没有它的话,运营给行定完价,
      // 不知道下面还有几款不跟着走 —— 而那正是「配了却不生效」的常见形态。
      // **0 也照写**,不是有例外才出现(元素数不随数据变)。
      title: '例外', key: 'coefEx', width: COL.num, align: 'right' as const,
      render: (_: unknown, r: TreeRow) => {
        if (coef === null) return <Text type="secondary">…</Text>;
        const n = isGroup(r)
          ? r.children.reduce((sum, c) => sum + (coef.exceptionsByVenue[c.key] ?? 0), 0)
          : coef.exceptionsByVenue[r.key] ?? 0;
        return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{n}</span>;
      },
    },
    {
      // 场馆费率(游戏商收取,PRD 2026-10-05-game-report §3.3)。⚠️ 与「行价」不是一回事:行价是**返水价**,
      // 这一列只给「统计报表 → 游戏报表」估算场馆费,不影响返水和任何发放。厅那一层不汇总(各行费率不同,加不出意义)。
      title: (
        <Tooltip title="游戏商按平台输赢收取的比例(游戏商收取),只给「统计报表 → 游戏报表」估算场馆费;与左边的投注系数、返水行价无关。">
          <span>场馆费率</span>
        </Tooltip>
      ),
      key: 'feeRate', width: COL.num, align: 'right' as const,
      render: (_: unknown, r: TreeRow) => (isGroup(r) || r.feeRateBps == null
        ? <Text type="secondary">—</Text>
        : <span style={{ fontVariantNumeric: 'tabular-nums' }}>{rateBpsPct(r.feeRateBps)}</span>),
    },
    {
      title: '状态', width: COL.tag,
      render: (_: unknown, r: TreeRow) => (isGroup(r)
        // 折叠着也要看得见「这个厅里有几行是关着的」—— 禁用 = 那批游戏不返水、打码 0%,
        // 是这一页唯一会咬人的状态。**0 也照写**,不是有禁用才出现那一段。
        ? <Text type="secondary" style={{ fontSize: 12 }}>启用 {r.enabledCount} · 禁用 {r.disabledCount}</Text>
        : (
          <Space size={4}>
            {r.autoManaged && <Tag>自动</Tag>}
            {r.enabled ? <Tag color="green">启用</Tag> : <Tag color="red">禁用</Tag>}
          </Space>
        )),
    },
    {
      title: '操作', width: COL.ops(3), fixed: 'right' as const,
      render: (_: unknown, r: TreeRow) => (isGroup(r) ? null : (
        <Space size={0}>
          <Button type="link" size="small" onClick={() => setEditing(r)}>编辑</Button>
          {/* **禁用要二次确认并说出后果**(PRD §3.3 改判为 0 之后,战役 T03):
              `venueSpec` 解析时跳过 `enabled=false` 的行,所以禁用一行 = 那批游戏
              **变成未归属**,而未归属是 fail-closed 的 0 —— 不返水、打码 0%、
              **经验也不涨**。这三样里经验是新加的,运营不会自己想到。
              启用方向不确认:它只会把闸打开,不咬人。 */}
          {r.enabled ? (
            <Popconfirm
              title={`禁用场馆「${r.name}」?`}
              description={
                <div style={{ maxWidth: 320 }}>
                  这一行收着 <b>{counts === null ? '…' : counts[r.key] ?? 0}</b> 款游戏,禁用后它们变成
                  <b>未归属</b>:<b>不返水、打码 0%、也不涨经验</b>。
                  行上的价(投注系数 {coefText(coef === null ? undefined : coef.byVenue[r.key])})与历史计提都保留,重新启用即恢复。
                </div>
              }
              okText="确认禁用" okButtonProps={{ danger: true }} cancelText="取消"
              onConfirm={() => void toggle(r, false)}
            >
              <Button type="link" size="small">禁用</Button>
            </Popconfirm>
          ) : (
            <Button type="link" size="small" onClick={() => void toggle(r, true)}>启用</Button>
          )}
          {/* 自动行**不可删**:删了下次目录同步又会建回来,于是「删除」这个动作实际
              什么也没做完,只会让人以为做完了。服务端会拒(说得出原因),这里同时
              把按钮禁掉并写明该怎么办 —— 让运营点一次才知道不行,是多余的一次失败。 */}
          <Popconfirm
            title={`删除场馆「${r.name}」?`}
            description="历史计提按当时的名称快照照常显示,不受影响。"
            okText="删除" okButtonProps={{ danger: true }} cancelText="取消"
            disabled={r.autoManaged}
            onConfirm={() => void remove(r)}
          >
            <Button type="link" size="small" danger disabled={r.autoManaged}
              title={r.autoManaged ? '系统自动维护的厂商场馆不能删除;不需要它请「禁用」' : undefined}>删除</Button>
          </Popconfirm>
        </Space>
      )),
    },
  ], [counts, lost, ruleDetail, coef, coefBusy]);

  /** 例外表要显示「归属哪个场馆」——名字从场馆表里取,不另查一遍。 */
  const venueName = useCallback((key: string | null) => (key ? rows.find((v) => v.key === key)?.name ?? key : null), [rows]);

  /**
   * 例外板块的「加一款」。**先问一次这一款此刻按多少算**(`?codes=`),
   * 拿到的是**生效值**(行价 / 未归属的 0 / 默认 100%)—— 弹窗要回显「改前」,
   * 而在页面这一侧是算不出来的:那取决于这款游戏归哪一行,归属只有服务端知道。
   */
  const openAddException = useCallback(async (code: string) => {
    const g = games.find((x) => x.code === code);
    let before = COEF_FULL_BPS;
    try {
      const j = await fetch(`/api/admin/turnover-coef?codes=${encodeURIComponent(code)}`).then((r) => r.json());
      const v = j?.ok ? j.data.effective?.[code] : undefined;
      if (typeof v === 'number') before = v;
    } catch { /* 问不到就按默认回显,不挡住改价 —— 真正的改前改后由服务端写进审计 */ }
    setExEdit({ code, label: g ? `${g.name}(${code})` : code, before, bps: before });
  }, [games]);

  // `scroll.x` **恰好等于列宽之和**:比和大会让 `fixed:'right'` 的操作列盖住左邻列,
  // 比可用宽大会挂无谓横滚条(admin-design,提现审核页实撞两次)。
  const scrollX = COL_NAME + COL.shortId + COL_NAME + COL.num + COL.num + COL.money + COL.num + COL.num + COL.tag + COL.ops(3);

  /**
   * 例外表的列。**四样缺一不可**(PRD §3.4 块二):游戏 · 归属场馆 · 那一行的行价 ·
   * 这一款的例外值 —— 只显示游戏和数值的话,运营看不出自己在偏离什么。
   * 第五列是**生效说明**:例外并不总是最终答案(未归属压过它 → 0),
   * 而「配了却不生效」正是这一页最贵的失败形态。
   */
  const exColumns = useMemo(() => [
    {
      title: '游戏', dataIndex: 'name', width: COL_NAME, ellipsis: true,
      render: (_: unknown, it: CoefException) => (
        <span>
          {it.inCatalog ? it.name ?? it.code : <Text type="warning">已不在目录里</Text>}
          {' '}<Text type="secondary" style={{ fontSize: 12 }}>{it.code}</Text>
        </span>
      ),
    },
    {
      title: '归属场馆', key: 'venue', width: COL_NAME, ellipsis: true,
      render: (_: unknown, it: CoefException) => {
        if (!it.inCatalog) return <Text type="secondary">—</Text>;
        const n = venueName(it.venueKey);
        return n ? <span>{n}</span> : <Tag color="red">未归属</Tag>;
      },
    },
    {
      title: '那一行的行价', key: 'rowBps', width: COL.money, align: 'right' as const,
      render: (_: unknown, it: CoefException) => (typeof it.rowBps === 'number'
        ? <Text type="secondary">{it.rowBps / 100}%</Text>
        : <Text type="secondary">—</Text>),
    },
    {
      title: '例外值', key: 'bps', width: COL.num, align: 'right' as const,
      render: (_: unknown, it: CoefException) => (
        <Tag color={it.bps === 0 ? 'red' : 'orange'} style={{ marginInlineEnd: 0 }}>{it.bps / 100}%</Tag>
      ),
    },
    {
      // 恒定渲染一个元素(admin-design:一格里元素个数随数据变 = 行高逐行不同)。
      title: '生效说明', key: 'note', width: COL_TEXT,
      render: (_: unknown, it: CoefException) => {
        if (!it.inCatalog) return <Text type="warning">这个码已不在目录里,这条例外读不到 —— 取消它即可</Text>;
        if (it.venueKey === null) return <Text type="danger">未归属 —— 按 0 算(不返水、打码 0%、也不涨经验),例外不生效</Text>;
        if (it.bps === 0) return <Text type="warning">0% —— 这一款完全不计流水</Text>;
        return <Text type="secondary">按例外 {it.bps / 100}% 计流水(行价 {typeof it.rowBps === 'number' ? it.rowBps / 100 : 100}% 不适用于它)</Text>;
      },
    },
    {
      title: '操作', key: 'ops', width: COL.ops(2), fixed: 'right' as const,
      render: (_: unknown, it: CoefException) => (
        <Space size={0}>
          <Button type="link" size="small" disabled={coefBusy}
            onClick={() => setExEdit({ code: it.code, label: it.name ? `${it.name}(${it.code})` : it.code, before: it.effectiveBps, bps: it.bps })}>改</Button>
          {/* 取消例外也是**决定发多少钱**的动作,所以同样走那个二次确认弹窗
              (预填 100%),不做成一点就生效的按钮。 */}
          <Button type="link" size="small" disabled={coefBusy}
            onClick={() => setExEdit({ code: it.code, label: it.name ? `${it.name}(${it.code})` : it.code, before: it.effectiveBps, bps: COEF_FULL_BPS })}>取消例外</Button>
        </Space>
      ),
    },
  ], [coefBusy, venueName]);
  const exScrollX = COL_NAME + COL_NAME + COL.money + COL.num + COL_TEXT + COL.ops(2);

  return (
    <div>
      <AdminPageHeader
        title="场馆"
        desc="场馆 = 定价的单位。返水费率、打码贡献两张表里的每一行,就是这里的一个场馆。"
      />
      <Card>
        {/* 说明文案 2026-09-08 重写(PO:「文案太难理解,且缺少换行」)。
            三条改法:① 先用一句话说清「场馆是什么」,再说规则 —— 原文一上来就是
            「这是给游戏分桶,不是给数值兜底」,那是写给知道旧模型的人看的;
            ② 拆成条目,每条一件事,不再是一整段;③ 每条都落到**运营的动作或后果**上,
            不停在名词解释。 */}
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          <b style={{ color: 'inherit' }}>一款游戏恰好落进一个场馆</b>,落进哪个场馆就按那一行的费率算返水、算打码贡献。
        </Paragraph>
        <ul style={{ margin: '0 0 12px', paddingLeft: 20, color: 'rgba(0,0,0,.65)', lineHeight: 1.9 }}>
          <li><b>谁收下这款游戏,按三条规则排队</b>:先看有没有「指定游戏」的行点名要它,
            再看「自建分类」,最后才是「类别 × 厂商」。排在前面的先拿走。</li>
          <li><b>平台自己的游戏一款一行</b>(骰子、六合彩这些),不跟别人合并。</li>
          <li><b>标「自动」的行由系统按游戏目录自己建</b>,可以禁用、<b>不能删</b> —— 删了下次同步又会建回来。
            运营要做的是:改行上的费率,以及手动加「自建分类」「指定游戏」两种行。</li>
          <li><b>一个场馆只属于一个一级类别</b>,所以玩家端能按类别分组展示。</li>
          <li><b>禁用一行 = 这批游戏不返水、打码贡献 0%</b>,不是「暂停编辑」。
            行上的费率和历史计提都保留,但这批游戏从此不落任何场馆。</li>
        </ul>
        {/* 提醒区 2026-09-08 压扁(PO:「更加紧凑、美观」)。三条改法:
            ① 「禁用一行 = …」那条**从 Alert 挪进上面的说明** —— 它恒定显示、不随数据变,
               那是规则说明不是提醒,占一块告警底色只会稀释真正的告警;
            ② 剩下两条是**条件出现**的真提醒,用 `banner`(扁一档)且只留一行文字 ——
               原来的 message + description 两行占了三倍高度,而 description 那句
               在这一页的上文里已经说过了(未归属 = 不返水、打码 0%);
            ③ 两条之间 8px,不是 12px。 */}
        {unassigned !== null && unassigned > 0 && (
          <Alert
            type="warning" showIcon banner style={{ marginBottom: 8 }}
            message={<span>当前有 <b>{unassigned}</b> 款游戏未归属到任何场馆(不返水、打码 0%)。逐款看是哪一步没做,去「<b>生效值总览</b>」页。</span>}
          />
        )}
        {keyedCount < totalCount && (
          <Alert
            type="warning" showIcon banner style={{ marginBottom: 8 }}
            message={<span><b>{totalCount - keyedCount}</b> 个一级类别暂时建不了场馆行 —— 它们还没有稳定标识,挂在下面的游戏会显示为未归属。这个缺口正在修,修好后会自动出现。</span>}
          />
        )}
        <AdminTable<TreeRow>
          ghost loading={loading} dataSource={tree} columns={columns}
          /* 主操作放在列表工具栏左侧。**这一页是先例,2026-09-08 PO 拍板全后台跟着改** ——
             规范那条已经改掉(见 admin-design「新建类主操作」),所以这里不再是例外。 */
          headerTitle={
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>新建场馆</Button>
          }
          // 「全部收起」放进工具栏,与刷新同一行(PO:原来各占一行,提醒区与列表隔很远)。
          toolBarRender={() => [
            <Button key="fold" size="small" type="text"
              onClick={() => setExpanded(expandedKeys.length === 0 ? null : [])}>
              {expandedKeys.length === 0 ? '全部展开' : '全部收起'}
            </Button>,
          ]}
          // 一级类别那一行给个底色 —— 树里父子行高一样,不上色就得靠缩进认层级(PO 提)。
          // 用 antd 的设计令牌,不写裸十六进制。**取 `colorFillTertiary`(0.04)而不是
          // `colorFillAlter`(0.02)** —— 后者是斑马纹那一档,在浏览器里并排看几乎分不出来
          // (第一版就是它,实机比过三档才定的)。
          onRow={(r) => (isGroup(r) ? { style: { background: token.colorFillTertiary } } : {})}
          // 父行与子行的行键取法不同:父行没有 `key` 字段(见 `GroupRow` 的注释),
          // 用 `venueGroupRowKey` 生成、结构上撞不上任何场馆 key。
          rowKey={(r) => (isGroup(r) ? venueGroupRowKey(r.categoryKey) : r.key)}
          expandable={{
            expandedRowKeys: [...expandedKeys],
            onExpandedRowsChange: (keys) => setExpanded(keys.map(String)),
          }}
          reload={() => { void load(); void loadCounts(); }}
          /* **显式关掉分页,全部行一次列完**(T09,2026-09-09 补)。这是对全站
             「20 条/页」规范(`LIST_PAGINATION`)的例外,理由是**树 + 分页会把父子切断**:
             父行分在这一页、它的场馆行落到下一页,运营点开一个厅看到里面是空的,零报错。
             ⚠️ **不许靠「一级类别本来就少于 20」蒙混**:antd 的树形表格**分页只数父行**,
             所以今天(9 个一级)即使不关也看不出分页 —— 而一级类别涨过 20 个的那天它会
             突然分页,那时没人记得这条需求。返水规则页与打码贡献页都已显式关掉,
             这一页是三张表里最早改成树的那张,反而是唯一漏掉的。 */
          pagination={false}
          scroll={{ x: scrollX }}
          locale={{ emptyText: <AdminEmpty text="还没有任何场馆行。类别 × 厂商的行会在游戏目录同步时自动建出来;要单独给一个自建分类或几款游戏定价,点「新建场馆」。" /> }}
        />

        {/* ── 块二 · 游戏例外(PRD §3.4,战役 T03)────────────────────────────
            形态照打码贡献页的「排除名单」:Divider 标题 + 一句人话 + 列表 ——
            运营已经认识这个形状,新造一套交互比长得不像原型更糟。
            与那份名单的差别:那边逐游戏只有「排除」一档,这里是一个百分比。 */}
        <Divider orientation="left">游戏例外(不跟着行价走的那几款)</Divider>
        <Paragraph type="secondary">
          <b>例外优先于行价</b>:名单里的游戏不跟着它所在那一行,按这里给的值算流水;
          其余游戏一律跟行价,<b>新进来的游戏自动继承所在行的价</b>(这正是按场馆定价要解决的事)。
          把某一款改回 <b>100%</b> = 取消例外,它重新跟着行走。
          <b>归不到任何场馆的游戏一律 0%</b>(不返水、打码 0%、也不涨经验),例外也救不回来。
        </Paragraph>
        <Space wrap style={{ marginBottom: 12 }}>
          <Select
            showSearch allowClear optionFilterProp="label" style={{ width: 360 }}
            placeholder="挑一款游戏给它单独定价"
            value={pick} onChange={(v: string | null) => setPick(v ?? null)}
            options={games.map((g) => ({ value: g.code, label: `${g.name}(${g.code})` }))}
          />
          <Button type="primary" disabled={!pick || coefBusy}
            onClick={() => { if (pick) void openAddException(pick); }}>设为例外</Button>
          <Text type="secondary">共 {coef?.items.length ?? 0} 款例外</Text>
        </Space>
        <AdminTable<CoefException>
          ghost rowKey="code" dataSource={coef?.items ?? []} loading={coef === null}
          columns={exColumns} scroll={{ x: exScrollX }}
          locale={{ emptyText: (
            <AdminEmpty text="还没有任何例外 —— 每款游戏都按它所在场馆行的投注系数算流水。要让某一款不跟着行走,在上面挑一款给它单独定价。" />
          ) }}
        />
      </Card>

      {/* 弹窗**只有一个、长在表格外面**,不是每行一个(2026-09-07 目录页实机撞过:
          放进单元格里的话,保存成功后父组件重渲染、单元格被重建,`关闭` 落在被换掉的
          那个实例上 —— 表现是「保存成功但弹窗关不掉」,而四层测试全绿)。 */}
      <CoefModal
        key={`venue:${coefEdit?.key ?? '-'}`}
        target={coefEdit === null ? null : {
          title: `设置投注系数:${coefEdit.name}`,
          subject: <>场馆:<Text code>{coefEdit.key}</Text></>,
          beforeBps: coef?.byVenue[coefEdit.key],
          extra: (
            <>
              <Text>这一行收着 <b>{counts === null ? '…' : counts[coefEdit.key] ?? 0}</b> 款游戏,改完立即对它们全部生效。</Text>
              {(coef?.exceptionsByVenue[coefEdit.key] ?? 0) > 0 && (
                <Text type="warning">
                  其中 <b>{coef?.exceptionsByVenue[coefEdit.key]}</b> 款挂着例外,<b>不受这次改价影响</b> —— 例外优先于行价。
                </Text>
              )}
              {!coefEdit.enabled && (
                <Text type="danger">这一行现在是<b>禁用</b>状态:那批游戏算未归属,系数按 0 算,行价改了也不生效。</Text>
              )}
            </>
          ),
          unsetHint: '填 100% = 这一行回到「未设置」(行为一样,但列表上看得出没人定过价)。',
        }}
        saving={coefBusy}
        onCancel={() => setCoefEdit(null)}
        onSave={async (bps) => {
          const key = coefEdit?.key;
          if (!key) return;
          if (await saveCoef({ scope: 'venue', venueKey: key, bps })) setCoefEdit(null);
        }}
      />
      <CoefModal
        key={`game:${exEdit?.code ?? '-'}`}
        target={exEdit === null ? null : {
          title: '设置这一款的例外系数',
          subject: <>游戏:<Text code>{exEdit.label}</Text></>,
          beforeBps: exEdit.before,
          initialBps: exEdit.bps,
          extra: (() => {
            const it = coef?.items.find((x) => x.code === exEdit.code);
            const row = it?.rowBps;
            return (
              <>
                <Text type="secondary">
                  归属场馆:<b>{venueName(it?.venueKey ?? null) ?? (it && !it.inCatalog ? '已不在目录里' : '按保存时的归属算')}</b>
                  {typeof row === 'number' && <> · 那一行的行价 <b>{row / 100}%</b></>}
                </Text>
                <Text type="secondary">「改前」是这一款此刻<b>真正生效</b>的值(例外 → 行价 → 100%)。</Text>
              </>
            );
          })(),
          unsetHint: '填 100% = 取消例外,这一款重新跟着它所在行的行价走(不一定是 100%)。',
        }}
        saving={coefBusy}
        onCancel={() => setExEdit(null)}
        onSave={async (bps) => {
          const code = exEdit?.code;
          if (!code) return;
          if (await saveCoef({ scope: 'game', gameCode: code, bps })) { setExEdit(null); setPick(null); }
        }}
      />

      {(creating || editing) && (
        <VenueModal
          row={editing} categories={categories} vendors={vendors} subCats={subCats} games={games}
          onClose={() => { setCreating(false); setEditing(null); }}
          onDone={async () => { setCreating(false); setEditing(null); await load(); await loadCounts(); }}
          call={call}
        />
      )}
    </div>
  );
}

/**
 * 行价那一格。**「从没配过」与「配了 X%」不许长得一样**(返水规则页 2026-09-08 那条):
 * 库里只存非 100% 的行,所以 `bps === undefined` = 从没人给这一行定过价。
 * 两者行为一样(都按 100% 计流水),但「哪几行还没轮到」是运营唯一能据以下手的信息。
 *
 * **恒定渲染两个元素**(值 + 「改」),不随数据增减 —— 一格里元素个数随数据变,
 * 行高就逐行不同,整页看着乱(admin-design 点名的头号根因)。
 */
function CoefCell({ bps, loading, busy, onEdit }: {
  bps: number | undefined; loading: boolean; busy: boolean; onEdit: () => void;
}) {
  return (
    <Space size={4}>
      {loading
        ? <Text type="secondary">…</Text>
        : bps === undefined
          ? <Text type="secondary">默认 100%</Text>
          : <Tag color={bps === 0 ? 'red' : 'orange'} style={{ marginInlineEnd: 0 }}>{bps / 100}%</Tag>}
      <Button size="small" type="link" style={{ paddingInline: 0 }} disabled={busy || loading} onClick={onEdit}>改</Button>
    </Space>
  );
}

/** 「没配过」在文案里的说法 —— 与 `CoefCell` 同一句话,两处各写一遍必漂。 */
function coefText(bps: number | undefined): string {
  return bps === undefined ? '默认 100%' : `${bps / 100}%`;
}

interface CoefTarget {
  title: string;
  subject: ReactNode;
  /** 改前的**生效值**;`undefined` = 从没配过(行价那一侧才有这一档)。 */
  beforeBps: number | undefined;
  /** 输入框的初值(不给就用改前那个数)。「取消例外」预填 100%。 */
  initialBps?: number;
  extra?: ReactNode;
  unsetHint: string;
}

/**
 * 改系数的二次确认弹窗(行价与例外共用一个)。
 *
 * 改系数是**决定发多少钱**的动作,所以走 Modal 二次确认并**回显改前改后**
 * (admin-design 弹层选型表「动钱/不可逆 → Modal 二次确认 + 关键数字回显」)。
 * 三样必须说清:改前是多少 · 影响谁 · **不回溯**(免得运营以为今天早些时候的返水会跟着变)。
 */
function CoefModal({ target, saving, onCancel, onSave }: {
  target: CoefTarget | null;
  saving: boolean;
  onCancel: () => void;
  onSave: (bps: number) => void;
}) {
  const { message } = App.useApp();
  const [next, setNext] = useState<number | null>(
    ((target?.initialBps ?? target?.beforeBps ?? COEF_FULL_BPS)) / 100,
  );
  return (
    <Modal
      open={!!target} title={target?.title ?? ''} okText="保存" cancelText="取消"
      confirmLoading={saving}
      onOk={() => {
        if (next === null || !Number.isFinite(next)) { message.error('请填 0–100 之间的百分比'); return; }
        onSave(Math.round(next * 100));
      }}
      onCancel={onCancel}
    >
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        投注系数决定<b>这笔注算多少流水</b>。流水是返水的计算基数,奖金打码进度与 VIP 成长值读同一个数。
        填 0 表示完全不计流水。
      </Paragraph>
      <Space direction="vertical" size={8} style={{ width: '100%' }}>
        <Text>{target?.subject}</Text>
        <Space>
          <Text>改前 {coefText(target?.beforeBps)}</Text>
          <Text type="secondary">→</Text>
          <InputNumber min={0} max={100} step={1} precision={0} value={next} onChange={setNext}
            addonAfter="%" style={{ width: 120 }} />
        </Space>
        {target?.extra}
        <Text type="secondary">{target?.unsetHint}</Text>
        <Text type="warning">改动只影响之后产生的投注,已经计提的返水、已推进的打码与已发的经验都不会重算。</Text>
      </Space>
    </Modal>
  );
}

/**
 * 新建 / 编辑一行。
 *
 * 新建时三种成员规则各要一组不同的字段;**编辑时只放开能改的那几样**
 * ——`key` / `rule` / `vendorKey` / `subCategoryId` 一旦落库就不许改
 * (接口的 PATCH 本来就只收 name / sortOrder / enabled / gameCodes,2026-10-05 起多一个场馆费率 feeRateBps)。
 * 把改不了的字段画成可编辑再在保存时被拒,是最糟的一种:运营以为改了。
 */
function VenueModal({ row, categories, vendors, subCats, games, onClose, onDone, call }: {
  row: VenueRow | null;
  categories: CategoryOpt[]; vendors: VendorOpt[]; subCats: SubCatOpt[]; games: GameOpt[];
  onClose: () => void; onDone: () => void | Promise<void>;
  call: (m: 'POST' | 'PATCH' | 'DELETE', body?: unknown, qs?: string) => Promise<unknown>;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [rule, setRule] = useState<VenueRule>(row?.rule ?? 'vendor');
  const editMode = !!row;

  // **必须是 layout effect**:普通 `useEffect` 在绘制之后才跑,点「编辑」会闪一帧
  // 空的「展示名」—— 这是四处弹窗里除 Banner 外唯一回填**真实数据**的一个。
  // (回填长在 VenueModal 自己的组件体里这一点本来就是对的,别挪到点击处。)
  useIsomorphicLayoutEffect(() => {
    form.setFieldsValue(row
      ? { name: row.name, sortOrder: row.sortOrder, enabled: row.enabled, gameCodes: row.gameCodes,
          // 费率存万分比、表单里填百分比(15 = 15%)。这是比例不是金额,换算用 number 没问题。
          feeRatePct: row.feeRateBps == null ? null : row.feeRateBps / 100 }
      : { rule: 'vendor', enabled: true, sortOrder: 0 });
  }, [row, form]);

  async function submit() {
    const v = await form.validateFields();
    setSaving(true);
    try {
      if (editMode) {
        await call('PATCH', {
          key: row!.key, name: v.name, sortOrder: v.sortOrder, enabled: v.enabled,
          feeRateBps: v.feeRatePct == null || v.feeRatePct === '' ? null : Math.round(Number(v.feeRatePct) * 100),
          ...(row!.rule === 'games' ? { gameCodes: v.gameCodes } : {}),
        });
      } else {
        await call('POST', {
          key: v.key, name: v.name, rule: v.rule, enabled: v.enabled, sortOrder: v.sortOrder,
          // 一级类别只有**厂商行**要运营指定;自建分类行取父一级,指定游戏行取所列游戏的一级
          // ——服务端自己推,传了也不采信,所以这里干脆不传。
          ...(v.rule === 'vendor' ? { categoryKey: v.categoryKey, vendorKey: v.vendorKey } : {}),
          ...(v.rule === 'subcat' ? { subCategoryId: v.subCategoryId } : {}),
          ...(v.rule === 'games' ? { gameCodes: v.gameCodes } : {}),
        });
      }
      message.success(editMode ? '已保存' : '已新建场馆');
      await onDone();
    } catch (e) {
      // 服务端说得出「被谁占了」——原样显示,这是运营唯一能据以下手的信息。
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally { setSaving(false); }
  }

  return (
    <Modal open title={editMode ? `编辑场馆:${row!.name}` : '新建场馆'} onCancel={onClose}
      onOk={() => void submit()} confirmLoading={saving} okText="保存" cancelText="取消" destroyOnHidden>
      <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
        {!editMode && (
          <Form.Item name="rule" label="成员规则" rules={[{ required: true }]}
            extra="决定哪些游戏落进这一行。指定游戏 > 自建分类 > 类别 × 厂商。">
            {/* 选项照 `MANUAL_VENUE_RULES` 给 —— 系统自动维护的那两档(厂商行、单游戏行)
                不在这里(PRD D-9)。**这一份与接口的 zod 各写一遍是有意的**:界面要给每档
                写一句人话,接口只要值集;但两边的**集合**必须一致,守卫钉住。 */}
            <Select onChange={(v: VenueRule) => setRule(v)} options={[
              { value: 'vendor', label: `${RULE_TEXT.vendor} —— 一家厂商在某个一级类别下的全部游戏` },
              { value: 'subcat', label: `${RULE_TEXT.subcat} —— 一个自建二级分类里的游戏` },
              { value: 'games', label: `${RULE_TEXT.games} —— 手挑几款,从原来那行剔出来` },
            ]} />
          </Form.Item>
        )}
        {!editMode && (
          <Form.Item name="key" label="标识" rules={[{ required: true, message: '标识必填' }]}
            extra="费率网格、结算模式、打码贡献三块配置都按它做键,建好后不可改。小写字母、数字、- 和 _,2~40 位。">
            <Input placeholder="如 pg_slots" />
          </Form.Item>
        )}
        <Form.Item name="name" label="展示名" rules={[{ required: true, message: '展示名必填' }]}
          extra="玩家在返水比例表里看到的就是它,可以随时改。">
          <Input placeholder="如 PG · 电子" maxLength={40} />
        </Form.Item>
        {!editMode && rule === 'vendor' && (
          <>
            <Form.Item name="categoryKey" label="一级类别" rules={[{ required: true, message: '厂商行必须指定一级类别' }]}
              extra="只列出有稳定标识的一级类别 —— 后建的自定义一级暂时建不了场馆行。">
              <Select showSearch optionFilterProp="label"
                options={categories.map((c) => ({ value: c.key, label: `${c.label}(${c.key})` }))} />
            </Form.Item>
            <Form.Item name="vendorKey" label="厂商" rules={[{ required: true, message: '厂商行必须指定厂商' }]}>
              <Select showSearch optionFilterProp="label"
                options={vendors.map((v) => ({ value: v.key, label: `${v.label}(${v.key})` }))} />
            </Form.Item>
          </>
        )}
        {!editMode && rule === 'subcat' && (
          <Form.Item name="subCategoryId" label="自建分类" rules={[{ required: true, message: '自建分类行必须指定一个自建分类' }]}
            extra="一级类别自动取它挂着的那个,不用选。">
            <Select showSearch optionFilterProp="label"
              options={subCats.map((s) => ({
                value: s.id,
                label: `${s.label} · 挂在「${categories.find((c) => c.id === s.parentCategoryId)?.label ?? '自定义一级'}」下`,
              }))} />
          </Form.Item>
        )}
        {(rule === 'games' || (editMode && row!.rule === 'games')) && (
          <Form.Item name="gameCodes" label="成员游戏" rules={[{ required: true, message: '指定游戏行至少要选一款游戏' }]}
            extra="所选游戏必须同属一个一级类别,否则保存会被拒。编辑时这里是整份替换,不是追加。">
            <Select mode="multiple" showSearch optionFilterProp="label" maxTagCount={8}
              options={games.map((g) => ({ value: g.code, label: `${g.name} · ${g.kind === 'inhouse' ? '平台' : '三方'}` }))} />
          </Form.Item>
        )}
        <Form.Item name="sortOrder" label="排序" extra="小的排前面。">
          <Input type="number" min={0} max={9999} />
        </Form.Item>
        <Form.Item name="enabled" label="启用" valuePropName="checked"
          extra="禁用 = 这批游戏整体摘出经济规则:不返水、打码贡献 0%。">
          <Switch checkedChildren="启用" unCheckedChildren="禁用" />
        </Form.Item>
        {editMode && (
          // 场馆费率(PRD 2026-10-05-game-report §3.3):只在编辑时出现 —— 新建完再填,接口的新建不收它。
          <Form.Item name="feeRatePct" label="场馆费率(游戏商收取,%)"
            extra="游戏商按平台输赢收取的比例,只用于「统计报表 → 游戏报表」估算场馆费,不影响返水和任何发放。留空 = 未填。">
            <InputNumber min={0} max={100} step={0.01} precision={2} style={{ width: 160 }} placeholder="未填" />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}
