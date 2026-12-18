'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, App, Button, Card, Input, Space, Table, Tag, Typography } from 'antd';
import { AdminEmpty, AdminPageHeader, FilterBar } from '@/components/admin';
import { COL, COL_NAME, COL_TEXT } from '@/lib/adminColumnWidths';
import {
  RULE_TEXT, UNASSIGNED_TEXT, LOST_MEMBER_TEXT, matchesGameSearch,
  type UnassignedReason, type LostMemberReason,
  type RebateEffective, type WagerEffective,
} from '@/lib/venueOverviewSpec';
import type { VenueRule } from '@/lib/venueSpec';

const { Paragraph, Text } = Typography;

// 「生效值总览」页(地址仍是 `/admin/game-plane` —— 对外资产,拆页纪律第 3 条)。
//
// ── 这一页被摘了三次,现在**一个可编辑的旋钮都没有了** ──────────────────────
// · 2026-09-07 战役 T05:**返水费率**的编辑面摘走(改按场馆定价,去「返水规则」页);
// · 2026-09-07 战役 T09:**打码贡献**的编辑面摘走(同上,去「打码贡献」页);
// · 2026-09-08 战役 T13:**返水档(五层)**那一列摘掉 —— 返水早在 T04 就改按场馆定价了,
//   这一列显示的是旧链算出来的档位标签(「日结·矩阵」),既不含费率也没人读;
// · 2026-09-08 战役 T12:**经验比例**这个旋钮**整个取消**(PRD D-3)——
//   成长值改按「有效投注 × 该游戏的有效投注系数」算,与返水、打码共用同一个底数。
//   系数从 2026-09-09 起按**场馆行**配(逐游戏例外压过行价),维护面在「游戏管理 · 场馆」页。
//   于是五层继承链上**没有任何一个旋钮还在被读**。
//
// 所以这一页现在**只剩一张只读的总览表**,页名也跟着改了第三次:
// 「游戏打码返水规则」→「打码与经验」→「经验比例」→ **生效值总览**(前三个都已退役)。
// ⚠️ 名字这次刻意**不叫任何一个旋钮**,而叫它的**职责**:前三个名字每一个都是
// 「当时页面上那个旋钮的名字」,于是旋钮一搬走名字就当场过期,三次都是这么死的。
// 叫「总览」的话,将来再搬走什么,这个名字仍然成立。
//
// ── 这一页此刻承的是什么重 ─────────────────────────────────────────────────
// **让 fail-closed 看得见**。新模型没有默认行:游戏归不到任何场馆 = 不返水、打码贡献 0%、
// **经验也不涨**(2026-09-09 PO 把未归属的系数改判为 0,三个旋钮第一次同向),
// 而那是完全静默的。这张表是它唯一的信号面(未归属标红 + 说清哪一步没做)。
// 「有效投注系数」那一列同理:系数 0 的游戏**不返水、不推打码、也不涨经验**,
// 玩家页会显示「本游戏不计成长」—— 后台必须看得见同一件事。
//
// ⚠️ **摘的是编辑面,不是数据。** `config.gamePlane` 整块**原样留在库里**:
//    这一页不再向 `PUT /api/admin/tenant` 提交 `gamePlane`,而那条路由是
//    `if (d.gamePlane !== undefined)` —— **不传就一个字节都不动**,比从前的
//    「逐字节透传」更安全(从前是每次保存都把五层重写一遍,少带一格就静默清空)。
//    **T13 起写入口也关了**:`api/admin/tenant` 的 PUT 不再收 `gamePlane`,库里的存量值
//    从此只读 —— 唯一的读侧是 `scripts/materialize-venues.ts`(还没物化过的租户要走它)。
//    `test/venuePage.test.ts` 三个方向都钉:三个旋钮的输入框都不许回来。

/** 「各游戏当前生效值」一行。后端 `/api/admin/game-plane/effective` 用**发放侧同一批
 *  解析函数**算出来,不在前端重跑继承 —— 重跑一份就是第二事实源,必然漂移。 */
