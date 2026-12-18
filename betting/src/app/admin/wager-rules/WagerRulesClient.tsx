'use client';
import { useMemo, useState } from 'react';
import { App, Alert, Button, Card, Divider, InputNumber, Select, Space, Tag, theme, Typography } from 'antd';
import { AdminEmpty, AdminPageHeader, AdminTable } from '@/components/admin';
import { ExcludedGamesList } from '@/components/admin/ExcludedGamesList';
import { COL, COL_TEXT } from '@/lib/adminColumnWidths';
import { withExcluded, withoutExcluded } from '@/lib/excludedGamesSpec';
import { buildVenueTree, venueGroupRowKey, type VenueTreeGroup } from '@/lib/venueGroupSpec';
import { RULE_TEXT } from '@/lib/venueOverviewSpec';
import type { VenueRule } from '@/lib/venueSpec';
import { bpsFormFromBlock, bpsFormToConfig, type WagerBlock } from '@/lib/wagerVenueSpec';

const { Paragraph, Text } = Typography;

// 打码贡献页的界面。骨架照原型 `docs/prototypes/2026-09-07-rebate-three-knobs-split.html`
// 的「打码贡献」一节:场馆表(场馆 · 打码贡献 · 为什么)+ 排除名单。
//
// 与原型的两处有意差异,收尾比稿时逐条对过:
// ① 原型第三列「为什么」是运营手写的备注。PRD §3.4 的配置块只有 `byVenue` + `excluded`,
//    没有备注字段,**不为了像原型而多存一格**(多一个字段就多一处要有人读的配置面)。
//    这一列改成**算出来的生效说明**,回答同一个问题而且不会过期。
// ② 原型的排除名单是一张三列表(游戏 · 场馆 · 原因)。这里沿用**返水规则页**那个
//    多选下拉 —— 两份名单是姊妹功能,运营会并排看,长得不一样比长得不像原型更糟。
//
// ⚠️ **换算不在这个文件里**:% ↔ bps、「100% 的行不落库」都在 `wagerVenueSpec`
//    (纯层、有单测)。在这里重写一遍的形态是页面显示一套、发放侧按另一套算。

interface CategoryOpt { key: string; label: string; sortOrder: number }
interface VenueOpt {
  key: string; name: string; categoryKey: string; sortOrder: number; rule: VenueRule; enabled: boolean;
}
interface GameOpt { code: string; name: string }

/**
 * 树里的**父行**(一个一级类别)。与 `VenueOpt` 是联合关系,靠 `kind` 分辨 ——
 * 每个 `render` 都要先判它,否则父行会被当成「一个没定过价的场馆」画出来。
 *
 * ⚠️ 在这一页,少判一次的后果比场馆页更贵:「打码贡献」那一列是个输入框,
 * 画在父行上的话运营改它 → `pct['cat:egame']` 落进表单 → `bpsFormToConfig` 把它
 * **当成一个场馆的价存进 `byVenue`**。而发放侧只按真实场馆 key 取值,谁也不会读它 ——
 * 运营看到「已保存」,那个厅的打码贡献一分没变。典型的假配置面,且零报错。
 *
 * ⚠️ **父行不带 `key` 字段**:行键由 `venueGroupRowKey` 生成(前缀 `cat:`,结构上
 * 撞不上任何场馆 key);塞进 `key` 的话父行会显示一个根本不存在的场馆编码。
 */
type GroupRow = VenueTreeGroup<VenueOpt>;
type TreeRow = GroupRow | VenueOpt;
const isGroup = (r: TreeRow): r is GroupRow => (r as GroupRow).kind === 'group';

