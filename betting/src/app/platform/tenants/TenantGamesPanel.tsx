'use client';
import { AdminEmpty, BulkBar, FilterBar, SubCatCell } from '@/components/admin';
import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Descriptions, Input, Modal, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { COL, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import {
  ADMIN_PAGE_SIZE, vendorAxisOptions, vendorAxisValue, vendorAxisApply, type AdminGrantStatus,
} from '@/lib/adminGameListSpec';
import { providerLabel } from '@/app/games/providers';

const { Text } = Typography;

interface GameRow {
  code: string;
  name: string;
  emoji: string;
  allowed: boolean;
  published: boolean;
  kind?: 'inhouse' | 'provider';
  provider?: string;
  source?: string;
  categoryId?: string;
  categoryLabel?: string;
}

interface Counts { total: number; denied: number }
/** 品类聚合自带名字 —— 默认筛选下页面可能一行都没有,拿当前页的行查不到名字(实机撞过)。 */
interface CatCounts extends Counts { label: string }

/**
 * 平台侧「游戏授权」(2026-08-27 重做)。
 *
 * ── 改之前是什么样 ──────────────────────────────────────────────────────────
 * 2366 款游戏 `pagination={false}` 全铺,单这一块 115,158px(**128 屏**)、2366 个开关,
 * 没有搜索、没有筛选、没有分页。
 *
 * ── 真正的问题不是「太长」,是决策粒度对不上 ────────────────────────────────
 * 平台做授权决定时想的是:
 *   · **厂商级**「这个租户能不能用某厂商的整个库」(合同 / 结算 / 牌照)——
 *     2361 款三方游戏来自聚合商 EliteHubz,按子厂牌看是 15 家(PRGM 759 · REDT 399 …);
 *   · **品类级**「这个租户不做真人厅」(牌照 / 司法辖区);
 *   · **单款**「这一款下架」(极少)。
 * 而界面只给了第三种。想表达「不给真人厅」要点 121 次 —— 于是没人表达:
 * 全平台 9464 条授权**全是「允许」,零例外**。
 *
 * ── 做法不是新发明 ──────────────────────────────────────────────────────────
 * 同一份目录在**租户侧的「游戏上架」页**已经治过一次(2026-08-17),那边的注释原话是
 * 「聚合商一次带来 2342 款游戏,逐款点开关不是入口是惩罚」。这里照搬它的四件事:
 * 服务端分页 · 筛选 · 按当前筛选批量 · 筛选判定与列表共用一份(`matchesAdminQuery`)。
 *
 * ── 三条承重取舍 ────────────────────────────────────────────────────────────
 * ① **默认只看「未授权」**:有信息量的是**例外**。全部授权时这里不是一张空表,
 *    而是一句「被授权了全部 N 款,没有例外」—— 一行话代替 128 屏。
 * ② **两种作用域并存,且必须分得清**(2026-08-29 加勾选那一档):
 *    「按筛选」作用于命中全集(不是当前页),数字写在按钮上;
 *    「按勾选」只动勾出来的那些 —— 筛不出来的组合(收回某几款、单独放行几款试玩)
 *    此前只能一个个点开关,而那正是这一页最初的病。
 *    两者在接口层用 `scope` 判别式钉死互斥,不靠推断
 *    (租户侧踩过并写进注释:收分页参数会让人以为只动当前页而实际动全集,两种理解都出事故)。
 * ③ **只动授权,不碰上架**:取消授权会连带让玩家看不见(可见 = 授权 && 上架),
 *    但租户的「已上架」标记保持原样 —— 重新授权后照旧可见。代平台改租户的上架状态
 *    是越过职责边界,而且事后无从还原。
 */
export function TenantGamesPanel({ tenantId, tenantName }: { tenantId: string; tenantName: string }) {
  const { message, modal } = App.useApp();
  const [games, setGames] = useState<GameRow[]>([]);
  const [total, setTotal] = useState(0);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [srcCounts, setSrcCounts] = useState<Record<string, Counts>>({});
  const [provCounts, setProvCounts] = useState<Record<string, Counts>>({});
  const [catCounts, setCatCounts] = useState<Record<string, CatCounts>>({});
  /** 游戏码 → 它所属的二级 id(**该租户视角**:平台指派打底、租户覆盖赢)。 */
  const [subCatByGame, setSubCatByGame] = useState<Record<string, string>>({});
  /** 该租户看得见的二级清单(平台建的 + 它自己建的)。列里靠它把 id 换成名字。 */
  const [subCats, setSubCats] = useState<Array<{ id: string; label: string; tenantId: string | null }>>([]);
  const [subCnts, setSubCnts] = useState<Record<string, Counts>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  // 筛选四维(与服务端同名同义)。`grant` 默认 `denied` —— 见上文取舍①。
  const [q, setQ] = useState('');
  // **两级联动**:一级(来源)换了就把二级清掉 —— 不清的话会剩一个属于旧一级的厂商,
  // 列表当场空,而运营看不出是哪一条把它筛没的。
  const [source, setSource] = useState('all');
  const [provider, setProvider] = useState('all');
  const [category, setCategory] = useState('all');
  /** 二级分类筛选。取值 = 自建二级 id 或 `v:厂商key`(口径在 adminGameListSpec.sub)。 */
  const [sub, setSub] = useState('all');
  const [grant, setGrant] = useState<AdminGrantStatus>('denied');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(ADMIN_PAGE_SIZE);
  /** 勾选的游戏码。**跨页保留** —— 目录 2366 款、上百页,只在当前页有效的话
   *  「勾出这十几款收回授权」永远做不完(与游戏库那边同一条理由)。 */
  const [picked, setPicked] = useState<string[]>([]);

  // **换筛选条件就清空勾选**:筛 Red Tiger 勾了 20 款 → 改筛 JILI → 那 20 款仍在
  // 选中集里但一行都看不见,一按「取消授权勾选的」就动了屏幕上没有的游戏。
  // 翻页不算换条件(页码不在依赖里),否则跨页勾选直接失效。
  useEffect(() => { setPicked([]); }, [q, source, provider, category, sub, grant]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sp = new URLSearchParams({
        q, source, provider, category, sub, grant, page: String(page), pageSize: String(pageSize),
      });
      const res = await fetch(`/api/admin/tenants/${tenantId}/games?${sp}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setGames(json.data.games);
      setTotal(json.data.total);
      setCatalogTotal(json.data.catalogTotal);
      setSrcCounts(json.data.sourceCounts ?? {});
      setProvCounts(json.data.providerCounts ?? {});
      setCatCounts(json.data.categoryCounts ?? {});
      setSubCatByGame(json.data.subCatByGame ?? {});
      setSubCats(json.data.subCats ?? []);
      setSubCnts(json.data.subCounts ?? {});
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [tenantId, q, source, provider, category, sub, grant, page, pageSize, message]);

  useEffect(() => { void load(); }, [load]);

  async function toggleAllowed(code: string, allowed: boolean) {
    setBusy(code);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/games`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gameCode: code, allowed }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      message.success(allowed ? '已授权' : '已取消授权');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(null);
    }
  }

  /** 两种作用域共用的执行层。`scope` 是**判别式**,不是可选提示 —— 见接口头注释。 */
  async function execBulk(body: Record<string, unknown>) {
    setBulkBusy(true);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/games/bulk`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '批量操作失败');
      const d = json.data as { matched: number; changed: number; alreadyInState: number; unknown: number };
      // 「命中 / 真的改了 / 本来就是这个状态」三个数一起说 —— 只说「成功」的话,
      // 运营无从判断那一下到底动了什么(重按一次也会显示成功)。
      message.success(
        `命中 ${d.matched} 款,改了 ${d.changed} 款`
        + (d.alreadyInState ? `,${d.alreadyInState} 款本来就是这个状态` : '')
        + (d.unknown ? `,跳过 ${d.unknown} 款目录里没有的` : ''),
      );
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '批量操作失败');
    } finally {
      setBulkBusy(false);
    }
  }

  /** 作用域一:**当前筛选的命中全集**。按厂商/品类一句话圈一大片(见取舍②)。 */
  function bulk(allow: boolean) {
    modal.confirm({
      title: allow ? `授权筛选出的 ${total} 款?` : `取消授权筛选出的 ${total} 款?`,
      // **说清是「筛选结果」不是「勾选」**:两个入口并存之后,这半句是运营
      // 按下去之前区分自己按了哪一个的唯一依据。
      content: allow
        ? `作用于当前筛选命中的全部 ${total} 款(不只是本页,也不只是勾选的)。授权后租户还要自己上架,玩家才看得到。`
        : `作用于当前筛选命中的全部 ${total} 款(不只是本页,也不只是勾选的)。取消授权会让这些游戏对「${tenantName}」的玩家立刻不可见;租户那边的「已上架」标记不动,重新授权后照旧可见。`,
      okText: allow ? '授权' : '取消授权',
      okButtonProps: allow ? undefined : { danger: true },
      cancelText: '返回',
      onOk: async () => {
        // ⚠️ `sub` 必须一起传:漏了的话「筛出 Red Tiger 那 399 款 → 点取消授权」
        // 实际动的是**没筛二级的全集**(2361 款)—— 按钮上写着 399,动了 2361。
        await execBulk({ scope: 'filter', action: allow ? 'allow' : 'deny', q, source, provider, category, sub, grant });
        setPage(1);
      },
    });
  }

  /** 作用域二:**勾出来的那些**(2026-08-29 用户要求)。筛不出来的组合靠它。 */
  function bulkPicked(allow: boolean) {
    // **游戏码在这一刻定死**:antd 的 confirm 是命令式的,onOk 闭包读 state
    // 会拿到弹出那一刻的值(游戏库那边已经为这件事栽过一次,那次是用 ref 兜的)。
    const codes = [...picked];
    modal.confirm({
      title: allow ? `授权勾选的 ${codes.length} 款?` : `取消授权勾选的 ${codes.length} 款?`,
      content: (
        <Text>
          只作用于<b>你勾选的这 {codes.length} 款</b>(含不在当前页的)—— 与上面那个
          「{allow ? '授权' : '取消授权'}这 {total} 款」不是同一件事。
          {allow
            ? ' 授权后租户还要自己上架,玩家才看得到。'
            : ` 取消授权会让这些游戏对「${tenantName}」的玩家立刻不可见;租户那边的「已上架」标记不动,重新授权后照旧可见。`}
        </Text>
      ),
      okText: allow ? '确认授权' : '确认取消授权',
      okButtonProps: allow ? undefined : { danger: true },
      cancelText: '返回',
      onOk: async () => {
        await execBulk({ scope: 'selection', action: allow ? 'allow' : 'deny', gameCodes: codes });
        setPicked([]);
      },
    });
  }

  const columns: ColumnsType<GameRow> = [
    { title: '游戏', dataIndex: 'name', width: COL_NAME + 60, render: (v: string, r: GameRow) => <span>{r.emoji} {v}</span> },
    {
      // 两级都要显示:同一个厂商可能经**不同来源**进来(PRGM 经聚合商 759 款、
      // pragmatic 直连 8 款是同一家),只写厂商名的话这 767 款分不出从哪条路来。
      title: '来源 / 厂商', key: 'provider', width: COL.chain,
      render: (_: unknown, r: GameRow) => (
        <Space size={4} wrap>
          <Tag>{providerLabel(r.source ?? '')}</Tag>
          {r.source !== r.provider && <Tag color="gold">{providerLabel(r.provider ?? '')}</Tag>}
        </Space>
      ),
    },
    { title: '品类', dataIndex: 'categoryLabel', width: COL.tag, render: (v?: string) => v || <Text type="secondary">—</Text> },
    {
      // 二级分类(2026-08-29 用户要求)。紧跟「品类」—— 一级与二级相邻,与游戏库两页的读序一致。
      // **与游戏库共用同一个单元格组件**:自建优先、没有则回落厂商、已提升为一级的不回落、
      // 已删除的不吞成「—」,这些取舍每一条都是撞出来的,各写一份下次只会改到其中一处。
      title: '二级分类', key: 'subcat', width: COL.tag,
      render: (_: unknown, r: GameRow) => (
        <SubCatCell subId={subCatByGame[r.code]} subCats={subCats} kind={r.kind} provider={r.provider} />
      ),
    },
    {
      title: '已上架', dataIndex: 'published', width: COL.num,
      // 这一列是**租户的状态**,平台只读 —— 放在这里是为了让平台在取消授权前
      // 看得见「这一款正在被玩家玩」,不是给平台改的。
      render: (p: boolean) => (p ? <Tag color="green">是</Tag> : <Tag>否</Tag>),
    },
    {
      title: '授权可用', key: 'allowed', width: COL.num,
      render: (_: unknown, r: GameRow) => (
        <Switch checked={r.allowed} loading={busy === r.code} onChange={(v) => toggleAllowed(r.code, v)} />
      ),
    },
  ];

  const srcItems = Object.entries(srcCounts).sort((a, b) => b[1].total - a[1].total);
  const provItems = Object.entries(provCounts).sort((a, b) => b[1].total - a[1].total);
  const catItems = Object.entries(catCounts).sort((a, b) => b[1].total - a[1].total);
  /** 合并轴(厂商 / 二级)。**与游戏库同一个函数** —— 各拼一份的形态是同一个筛选条
   *  在两页里列得不一样,而两处代码单看都对。 */
  const vendorAxis = vendorAxisOptions(provCounts, subCnts, subCats);
  const labelOfCat = (id: string) => catCounts[id]?.label ?? (id || '未分类');
  const summaryLine = (items: [string, Counts][], label: (k: string) => string) =>
    items.length === 0
      ? <Text type="secondary">—</Text>
      : (
        <Space size={6} wrap>
          {items.map(([k, c]) => (
            <Tag key={k} color={c.denied > 0 ? 'orange' : undefined}>
              {label(k)} {c.total} 款{c.denied > 0 ? ` · 未授权 ${c.denied}` : ''}
            </Tag>
          ))}
        </Space>
      );

  return (
    <Card title="游戏授权">
      <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
        打开「授权可用」即允许该租户使用此游戏;租户还要再到自己后台的「游戏上架」把它上架,
        玩家才看得到。取消授权会同时让它对玩家隐藏 —— <b>两道闸都开才可见</b>。
      </Text>

      {/* ── 概况条:先回答「这个租户被授权了什么」──────────────────────────
          平台运营真正要的是这个答案,而不是逐款状态。按厂商与品类各聚一行,
          比 2366 行更接近它,而且天然暴露异常:某一格显示「未授权 141」时,那才是要看的。
          两个聚合都**按筛完之后的全集算、且不含自己那一维**(口径在 adminGameListSpec)。 */}
      <Descriptions
        size="small" column={1} bordered style={{ marginBottom: 12 }}
        // **标签列定死宽度**(用户 2026-08-28 实机指出)。antd 会把富余宽度分给标签列:
        // 筛出「真人 121」时内容短、标签列被撑宽,筛「电子 2102」时又被挤窄 ——
        // 三行标签都是三个字,却在不同筛选下左右横跳。定死之后富余宽度全给内容那一列。
        styles={{ label: { width: 92, minWidth: 92 } }}
        items={[
        // 顺序与下面那行筛选框一致(用户 2026-08-28 拍板:品类 → 厂商 → 来源)。
        { key: 'c', label: '按品类', children: summaryLine(catItems, labelOfCat) },
        { key: 'p', label: '按厂商', children: summaryLine(provItems, providerLabel) },
        { key: 's', label: '按来源', children: summaryLine(srcItems, providerLabel) },
      ]} />

      <FilterBar>
        <Input.Search
          placeholder="搜索游戏名 / 代码…" allowClear style={{ width: 260 }}
          onSearch={(v) => { setQ(v.trim()); setPage(1); }}
        />
        {/* 顺序按用户 2026-08-28 拍板:**品类 → 厂商 → 来源**(与游戏库一致)。 */}
        <Select
          style={{ width: 180 }} value={category}
          onChange={(v) => { setCategory(v); setPage(1); }}
          options={[
            { value: 'all', label: '全部品类' },
            ...catItems.map(([k, c]) => ({ value: k, label: `${labelOfCat(k)}(${c.total})` })),
          ]}
        />
        {/* ── 合并轴:厂商 / 二级(2026-09-07 用户拍板方案 C)——————————————
            与游戏库**同一个控件、同序**(品类 → 厂商/二级 → 来源):同一组维度在两页
            长得不一样的话,运营在两页之间来回时每次都要重新找。
            合并的理由与选项口径见 `adminGameListSpec.vendorAxisOptions`。 */}
        {vendorAxis.vendors.length + vendorAxis.subs.length > 1 && (
          <Select
            style={{ width: 210 }} value={vendorAxisValue({ provider, sub })}
            showSearch optionFilterProp="label"
            onChange={(v) => {
              // 另一维必须显式回到 all —— 单选控件残留着上一次的筛选,命中恒为 0。
              const a = vendorAxisApply(v);
              setProvider(a.provider); setSub(a.sub); setPage(1);
            }}
            options={[
              { value: 'all', label: `全部厂商 / 二级(${vendorAxis.total})` },
              ...(vendorAxis.vendors.length
                ? [{ label: '厂商', options: vendorAxis.vendors.map((o) => ({ value: o.value, label: `${o.label}(${o.count})` })) }]
                : []),
              ...(vendorAxis.subs.length
                ? [{ label: '自建二级', options: vendorAxis.subs.map((o) => ({ value: o.value, label: `${o.label}(${o.count})` })) }]
                : []),
            ]}
          />
        )}
        <Select
          style={{ width: 190 }} value={source}
          onChange={(v) => { setSource(v); setProvider('all'); setSub('all'); setPage(1); }}
          options={[
            // 总数取**本轴之和**,不取 catalogTotal(2026-08-29 与游戏库对齐):
            // 筛了品类之后各项都收窄了、唯独总数不动,读起来像少了几百款没归来源。
            { value: 'all', label: `全部来源(${srcItems.reduce((a, [, c]) => a + c.total, 0)})` },
            ...srcItems.map(([k, c]) => ({ value: k, label: `${providerLabel(k)}(${c.total})` })),
          ]}
        />
        <Select
          style={{ width: 150 }} value={grant}
          onChange={(v) => { setGrant(v as AdminGrantStatus); setPage(1); }}
          options={[
            // 默认「未授权」排最前:它是这一页最该被看见的那一档。
            { value: 'denied', label: '只看未授权' },
            { value: 'allowed', label: '只看已授权' },
            { value: 'all', label: '全部' },
          ]}
        />
        <Text type="secondary">共 {total} 款</Text>
        {total > 0 && (
          <Space size={8}>
            <Button loading={bulkBusy} onClick={() => bulk(true)}>授权这 {total} 款</Button>
            <Button danger loading={bulkBusy} onClick={() => bulk(false)}>取消授权这 {total} 款</Button>
          </Space>
        )}
      </FilterBar>

      {/* ── 全部授权时不给一张空表,给一句话 ──────────────────────────────
          「筛不到」和「没有例外」是两件完全不同的事,而空表两者长得一样。 */}
      {grant === 'denied' && total === 0 && !loading && q === '' && source === 'all' && provider === 'all' && category === 'all' && sub === 'all' ? (
        <Alert
          type="success" showIcon
          message={`「${tenantName}」被授权了全部 ${catalogTotal} 款游戏,没有例外`}
          description="要收回某些游戏:用上面的筛选圈出范围(按厂商或品类),再点「取消授权」。"
        />
      ) : (
        <>
          <Table<GameRow>
            rowKey="code"
            size="middle"
            loading={loading}
            dataSource={games}
            columns={columns}
            // 复选框列 antd 默认只给 32px(实测要 48),显式给 `COL.select` 并算进 scroll.x。
            scroll={{ x: sumColumnWidths(columns, COL.select) }}
            rowSelection={{
              columnWidth: COL.select,
              selectedRowKeys: picked,
              // 不加这个的话,antd 会在翻页时丢掉不在当前 dataSource 里的 key ——
              // 勾了第 1 页翻到第 2 页再翻回来,勾选没了,而页面不报任何错。
              preserveSelectedRowKeys: true,
              onChange: (keys) => setPicked(keys as string[]),
            }}
            pagination={{
              current: page, pageSize, total, showSizeChanger: true,
              onChange: (p, ps) => { setPage(p); setPageSize(ps); },
              showTotal: (t: number) => `共 ${t} 款`,
            }}
            locale={{ emptyText: <AdminEmpty text="没有匹配的游戏 —— 换个筛选条件试试" /> }}
          />
          {/* ── 批量条:与游戏库**同一个组件**(2026-08-29 提到 components/admin)────
              上面筛选行那两个按钮是「按筛选」,这里两个是「按勾选」——
              **并存,不是替代**:前者一句话圈一大片(不做真人厅那类决定),
              后者管筛不出来的组合(收回某几款、单独放行几款试玩)。 */}
          <BulkBar
            count={picked.length}
            offPage={picked.filter((c) => !games.some((g) => g.code === c)).length}
            onClear={() => setPicked([])}
          >
            <Button type="primary" loading={bulkBusy} disabled={picked.length === 0}
              onClick={() => bulkPicked(true)}>授权勾选的</Button>
            <Button danger loading={bulkBusy} disabled={picked.length === 0}
              onClick={() => bulkPicked(false)}>取消授权勾选的</Button>
          </BulkBar>
        </>
      )}
    </Card>
  );
}