interface EffRow {
  code: string; name: string; kind: string; published: boolean; groupKey: string | null;
  /** 有效投注系数(万分比)。**与玩家端游戏页读同一个函数**(`turnoverCoef`)。 */
  coefBps: number;
  /** 新模型的归属场馆(T05)。`null` = **未归属**,这一行要标红 —— 未归属的语义是
   *  fail-closed:不返水、打码贡献 0%、**经验也不涨**(系数按 0 算),
   *  所以它必须显式看得见,不能静默落默认。 */
  venueKey: string | null;
  venueName: string | null;
  venueRule: VenueRule | null;
  unassignedReason: UnassignedReason | null;
  disabledVenueKey: string | null;
  /**
   * 这一款是从哪一行**手工名单**里掉出来的(战役 T06;null = 没掉,或不在任何名单里)。
   *
   * ⚠️ **它不是「未归属」的一种** —— 恰恰相反,掉出去的那一款多半**已经被下一档接住**
   * (优先级 `games > subcat > game > vendor`),所以「归属场馆」那一列是绿的、一切看着
   * 正常,而它正按**另一个价**发钱。未归属至少会标红,这一档连红都没有 —— 所以它需要
   * 自己这一列。
   */
  lostFromVenueKey: string | null;
  lostReason: LostMemberReason | null;
  /**
   * 返水 / 打码此刻的生效值(战役 T102)。**判定在纯层,前端一格都不许自己算** ——
   * 两个值都由接口喂计提/推进侧那几个函数算出来(`venueOverviewSpec` 文件尾那一节),
   * 在这里照谓词重拼一份就是第二事实源,而漂移后页面显示的恰恰是「看起来对的错值」。
   */
  rebate: RebateEffective;
  wager: WagerEffective;
}

/** 万分比 → 百分数文本(整数就不带小数位,与「有效投注系数」那一列同一个写法)。 */
const pct = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
/** 一段区间:两端相同就只显示一个数(返水 A 方案,PO 2026-09-09 定)。 */
const range = (minBps: number, maxBps: number) =>
  (minBps === maxBps ? pct(minBps) : `${pct(minBps)} – ${pct(maxBps)}`);

/**
 * 「一个值 + 一句说明」的格子。**两样恒定都在**,没有值的那一档也要有说明句 ——
 * admin-design:一格里元素的**数量**不许随数据变,变了行高就逐行不同,整页看着乱
 * (2026-08-09 提现审核页实撞的就是这条)。所以返水/打码两列的每一档都走它。
 */
const twoLine = (value: ReactNode, note: string) => (
  <span>
    {value}
    <div><Text type="secondary" style={{ fontSize: 12 }}>{note}</Text></div>
  </span>
);

/**
 * 生效值总览的 `scroll.x` —— **恰好等于列宽之和**(admin-design)。
 * 比和大会让固定列盖住左邻列,比可用宽大会挂无谓横滚条;每一列的 width 都取自档位常量。
 * 游戏 180 + 归属场馆 180 + 归属原因 240 + 有效投注系数 120 + 返水比例 190 + 打码贡献 190 + 手工名单 240 = 1340
 * ⚠️ 勘误(2026-09-09,T102):本段原写「三个旋钮的五层生效值分三次摘干净」并据此说这一页
 * 只剩两个数 —— **五层那批仍然一个都没回来**(那句没变),但新增的「返水比例 / 打码贡献」
 * 两列走的是**场馆价目那条现役链**,与被摘掉的五层值不是同一个东西(判据仍是同一条:
 * 这个数此刻有没有人读)。所以这一页现在是七列。
 * 七列合计 1340:1350 笔记本(内容列 1079)上会横滚 —— **放不下就横滚,不许撤列**
 * (PO 2026-08-24 拍板:撤列是拿信息换宽度)。1920 屏(内容列 1649)不横滚。
 * (历史:三个旋钮的五层生效值分三次摘干净、三个旧页名同批退役:「打码」T09 ·「经验比例」T12 ·
 *  「返水(五层)」T13。摘的判据不是「这一列有没有用」,而是**这个数此刻有没有人读** ——
 *  五层链早已零消费方,留着就是一个「看起来对的错值」,而运营会照着它调价。
 *  今天这七列里的四个数**全部还在被读**:归属场馆决定返水与打码 · 有效投注系数是三者的底数 ·
 *  返水比例来自 `rebate.byVenue` 那条计提链 · 打码贡献来自 `wager.byVenue` 那条推进链。)
 */
const EFF_SCROLL_X = COL_NAME + COL_NAME + COL_TEXT + COL.tag + COL.chain + COL.chain + COL_TEXT;