export function WagerRulesClient({ initialWager, venues, categories }: {
  initialWager: WagerBlock;
  venues: VenueOpt[];
  categories: CategoryOpt[];
}) {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const venueKeys = useMemo(() => venues.map((v) => v.key), [venues]);

  const [saving, setSaving] = useState(false);
  const [pct, setPct] = useState<Record<string, number>>(() => bpsFormFromBlock(initialWager, venueKeys));
  const [excluded, setExcluded] = useState<string[]>(() => [...(initialWager.excluded ?? [])]);
  // 排除名单的下拉要遍历整份目录(2000+ 款),所以点开时才取 —— 首屏不等它。
  const [games, setGames] = useState<GameOpt[] | null>(null);
  /** 上面那个下拉此刻挑中的那一款(**只是「要加哪一款」,不是名单本身**)。 */
  const [pick, setPick] = useState<string | null>(null);

  /**
   * **表是一棵树:一级类别一行,展开看这个厅下面的场馆**(2026-09-09 PO 追加,
   * 与场馆页、返水规则页同一形态 —— 三张表是同一组行,长得不一样比长得不好看更糟)。
   *
   * 分组、排序与**装配**都在 `venueGroupSpec`(纯层、有单测)—— **这里一样都不重算**。
   * 装配 2026-09-09(T09)收成一份,此前三页各写了一遍同一段 `.map`。
   * 承重的那条断言是「进去几行出来几行」:最贵的失败不是排得难看,是某一行
   * 落进缝里从树上消失。在这一页丢一行的后果是**那一行的打码贡献从此没人配得到**,
   * 而它仍按 100% 推进玩家的打码进度 —— 不报错、不缺数据,只是玩家的打码
   * 怎么也打不完(或太容易打完)。
   *
   * 这一页父行上不挂自己的统计(合计说明在「当前生效」那一列现算),所以不传 `extra`。
   */
  const tree = useMemo(() => buildVenueTree(venues, categories), [venues, categories]);

  /**
   * **默认全部展开**(与场馆页同一取舍):改成树之前运营一屏看到的是全部场馆行,
   * 默认折叠等于拿能力换分组 —— 打开页面只剩几个厅名,要点好几次才回到原来看得到的。
   * `null` = 还没人动过展开状态,跟随默认;不能用「当前全部 key 的数组」代替,
   * 那样新同步出来的厅会是收起的,而运营根本不知道多了一个厅。
   */
  const [expanded, setExpanded] = useState<readonly string[] | null>(null);
  const allGroupKeys = useMemo(() => tree.map((g) => venueGroupRowKey(g.categoryKey)), [tree]);
  const expandedKeys = expanded ?? allGroupKeys;

  async function loadGames() {
    if (games) return;
    try {
      // **要全部游戏,不是一页**:接口默认分页(2026-08-14),不显式说的话这里会静默
      // 只剩 20 个选项,而运营只会以为「怎么找不到那款」。
      const j = await fetch('/api/admin/games?all=1').then((r) => r.json());
      setGames(j.ok ? (j.data.games ?? []).map((g: GameOpt) => ({ code: g.code, name: g.name })) : []);
    } catch { setGames([]); }
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/wager-rules', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ byVenue: bpsFormToConfig(pct), excluded }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      message.success('已保存');
    } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); }
    finally { setSaving(false); }
  }

  /**
   * 把挑中的那一款加进名单。**已经在里面就说一句**,不静默什么都不做 ——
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

  // 列宽一律走档位(`adminColumnWidths`),`scroll.x` = 各列宽之和(admin-design)。
  // 「一级类别」那一列随树撤掉了(父行就是它),腾出来的宽度给了场馆列 ——
  // 树的缩进要吃掉一截,而这一列同时装着场馆名、场馆编码和「已禁用」标。
  const W = { venue: COL_TEXT, bps: COL.num, note: COL_TEXT } as const;
  const gridScrollX = W.venue + W.bps + W.note;

  const pricedCount = Object.values(bpsFormToConfig(pct)).length;

  /** 这一行此刻的**生效说明** —— 与左边那个输入框同源,不是另写一份判定。 */
  const noteOf = (v: VenueOpt) => {
    if (!v.enabled) return <Text type="danger">已禁用 —— 这批游戏算未归属,打码贡献 0%</Text>;
    const p = pct[v.key] ?? 100;
    if (p >= 100) return <Text type="secondary">未定价 —— 按 100% 计,打码进度照常推进</Text>;
    if (p <= 0) return <Text type="warning">0% —— 在这批游戏下注不推进任何奖金的打码进度</Text>;
    return <Text type="secondary">打 {p}% 折算进奖金的打码进度</Text>;
  };

  /** 父行(一个厅)此刻的**合计说明** —— 与子行读同一份 `pct`,不是另算一遍。 */
  const groupNoteOf = (g: GroupRow) => {
    const priced = g.children.filter((v) => (pct[v.key] ?? 100) !== 100).length;
    return priced === 0
      ? <Text type="secondary">这个厅还没有定过价的行,全部按 100% 计</Text>
      : <Text type="secondary">这个厅 {g.children.length} 行,其中 {priced} 行定过价</Text>;
  };

  const columns = [
    {
      // 父行显示一级类别的名字 + 这个厅下面有几行;子行显示场馆名。
      // **「一级类别」那一列随树撤掉了** —— 父行就是它,子行再重复一遍是一屏说两遍。
      title: '场馆', dataIndex: 'name', width: W.venue, ellipsis: true,
      render: (_: unknown, r: TreeRow) => (isGroup(r) ? (
        <span>
          <b>{r.name}</b> <Text type="secondary" style={{ fontSize: 12 }}>{r.children.length} 行</Text>
        </span>
      ) : (
        <span>
          {r.name} <Text type="secondary" style={{ fontSize: 12 }}>{r.key}</Text>
          {!r.enabled && <Tag color="red" style={{ marginLeft: 4 }}>已禁用</Tag>}
        </span>
      )),
    },
    {
      // 父行**不给输入框**:一级类别不是可定价的对象,画上去的话运营改了会存成
      // 一个没人读的场馆价(见 `GroupRow` 的注释)。价定在场馆行上,厅是分组头。
      title: '打码贡献', key: 'bps', width: W.bps, align: 'right' as const,
      render: (_: unknown, r: TreeRow) => (isGroup(r) ? null : (
        <InputNumber size="small" min={0} max={100} step={1} style={{ width: '100%' }} suffix="%"
          value={pct[r.key] ?? 100}
          onChange={(x) => setPct((p) => ({ ...p, [r.key]: Number(x ?? 0) }))} />
      )),
    },
    {
      title: '当前生效', key: 'note', width: W.note,
      render: (_: unknown, r: TreeRow) => (isGroup(r) ? groupNoteOf(r) : noteOf(r)),
    },
  ];

  return (
    <div>
      <AdminPageHeader
        title="打码贡献"
        desc="这笔投注按几成推进奖金的打码进度。它不是福利,是风控:低波动玩法几乎无风险就能洗完打码倍数,这里把它压下来。行是场馆,与返水费率同一组行。"
        extra={<Button type="primary" loading={saving} onClick={() => void save()}>保存打码贡献</Button>}
      />
      <Card>
        <Alert
          type="info" showIcon style={{ marginBottom: 12 }}
          message="没定价的场馆按 100% 计,打码照常推进 —— 与返水那一页方向相反"
          description={<span>
            返水那边「没定价」= 一分不发;这里「没定价」= <b>照常推进</b>。两边的安全方向本来就相反:
            少发钱是安全的,而少推打码会让玩家的奖金永远打不完、钱锁在里面。
            真正不推进打码的只有两种:这一行填了 0%,或者这款游戏<b>归不到任何场馆</b>。
          </span>}
        />
        {/* 六合彩是开奖结算时才读这份配置(`lottery.settleDraw`),这是有意的语义,不改(六合彩修复决定 7);
            这里只负责把它说出来 —— 运营在售卖期间改比例,已下注未开奖的注会按新值推进。 */}
        <Alert
          type="info" showIcon style={{ marginBottom: 12 }}
          message="六合彩的注要等开奖结算那一刻才推进打码,按那一刻这里的比例计 —— 只有六合彩这样"
          description="其它游戏在下注那一刻就按当时的比例推进完了,之后改这里不影响已经下的注。六合彩从下注到开奖可能隔几天,这期间改了这里,已经下注、还没开奖的六合彩注开奖时会按新比例推进。"
        />
        {venues.some((v) => !v.enabled) && (
          <Alert
            type="warning" showIcon style={{ marginBottom: 12 }}
            message="被禁用的场馆行也列在下面,值保留但不生效"
            description="禁用 = 这批游戏整体摘出经济规则,归属判定会把它们当成未归属:不返水、打码贡献 0%。行上的数留着,重新启用即恢复。"
          />
        )}

        <Divider orientation="left">各场馆的打码贡献</Divider>
        <Paragraph type="secondary">
          填 <b>100%</b> = 一元投注推进一元打码;填 <b>50%</b> = 推进五毛;填 <b>0%</b> = 完全不推进。
          最终生效值还要再乘上游戏目录里那款游戏的<b>有效投注系数</b> —— 系数回答「这笔注算多少流水」,
          这一页回答「这些流水按几成推进打码」,返水与成长值读的是同一个系数。
        </Paragraph>
        <AdminTable<TreeRow>
          ghost dataSource={tree} columns={columns}
          // 父行与子行的行键取法不同:父行没有 `key` 字段,用 `venueGroupRowKey` 生成,
          // 结构上撞不上任何场馆 key —— 撞了的话 antd 拿同一个 key 认两行,展开会串。
          rowKey={(r) => (isGroup(r) ? venueGroupRowKey(r.categoryKey) : r.key)}
          expandable={{
            expandedRowKeys: [...expandedKeys],
            onExpandedRowsChange: (keys) => setExpanded(keys.map(String)),
          }}
          // 一级类别那一行给个底色 —— 树里父子行高一样,不上色就得靠缩进认层级。
          // 用 antd 的设计令牌,不写裸十六进制。
          onRow={(r) => (isGroup(r) ? { style: { background: token.colorFillTertiary } } : {})}
          /* **显式关掉分页,全部行一次列完**(2026-09-09 PO 定;这是对全站
             「20 条/页」规范的例外,理由写在这里):**树 + 分页会把父子切断** ——
             父行分在这一页、它的场馆行落到下一页,运营看到的是一个点开来空的厅。
             ⚠️ 不许靠「父行本来就少于 20」蒙混:antd 的树形表格**分页只数父行**,
             所以今天(8 个一级 / 29 行)即使不关也看不出来,而一级类别涨过 20 个的
             那天它会突然分页,那时没人记得这条需求。 */
          pagination={false}
          scroll={{ x: gridScrollX }}
          locale={{ emptyText: (
            <AdminEmpty text="还没有任何场馆行,所以没有可以定价的对象。类别 × 厂商的行会在游戏目录同步时自动建出来;要单独给一个自建分类或几款游戏定价,去「游戏管理 · 场馆」页新建。" />
          ) }}
        />
        <Paragraph type="secondary" style={{ marginTop: 8 }}>
          {/* 分隔符必须写成真的 {'>'} 字符而不是 HTML 实体:它在 JS 字符串里(join 的入参),
              React 把整串当**文本**渲染,实体不会被解码,运营看到的是字面的实体写法。 */}
          成员规则:{(['games', 'subcat', 'vendor'] as VenueRule[]).map((r) => RULE_TEXT[r]).join(' > ')}(前面的赢)。
          共 {venues.length} 行,其中 {pricedCount} 行定过价(不等于 100% 的才算)。
          归不到任何场馆的游戏<b>打码贡献 0%</b>,逐款看是哪一步没做,去「<b>生效值总览</b>」页。
        </Paragraph>

        <Divider orientation="left">打码排除名单</Divider>
        <Paragraph type="secondary">
          名单里的游戏<b>照算流水、返水照返</b>,但<b>打码进度一分不推</b>。
          它防的是拿高返还率的老虎机洗奖金流水 —— 那款游戏该返的水照返,只是不许用来解锁奖金。
          逐游戏只有「排除」这一档,没有百分比;要按比例请去上面那张表给它所在的场馆定价。
          <b>这份名单和返水的排除名单是两份</b>,各管各的。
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
          <Text type="secondary">加完 / 移除之后要点右上角「保存打码贡献」才生效。</Text>
        </Space>
        <ExcludedGamesList
          codes={excluded}
          games={games}
          onRemove={(c) => setExcluded(withoutExcluded(excluded, c))}
          // ⚠️ 这句话**只属于这一页**:打码这边是「返水照返,只是不推打码」,返水那边是
          // 「照算流水,但不返水」。合并成一句通用的,必然有一页在说谎。
          effectNote={<Text type="secondary">照算流水、<b>返水照返</b>,但不推进任何奖金的打码进度</Text>}
          emptyText="打码排除名单是空的 —— 所有游戏的投注都按上面那张表的打码贡献推进奖金进度。要让某一款完全不推进打码,在上面挑一款加进名单。"
        />

        <Divider />
        {/* ⚠️ 这段话在 2026-09-09 之前写的是反话(「改动只对此后新发放的奖金生效…发放那一刻冻结」)。
            战役「打码实时读配置」把取数改成了实时,而这段文案漏改了 —— 运营就在这一页配比例,
            页脚却告诉他改了不算数。改行为时要连它一起改(纪律:推翻一条设计,要 grep 它在运营文案里的说法)。 */}
        <Paragraph type="secondary">
          改动<b>当场对已经发出去的奖金生效</b>:玩家手上正在打的奖金,<b>下一笔注</b>就按新值算,
          不用等下一笔奖金发出来。<b>已经打进去的进度一分不动</b> —— 改的只是剩下那段怎么算,
          进度条不会倒退。<br />
          唯一不受影响的是<b>活动里选了「全部游戏」的奖金</b>:那一档恒 100%,
          因为它是活动对玩家的承诺。<br />
          ⚠️ <b>改排除名单的杠杆比改比例大</b> —— 调比例是「慢一点」,排除是「这游戏白打」,
          而玩家侧<b>不会收到任何提示</b>。
        </Paragraph>
      </Card>
    </div>
  );
}