export function GamePlaneForm() {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [eff, setEff] = useState<EffRow[]>([]);
  /** 「只看未归属」筛。未归属是这一页最要紧的信号,而它散在上千行里翻不到。 */
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  /** 「只看掉出手工名单的」筛(战役 T06)。与上面那个**互斥**:同时开的话
   *  运营看到的是交集,而他以为是并集 —— 两个筛子各自都对,合起来说的是另一件事。 */
  const [onlyLost, setOnlyLost] = useState(false);
  /**
   * 搜索词(战役 T102,PO 2026-09-09 实机提)。
   *
   * 数据本来就是**一次性全量取回来**的(`eff`),所以这是纯前端过滤 —— 不新增接口、不分页。
   * ⚠️ 与上面两个筛子的关系:**搜索与它们叠加**(在「只看未归属」的结果里再搜),
   * 而**那两个之间仍然互斥** —— 互斥是有意的(同时开时运营看到的是交集而他以为是并集),
   * 别顺手改成可叠加。判定单源 `venueOverviewSpec.matchesGameSearch`(六合彩玩法码
   * `hk6:tema` 要能搜到目录里的 `hk6`,归并走 `venueGameKey`)。
   */
  const [query, setQuery] = useState('');
  /**
   * 生效值总览**取不回来的原因**(2026-09-07 T05 实机撞到)。
   *
   * 原来的代码 `if (j.ok)` 直接跳过失败 —— 表格空着,页面上写「共 0 款游戏,全部已归属」。
   * **那句话是错的,而且恰恰是反的**:它把「我没看到」说成了「全都好」,
   * 而这张表是「未归属 = 不返水、打码 0%」的唯一信号面。所以失败必须说出来,不能静默留空。
   *
   * ⚠️ **失败提示不预设原因**(2026-09-08 战役裁决 D-75):取不回来的可能是网络、
   * 可能是接口出错,猜一个原因写上去只会把运营支使到一个根本不需要动的地方。
   * (接口的权限是「`games.manage` / `settings.manage` 两把钥匙任一」,裁决 D-23。)
   */
  const [effError, setEffError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const j = await fetch('/api/admin/game-plane/effective').then((r) => r.json());
        if (j.ok) { setEff(j.data.rows ?? []); setEffError(null); }
        else setEffError(j.error || '取不到');
      } catch (e) {
        setEffError(e instanceof Error ? e.message : '网络错误');
        message.error('生效值总览没能取回来');
      } finally { setLoading(false); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const unassignedCount = eff.filter((r) => !r.venueKey).length;
  // 「系数被配成 0」只数**已归属**的那些。未归属的系数本来就是 0(2026-09-09 PO 改判),
  // 不拆开的话两个数会把同一批游戏数两遍,而下面那句写的是「**另**有 N 款」——
  // 运营会以为出问题的游戏比实际多一倍。
  const zeroCoefAssigned = eff.filter((r) => r.venueKey && r.coefBps <= 0).length;
  // 掉出手工名单的(战役 T06)。**与未归属分开数**:它们是两批游戏,而且后果不同 ——
  // 未归属是停发,掉出名单是**按另一个价继续发**。合成一个数会让运营以为是同一回事。
  const lostCount = eff.filter((r) => r.lostFromVenueKey).length;
  // 两个筛子互斥(原样保留),搜索**叠在它们之上** —— 先收窄人群,再在里面找那一款。
  const effFiltered = onlyUnassigned
    ? eff.filter((r) => !r.venueKey)
    : onlyLost ? eff.filter((r) => r.lostFromVenueKey) : eff;
  const effShown = effFiltered.filter((r) => matchesGameSearch(r, query));

  return (
    <div>
      {/* 页头在**卡片之外** —— 其余页面都是这个形态,包进 Card 会让标题被框在白卡里,
          一眼就和别的页不一样(2026-07-31 用户验收指出「页头没统一」)。 */}
      <AdminPageHeader title="生效值总览" desc="逐款游戏看它此刻实际落在哪一行场馆,以及返水比例、打码贡献、有效投注系数各是多少。这一页只读 —— 要改值各自去自己的页。" />
      <Card loading={loading}>
        <Alert
          type="info" showIcon style={{ marginBottom: 12 }}
          message="这一页现在是只读的 —— 要改值请去对应的页"
          description={(
            <span>
              <b>返水费率</b>去了「<b>返水规则</b>」页、<b>打码贡献</b>去了「<b>打码贡献</b>」页,
              两者都按<b>场馆</b>定价(每一行是一个场馆,一款游戏恰好落一行),场馆表在「<b>游戏管理 · 场馆</b>」页维护;
              <b>有效投注系数</b>也在「<b>游戏管理 · 场馆</b>」页配 —— 按<b>场馆行</b>定一个价,单款要偏离行价就在那一页下方加一条<b>游戏例外</b>。
              <b>VIP 经验比例这个旋钮已经取消</b> —— 成长值改按「有效投注」算,和返水、打码用的是同一个底数,
              所以系数为 0 的游戏<b>不返水、不推打码、也不涨经验</b>(玩家在游戏页会看到「本游戏不计成长」)。
            </span>
          )}
        />

        <Paragraph type="secondary">
          <b>归属场馆</b>归不上的会标红 —— 未归属 = <b>不返水、打码贡献 0%、经验也不涨</b>,而这是完全静默的,
          玩家拿了奖金会打不完码、打一整晚也不升级。「归属原因」那一列写着每一款是哪一步没做。
          {/* 这一句说的是「打码贡献」与「有效投注系数」**不是两个独立的数**,它们相乘 ——
              说一次,别在每一行里重复(每行只给算好的乘积)。乘积由推进侧那个函数出,不是页面自己乘的。 */}
          <br />
          玩家在一款游戏上<b>实际推进的打码比例 = 有效投注系数 × 打码贡献</b>,所以「打码贡献」那一列
          除了行价,还给出了乘完之后的<b>实际推进</b>;<b>返水比例</b>按 场馆 × VIP 等级(或当日流水档)存,
          不是一个数,所以给的是这一行的<b>区间</b>,逐格真值去「返水规则」页看。
        </Paragraph>

        {effError ? (
          <Alert
            type="error" showIcon style={{ marginBottom: 12 }}
            message={`这张表没能取回来(${effError}) —— 下面显示的不是「没有未归属」,是「没看到」`}
            description="刷新页面再试一次;还是取不回来,可以到「游戏管理 · 场馆」页看每一行收着哪些游戏。"
          />
        ) : (
          <Alert
            type={unassignedCount > 0 ? 'warning' : 'success'} showIcon style={{ marginBottom: 12 }}
            message={unassignedCount > 0
              ? `共 ${eff.length} 款游戏,其中 ${unassignedCount} 款未归属到任何场馆`
              : `共 ${eff.length} 款游戏,全部已归属到场馆`}
            description={(
              <span>
                {/* 三样后果**必须写齐**:2026-09-09 PO 把未归属的系数改判为 0 之后,
                    经验这一路才第一次与返水、打码同向。少写「经验也不涨」的形态是
                    运营以为只影响返水,而玩家打一整晚不升级会直接来问客服。 */}
                {unassignedCount > 0
                  ? <>未归属 = <b>不返水、打码贡献 0%、经验也不涨</b>(这是有意的收紧,不是兜底)。「归属原因」那一列写着每一款是<b>哪一步</b>没做;去「<b>游戏管理 · 场馆</b>」页补行或启用对应的场馆行。</>
                  : <>每款游戏都恰好落在一行场馆上。</>}
                {/* 系数 0 是**有意配置**,不是缺陷,所以只陈述不告警 —— 但必须说得出来:
                    它决定了玩家在那些游戏上一分返水、一点经验都拿不到。 */}
                {zeroCoefAssigned > 0 && <> 另有 <b>{zeroCoefAssigned}</b> 款<b>已归属但系数配成了 0</b>,它们同样完全不计流水(不返水、不推打码、不涨经验)。</>}
                {/* 掉出手工名单(战役 T06)。**必须与未归属分着说**:未归属是停发,
                    这一档是**按另一个价继续发** —— 归属那一列还是绿的,不说的话谁也看不见。 */}
                {lostCount > 0 && <> 另有 <b>{lostCount}</b> 款<b>已从手工的「指定游戏」场馆名单里掉出</b>(它们的一级类别被改到别处了)——
                  这些游戏<b>仍在发钱,但按另一行的价</b>。要么把它们的一级改回去,要么到「<b>游戏管理 · 场馆</b>」页把那一行的名单改掉。</>}
              </span>
            )}
            action={eff.length > 0 && (unassignedCount > 0 || lostCount > 0)
              ? (
                <Space direction="vertical" size={4}>
                  {unassignedCount > 0 && (
                    <Button size="small" onClick={() => { setOnlyLost(false); setOnlyUnassigned((v) => !v); }}>
                      {onlyUnassigned ? '看全部' : '只看未归属'}
                    </Button>
                  )}
                  {/* 两个筛子**互斥**:同时开的话运营看到的是交集,而他以为是并集。 */}
                  {lostCount > 0 && (
                    <Button size="small" onClick={() => { setOnlyUnassigned(false); setOnlyLost((v) => !v); }}>
                      {onlyLost ? '看全部' : '只看掉出名单的'}
                    </Button>
                  )}
                </Space>
              )
              : undefined}
          />
        )}

        {/* 条件只有一个(≤3),按 admin-design 用 `FilterBar` 平铺、搜索框 320。
            纯前端过滤,所以边打边筛(不用 `Input.Search` 那种「按回车才走」——
            那条规范是为了压请求数,而这里一次请求都不会发)。 */}
        <FilterBar>
          <Input
            allowClear style={{ width: 320 }}
            placeholder="搜游戏名或游戏码,如 hk6:tema"
            value={query} onChange={(e) => setQuery(e.target.value)}
          />
        </FilterBar>

        {/* ⚠️ 空态里搜索那一档**必须排在最前**:搜完没结果时说「没有未归属的游戏」是错的,
            而且恰恰是反的 —— 未归属的游戏可能有一堆,只是没有一款的名字含这个词。
            文案写「当前筛选下」,是因为搜索与上面两个筛子会叠加。 */}
        <Table<EffRow>
          rowKey="code" size="small" dataSource={effShown}
          pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true, showTotal: (t) => `共 ${t} 款` }}
          scroll={{ x: EFF_SCROLL_X }}
          locale={{ emptyText: <AdminEmpty text={query.trim()
            ? `当前筛选下没有名字或游戏码含「${query.trim()}」的游戏 —— 换个词试试`
            : onlyUnassigned
              ? '没有未归属的游戏 —— 每款都落在一行场馆上'
              : onlyLost
                ? '没有掉出手工名单的游戏 —— 每张「指定游戏」名单里的游戏都还在自己那一行的一级下'
                : '本租户还没有上架游戏 —— 先去「游戏上架」页上架'} /> }}
          columns={[
            { title: '游戏', dataIndex: 'name', width: COL_NAME, ellipsis: true, render: (n: string, r) => (
              <span>{n} <Text type="secondary" style={{ fontSize: 12 }}>{r.kind === 'inhouse' ? '平台' : '三方'}{r.groupKey ? ` · ${r.groupKey}` : ''}</Text></span>
            ) },
            // ── 归属场馆:**未归属必须标红**,不能只是留空 ────────────────────────
            // 留空会被读成「这一列还没做」;红色的「未归属」才读得出「这款游戏此刻不返水」。
            { title: '归属场馆', width: COL_NAME, ellipsis: true, render: (_: unknown, r) => (
              r.venueKey
                ? <span>{r.venueName ?? r.venueKey} <Text type="secondary" style={{ fontSize: 12 }}>{r.venueKey}</Text></span>
                : <Tag color="red">未归属</Tag>
            ) },
            // 归属原因:命中时说**哪条规则**收的它;未归属时说**哪一步没做**。
            // 两者共用一列,因为运营问的是同一个问题:「它为什么在(不在)这儿」。
            { title: '归属原因', width: COL_TEXT, ellipsis: true, render: (_: unknown, r) => (
              r.venueRule
                ? <Text type="secondary">按{RULE_TEXT[r.venueRule]}命中</Text>
                : <Text type="danger">{r.unassignedReason ? UNASSIGNED_TEXT[r.unassignedReason] : '未归属'}{r.disabledVenueKey ? `(${r.disabledVenueKey})` : ''}</Text>
            ) },
            // 有效投注系数(2026-09-08 T12 顶掉了原来的「经验比例」那一列,此名已退役)。
            // **0 必须与 100% 长得不一样** —— 那一档是「这款游戏完全不计流水」,
            // 而它同时是玩家页显示「本游戏不计成长」的那一档,两边同一个判据。
            // ⚠️ **0 有两个来源,要分得开**:未归属(整批摘出经济规则)与「行价/例外真的配了 0」。
            // 合成一句「不计流水」的话,运营看到 0% 会跑去翻系数配置,而该动的是场馆归属。
            { title: '有效投注系数', width: COL.tag, render: (_: unknown, r) => (
              !r.venueKey
                ? <Tag color="red">0% · 未归属</Tag>
                : r.coefBps <= 0
                  ? <Tag color="red">0% · 不计流水</Tag>
                  : <span>{(r.coefBps / 100).toFixed(r.coefBps % 100 === 0 ? 0 : 2)}%{r.coefBps < 10000 && <Tag color="orange" style={{ marginInlineStart: 6 }}>已打折</Tag>}</span>
            ) },
            // ── 返水比例(战役 T102,PO 2026-09-09 定 A 方案:区间)──────────────
            // 🔴 **「未定价」这一格是这一列存在的理由。** `venueRateConfig` 在那一行没进
            // 价目表时回 `null`,语义是**不计提**,不是「按 0 算」。显示成 0% 就把
            // 「一分不发」说成「费率是零」—— 两者在运营看来一模一样,而排查路径完全不同:
            // 前者要去价目表补这一行,后者要去核对费率是不是被谁改成了 0。
            // ⚠️ 与下面那一列的默认方向**相反**(那边缺 key = 100%),两列各判各的,
            // 永远不许合并成一条通用的「未定价」处理。
            // 为什么是区间:返水费率本来就不是一个数(矩阵按 VIP 等级、阶梯按当日流水档),
            // 挑任何一格显示都是「看起来对的错值」。逐格真值去「返水规则」页看。
            { title: '返水比例', width: COL.chain, render: (_: unknown, r) => {
              const e = r.rebate;
              if (e.status === 'unassigned') return twoLine(<Tag color="red">不返水</Tag>, '未归属,整个不计提');
              // 排除名单与「未定价」是两回事:前者是运营显式放进去的意图,后者是配置缺口。
              if (e.status === 'excluded') return twoLine(<Tag color="orange">在返水排除名单里</Tag>, '算流水,但不参与返水');
              if (e.status === 'unpriced') return twoLine(<Tag color="red">未定价 · 不返水</Tag>, '这一行还没进价目表');
              return twoLine(
                <span>{range(e.minBps, e.maxBps)}</span>,
                e.pricing === 'tiered'
                  ? (e.zeroBelowFloor ? '按当日流水分档,未达最低档 0' : '按当日流水分档')
                  : '按 VIP 等级',
              );
            } },
            // ── 打码贡献(战役 T102)───────────────────────────────────────────
            // 🔴 默认方向与上面那一列**相反**:场馆行没定过价 = **100%(照常推进)**,
            // 不是 0。把它显示成「未定价 · 不推打码」是把一个正常状态说成故障,
            // 而反过来把返水的未定价显示成 0% 是把停发说成零费率 —— 两个方向都错得静默。
            //
            // ⚠️ 「实际推进」不是这一列自己乘出来的:它由**推进侧那个 `resolveWagerBpsV2`**
            // (`bonus.recordWagering` 调的同一个)算好从接口回来。自己乘的形态是取整方向、
            // 排除名单、未归属三档里任何一档与推进侧分叉,而两处代码单看都对。
            // 之所以要给它:这一页已经有「有效投注系数」一列,两个数并排会被读成两个独立的值,
            // 而它们是**相乘**的(关系写在表格上方那段,不在每一行里重复)。
            { title: '打码贡献', width: COL.chain, render: (_: unknown, r) => {
              const e = r.wager;
              if (e.status === 'unassigned') return twoLine(<Tag color="red">0%</Tag>, '未归属,不推打码');
              if (e.status === 'excluded') return twoLine(<Tag color="orange">在打码排除名单里</Tag>, '算流水、返水照返,不推打码');
              return twoLine(
                <span>{pct(e.venueBps)}{e.priced ? '' : '(默认)'}</span>,
                `实际推进 ${pct(e.actualBps)}`,
              );
            } },
            // ── 手工名单(战役 T06,2026-09-09 PO 拍板①)────────────────────────
            // **这一列存在的唯一理由是:掉出名单的那一款,其余每一列都是绿的。**
            // 它已经被下一档收走了(优先级 `games > subcat > game > vendor`),
            // 「归属场馆」显示一个正常的场馆名、系数也正常 —— 而运营明明把它放进了
            // 另一张名单、按另一个价配的。不单列一列的话,这件事在这一页上不可见。
            // 「在名单里」那一档也照写(**元素数不随数据变**),而且它本身有用:
            // 运营能一眼看出哪几款是手工圈进去的。
            { title: '手工名单', width: COL_TEXT, ellipsis: true, render: (_: unknown, r) => (
              r.lostFromVenueKey
                ? <Text type="danger">已掉出「{r.lostFromVenueKey}」名单 —— {r.lostReason ? LOST_MEMBER_TEXT[r.lostReason] : ''}</Text>
                : r.venueRule === 'games'
                  ? <Text type="secondary">在「{r.venueKey}」名单里</Text>
                  : <Text type="secondary">—</Text>
            ) },
          ]}
        />
      </Card>
    </div>
  );
}
