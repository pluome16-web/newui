'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  App, Alert, Button, Card, Descriptions, Input, InputNumber, Popconfirm, Select, Space, Switch, Table, Tag,
  Tooltip, Typography, Upload, theme,
} from 'antd';
import {
  ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, EyeInvisibleOutlined, EyeOutlined,
  PlusOutlined, UndoOutlined, UploadOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import type { UploadProps } from 'antd';
import { COL, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import { COEF_FULL_BPS } from '@/lib/turnoverCoef';
import { VENDOR_IMG_HINT, VENDOR_IMG_MAX_KB, vendorThumbSize, type TenantVendorImageMap } from '@/lib/vendorImageSpec';
import {
  ADMIN_PAGE_SIZE, categoryReach, vendorAxisOptions, vendorAxisValue, vendorAxisApply,
  type AdminGameStatus,
} from '@/lib/adminGameListSpec';
import {
  DISABLE_REASONS, gameStateOf, disableReasonLabel, missingDays, type GameStateFilter,
} from '@/lib/gameStateSpec';
import { providerLabel, PROMOTED_VENDORS } from '@/app/games/providers';
import { publishGate, PROVIDER_NOT_ENABLED_TAG, INTEGRATION_STATE_TEXT } from '@/lib/providerConsoleSpec';
import {
  vendorCurrencyState, vendorKeyOf,
  VENDOR_CURRENCY_UNSUPPORTED_TAG, VENDOR_CURRENCY_UNKNOWN_TAG,
  vendorCurrencyUnsupportedHint, vendorCurrencyUnknownHint, vendorCurrencyLegacyHint,
  type CurrencyGates,
} from '@/lib/providerVendorSpec';
import type { IntegrationState } from '@/lib/providerIntegrationSpec';
import { AdminTable, RefreshButton, STATUS_TAGS } from '@/components/admin';
import { BulkBar, SubCatCell } from '@/components/admin';
import { DeleteWithPreview } from './DeleteWithPreview';

type UploadRequestOption = Parameters<NonNullable<UploadProps['customRequest']>>[0];

const { Title, Paragraph, Text } = Typography;



interface CatalogGame {
  code: string;
  name: string;
  emoji: string;
  description: string;
  kind?: 'inhouse' | 'provider';
  /** 二级:真实厂商(聚合商下的子厂牌,如 PRGM / REDT);自研是 `inhouse`。 */
  provider?: string;
  /** 一级:来源 / 网关(`elitehubz` / `cryptogame` / `pragmatic` / `inhouse`)。 */
  source?: string;
  imageUrl?: string | null;
  categoryId?: string;
  categoryLabel?: string;
  /** 我方总闸 / 对方现实(2026-08-28)。自研游戏没有这两条轴,恒 undefined = 视为开。 */
  enabled?: boolean;
  upstreamEnabled?: boolean;
  disabledReason?: string | null;
  disabledAt?: string | null;
  disabledBy?: string | null;
  missingSince?: string | null;
  delistedAt?: string | null;
}

/** 一轴聚合里的一格。`denied` 只有租户授权那一侧有意义,平台目录恒为 0。 */
interface Counts { total: number; denied: number }

interface Category {
  id: string;
  label: string; // 本站实际显示的名字(租户覆盖后 = 覆盖名)
  baseLabel: string; // 平台原名;被覆盖时与 label 不同
  sortOrder: number;
  hidden: boolean; // 租户在本站隐藏了它(连同其下游戏)
  /** 只管首页:true = 首页楼层不列这个厅(顶栏 / 游戏厅 / 下注照常)。**与上面的 hidden(整站隐藏)是两件事。** */
  homeHidden?: boolean;
  overridden: boolean; // 本站改过名/序/隐藏中的任一项
  builtin: boolean;
  own: boolean; // 当前视角可编辑本体(平台=平台级;租户=自己的私有分类)
}

/**
 * 「供应商未启用」标记(两侧共用)。供应商级那一条**排在单款状态前面**(PRD R7):
 * 否则运营会去修单款,修完发现玩家还是看不到。
 */
function ProviderOffTag({ source, states }: { source?: string; states: Record<string, IntegrationState> }) {
  const gate = publishGate(source, states);
  if (!gate.blocked || !gate.state) return null;
  const text = INTEGRATION_STATE_TEXT[gate.state];
  return (
    <Tooltip title={`${STATUS_TAGS[text.tag].text}:${text.hint}`}>
      <Tag color="volcano" style={{ marginInlineEnd: 0 }}>{PROVIDER_NOT_ENABLED_TAG}</Tag>
    </Tooltip>
  );
}

/**
 * 「厂牌币种」标记(T15)。三档只画两档:`ok` 什么都不画。
 *
 * **`unsupported` 的颜色按「上没上架」分**,文案同一个词:
 *   · 未上架 → 灰(`default`):这一款现在上不了架,是**不可用**的形态;
 *   · 已上架 → 黄(`warning`):存量,**不自动下架**,标黄等人来决定(PRD §3.8 C1)。
 * 两档换词不换色的话运营会读成两回事;换色不换词才对得上 ——
 * 同一件事(厂牌币种不匹配),不同的处理动作(上不了 vs 要你决定)。
 *
 * ⚠️ 这与 admin-design「同一个按钮不许按数据变颜色」不冲突:那条说的是**操作按钮**
 * (同一列的「通过」时红时紫会被读成两种操作),这里是**状态标签**,
 * 颜色本来就该跟状态走(与「维护中 / 疑似退市」同色不同档是同一个先例)。
 */
function VendorCurrencyTag(
  { source, vendorCode, published, gates }:
  { source?: string; vendorCode?: string; published?: boolean; gates: CurrencyGates },
) {
  const st = vendorCurrencyState(source, vendorKeyOf(source ?? '', vendorCode), gates);
  if (st === 'ok') return null;
  const currency = (source && gates[source]?.currency) || '';
  if (st === 'unknown') {
    return (
      <Tooltip title={vendorCurrencyUnknownHint(currency)}>
        <Tag style={{ marginInlineEnd: 0 }}>{VENDOR_CURRENCY_UNKNOWN_TAG}</Tag>
      </Tooltip>
    );
  }
  return (
    <Tooltip title={published ? vendorCurrencyLegacyHint(currency) : vendorCurrencyUnsupportedHint(currency)}>
      <Tag color={published ? 'warning' : 'default'} style={{ marginInlineEnd: 0 }}>
        {VENDOR_CURRENCY_UNSUPPORTED_TAG}
      </Tag>
    </Tooltip>
  );
}

function typeTag(r: CatalogGame) {
  return r.kind === 'provider'
    ? <Tag color="gold">第三方</Tag>
    : <Tag color="blue">平台</Tag>;
}

interface TenantGame extends CatalogGame {
  allowed: boolean;
  published: boolean;
  hasOverride?: boolean;
  hasCategoryOverride?: boolean;
  /** 首页主推(2026-09-20):排在该厅首页楼层的厂商卡之前;序号小的在前。 */
  homeFeatured?: boolean;
  homeFeaturedSort?: number | null;
}

/** 本租户自传的厂商首页图(仅租户侧有;平台后台不支持上传,PO 2026-09-20 定)。**分类 id → 厂商码 → `GameImage.id`**(每个分类各传各的)。 */
interface VendorImages {
  tenantImages: TenantVendorImageMap;
}

// 上传/替换/清除单个游戏的卡片图。父组件通过 onChanged 拿到最新 imageUrl(或清除后的 null)。
function GameImageCell({
  code, imageUrl, clearLabel, canClear, onChanged,
}: {
  code: string;
  imageUrl?: string | null;
  clearLabel: string;
  canClear: boolean;
  onChanged: (imageUrl: string | null) => void;
}) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);

  async function customRequest(opt: UploadRequestOption) {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', opt.file as File);
      const res = await fetch(`/api/admin/games/${encodeURIComponent(code)}/image`, { method: 'POST', body: form });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '上传失败');
      message.success('已更新卡片图');
      onChanged(json.data.imageUrl as string);
      opt.onSuccess?.(json.data);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '上传失败';
      message.error(msg);
      opt.onError?.(new Error(msg));
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/games/${encodeURIComponent(code)}/image`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      message.success('已清除');
      onChanged(null);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Space direction="vertical" size={4}>
      <div style={{ width: 56, height: 56, borderRadius: 8, overflow: 'hidden', background: 'rgba(0,0,0,.05)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {imageUrl
          ? <img src={imageUrl} alt={code} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          : <Text type="secondary" style={{ fontSize: 11 }}>无图</Text>}
      </div>
      <Space size={4}>
        <Upload accept="image/png,image/jpeg,image/webp" showUploadList={false} customRequest={customRequest}>
          <Button size="small" icon={<UploadOutlined />} loading={busy}>{imageUrl ? '替换' : '上传'}</Button>
        </Upload>
        {canClear && (
          <Popconfirm title={clearLabel + '?'} onConfirm={clear}>
            <Button size="small" danger icon={<DeleteOutlined />} loading={busy} />
          </Popconfirm>
        )}
      </Space>
      {/* 卡片渲染是 5:6(宽:高)裁切,尺寸/格式/大小限制直接标在这里,免得运营瞎传 */}
      <Text type="secondary" style={{ fontSize: 10, lineHeight: 1.35, display: 'block' }}>
        建议 600×720px(5:6)<br />PNG/JPG/WebP,≤500KB
      </Text>
    </Space>
  );
}

const FOLLOW_PLATFORM = '__follow__'; // 租户视角:跟随平台指派/内置默认

// 游戏→分类 指派下拉(平台写全局指派;租户写覆盖,可选"跟随平台")。
function CategorySelect({
  code, value, hasOverride, isPlatform, categories, onChanged, busy, setBusy,
}: {
  code: string;
  value?: string;
  hasOverride?: boolean;
  isPlatform: boolean;
  categories: Category[];
  onChanged: () => void;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const { message } = App.useApp();

  async function change(next: string) {
    setBusy(true);
    try {
      const url = `/api/admin/games/${encodeURIComponent(code)}/category`;
      const res = next === FOLLOW_PLATFORM
        ? await fetch(url, { method: 'DELETE' })
        : await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ categoryId: next }) });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      // 「顺手移出了二级」必须说出来(与批量归类的回执同一条纪律,2026-08-29 补齐单款这条路):
      // 不说的话,运营只会看到二级列莫名其妙空了。
      // **「顺手把场馆行的一级对回去了」同理**(战役 T06,2026-09-09):那一步动的是
      // 这款游戏**按哪一行计价**;对不上时更要说 —— 那一款会继续未归属(不返水、
      // 打码 0%、经验也不涨),而它完全静默。对齐失败**不让改分类失败**,只进回执。
      const d = (json.data ?? {}) as { subCatCleared?: number; venueRealigned?: number; venueRealignFailed?: number };
      message.success('已更新分类'
        + (d.subCatCleared ? ' · 原来的二级不属于新分类,已一并移出' : '')
        + (d.venueRealigned ? ` · 已把 ${d.venueRealigned} 行场馆的一级跟着对齐` : ''));
      if (d.venueRealignFailed) {
        message.warning(`分类已改,但有 ${d.venueRealignFailed} 行场馆的一级没能对齐 —— 那几款会暂时未归属(不返水、打码 0%、经验也不涨),请到「游戏管理 · 场馆」页查看`);
      }
      onChanged();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  const options = [
    ...(isPlatform ? [] : [{ value: FOLLOW_PLATFORM, label: '跟随平台' }]),
    ...categories.map((c) => ({ value: c.id, label: c.own || isPlatform ? c.label : `${c.label}(平台)` })),
  ];
  const current = isPlatform ? value : (hasOverride ? value : FOLLOW_PLATFORM);

  return (
    <Select
      size="small"
      style={{ width: 150 }}
      value={current}
      options={options}
      disabled={busy}
      onChange={change}
    />
  );
}

// 分类管理卡:新增/改名/排序/删除。平台管平台级分类;租户管自己的私有分类
// (平台分类在租户视角只读展示)。内置分类可改名/排序但不可删。
/**
 * 一级分类展开后的**二级面**:上段自建、下段厂商。
 *
 * **两段永远分开,不许合成一张表**。合了之后「这一行为什么是 0 款」会有两种完全不同的
 * 答案(厂商:游戏还没同步;自建:还没指派),而界面上分不出来。
 */
function SecondLevel({ parentId, vendorNodes, overrides, images, subCats, isPlatform, onChanged }: {
  parentId: string;
  vendorNodes: VendorNode[];
  images: VendorImages;
  overrides: Array<{ vendorKey: string; label: string | null; sortOrder: number | null; hidden: boolean }>;
  subCats: Array<{ id: string; label: string; sortOrder: number; tenantId: string | null; count: number }>;
  isPlatform: boolean;
  onChanged: () => void;
}) {
  const { message } = App.useApp();
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState(false);
  // 本侧维护的才可改:平台看到的都是自己的;租户只能改 `tenantId` 非空的那些。
  const mine = (x: { tenantId: string | null }) => (isPlatform ? x.tenantId === null : x.tenantId !== null);

  /** 返回成功与否 —— 调用方靠它决定要不要清输入框(失败清掉 = 运营重打一遍,2026-08-29 修)。 */
  async function call(method: string, body?: unknown, qs = ''): Promise<boolean> {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/game-subcategories${qs}`, {
        method, headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      message.success('已保存');
      onChanged();
      return true;
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); return false; }
    finally { setBusy(false); }
  }
  /** 新增二级:**成功才清输入**。失败(比如重名)时名字还在框里,改一个字就能重交。 */
  async function createSub() {
    const l = adding.trim();
    if (!l) return;
    if (await call('POST', { parentCategoryId: parentId, label: l })) setAdding('');
  }

  const subCatCols: ColumnsType<(typeof subCats)[number]> = [
    {
      title: '自建二级', dataIndex: 'label', width: COL_NAME,
      render: (_: unknown, x: typeof subCats[number]) => (
        <Space size={6}>
          {mine(x)
            ? <Text editable={{ onChange: (t) => { const n = t.trim(); if (n && n !== x.label) void call('PATCH', { id: x.id, label: n }); }, triggerType: ['text'] }}>{x.label}</Text>
            : <Text>{x.label}</Text>}
          {x.tenantId === null && !isPlatform && <Tag style={{ marginInlineEnd: 0 }}>平台</Tag>}
        </Space>
      ),
    },
    { title: '已指派', dataIndex: 'count', width: COL.num, render: (n: number) => <Text>{n} 款</Text> },
    {
      title: '排序', dataIndex: 'sortOrder', width: COL.num,
      render: (n: number, x: typeof subCats[number]) => (mine(x)
        ? <Text editable={{ onChange: (t) => { const v = Number(t); if (Number.isFinite(v)) void call('PATCH', { id: x.id, sortOrder: Math.max(0, Math.trunc(v)) }); }, triggerType: ['text'] }}>{String(n)}</Text>
        : <Text>{n}</Text>),
    },
    {
      title: '操作', key: 'act', width: 220,
      render: (_: unknown, x: typeof subCats[number]) => (mine(x) ? (
        // 删二级走预演确认:指向它的 `subcat` 场馆行与价格配置随二级一起删,
        // 游戏回落到哪一行、换什么价先摆出来(PRD 2026-09-14 §3.6,推翻旧 PRD 审查 #8)。
        <DeleteWithPreview
          title={`删除自建二级「${x.label}」`}
          previewUrl={`/api/admin/game-subcategories?deletePreview=${encodeURIComponent(x.id)}`}
          deleteUrl={(digest) => `/api/admin/game-subcategories?id=${encodeURIComponent(x.id)}&digest=${encodeURIComponent(digest)}`}
          withTenant={isPlatform}
          onDone={onChanged}
          renderTrigger={(openPreview) => (
            <Button type="link" size="small" danger disabled={busy} onClick={openPreview}>删除</Button>
          )}
        />
      ) : <Text type="secondary">由平台维护</Text>),
    },
  ];

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <div>
        <Space style={{ marginBottom: 8 }} wrap>
          <Text strong>自建二级</Text>
          <Input
            size="small" style={{ width: 200 }} placeholder="新二级分类名" value={adding}
            onChange={(e) => setAdding(e.target.value)}
            onPressEnter={() => void createSub()}
          />
          <Button size="small" type="primary" disabled={busy || !adding.trim()}
            onClick={() => void createSub()}>新增</Button>
          <Text type="secondary" style={{ fontSize: 12 }}>
            建好之后到「{isPlatform ? '游戏库' : '游戏上架'}」页勾选游戏批量指派进来。
            {isPlatform ? '平台建的全租户可见。' : '你建的只影响你自己的站点。'}
          </Text>
        </Space>
        {subCats.length === 0
          ? <Text type="secondary">还没有自建二级 —— 厂商那一段是自动聚出来的,不用建。</Text>
          : (
            <Table
              rowKey="id" size="small" pagination={false} dataSource={subCats}
              scroll={{ x: sumColumnWidths(subCatCols) }}
              columns={subCatCols}
            />
          )}
      </div>

      <div>
        <Text strong style={{ display: 'block', marginBottom: 8 }}>
          厂商(自动聚出,不用手工维护)
        </Text>
        {vendorNodes.length === 0
          ? <Text type="secondary">这个分类下还没有三方厂商的游戏。</Text>
          : <VendorRows categoryId={parentId} nodes={vendorNodes} overrides={overrides} editable={isPlatform} images={images} isPlatform={isPlatform} onChanged={onChanged} />}
      </div>
    </Space>
  );
}

/**
 * 厂商首页图(首页楼层的厂商卡用,2026-09-20)。**只有租户后台能传**(PO 定「平台后台不需要支持上传,租户上传即可」;
 * 原来还有一档全租户跟随的「平台默认图」,已整个删除)。
 *
 * 看得到本站**在这个分类下**此刻生效的是哪一张(自己传的 / 没传 = 站点内置封面),可以上传、替换、清除;
 * **按分类各传各的**:同一家厂商(如 JILI 既在电子又在捕鱼)在每个分类下是独立的一格。
 * 「清除」= **删掉本站这个分类下的那一行**,首页这个分类里该厂商回到内置封面。上传口 `/api/admin/game-vendors/image`(`games.manage`,平台角色调不了)。
 * 尺寸提示读 `vendorImageSpec`(运营传多大的图与玩家端怎么裁只许有一份数字)。
 */
function VendorImageCell({ vendorKey, categoryId, ownId, onChanged }: {
  vendorKey: string; categoryId: string; ownId?: string; onChanged: () => void;
}) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const { width, height } = vendorThumbSize(96);
  // **带上分类**:同一家厂商在不同分类下的图各传各的(PO 2026-09-20 定)
  const qs = `?vendorKey=${encodeURIComponent(vendorKey)}&categoryId=${encodeURIComponent(categoryId)}`;

  async function customRequest(opt: UploadRequestOption) {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', opt.file as File);
      const res = await fetch(`/api/admin/game-vendors/image${qs}`, { method: 'POST', body: form });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '上传失败');
      message.success('已更新本站的图');
      onChanged();
      opt.onSuccess?.(json.data);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '上传失败';
      message.error(msg);
      opt.onError?.(new Error(msg));
    } finally { setBusy(false); }
  }
  async function clear() {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/game-vendors/image${qs}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      message.success('已清除,首页改用内置封面');
      onChanged();
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
    finally { setBusy(false); }
  }

  return (
    <Space size={8} align="start">
      <div style={{ width, height, borderRadius: 6, overflow: 'hidden', background: 'rgba(0,0,0,.05)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {ownId
          ? <img src={`/api/games/image/${ownId}`} alt={vendorKey} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          : <Text type="secondary" style={{ fontSize: 11 }}>内置封面</Text>}
      </div>
      <Space direction="vertical" size={2}>
        {ownId ? <Tag color="blue" style={{ marginInlineEnd: 0 }}>本站自传</Tag> : <Tag style={{ marginInlineEnd: 0 }}>内置封面</Tag>}
        <Space size={4}>
          <Upload accept="image/png,image/jpeg,image/webp" showUploadList={false} customRequest={customRequest}>
            <Button size="small" icon={<UploadOutlined />} loading={busy}>{ownId ? '替换' : '上传'}</Button>
          </Upload>
          {ownId && (
            <Popconfirm
              title="清除本站上传的图?"
              description="清除后首页这家厂商回到站点内置封面。"
              onConfirm={clear}
            >
              <Button size="small" danger icon={<UndoOutlined />} loading={busy}>清除</Button>
            </Popconfirm>
          )}
        </Space>
      </Space>
    </Space>
  );
}

/**
 * 展开出来的二级(厂商)行。
 *
 * **成员关系是算出来的,这里不提供「加/删厂商」** —— 厂商由游戏带来,
 * 给一个凭空加厂商的按钮 = 加出来的行永远是 0 款,而且没人知道它为什么在那。
 * 能改的只有三项:显示名、排序、在二级里隐藏。
 */
function VendorRows({ categoryId, nodes, overrides, editable, images, isPlatform, onChanged }: {
  /** 这些厂商行所在的一级分类 —— 首页厂商图按分类各传各的,上传 / 清除都要带它。 */
  categoryId: string;
  nodes: VendorNode[];
  overrides: Array<{ vendorKey: string; label: string | null; sortOrder: number | null; hidden: boolean }>;
  editable: boolean;
  /** 本租户自传的首页厂商图(平台侧不显示这一列)。 */
  images: VendorImages;
  isPlatform: boolean;
  onChanged: () => void;
}) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const ovOf = (k: string) => overrides.find((o) => o.vendorKey === k);
  // 被隐藏的厂商**不在 nodes 里**(树已经滤掉了)。要能取消隐藏,就得把它们补回来 ——
  // 否则藏完就再也找不到,只能去改数据库。
  const hiddenKeys = overrides.filter((o) => o.hidden).map((o) => o.vendorKey);
  const rows = [
    ...nodes.map((n) => ({ ...n, hidden: false })),
    // 没改过名的用**默认显示名**(providerLabel),不落回原始 key ——
    // 隐藏一家没改过名的厂商,这一行曾显示「REDT」而不是「Red Tiger」(2026-08-29 修)。
    ...hiddenKeys.map((k) => ({ id: k, label: ovOf(k)?.label ?? providerLabel(k), short: k, sortOrder: 9999, count: 0, hidden: true })),
  ];

  async function save(vendorKey: string, patch: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/game-vendors', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ vendorKey, ...patch }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      message.success('已保存');
      onChanged();
    } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); }
    finally { setBusy(false); }
  }
  async function restore(vendorKey: string) {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/game-vendors?vendorKey=${encodeURIComponent(vendorKey)}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '还原失败');
      message.success('已还原为默认');
      onChanged();
    } catch (e) { message.error(e instanceof Error ? e.message : '还原失败'); }
    finally { setBusy(false); }
  }

  // 「还有 N 家没传图」:被隐藏的不算(首页不出现);没传 = 首页用该厂商的内置封面(渐变 + 图案),不会留空。
  const imgs = images.tenantImages[categoryId] ?? {};
  const missing = rows.filter((v) => !v.hidden && !imgs[v.id]).length;

  // 「首页图」列只在租户侧出现,scroll.x 按列求和自动跟着变。
  const vendorCols: ColumnsType<(typeof rows)[number]> = [
    {
      title: '厂商(二级)', dataIndex: 'label', width: COL_NAME,
      render: (_: unknown, v: typeof rows[number]) => (
        <Space size={6}>
          {editable
            ? <Text editable={{ onChange: (t) => { const n = t.trim(); if (n && n !== v.label) void save(v.id, { label: n }); }, triggerType: ['text'] }}>{v.label}</Text>
            : <Text>{v.label}</Text>}
          {ovOf(v.id)?.label && <Tag color="blue" style={{ marginInlineEnd: 0 }}>已改名</Tag>}
          {v.hidden && <Tag color="red" style={{ marginInlineEnd: 0 }}>已隐藏</Tag>}
        </Space>
      ),
    },
    {
      title: '款数', dataIndex: 'count', width: COL.num,
      render: (n: number, v: typeof rows[number]) => (v.hidden
        ? <Text type="secondary">—</Text>
        : <Text>{n} 款</Text>),
    },
    {
      title: '排序', dataIndex: 'sortOrder', width: COL.num,
      render: (n: number, v: typeof rows[number]) => (editable
        ? <Text editable={{ onChange: (t) => { const x = Number(t); if (Number.isFinite(x)) void save(v.id, { sortOrder: Math.max(0, Math.trunc(x)) }); }, triggerType: ['text'] }}>{String(n)}</Text>
        : <Text>{n}</Text>),
    },
    // 首页楼层厂商卡的底图:**只有租户后台有这一列**(平台后台不支持上传,PO 2026-09-20 定)。
    // 被隐藏的厂商不出现在首页,所以这一格对它写「—」而不是让运营去传一张永远不显示的图。
    ...(isPlatform ? [] : [{
      title: '首页图', key: 'hero', width: 260,
      render: (_: unknown, v: typeof rows[number]) => (v.hidden
        ? <Text type="secondary">—</Text>
        : <VendorImageCell vendorKey={v.id} categoryId={categoryId} ownId={imgs[v.id]} onChanged={onChanged} />),
    }]),
    {
      title: '操作', key: 'act', width: 220,
      render: (_: unknown, v: typeof rows[number]) => {
        if (!editable) return <Text type="secondary">名称 / 排序 / 显示由平台维护</Text>;
        return (
          <Space size={4}>
            {v.hidden ? (
              <Button type="link" size="small" disabled={busy} onClick={() => void save(v.id, { hidden: false })}>取消隐藏</Button>
            ) : (
              <Popconfirm
                title="在二级里隐藏这家厂商?"
                // **必须说清楚隐藏的边界** —— 不说的话运营会以为「藏了 = 下架了」。
                description="只是不在二级分类里出现。它的游戏仍留在所属一级分类里、玩家照常能玩,返水与打码也一分不变。"
                okText="确认隐藏" onConfirm={() => void save(v.id, { hidden: true })}
              >
                <Button type="link" size="small" disabled={busy}>隐藏</Button>
              </Popconfirm>
            )}
            {ovOf(v.id) && (
              <Button type="link" size="small" disabled={busy} onClick={() => void restore(v.id)}>还原默认</Button>
            )}
          </Space>
        );
      },
    },
  ];

  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
    {/* 「首页图」只在租户后台出现(平台后台不支持上传厂商图,PO 2026-09-20 定) */}
    {!isPlatform && (
      <Paragraph type="secondary" style={{ marginBottom: 0 }}>
        「首页图」是首页楼层里这家厂商那张宽幅卡的底图,<b>本站自己上传,每个分类下各传各的</b>(同一家厂商出现在几个分类里,就要分别传)。
        建议 <b>{VENDOR_IMG_HINT}</b>、PNG/JPG/WebP、≤{VENDOR_IMG_MAX_KB / 1024}MB,<b>图上请自带厂商名</b>(有图时站点不再叠加厂商名和游戏数,直接展示这张图;主体与文字放在中间,上下各留约 10%);
        没传图的厂商首页用站点自带的内置封面(每家一套渐变 + 图案),不会留空。<b>厂商的名称、排序、是否显示由平台统一维护</b>,本站只能换图。
        {missing > 0 && <Text type="secondary"> 当前有 {missing} 家还没上传首页图(用内置封面)。</Text>}
      </Paragraph>
    )}
    <Table
      rowKey="id" size="small" pagination={false} dataSource={rows}
      scroll={{ x: sumColumnWidths(vendorCols) }}
      columns={vendorCols}
    />
    </Space>
  );
}

/** 二级分类的一项 = 一家厂商。`count` 是它在**该一级分类下**的款数。 */
interface VendorNode { id: string; label: string; short: string; sortOrder: number; count: number }

function CategoryManager(
  { categories, counts, visibleCounts, isPlatform, vendors, vendorOverrides, vendorImages, subCats, onChanged, onVendorChanged }:
  {
    /** 首页厂商图两级(平台默认 + 本租户自传)。 */
    vendorImages: VendorImages;
    categories: Category[];
    counts: Record<string, number>;
    visibleCounts: Record<string, number>;
    isPlatform: boolean;
    /** 一级分类 id → 该分类下的厂商(**算出来的**,不是另存的一张表)。 */
    vendors: Record<string, VendorNode[]>;
    /** 平台的厂商覆盖(含被隐藏的 —— 树里已经把隐藏的滤掉了,要靠它才看得见)。 */
    vendorOverrides: Array<{ vendorKey: string; label: string | null; sortOrder: number | null; hidden: boolean }>;
    /** 自建二级(手工建、手工指派)。与厂商二级**并列但不同源**,界面上永远分成两段。 */
    subCats: Array<{ id: string; label: string; sortOrder: number; tenantId: string | null; count: number; parentCategoryId: string }>;
    onChanged: () => void;
    onVendorChanged: () => void;
  },
) {
  const { message } = App.useApp();
  const [newLabel, setNewLabel] = useState('');
  const [busy, setBusy] = useState(false);

  /** 返回成功与否。**失败也刷新**:排序交换是两次 PUT,第二次失败会留下中间态
   *  (两行同序)—— 刷新把真实状态摆出来,总好过界面还画着一个没成立的顺序(2026-08-29)。 */
  async function call(fn: () => Promise<Response>, ok: string): Promise<boolean> {
    setBusy(true);
    try {
      const res = await fn();
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      message.success(ok);
      return true;
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
      return false;
    } finally {
      onChanged();
      setBusy(false);
    }
  }

  const create = async () => {
    if (!newLabel.trim()) {
      message.warning('请输入新分类名');
      return;
    }
    // **成功才清输入**。原来是 `.then(() => setNewLabel(''))`,而 call 把错误吞在内部,
    // `.then` 恒执行 —— 重名报错后名字也被清了,运营得重打一遍(2026-08-29 修)。
    const ok = await call(
      () => fetch('/api/admin/game-categories', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: newLabel.trim() }) }),
      '已新增分类',
    );
    if (ok) setNewLabel('');
  };
  // 写入端点二选一:自己的分类改本体;平台分类(租户视角)改**本站覆盖**。
  // 分开的理由是语义不同 —— 改本体 = 改原名、所有租户一起变;改覆盖 = 只改本站。
  const endpoint = (c: Category) =>
    c.own ? `/api/admin/game-categories/${c.id}` : `/api/admin/game-categories/${c.id}/override`;
  const put = (c: Category, body: Record<string, unknown>) =>
    fetch(endpoint(c), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const rename = (c: Category, label: string) => {
    if (!label.trim() || label === c.label) return;
    call(() => put(c, { label: label.trim() }), '已改名');
  };
  const move = (c: Category, dir: -1 | 1) => {
    // 按**显示顺序**取邻居(不再只在自有分类里挪)—— 租户要调的正是平台分类在本站的位置
    const list = [...categories].sort((a, b) => a.sortOrder - b.sortOrder);
    const i = list.findIndex((x) => x.id === c.id);
    const neighbor = list[i + dir];
    if (!neighbor) return;
    call(async () => {
      // 两者 sortOrder 相同时互换等于没动,改为让它越过邻居
      if (neighbor.sortOrder === c.sortOrder) return put(c, { sortOrder: c.sortOrder + dir });
      await put(c, { sortOrder: neighbor.sortOrder });
      return put(neighbor, { sortOrder: c.sortOrder });
    }, '已调整排序');
  };
  const setHidden = (c: Category, hidden: boolean) => {
    call(() => put(c, { hidden }), hidden ? '已在本站隐藏' : '已恢复显示');
  };
  const restore = (c: Category) => {
    call(() => fetch(`/api/admin/game-categories/${c.id}/override`, { method: 'DELETE' }), '已还原为平台设置');
  };
  // 「首页显示」:**只管首页楼层**,顶栏 / 游戏厅 / 下注照常(与上面的整站隐藏是两件事,后台两个开关分列两处)。
  // 平台分类与自建分类都走**同一个覆盖接口**(自建分类没有别处可存这一位),所以这里不用 `endpoint(c)`。
  const setHomeHidden = (c: Category, homeHidden: boolean) => {
    call(() => fetch(`/api/admin/game-categories/${c.id}/override`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ homeHidden }),
    }), homeHidden ? '首页不再列这个厅(顶栏与游戏厅照常)' : '首页已恢复显示这个厅');
  };

  const categoryCols: ColumnsType<Category> = [
    {
      title: '分类名',
      dataIndex: 'label',
      width: COL_NAME,
      render: (_: unknown, c: Category) => (
        <Text
          editable={{ onChange: (v) => rename(c, v), triggerType: ['text'] }}
          delete={c.hidden}
          style={{ fontSize: 13, opacity: c.hidden ? 0.55 : 1 }}
        >
          {c.label}
        </Text>
      ),
    },
    // ── 「来源」列**只在租户侧**(2026-08-27 用户要求平台侧删掉)──────────────
    // 平台侧它恒为一枚「内置」:库里 8 个分类全是 `tenantId=null` + `key` 非空,
    // 而平台自建的分类会显示「自建」—— 但那与「操作列有没有删除按钮」是同一个事实,
    // 一整列换一个已经能看出来的信息,不值。
    //
    // **租户侧必须留着**:那边有一枚平台侧不可能出现的标签 ——「平台原名:X」。
    // 少了它,租户改完名只看得到自己的名字,既不知道平台那边叫什么、也不知道自己覆盖过
    //(这条判据与它的实机教训写在下面)。
    ...(isPlatform ? [] : [{
      title: '来源',
      key: 'origin',
      width: COL.chain,
      render: (_: unknown, c: Category) => (
        <Space size={4} wrap>
          {c.builtin && <Tag style={{ marginInlineEnd: 0 }}>内置</Tag>}
          {!c.own && (
            // 平台分类在租户视角:改的是**本站显示**,原名要一并说出来。
            // 判据是**名字真的不一样**,不是「有没有覆盖」—— 只隐藏没改名时,
            // 「平台原名:♠ 真人」会紧挨着一模一样的「♠ 真人」,读起来像改过名(实机撞到)。
            <Tag style={{ marginInlineEnd: 0 }} color={c.label !== c.baseLabel ? 'blue' : undefined}>
              {c.label !== c.baseLabel ? `平台原名:${c.baseLabel}` : '平台'}
            </Tag>
          )}
          {c.own && !c.builtin && <Tag color="green" style={{ marginInlineEnd: 0 }}>自建</Tag>}
        </Space>
      ),
    }]),
    {
      // 「看不看得到」——**恒定渲染一枚**,0 款时变红并写清是哪一步没做。
      // 这是运营新建完分类后唯一能自查的地方(顶栏由上架游戏解析,没有游戏就不出现)。
      //
      // 列名两侧不同,因为**回答的根本不是同一个问题**(用户 2026-08-28 指出):
      //   平台侧 → 「租户可见」:这个分类下有没有游戏可供各租户上架(平台够不到玩家)
      //   租户侧 → 「玩家可见」:我的玩家此刻在顶栏能不能看到它
      // 判定分支本来就是按 `isPlatform` 分开的(见 `categoryReach`),列名跟着分是补齐,
      // 不是新加一条口径。
      title: isPlatform ? '租户可见' : '玩家可见',
      key: 'reach',
      width: 220,
      render: (_: unknown, c: Category) => {
        const reach = categoryReach({
          isPlatform,
          hidden: !!c.hidden,
          total: counts[c.id] ?? 0,
          visible: visibleCounts[c.id] ?? 0,
        });
        return (
          <Tooltip title={reach.tip}>
            <Tag color={reach.color} style={{ marginInlineEnd: 0 }}>{reach.text}</Tag>
          </Tooltip>
        );
      },
    },
    // 首页楼层的显示开关(租户侧;平台没有「本站首页」这个概念)。**与「操作」列里的整站隐藏分开放**:
    // 一个是「首页不列它」、一个是「连游戏都对玩家消失」,一字之差、后果差一个数量级(PRD 2026-09-20 §7)。
    ...(isPlatform ? [] : [{
      title: <Tooltip title="只管首页楼层:关掉之后首页不再列这个厅;顶栏与游戏厅照常有、游戏照常能玩。与「隐藏」(整站隐藏)不同。">首页显示</Tooltip>,
      key: 'home',
      width: 130,
      render: (_: unknown, c: Category) => (c.hidden
        ? <Tooltip title="这个厅已被整站隐藏,首页本来就不出现"><Text type="secondary">—</Text></Tooltip>
        : (
          <Switch size="small" checked={!c.homeHidden} disabled={busy}
            checkedChildren="首页显示" unCheckedChildren="首页隐藏"
            onChange={(v) => setHomeHidden(c, !v)} />
        )),
    }]),
    {
      title: '排序',
      key: 'sort',
      width: 90,
      render: (_: unknown, c: Category) => (
        <Space size={0}>
          <Button type="text" size="small" icon={<ArrowUpOutlined />} disabled={busy} title="上移" onClick={() => move(c, -1)} />
          <Button type="text" size="small" icon={<ArrowDownOutlined />} disabled={busy} title="下移" onClick={() => move(c, 1)} />
        </Space>
      ),
    },
    {
      title: '操作',
      key: 'action',
      width: 110,
      render: (_: unknown, c: Category) => {
        // 三个动作各有前提:隐藏/还原只对**别人的**分类(租户看平台分类),
        // 删除只对**自己建的非内置**分类。平台侧现在 8 个全是内置 ——
        // 于是整列每一行都空着,读起来像坏了。**空就给「—」**,与审计「对象」列同一条约定
        // (2026-08-27:那次也是「类型说不可空、实际可空」导致的空格子)。
        const canHide = !c.own;
        const canRestore = !c.own && c.overridden;
        const canDelete = c.own && !c.builtin;
        // 空态**要说理由,不能只给一个「—」**。平台侧撤掉「来源」列之后,
        // 这里是唯一还能解释「为什么这一行没有按钮」的地方 ——
        // 内置分类接口层明确拒绝删除(「内置分类不可删除(可改名/排序)」),
        // 而隐藏只对「别人的分类」有意义(平台没有这个概念,`hidden` 只存在于租户覆盖表)。
        // 不说的话,运营会以为按钮没渲染出来(用户 2026-08-27 就是这么问的)。
        if (!canHide && !canRestore && !canDelete) {
          return (
            <Tooltip title={c.builtin
              ? '内置分类由平台预置,可改名与排序,但不可删除 —— 它是游戏同步时的默认落点。'
              : '这一行没有可执行的操作。'}>
              <Text type="secondary">{c.builtin ? '内置 · 不可删' : '—'}</Text>
            </Tooltip>
          );
        }
        return (
        <Space size={0}>
          {!c.own && (
            c.hidden ? (
              <Button type="text" size="small" icon={<EyeOutlined />} disabled={busy}
                title="在本站恢复显示" onClick={() => setHidden(c, false)} />
            ) : (
              <Popconfirm
                title="在本站隐藏该分类?"
                description={`该分类下的 ${counts[c.id] ?? 0} 款游戏将从本站消失 —— 玩家既看不到也无法下注(含已打开的页面)。随时可恢复,游戏的上架状态不会被改动。`}
                okText="确认隐藏"
                okButtonProps={{ danger: true }}
                onConfirm={() => setHidden(c, true)}
              >
                <Button type="text" size="small" icon={<EyeInvisibleOutlined />} disabled={busy} title="在本站隐藏" />
              </Popconfirm>
            )
          )}
          {!c.own && c.overridden && (
            <Popconfirm title="还原为平台设置?" description="本站的名称、排序与隐藏都会回退。" onConfirm={() => restore(c)}>
              <Button type="text" size="small" icon={<UndoOutlined />} disabled={busy} title="还原为平台设置" />
            </Popconfirm>
          )}
          {c.own && !c.builtin && (
            // 删一级走预演确认:名下场馆行、换场馆的游戏与前后价、拒绝项(PRD 2026-09-14 §3.4)。
            <DeleteWithPreview
              title={`删除分类「${c.label}」`}
              previewUrl={`/api/admin/game-categories/${c.id}`}
              deleteUrl={(digest) => `/api/admin/game-categories/${c.id}?digest=${encodeURIComponent(digest)}`}
              withTenant={isPlatform}
              onDone={onChanged}
              renderTrigger={(openPreview) => (
                <Button type="text" size="small" danger icon={<DeleteOutlined />} disabled={busy} title="删除" onClick={openPreview} />
              )}
            />
          )}
        </Space>
        );
      },
    },
  ];

  return (
    <Card size="small" title="分类管理" style={{ marginBottom: 16 }}
      extra={
        <Space.Compact>
          <Input size="small" placeholder="新分类名(可带 emoji)" maxLength={20} value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)} onPressEnter={create} style={{ width: 200 }} />
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={create} loading={busy}>新增</Button>
        </Space.Compact>
      }
    >
      {/* ── 竖向表格,不是横向胶囊(2026-08-27 用户拍板)────────────────────────
          改之前是 `<Space wrap>` 铺开的胶囊:每个分类是「名字 + 2~3 个标签 + 4 个按钮」,
          宽度随名字和标签变,换行之后**同一类信息不在同一列上** —— 想比较「哪几个玩家看不到」
          得逐个胶囊里找那枚标签。7 个分类就已经读不动了。
          表格的价值就是**列对齐**:一眼扫下来能比较,而不是逐个读。
          代价是比胶囊高一些(7 行约 350px)—— 平台侧已是独立页,无所谓;
          租户侧这张卡在游戏表上方,会把列表往下推一点,可接受(信息也更清楚了)。 */}
      <Table<Category>
        rowKey="id"
        size="small"
        pagination={false}
        dataSource={categories}
        // ── 二级分类:厂商(算出来)+ 自建(手工)────────────────────────────
        // **每一行都可展开,不看有没有二级**(2026-08-28 用户实机指出)。
        //
        // 上一版写的是「有二级才给箭头,否则点开是空的」—— 那条判据是在这个面板
        // **还只能看**的时候立的。它变成「新增二级」的入口之后,空态就不再是死胡同,
        // 而是入口本身:原创、加密指数这类没有厂商的分类反而**永远建不了二级**。
        // 判据的前提变了,判据本身没跟着改,这是这次缺陷的形状。
        expandable={{
          // 展开列 antd 默认宽度不在 columns 里,显式给 `COL.select` 并算进 scroll.x(同充值订单页)。
          columnWidth: COL.select,
          rowExpandable: () => true,
          expandedRowRender: (c) => (
            <SecondLevel
              parentId={c.id}
              vendorNodes={vendors[c.id] ?? []}
              overrides={vendorOverrides}
              images={vendorImages}
              subCats={subCats.filter((x) => x.parentCategoryId === c.id)}
              isPlatform={isPlatform}
              onChanged={onVendorChanged}
            />
          ),
        }}
        scroll={{ x: sumColumnWidths(categoryCols, COL.select) }}
        columns={categoryCols}
      />
    </Card>
  );
}

/**
 * 两张游戏表的**总宽 = 各列宽之和**(2026-09-07 补)。写成具名常量而不是内联算式,
 * 是为了让守卫拿它和列定义对账 —— 与充值订单页同一个做法。
 *
 * ── 改之前是什么样(实机量的)────────────────────────────────────────────
 * 平台表有三列**没写 width**(游戏 / 代码 / 说明),而 antd 的规则是
 * 「写死 width 的列固定不动,没写的列瓜分剩余空间」。1440 屏上内容区 1127px、
 * 其余列固定宽合计 1062px,剩 65px 给三列分 —— 实测各拿到 **79 / 30 / 29px**,
 * 于是「dice」竖着排成四行、「自定义胜率与赔率」竖着排成七行。
 * 表格不横滚(没给 `scroll.x`),所以它**挤而不是滚**,运营基本读不了。
 * 租户表同样两列没写(游戏 / 上架)—— 同一个缺陷类,同一批一起修。
 *
 * ── 宽度是量出来的,不是拍的 ──────────────────────────────────────────
 * (Pragmatic Play 那一页 20 行,取内容宽度的中位数 / 最大值;表头另算)
 *   游戏  内容中位 135 / 最大 261 → `COL_NAME`(180),长的截断 + 悬停看全
 *   代码  内容中位 149 / 最大 175 → `COL.shortId`(160),这一档本就是给短 ID 的
 *   说明  内容中位 91 / 最大 134  → 150(**档位里没有这一挡**,量出来的数,
 *                                   给 `COL_TEXT`(240)会白占一百多)
 *   上架  内容只要 67,而**表头「上架(对用户展示)」要 157** —— 这一列由表头定宽,
 *         按内容给会让表头折成两行
 * 复选框列是 antd 自动生成的,`rowSelection.columnWidth` 显式给 48(默认 32 会贴住右邻列),
 * 且**必须算进 `scroll.x`**。
 *
 * 两张表在 1440 屏上都会横滚(1618 / 1168 > 1127)——**这是 2026-08-24 PO 定的口径**:
 * 「不刻意隐藏列,放不下就给横向滚动条」,不许为了「同屏等宽」去撤列。
 */
const PLATFORM_TABLE_X = COL.select + 160 + COL_NAME + 90 + 200 + 170 + 150 + 150
  + COL.shortId + 150 + COL.ops(2);
// 2026-09-07(战役 T03):租户表多了「投注系数」一列(`COL.tag`)。
// 2026-09-08(PO):租户表也加「代码」一列(`COL.shortId`,与平台表同一档)。
// 2026-09-20:多了「首页主推」一列(150:开关 + 序号输入)。
const TENANT_TABLE_X = COL.select + 160 + COL_NAME + COL.shortId + 90 + 170 + 150 + 90 + COL.tag + COL.tag + 150 + 160;

/**
 * 有效投注系数那一格 —— **只读**(PRD `2026-09-08-turnover-coef-by-venue` §3.5,D-6)。
 *
 * ⚠️ **2026-09-09 起这里点不动了。** 系数改成「场馆行价 + 逐游戏例外」两层之后,
 * 改它的地方**只有**场馆页(`/admin/venues`):同一个数两处可改,两处必然显示得不一样,
 * 而这一列的价值是**查**(在游戏上下文里看到这款算多少流水),不是**改**。
 *
 * 显示的是**生效值**(例外 → 行价 → 100%,未归属为 0),由服务端算好给
 * (`api/admin/turnover-coef?codes=`)—— 页面按 `byVenue` 自己拼一遍的形态是
 * 后台显示一套、计提按另一套,而两处代码单看都对。
 *
 * 上一版这里是一个「改」按钮 + 一个二次确认弹窗,连同 `saveCoef` 一起随本单删除:
 * 留着的话运营在两处改同一个数,场馆页配的行价会被逐游戏例外悄悄覆盖。
 */
function CoefCell({ bps, loading }: { bps: number | undefined; loading: boolean }) {
  // 恒定渲染一个元素:一格里元素个数随数据变 = 行高逐行不同(admin-design)。
  if (loading || bps === undefined) return <Text type="secondary">…</Text>;
  if (bps === COEF_FULL_BPS) return <Text type="secondary">100%</Text>;
  return <Tag color={bps === 0 ? 'red' : 'orange'} style={{ marginInlineEnd: 0 }}>{bps / 100}%</Tag>;
}

/**
 * 服务端分页 + 服务端筛选的取数(2026-08-14)。**平台侧与租户侧共用这一个** ——
 * 两边各写一遍的话,必然出现「一边翻页带上了搜索词、另一边没带」这种只有实测才看得见的漂移。
 *
 * 千款游戏时这一页原来把 1025 行一次全渲染(布局 186ms),而运营一屏只看得下十几行。
 */
function usePagedGames<T>(endpoint: string, enabled: boolean) {
  const { message } = App.useApp();
  const [items, setItems] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<string, number>>({});
  // 「玩家真能看到几款」——只有租户侧的接口给,平台目录没有「上架」这回事。
  const [visibleCounts, setVisibleCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(ADMIN_PAGE_SIZE);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('all');
  const [status, setStatus] = useState<AdminGameStatus>('all');
  // 一级(来源)/ 二级(厂商)。2026-08-28 用户要求平台游戏库也能分级筛 ——
  // 那一页在此之前**一个筛选框都没有**:2366 款、119 页,找一款只能一页页点。
  const [source, setSource] = useState('all');
  const [provider, setProvider] = useState('all');
  /** 游戏自身状态(2026-08-28 P1)。默认「全部」——但异常的那几行才是运营要看的,
   *  所以概况条单独给一格,一眼看得到有没有异常。 */
  const [state, setState] = useState<GameStateFilter>('all');
  const [stCounts, setStCounts] = useState<Record<'ok' | 'maintenance' | 'suspected' | 'delisted' | 'disabled', number>>({ ok: 0, maintenance: 0, suspected: 0, delisted: 0, disabled: 0 });
  /** 游戏码 → 自建二级 id。**整张 map**,不按页切 —— 按页切的话跨页勾选的回显会缺一半。 */
  const [subCatByGame, setSubCatByGame] = useState<Record<string, string>>({});
  const [srcCounts, setSrcCounts] = useState<Record<string, Counts>>({});
  const [provCounts, setProvCounts] = useState<Record<string, Counts>>({});
  /** 二级分类筛选。取值 = 自建二级 id 或 `v:厂商key`(口径在 adminGameListSpec.sub)。 */
  const [sub, setSub] = useState('all');
  const [subCnts, setSubCnts] = useState<Record<string, Counts>>({});

  const load = useCallback(async () => {
    // **不是当前这一侧就不发请求。** 两个 hook 都无条件挂的话,租户侧会去请求平台目录接口
    // 并被 403 挡回来,页面顶部弹一条运营看不懂的红色「无权限」——
    // 2026-08-14 实机当场撞到,而 typecheck / 单测 / 接口自测全绿(每一处单看都对)。
    if (!enabled) return;
    setLoading(true);
    try {
      const sp = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (q.trim()) sp.set('q', q.trim());
      if (category !== 'all') sp.set('category', category);
      if (source !== 'all') sp.set('source', source);
      if (provider !== 'all') sp.set('provider', provider);
      if (state !== 'all') sp.set('state', state);
      if (sub !== 'all') sp.set('sub', sub);
      if (status !== 'all') sp.set('status', status);
      const res = await fetch(`${endpoint}?${sp}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setItems(json.data.games ?? []);
      setTotal(json.data.total ?? 0);
      setCounts(json.data.categoryCounts ?? {});
      setVisibleCounts(json.data.visibleCategoryCounts ?? {});
      // 租户侧接口不回这两轴 —— 置空即可,渲染方按「空就不出这个下拉」处理。
      setSrcCounts(json.data.sourceCounts ?? {});
      setProvCounts(json.data.providerCounts ?? {});
      setStCounts(json.data.stateCounts ?? { ok: 0, maintenance: 0, suspected: 0, delisted: 0, disabled: 0 });
      setSubCatByGame(json.data.subCatByGame ?? {});
      setSubCnts(json.data.subCounts ?? {});
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [enabled, endpoint, page, pageSize, q, category, source, provider, state, sub, status, message]);

  useEffect(() => { void load(); }, [load]);

  // 改筛选条件要回到第 1 页 —— 否则运营在第 8 页上搜一个词,命中只有 3 条,
  // 页面会显示「没有数据」而他并不知道自己还停在第 8 页。
  const reset = <V,>(set: (v: V) => void) => (v: V) => { set(v); setPage(1); };

  return {
    items, total, counts, visibleCounts, srcCounts, provCounts, stCounts, subCatByGame, subCnts, loading, load,
    page, pageSize, setPage, setPageSize,
    q, setQ: reset(setQ), category, setCategory: reset(setCategory), status, setStatus: reset(setStatus),
    source,
    // 换一级要把**整根合并轴**清掉(厂商 + 自建二级两组)。不清的话「EliteHubz + REDT」
    // 换成「Cryptogame」之后,轴仍钉在 REDT,命中恒为 0 —— 页面显示「没有数据」,
    // 而运营看到的两个下拉各自都合理。2026-09-07 合并轴后 `sub` 也要一起清:
    // 自建二级挂在**一级分类**下,换了来源同样可能一个都命不中。
    setSource: (v: string) => { setSource(v); setProvider('all'); setSub('all'); setPage(1); },
    provider, setProvider: reset(setProvider),
    state, setState: reset(setState),
    sub, setSub: reset(setSub),
    /** 合并轴(厂商 / 二级)——单选控件,口径在 `adminGameListSpec.vendorAxis*`。 */
    vendorAxis: vendorAxisValue({ provider, sub }),
    setVendorAxis: (v: string) => {
      const a = vendorAxisApply(v);
      // **两个都设**:另一维必须显式回到 all,否则上一次的选择残留着筛,而控件只显示一个值。
      setProvider(a.provider); setSub(a.sub); setPage(1);
    },
  };
}

export function GamesClient({ isPlatform, section = 'all', providerStates = {}, currencyGates = {} }: {
  isPlatform: boolean;
  /**
   * 各供应商此刻的连接四态(`providerConsole.providerStatesMap`,由两侧的 page.tsx 在服务端算好传进来)。
   * 用来在游戏库里整批标「供应商未启用」并挡住新上架 —— **与玩家端故意不同**(PRD §3.5):
   * 玩家端按原因遮罩或消失,后台里那些游戏**仍然看得见**,运营要在开启之前先把上架清单配好;
   * 隐藏会让人以为数据丢了。别在「统一」时把这一侧也藏掉。
   */
  providerStates?: Record<string, IntegrationState>;
  /**
   * 厂牌币种闸(T15,`providerVendors.currencyGates`,同样由 page.tsx 在服务端算好传进来)。
   *
   * 与 `providerStates` 同一形态、同一理由:不支持本站结算币种的厂牌,游戏**仍然看得见**,
   * 只是灰掉 + 说明 + 开关点不动。**空对象 = 不受管**(平台侧那一页不传它 ——
   * 平台管的是「这款游戏存不存在、启不启用」,币种能不能上架是租户上架页的事)。
   *
   * ⚠️ 判定必须走 `vendorCurrencyState`,别在这里照着 `gates.vendors[x] === false` 自己写一遍 ——
   * 那样会把「清单里没有这家」(判不出来,要放行)写成「不支持」(要拦),
   * 而两者在页面上长得一模一样,只有玩家上架不了才看得出来。
   */
  currencyGates?: CurrencyGates;
  /**
   * **平台侧把这一页拆成两个地址**(2026-08-27 用户拍板):
   *   `library`(游戏库,`/platform/games`)· `categories`(分类管理,`/platform/game-categories`)
   *
   * 拆的理由与租户详情那次同一条:两段的**阅读频率与修改频率**差一个数量级 ——
   * 分类是上线时配一次的东西(7 个),游戏库是每天翻的(2366 款、服务端分页)。
   * 挤在一页时,运营每次进来都要先滑过一整块不会动的分类卡。
   *
   * 用 `section` prop 拆而不是复制组件:**操作员/角色**已经是这个先例
   * (`OperatorsClient section="roles"`)。复制一份的话,分类卡改一次要改两处,必漂。
   *
   * 2026-08-28 起**租户侧也这么拆**(`/admin/games` + `/admin/game-categories`)。
   * `all` 现在没有页面在用了 —— 留着是因为它是这个 prop 的自然缺省值,
   * 删掉会让「不传 section」变成编译错误,而那不是它该有的行为。
   */
  section?: 'all' | 'library' | 'categories';
}) {
  const { message, modal } = App.useApp();
  // 币种闸的整行观感取主题令牌(见下方 onRow)——页面不裸写色值。
  const { token } = theme.useToken();
  const [categories, setCategories] = useState<Category[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [catBusy, setCatBusy] = useState(false);

  // 两侧的数据源不同(平台看全平台目录,租户看自己的上架状态),但分页/筛选口径同一份。
  const platform = usePagedGames<CatalogGame>('/api/admin/games/catalog', isPlatform);
  const tenant = usePagedGames<TenantGame>('/api/admin/games', !isPlatform);
  const view = isPlatform ? platform : tenant;
  const rows = view.items as (CatalogGame | TenantGame)[];
  const load = view.load;
  const loading = view.loading;

  /** 二级分类(= 厂商)。**成员关系算出来的**,所以每次分类归属变了都要重取。 */
  const [vendors, setVendors] = useState<Record<string, VendorNode[]>>({});
  const [vendorOverrides, setVendorOverrides] = useState<Array<{ vendorKey: string; label: string | null; sortOrder: number | null; hidden: boolean }>>([]);
  const [vendorImages, setVendorImages] = useState<VendorImages>({ tenantImages: {} });
  const [subCats, setSubCats] = useState<Array<{ id: string; label: string; sortOrder: number; tenantId: string | null; count: number; parentCategoryId: string }>>([]);
  const loadSubCats = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/game-subcategories');
      const json = await res.json();
      if (json.ok) setSubCats(json.data.subCategories ?? []);
    } catch { /* 取不到就没有自建二级那一段,不打扰 */ }
  }, []);
  useEffect(() => { void loadSubCats(); }, [loadSubCats]);

  const loadVendors = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/game-vendors');
      const json = await res.json();
      if (json.ok) {
        setVendors(json.data.tree ?? {}); setVendorOverrides(json.data.overrides ?? []);
        setVendorImages({ tenantImages: json.data.tenantImages ?? {} });
      }
    } catch { /* 取不到就不展开二级,不打扰 */ }
  }, []);
  useEffect(() => { void loadVendors(); }, [loadVendors]);

  /**
   * 有效投注系数(战役 T03;2026-09-09 改只读 + 改成**生效值**)。
   *
   * 这一列显示的是「这款游戏此刻算多少流水」= 例外 → 行价 → 100%(未归属 0)。
   * 取哪一档取决于**它归哪一行**,那是一次查库 —— 所以由服务端算好给,
   * 页面**不按 `byVenue` 自己拼第二份口径**(拼错的形态是后台显示一套、计提按另一套)。
   *
   * ⚠️ **按本页可见的那几个码取,不整份算**:全目录逐款解析归属是「生效值总览」页的
   * 量级(三千多款 × 3 条查询),而这一页每翻一页都要打开。翻页/换筛选时重取,
   * 所以这一列跟着当前这一页走。
   *
   * 平台侧没有这一列(系数是租户配置),所以 `!isPlatform` 才取。
   */
  const [coefEff, setCoefEff] = useState<Record<string, number>>({});
  const [coefItems, setCoefItems] = useState<Array<{ code: string; name: string | null; bps: number }>>([]);
  const [coefTotal, setCoefTotal] = useState(0);
  const [coefLoading, setCoefLoading] = useState(false);
  /** 本页可见的那几个码 —— 生效值按它取。`join` 之后当依赖,翻页/换筛选才重取。 */
  const pageCodes = useMemo(() => (isPlatform ? [] : tenant.items.map((g) => g.code)), [isPlatform, tenant.items]);
  const pageCodesKey = pageCodes.join(',');
  useEffect(() => {
    if (isPlatform) return;
    let alive = true;
    setCoefLoading(true);
    // `codes` 为空也要问一次:例外清单与「共 N 款」不依赖本页有没有行。
    fetch(`/api/admin/turnover-coef?codes=${encodeURIComponent(pageCodesKey)}`)
      .then((r) => r.json())
      .then((json) => {
        if (!alive || !json.ok) return;
        setCoefEff(json.data.effective ?? {});
        setCoefItems(json.data.items ?? []);
        setCoefTotal(json.data.catalogTotal ?? 0);
      })
      .catch(() => { /* 取不到就显示「…」,不打扰 —— 这一列是只读的查,不挡任何动作 */ })
      .finally(() => { if (alive) setCoefLoading(false); });
    return () => { alive = false; };
  }, [isPlatform, pageCodesKey]);

  const loadCategories = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/game-categories');
      const json = await res.json();
      if (json.ok) setCategories(json.data.categories);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { loadCategories(); }, [loadCategories]);

  // 分类筛选项**来自分类注册表**,不写死分类名 —— 写死了运营新建的私有分类就永远筛不到。
  //
  // 2026-08-14:计数改由**服务端按全集算**。改服务端分页之后,再拿当前这一页去数
  // 就会写成「老虎机(20)」而实际有 257 款 —— 与玩家端左树那条是同一个缺陷类。
  const catOptions = useMemo(() => {
    const list = [...categories]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label))
      .map((c) => ({ value: c.id, label: c.label, count: view.counts[c.id] ?? 0 }));
    // 注册表里没有的(内置分类等)按服务端计数补齐,保证每一款都能被某个选项选中。
    for (const [id, n] of Object.entries(view.counts)) {
      if (!list.some((o) => o.value === id)) list.push({ value: id, label: id || '未分类', count: n });
    }
    // 「全部分类」的数 = **本轴各项之和**,不是整份目录的量。
    // 写 `catalogTotal` 的话,筛了来源之后会出现「老虎机(1820)… 全部分类(2366)」——
    // 每一项都收窄了、唯独总数没有,读起来像少了 546 款没归类(实机撞到)。
    const sum = list.reduce((a, o) => a + o.count, 0);
    return [{ value: 'all', label: '全部分类', count: sum }, ...list];
  }, [categories, view.counts]);

  /** 按当前筛选批量上/下架(2026-08-17,EliteHubz 批二:2342 款逐个点开关不是入口是惩罚)。
   *  作用范围 = 列表页此刻的筛选命中全集(服务端与列表共用 `matchesAdminQuery`,所见即所动);
   *  确认弹窗回显命中数,完成后把「动了/跳过未授权/本就如此」三个数摆给运营 —— 静默是最坏形态。 */
  /** 两种作用域共用的执行层。`scope` 是**判别式**,不是可选提示 —— 见接口头注释。 */
  async function execBulkPublish(
    publish: boolean,
    body: Record<string, unknown>,
  ): Promise<void> {
    const res = await fetch('/api/admin/games/bulk', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: publish ? 'publish' : 'unpublish', ...body }),
    });
    const json = await res.json();
    if (!json.ok) { message.error(json.error || '批量操作失败'); return; }
    const d = json.data as {
      matched: number; changed: number; skippedBlocked: number; skippedProviderOff: number; alreadyInState: number; unknown: number;
    };
    message.success(
      `${publish ? '已上架' : '已下架'} ${d.changed} 款`
      // 「跳过未授权」这一句在**勾选模式下更要紧**:租户列表默认不筛授权状态,
      // 勾一屏很容易带上未授权的,不说的话运营会以为那几款上架失败了。
      + (d.skippedBlocked ? ` · 跳过未授权 ${d.skippedBlocked} 款` : '')
      + (d.skippedProviderOff ? ` · 跳过${PROVIDER_NOT_ENABLED_TAG} ${d.skippedProviderOff} 款` : '')
      + (d.alreadyInState ? ` · ${d.alreadyInState} 款本就如此` : '')
      + (d.unknown ? ` · 跳过 ${d.unknown} 款目录里没有的` : ''),
    );
    await load();
  }

  /** 作用域一:**当前筛选的命中全集**(含所有分页)。一句话圈一大片。 */
  async function bulkPublish(publish: boolean) {
    modal.confirm({
      title: publish ? '批量上架筛选结果?' : '批量下架筛选结果?',
      // **说清是「筛选结果」不是「勾选」**:两个入口并存之后,标题里那半句是
      // 运营区分自己按了哪一个的唯一依据。
      content: `作用于当前筛选命中的全部 ${view.total} 款(含所有分页,不只是勾选的)。${publish ? '未被平台授权的会跳过并计数。' : ''}`,
      okText: publish ? '全部上架' : '全部下架',
      okButtonProps: publish ? {} : { danger: true },
      // ⚠️ **筛选框有几维就传几维**(2026-08-29 补齐后四维)。此前只传前三维,
      // 于是筛了厂商之后点这个按钮:确认框写着「命中 399 款」、实际动了 2361 款。
      // 少传一维不会报错,只会静默多动一批,而运营是照着那个数字按的。
      onOk: () => execBulkPublish(publish, {
        scope: 'filter',
        q: view.q || undefined,
        category: view.category === 'all' ? undefined : view.category,
        status: view.status,
        source: view.source === 'all' ? undefined : view.source,
        provider: view.provider === 'all' ? undefined : view.provider,
        state: view.state === 'all' ? undefined : view.state,
        sub: view.sub === 'all' ? undefined : view.sub,
      }),
    });
  }

  /** 作用域二:**勾出来的那些**(2026-08-29 用户要求)。筛不出来的组合靠它。 */
  function confirmPublishPicked(publish: boolean) {
    const codes = [...picked];
    modal.confirm({
      title: publish ? `上架勾选的 ${codes.length} 款?` : `下架勾选的 ${codes.length} 款?`,
      content: (
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          只作用于<b>你勾选的这 {codes.length} 款</b>(含不在当前页的)—— 与上面那个
          「批量{publish ? '上架' : '下架'}筛选结果」不是同一件事。
          {publish ? ' 其中未被平台授权的会跳过并计数。' : ''}
        </Typography.Paragraph>
      ),
      okText: publish ? '确认上架' : '确认下架',
      okButtonProps: publish ? {} : { danger: true },
      async onOk() {
        setAssigning(true);
        try {
          // **游戏码在这一刻定死**(用上面快照的 codes,不是渲染时的 picked)——
          // antd 的 confirm 是命令式的,onOk 闭包读 state 会拿到弹出那一刻的值,
          // 本文件的 `reason` 已经为这件事栽过一次(那次是用 ref 兜的)。
          await execBulkPublish(publish, { scope: 'selection', gameCodes: codes });
          setPicked([]);
        } finally { setAssigning(false); }
      },
    });
  }

  /** 确认 / 撤销退市(2026-08-28 P3)。**只有人能按** —— 自动判定到「疑似」为止。 */
  async function setDelisted(codes: string[], delisted: boolean) {
    setAssigning(true);
    try {
      const res = await fetch('/api/admin/games/delist', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gameCodes: codes, delisted }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      const d = json.data as { changed: number; already: number; stillListed: number };
      message.success(
        `${delisted ? '已确认退市' : '已撤销退市'} ${d.changed} 款`
        + (d.already ? ` · ${d.already} 款本就如此` : '')
        // 这一句不能省:被跳过的那几款对方清单里还有,标了也会被下一轮同步顶回来。
        + (d.stillListed ? ` · 跳过 ${d.stillListed} 款(对方清单里还有)` : ''),
      );
      setPicked([]);
      await load();
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
    finally { setAssigning(false); }
  }
  function confirmDelist(codes: string[], name?: string) {
    modal.confirm({
      title: name ? `确认「${name}」已退市?` : `确认这 ${codes.length} 款已退市?`,
      content: (
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          确认后这些游戏对玩家<b>整卡消失</b>(不再是遮罩),表示它们被供应商永久下线。
          租户的上架配置<b>保留不动</b> —— 若判断有误,点「撤销退市」即可原样恢复。
          请先与供应商核实过再按。
        </Typography.Paragraph>
      ),
      okText: '确认退市', okButtonProps: { danger: true },
      onOk: () => setDelisted(codes, true),
    });
  }

  /** 平台停用 / 启用(2026-08-28 P2)。与批量归类共用同一份勾选;单款 = 长度 1 的数组。 */
  const [reason, setReason] = useState<string | undefined>(undefined);
  // antd 的 `modal.confirm` 是命令式的:它 onOk 时闭包里的 `reason` 还是弹出那一刻的值。
  // 用 ref 同步一份,否则「选了原因」永远读不到(表现是必填校验恒不通过)。
  const reasonRef = useRef<string | undefined>(undefined);
  useEffect(() => { reasonRef.current = reason; }, [reason]);
  async function setEnabled(codes: string[], enabled: boolean, why?: string) {
    setAssigning(true);
    try {
      const res = await fetch('/api/admin/games/enabled', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gameCodes: codes, enabled, reason: enabled ? undefined : why }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      const d = json.data as { changed: number; already: number; unknown: number };
      message.success(
        `${enabled ? '已启用' : '已停用'} ${d.changed} 款`
        + (d.already ? ` · ${d.already} 款本就如此` : '')
        + (d.unknown ? ` · 跳过 ${d.unknown} 款(自研或不在三方目录)` : ''),
      );
      setPicked([]); setReason(undefined);
      await load();
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
    finally { setAssigning(false); }
  }
  function confirmDisable(codes: string[], name?: string) {
    modal.confirm({
      title: name ? `停用「${name}」?` : `停用选中的 ${codes.length} 款游戏?`,
      // **必须说清影响面**:这是平台级动作,一关就是全部租户 —— 不说的话运营会当成
      // 「先关着看看」,而实际上所有站点的玩家当场就打不开了。
      content: (
        <div>
          <Typography.Paragraph>
            {/* 玩家端形态**按原因分流**(2026-08-29 用户拍板),弹窗必须把两种结果都说清 ——
                只说「看不到」的话,选了「上游维护」的运营会去玩家端找一张不存在的空位。 */}
            停用后这款游戏对<b>全部租户</b>的玩家生效:原因选<b>「上游维护」</b>时,
            玩家端显示<b>「维护中」遮罩卡</b>(看得见、点不进去);选其他原因则<b>整卡消失</b>。
            两种情况都打不开游戏。租户的上架状态<b>不受影响</b> —— 重新启用后会原样回到玩家面前。
          </Typography.Paragraph>
          <Select
            style={{ width: '100%' }} placeholder="选择停用原因(必填)"
            onChange={(v: string) => setReason(v)}
            // 分流的结果直接标在选项上 —— 运营选的时候就看到,不用回头翻说明。
            options={DISABLE_REASONS.map((r) => ({
              value: r.key,
              label: r.key === 'maintenance' ? `${r.label}(玩家端显示维护遮罩)` : `${r.label}(玩家端整卡消失)`,
            }))}
          />
        </div>
      ),
      okText: '确认停用',
      okButtonProps: { danger: true },
      // 原因是必填的,但 antd 的 confirm 拿不到「确定时的最新 state」——
      // 用 ref 兜住:没选原因时不关弹窗、给一句提示,而不是静默停用成「未填原因」。
      onOk: () => new Promise<void>((resolve, reject) => {
        const why = reasonRef.current;
        if (!why) { message.warning('请先选择停用原因'); reject(); return; }
        void setEnabled(codes, false, why).then(resolve);
      }),
      onCancel: () => setReason(undefined),
    });
  }

  /** 批量指派到自建二级(2026-08-28)。与「批量归类」共用同一份勾选。 */
  /**
   * 批量指派(2026-08-28 第三版:两个级联选择框,用户拍板)。
   *
   * ── 执行层与确认层分开 ────────────────────────────────────────────────
   * 「一级 + 二级」要在**一次确认里连做两件事**(先归一级、再进二级)。
   * 执行函数不带确认与 toast,只干活、返回一句可拼接的结果 ——
   * 确认层拼两句发一条 toast。合在一起的话,选了两级会弹两个确认框。
   *
   * ⚠️ 执行函数**收显式参数**:从控件分发时读 state 会拿到闭包里的旧值
   * (本文件 `reason` 已栽过一次,那次是用 ref 兜的)。
   */
  async function execAssignCategory(categoryId: string): Promise<string> {
    const label = categories.find((c) => c.id === categoryId)?.label ?? categoryId;
    const res = await fetch('/api/admin/games/category/bulk', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ gameCodes: picked, categoryId }),
    });
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || '归类失败');
    const d = json.data as {
      changed: number; alreadyInCategory: number; unknown: number; subCatCleared: number;
      venueRealigned?: number; venueRealignFailed?: number;
    };
    return `已归到「${label}」${d.changed} 款`
      + (d.alreadyInCategory ? ` · ${d.alreadyInCategory} 款本就在此分类` : '')
      // 二级跟着一级走:换了一级,原来那个二级(挂在别的一级下)就失效了。
      // **删了几条必须说出来**,否则运营只会看到二级列莫名其妙空了。
      + (d.subCatCleared ? ` · ${d.subCatCleared} 款原来的二级不属于新分类,已一并移出` : '')
      // 场馆行的一级同理(战役 T06):它决定这些游戏按哪一行计价。
      // **失败那半更要说** —— 没对上的那几款会继续未归属,而那是完全静默的。
      + (d.venueRealigned ? ` · 已把 ${d.venueRealigned} 行场馆的一级跟着对齐` : '')
      + (d.venueRealignFailed ? ` · ⚠️ 有 ${d.venueRealignFailed} 行场馆没能对齐(那几款会暂时未归属:不返水、打码 0%、经验也不涨)` : '')
      + (d.unknown ? ` · 跳过 ${d.unknown} 款目录里没有的` : '');
  }

  async function execAssignSubCat(subId: string | null): Promise<string> {
    const label = subId ? (subCats.find((x) => x.id === subId)?.label ?? subId) : '';
    const res = await fetch('/api/admin/game-subcategories/members', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subCategoryId: subId, gameCodes: picked }),
    });
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || '指派失败');
    const d = json.data as { matched: number; moved: number; unknown: number; wrongParent: number };
    return (subId ? `已进二级「${label}」${d.matched} 款` : `已移出二级 ${d.matched} 款`)
      + (d.moved ? ` · 其中 ${d.moved} 款从别的二级移过来` : '')
      // 跳过的原因要说清楚,只报「成功 3 款」会被读成接口出错。
      + (d.wrongParent ? ` · 跳过 ${d.wrongParent} 款不在该二级所属的一级分类下` : '')
      + (d.unknown ? ` · 跳过 ${d.unknown} 款目录里没有的` : '');
  }

  /** 平台侧「指派」按钮:一级必选、二级可选,一次确认、连做两步。 */
  function confirmAssign(categoryId: string, subId?: string) {
    const catLabel = categories.find((c) => c.id === categoryId)?.label ?? categoryId;
    const subLabel = subId ? (subCats.find((x) => x.id === subId)?.label ?? subId) : null;
    modal.confirm({
      title: subLabel
        ? `把选中的 ${picked.length} 款指派到「${catLabel} · ${subLabel}」?`
        : `把选中的 ${picked.length} 款归类到「${catLabel}」?`,
      content: (
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          {/* 一级分类写的东西**两侧不同**,说错就是让人以为自己改的是别人的:
              平台写全平台默认值,租户写的是**本站覆盖**(只影响自己的玩家)。 */}
          {isPlatform
            ? '一级分类是全平台默认值;已自行覆盖分类的租户不受影响。'
            : '一级分类写的是本站覆盖 —— 只影响你自己的玩家,平台的默认分类不动。'}
          {subLabel
            // **说「顶掉」不说「加入」**:一款游戏同一侧只属于一个二级,
            // 说成加入,运营会以为是叠加,而实际会把原来的归属改掉。
            ? ' 同时放进所选二级 —— 已在别的二级里的会被移过来。'
            // 旧文案是「二级归属保持不变」—— 那正是这次修掉的缺陷:
            // 二级挂在一级下面,换了一级还留着原来的二级,界面会显示
            // 「原创 / 测试彩票」,而测试彩票在彩票下面(计费也按它算)。
            : ' 原来的二级若不属于新分类,会一并移出。'}
        </Typography.Paragraph>
      ),
      okText: '确认指派',
      async onOk() {
        setAssigning(true);
        try {
          const parts = [await execAssignCategory(categoryId)];
          if (subId) parts.push(await execAssignSubCat(subId));
          message.success(parts.join(';'));
          setPicked([]); setBulkCat(undefined); setBulkSub(undefined);
          await load(); await loadCategories(); await loadSubCats();
        } catch (e) { message.error(e instanceof Error ? e.message : '指派失败'); }
        finally { setAssigning(false); }
      },
    });
  }

  /** 只动二级(租户侧下拉 + 两侧的「移出二级」)。`null` = 移出。 */
  function confirmAssignSub(subId: string | null) {
    const label = subId ? (subCats.find((x) => x.id === subId)?.label ?? subId) : '';
    modal.confirm({
      title: subId ? `把选中的 ${picked.length} 款放进二级「${label}」?` : `把选中的 ${picked.length} 款移出二级分类?`,
      content: subId
        ? '一款游戏同一侧只属于一个二级 —— 已在别的二级里的会被移过来。游戏的一级分类与厂商不受影响;不在该二级所属一级分类下的游戏会被跳过。'
        // 「移出二级」回答的是「这个按钮是干什么的」:撤销之前的手工指派。
        : '移出后这些游戏不再属于任何自建二级,回到只按「一级分类 + 厂商」归档的状态。给二级单独配过的返水费率对它们随之失效(落回厂商/一级档)。',
      okText: '确认',
      async onOk() {
        setAssigning(true);
        try {
          message.success(await execAssignSubCat(subId));
          setPicked([]); setBulkSub(undefined);
          await load(); await loadSubCats();
        } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
        finally { setAssigning(false); }
      },
    });
  }

  /** 平台游戏库勾选的游戏码(2026-08-28)。**跨页保留**——目录 2366 款、119 页,
   *  勾选只在当前页有效的话,「把 Red Tiger 那 399 款归到老虎机」永远做不完。
   *  antd 靠 `preserveSelectedRowKeys` 记住不在当前 dataSource 里的 key。 */
  const [picked, setPicked] = useState<string[]>([]);
  /** 级联的两个选择框:一级必选,二级随一级过滤。 */
  const [bulkCat, setBulkCat] = useState<string | undefined>(undefined);
  const [bulkSub, setBulkSub] = useState<string | undefined>(undefined);
  const [assigning, setAssigning] = useState(false);

  // **换筛选条件就清空勾选**。不清的话:筛 Red Tiger 勾了 20 款 → 改筛 JILI →
  // 那 20 款仍在选中集里但一行都看不见,一按指派就动了屏幕上没有的游戏。
  // 翻页不属于「换条件」,所以跨页保留不受影响(页码不在依赖里)。
  //
  // ⚠️ **筛选有几维,这里就要有几维**(2026-08-29 补上 state 与 status)。
  // 第一版漏了这两个 —— 筛「疑似退市」勾一批、切回「正常」,那批勾选还活着,
  // 一按「停用」动的正是屏幕上看不见的游戏,而停用/退市恰恰是这一页最重的操作。
  useEffect(() => { setPicked([]); }, [view.q, view.category, view.source, view.provider, view.state, view.sub, view.status]);

  const srcItems = useMemo(
    () => Object.entries(view.srcCounts).sort((a, b) => b[1].total - a[1].total),
    [view.srcCounts],
  );
  const provItems = useMemo(
    () => Object.entries(view.provCounts).sort((a, b) => b[1].total - a[1].total),
    [view.provCounts],
  );
  /** 合并轴(厂商 / 二级)的选项。口径单源在 `adminGameListSpec`,这里只负责渲染。 */
  const vendorAxis = useMemo(
    () => vendorAxisOptions(view.provCounts, view.subCnts, subCats),
    [view.provCounts, view.subCnts, subCats],
  );

  /** 概况条里「按分类」那一行。复用 `catOptions` —— 它已经把**名字**和**按全集算的计数**
   *  都备好了。另起一套聚合的话,会重演授权 Tab 那次:聚合只回 id,前端拿当前页的行去查名字,
   *  而默认筛选下一行都没有,概况条里显示的是 cuid。 */
  const catSummaryItems = useMemo<[string, Counts][]>(
    () => catOptions
      .filter((o) => o.value !== 'all' && o.count > 0)
      .sort((a, b) => b.count - a.count)
      .map((o) => [o.label, { total: o.count, denied: 0 }]),
    [catOptions],
  );

  /** 概况条的一行。`denied > 0` 才出那半句 —— 平台目录没有授权这回事,恒为 0。 */
  const summaryLine = (items: [string, Counts][], label?: (k: string) => string) =>
    items.length === 0
      ? <Text type="secondary">—</Text>
      : (
        <Space size={6} wrap>
          {items.map(([k, c]) => (
            <Tag key={k} color={c.denied > 0 ? 'orange' : undefined} style={{ marginInlineEnd: 0 }}>
              {label ? label(k) : k} {c.total} 款{c.denied > 0 ? ` · 未授权 ${c.denied}` : ''}
            </Tag>
          ))}
        </Space>
      );

  /**
   * 列表卡片里那一行筛选。**两侧共用**,租户侧多一个上架状态。
   *
   * ⚠️ **必须以 `{Filters({...})}` 函数调用的方式用,不许写成 `<Filters />`**(2026-08-29 修)。
   * 它定义在组件体内,写成 JSX 的话每次父组件重渲染都是一个**新的组件类型**,
   * React 会整块卸载重挂 —— 勾选任何一行都会触发父渲染,于是搜索框里打了一半的字
   * 就被重挂清掉了。函数调用没有组件边界,子树与父同生命周期,状态全保留。
   * (它内部没有任何 hook,函数调用是安全的;要加 hook 就得提升成顶层组件并把依赖改成 props。)
   */
  function Filters({ withStatus, withState, flush }: { withStatus: boolean; withState?: boolean; flush?: boolean }) {
    // 刷新挂在这一行最右端,下面那张表不再单独占一行放它(2026-09-30,见 `RefreshButton`)。
    // 同处一行时筛选块自带的下边距去掉,由外层那一行出 —— 与 `flush` 同一个理由。
    return (
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: flush ? 0 : 12 }}>
      {/* `flush`:与别的东西同处一行时把自带的下边距去掉 —— 留着的话
          flex 行里两块的基线会差 12px,肉眼就是「没对齐」。 */}
      <Space wrap>
        <Input.Search
          allowClear placeholder="搜游戏名或代码" style={{ width: 320 }}
          defaultValue={view.q} onSearch={view.setQ}
        />
        {/* 顺序按用户 2026-08-28 拍板:**品类 → 厂商 → 来源**(来源 2026-09-07 起只在平台侧)。
            来源仍然收窄厂商的选项(`providerCounts` 保留一级条件),只是控件排在后面。 */}
        <Select
          value={view.category} onChange={view.setCategory} style={{ width: 200 }}
          options={catOptions.map((o) => ({ value: o.value, label: `${o.label}(${o.count})` }))}
        />
        {/* 状态筛选(2026-08-28 P1)。「只看异常」排在最前 —— 这一页 2366 行,
            有信息量的是例外(与「游戏授权默认只看未授权」同一条判断)。 */}
        {withState && (
          <Select
            value={view.state} onChange={(v) => view.setState(v as GameStateFilter)} style={{ width: 150 }}
            options={[
              { value: 'abnormal', label: `只看异常(${view.stCounts.maintenance + view.stCounts.suspected + view.stCounts.delisted + view.stCounts.disabled})` },
              { value: 'maintenance', label: `维护中(${view.stCounts.maintenance})` },
              { value: 'suspected', label: `疑似退市(${view.stCounts.suspected})` },
              { value: 'delisted', label: `已退市(${view.stCounts.delisted})` },
              { value: 'disabled', label: `平台停用(${view.stCounts.disabled})` },
              { value: 'ok', label: `正常(${view.stCounts.ok})` },
              { value: 'all', label: '全部状态' },
            ]}
          />
        )}
        {/* ── 合并轴:厂商 / 二级(2026-09-07 用户拍板方案 C)──────────────────
            改之前这里是**两个并排的下拉**,而它们高度重复 —— 三方游戏没被手工指派二级时,
            二级就等于厂商,两个框筛出来一模一样(实机 3352 / 3335,差的 17 款是
            自研 5 + 加密指数 12,那两拨没有二级)。现在一个框两组选项:
            **厂商**组圈全某一家(含自研与加密指数,覆盖全部款数)· **自建二级**组圈手工分组。
            选项与计数由 `vendorAxisOptions` 单源产出 —— 三个落点共用,各拼一份必漂。
            两组加起来只有一项时不渲染(只有「全部」的下拉是纯噪声,还像漏了选项)。 */}
        {vendorAxis.vendors.length + vendorAxis.subs.length > 1 && (
          <Select
            value={view.vendorAxis} onChange={view.setVendorAxis} style={{ width: 210 }}
            showSearch optionFilterProp="label"
            options={[
              { value: 'all', label: `全部厂商 / 二级(${vendorAxis.total})` },
              // 组名恒定渲染(即使某组只有一项)—— 没有组名的话运营分不出
              // 「Red Tiger」是一家供应商还是自己建的一个分组。
              ...(vendorAxis.vendors.length
                ? [{ label: '厂商', options: vendorAxis.vendors.map((o) => ({ value: o.value, label: `${o.label}(${o.count})` })) }]
                : []),
              ...(vendorAxis.subs.length
                ? [{ label: '自建二级', options: vendorAxis.subs.map((o) => ({ value: o.value, label: `${o.label}(${o.count})` })) }]
                : []),
            ]}
          />
        )}
        {/* ── 一级:来源(**只在平台游戏库**)──────────────────────────────
            2026-09-07 PO 定:租户「游戏上架」页不展示这一维。租户拿到的是平台已授权的
            那一份货,选哪家网关进的是平台的事;租户要找一款游戏靠品类 / 厂商 / 搜索。
            ⚠️ 判据写成 `isPlatform`,**不是**「接口回没回这一轴」—— 租户侧接口
            (`/api/admin/games`)**是回 `sourceCounts` 的**,靠数据为空来隐藏控件的话,
            哪天接口多回一个字段这个下拉就自己冒出来了,而没有任何东西会红。
            平台侧仍保留 `srcItems.length > 1`:**空下拉比没有下拉更糟**,
            它看起来像功能坏了,而不是「这一维只有一个值」。 */}
        {isPlatform && srcItems.length > 1 && (
          <Select
            value={view.source} onChange={view.setSource} style={{ width: 190 }}
            options={[
              // 同上:总数取本轴之和,不取 `catalogTotal` —— 筛了分类之后那个数不会跟着走。
              { value: 'all', label: `全部来源(${srcItems.reduce((a, [, c]) => a + c.total, 0)})` },
              ...srcItems.map(([k, c]) => ({ value: k, label: `${providerLabel(k)}(${c.total})` })),
            ]}
          />
        )}
        {withStatus && (
          <Select
            value={view.status} onChange={(v) => view.setStatus(v as AdminGameStatus)} style={{ width: 130 }}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'published', label: '已上架' },
              { value: 'unpublished', label: '未上架' },
              // 「未授权」单列:运营最常问的是「为什么这款上不了架」,混在「未上架」里
              // 他会反复去点那个点不动的开关。
              { value: 'blocked', label: '平台未授权' },
            ]}
          />
        )}
        <Text type="secondary">共 {view.total} 款</Text>
        {withStatus && (
          <>
            <Button onClick={() => bulkPublish(true)}>批量上架筛选结果</Button>
            <Button danger onClick={() => bulkPublish(false)}>批量下架</Button>
          </>
        )}
      </Space>
      <RefreshButton onClick={load} loading={loading} />
      </div>
    );
  }

  /** 分页器:服务端分页,`total` 必须是命中总数,否则只会显示一页。 */
  const pager = {
    current: view.page, pageSize: view.pageSize, total: view.total,
    showSizeChanger: true, hideOnSinglePage: true,
    showTotal: (t: number) => `共 ${t} 款`,
    onChange: (p: number, ps: number) => { view.setPage(p); view.setPageSize(ps); },
  };

  /** 首页主推 / 序号。只对**已上架**的游戏可设(服务端也拒绝,这里把开关灰掉并说原因)。 */
  async function setFeatured(g: TenantGame, patch: { homeFeatured?: boolean; homeFeaturedSort?: number | null }) {
    setSaving(g.code);
    try {
      const res = await fetch('/api/admin/games', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gameCode: g.code, ...patch }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      message.success(patch.homeFeatured === true ? '已设为首页主推' : patch.homeFeatured === false ? '已取消首页主推' : '已保存序号');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setSaving(null);
    }
  }

  async function togglePublish(g: TenantGame, published: boolean) {
    setSaving(g.code);
    try {
      const res = await fetch('/api/admin/games', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gameCode: g.code, published }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      message.success(published ? '已上架' : '已下架');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setSaving(null);
    }
  }

  // ---- Platform view: global catalog + default cover image + category assignment ----
  if (isPlatform) {
    const columns: ColumnsType<CatalogGame> = [
      {
        title: '卡片图(平台默认)',
        key: 'image',
        width: 160,
        render: (_, r) => (
          <GameImageCell
            code={r.code}
            imageUrl={r.imageUrl}
            clearLabel="清除后该游戏回退到渐变+emoji 卡片"
            canClear={!!r.imageUrl}
            onChanged={() => void load()}
          />
        ),
      },
      { title: '游戏', dataIndex: 'name', width: COL_NAME, ellipsis: true, render: (v, r) => <span>{r.emoji} {v}</span> },
      { title: '类型', key: 'type', width: 90, render: (_, r) => typeTag(r) },
      {
        // 加了一级/二级筛选就必须让行**看得出自己属于哪一级** ——
        // 否则筛完是一屏结果而无从核对筛对了没有。二级与一级不同才出金色那枚
        //(直连与自研两级同名,重复渲染一遍读起来像两个不同的东西)。
        title: '来源 / 厂商',
        key: 'origin',
        width: 200,
        render: (_, r) => (
          <Space size={4} wrap>
            <Tag style={{ marginInlineEnd: 0 }}>{providerLabel(r.source ?? '')}</Tag>
            {r.source !== r.provider && (
              <Tag color="gold" style={{ marginInlineEnd: 0 }}>{providerLabel(r.provider ?? '')}</Tag>
            )}
          </Space>
        ),
      },
      {
        title: '分类(全平台默认)',
        key: 'category',
        width: 170,
        render: (_, r) => (
          <CategorySelect
            code={r.code}
            value={r.categoryId}
            isPlatform
            categories={categories}
            busy={catBusy}
            setBusy={setCatBusy}
            // 改完重新拉当前页拿最新解析值 —— 不用整页刷新(那会把运营的筛选和页码打回原点)
            onChanged={() => void load()}
          />
        ),
      },
      {
        // 二级分类(自建)。紧跟在「分类(全平台默认)」后面 —— 一级与二级相邻,
        // 与批量条里那两个级联选择框的读序一致。
        title: '二级分类',
        key: 'subcat',
        width: 150,
        render: (_, r) => <SubCatCell subId={view.subCatByGame[r.code]} subCats={subCats} kind={r.kind} provider={r.provider} />,
      },
      {
        // ── 状态(2026-08-28 P1)────────────────────────────────────────────
        // 两条轴合成一枚标签,`gameStateOf` 是唯一口径(纯层,有单测)。
        // 在这里再判一次 `enabled/upstreamEnabled` 的话,列表与筛选会各算各的。
        title: '状态',
        key: 'state',
        width: 150,
        render: (_, r) => {
          const st = gameStateOf(r);
          return (
            <Tooltip title={st.tip}>
              <Space direction="vertical" size={0}>
                <ProviderOffTag source={r.source} states={providerStates} />
                <Tag color={st.color} style={{ marginInlineEnd: 0 }}>{st.label}</Tag>
                {/* 停用要把**为什么、谁、什么时候**摆出来 —— 只显示「已停用」的话,
                    三个月后没人知道能不能启用回来。 */}
                {st.key === 'disabled' && (
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {disableReasonLabel(r.disabledReason)}
                    {r.disabledBy ? ` · ${r.disabledBy}` : ''}
                    {/* 只取日期那一段。这一列要回答的是「哪天停的」,不到分钟级;
                        引一套时区上下文进来只为显示一个日期,不值。 */}
                    {r.disabledAt ? ` · ${r.disabledAt.slice(0, 10)}` : ''}
                  </Text>
                )}
                {/* 维护中/疑似退市:**把「多久了」摆出来** —— 这一档的全部判据就是时长,
                    不显示的话运营无从判断该不该去核实。 */}
                {(st.key === 'maintenance' || st.key === 'suspected') && missingDays(r) !== null && (
                  <Text type="secondary" style={{ fontSize: 11 }}>已 {missingDays(r)} 天不在清单</Text>
                )}
                {st.key === 'delisted' && r.delistedAt && (
                  <Text type="secondary" style={{ fontSize: 11 }}>{r.delistedAt.slice(0, 10)} 确认</Text>
                )}
              </Space>
            </Tooltip>
          );
        },
      },
      // 代码 / 说明:内容中位 149 / 91(见 PLATFORM_TABLE_X 头注释)。**截断是设计内的** ——
      // 这两列是排查时才逐字读的,按最长给会让一半的行空着。
      { title: '代码', dataIndex: 'code', width: COL.shortId, ellipsis: true, render: (v: string) => <Text code>{v}</Text> },
      {
        title: '说明', dataIndex: 'description', width: 150, ellipsis: true,
        // 截断了就要能看全 —— 这一列的内容是运营判断「这游戏是干嘛的」的唯一依据。
        render: (v: string) => <Tooltip title={v}><Text type="secondary">{v}</Text></Tooltip>,
      },
      {
        title: '操作',
        key: 'act',
        // 两个按钮(停用 + 确认退市)——`COL.ops(2)`。原来 110 放不下,两颗会折行。
        // **固定在右**:表格现在横滚,不固定的话每次操作都要先把表拖到最右边。
        width: COL.ops(2),
        fixed: 'right',
        render: (_, r) => {
          // 自研游戏不在 ProviderGame 里,没有这条轴 —— 给一个点了必报错的按钮是假入口。
          if (r.kind !== 'provider') return <Text type="secondary">—</Text>;
          const k = gameStateOf(r).key;
          return (
            <Space size={0} wrap>
              {r.enabled === false
                ? <Button type="link" size="small" disabled={assigning} onClick={() => void setEnabled([r.code], true)}>启用</Button>
                : <Button type="link" size="small" danger disabled={assigning} onClick={() => confirmDisable([r.code], r.name)}>停用</Button>}
              {/* 退市确认**只对「已经不在对方清单里」的那两档出现** —— 正常游戏给这个按钮,
                  点了会被接口拒(对方清单里还有),那是个必定报错的入口。 */}
              {(k === 'suspected' || k === 'maintenance') && (
                <Button type="link" size="small" danger disabled={assigning} onClick={() => confirmDelist([r.code], r.name)}>确认退市</Button>
              )}
              {k === 'delisted' && (
                <Button type="link" size="small" disabled={assigning} onClick={() => void setDelisted([r.code], false)}>撤销退市</Button>
              )}
            </Space>
          );
        },
      },
    ];
    return (
      <div>
        <Title level={3} style={{ marginTop: 0 }}>
          {section === 'categories' ? '分类管理(全平台)' : '游戏库(全平台)'}
        </Title>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="平台统一维护游戏目录"
          description={section === 'categories'
            ? '这里配的是全平台默认分类:名称、排序、显示与否。租户可在自己后台改名/排序/隐藏,也可以另建私有分类 —— 那些只影响它自己。'
            : '卡片图与分类在此设置的是全平台默认值;租户可在自己后台的「游戏上架」页为自己的用户覆盖专属图/分类。'}
        />
        {section !== 'library' && (
          <CategoryManager categories={categories} counts={view.counts} visibleCounts={view.visibleCounts}
            isPlatform vendors={vendors} vendorOverrides={vendorOverrides} vendorImages={vendorImages} subCats={subCats}
            onChanged={() => { loadCategories(); }}
            onVendorChanged={() => { void loadVendors(); void loadSubCats(); }} />
        )}
        {section !== 'categories' && (
          <Card>
            {/* ── 概况条:先回答「这份目录里都有谁、各多少款」────────────────────
                与租户详情的「游戏授权」Tab 同一枚组件形态(用户 2026-08-28 要求对齐)。
                两轴都**按筛完之后的全集算、且不含自己那一维**(口径在 adminGameListSpec)。
                平台目录没有「授权」这回事,所以这里只有总数,没有那半句「未授权 N」。 */}
            <Descriptions
        size="small" column={1} bordered style={{ marginBottom: 12 }}
        // **标签列定死宽度**(用户 2026-08-28 实机指出)。antd 会把富余宽度分给标签列:
        // 筛出「真人 121」时内容短、标签列被撑宽,筛「电子 2102」时又被挤窄 ——
        // 三行标签都是三个字,却在不同筛选下左右横跳。定死之后富余宽度全给内容那一列。
        styles={{ label: { width: 92, minWidth: 92 } }}
        items={[
              // 顺序与下面那行筛选框**一致**(用户 2026-08-28 拍板:分类 → 厂商 → 来源)。
              // 概况条与筛选行是同一组维度的两种呈现,上下不同序会让人每次都要重新对位。
              { key: 'c', label: '按分类', children: summaryLine(catSummaryItems) },
              { key: 'p', label: '按厂商', children: summaryLine(provItems, providerLabel) },
              { key: 's', label: '按来源', children: summaryLine(srcItems, providerLabel) },
              {
                // ── 异常格(2026-08-28 P1)──────────────────────────────────
                // **恒定渲染**:零异常时说「全部正常」而不是把这一格藏起来 ——
                // 藏起来的话「没有异常」和「这个功能没做」长得一样。
                key: 'x',
                label: '异常',
                children: (() => {
                  const bad: Array<[string, number, 'gold' | 'orange' | 'red']> = [
                    ['维护中', view.stCounts.maintenance, 'gold'],
                    ['疑似退市', view.stCounts.suspected, 'orange'],
                    ['已退市', view.stCounts.delisted, 'red'],
                    ['平台停用', view.stCounts.disabled, 'red'],
                  ];
                  const shown = bad.filter(([, n]) => n > 0);
                  return shown.length === 0
                    ? <Text type="secondary">全部正常</Text>
                    : (
                      <Space size={6} wrap>
                        {shown.map(([label, n, color]) => (
                          <Tag key={label} color={color} style={{ marginInlineEnd: 0 }}>{label} {n} 款</Tag>
                        ))}
                        <Button type="link" size="small" onClick={() => view.setState('abnormal')}>只看这些</Button>
                      </Space>
                    );
                })(),
              },
            ]} />
            {Filters({ withStatus: false, withState: true })}
            <AdminTable<CatalogGame> ghost rowKey="code" columns={columns} dataSource={platform.items}
              loading={loading} pagination={pager}
              // `scroll.x` = **各列宽之和**(常量在文件上方)。写数字而不是 `'max-content'`:
              // 后者让表宽恒等于列宽和、不跟容器走,大屏上不会被拉伸填满。
              // 比列宽和大会让固定在右的操作列盖住左邻列,小则挂无谓横滚条。
              scroll={{ x: PLATFORM_TABLE_X }}
              rowSelection={{
                // 复选框列 antd 默认只给 32px,实测那一格连内边距要 48 —— 差 16px,
                // 表现是复选框贴着右边的卡片图列。它也要算进 `scroll.x`。
                columnWidth: COL.select,
                selectedRowKeys: picked,
                // 不加这个的话,翻页时不在当前 dataSource 里的 key 会被 antd 丢掉 ——
                // 表现是「勾了第 1 页翻到第 2 页再翻回来,勾选没了」。
                preserveSelectedRowKeys: true,
                onChange: (keys) => setPicked(keys as string[]),
              }}
              locale={{ emptyText: '没有匹配的游戏 —— 换个筛选条件试试' }} />
            {/* ── 批量操作:选中才出现,贴在内容列底部 ────────────────────────
                三组动作(一级分类 / 二级分类 / 状态)**合成一个带分组的下拉** ——
                原来是 9 个控件平铺,其中两个「指派到…」只差两个字,读起来分不出。
                下拉选完直接弹确认,省掉「选下拉 + 点按钮」那多余的一步。 */}
            <BulkBar
              count={picked.length}
              offPage={picked.filter((c) => !platform.items.some((g) => g.code === c)).length}
              onClear={() => setPicked([])}
            >
              {/* ── 级联两级(2026-08-28 用户拍板)────────────────────────
                  先选一级,二级随之过滤(只列挂在该一级下的自建二级)。
                  上一版把两级混在一个下拉里,「指派到分类」和「指派到二级分类」
                  只差两个字,读不出是两件事。
                  ⚠️ 二级选择框里**只有自建二级**:游戏属于哪家厂商是它自带的事实
                  (从游戏码算出),不能手工指派 —— 这句话写在空态里,不然
                  运营会来回找「怎么指派到 Red Tiger」。 */}
              <Select
                style={{ width: 170 }} placeholder="一级分类" allowClear
                value={bulkCat ?? null}
                disabled={assigning || picked.length === 0}
                // 换一级要把二级清掉 —— 不清的话「电子·热门」换成「真人」之后,
                // 二级还钉着一个不属于真人的值(与筛选框那次是同一个坑)。
                onChange={(v: string | null) => { setBulkCat(v ?? undefined); setBulkSub(undefined); }}
                options={categories.map((c) => ({ value: c.id, label: c.label }))}
              />
              <Select
                style={{ width: 190 }} allowClear
                placeholder={bulkCat ? '二级分类(可选)' : '先选一级分类'}
                value={bulkSub ?? null}
                disabled={assigning || picked.length === 0 || !bulkCat}
                onChange={(v: string | null) => setBulkSub(v ?? undefined)}
                options={subCats.filter((x) => x.parentCategoryId === bulkCat).map((x) => ({ value: x.id, label: `${x.label}(${x.count})` }))}
                notFoundContent={<Text type="secondary" style={{ fontSize: 12 }}>这个一级分类下还没有自建二级。厂商二级由游戏所属厂商自动决定,不能手工指派。</Text>}
              />
              <Button type="primary" loading={assigning} disabled={picked.length === 0 || !bulkCat}
                onClick={() => confirmAssign(bulkCat!, bulkSub)}>指派</Button>
              <Tooltip title="撤销之前的手工指派:移出后这些游戏不再属于任何自建二级,回到只按「一级分类 + 厂商」归档。">
                <Button type="link" size="small" danger loading={assigning} disabled={picked.length === 0}
                  onClick={() => confirmAssignSub(null)}>移出二级</Button>
              </Tooltip>
              <Button danger loading={assigning} disabled={picked.length === 0}
                onClick={() => confirmDisable(picked)}>停用</Button>
              <Button loading={assigning} disabled={picked.length === 0}
                onClick={() => void setEnabled(picked, true)}>启用</Button>
            </BulkBar>
          </Card>
        )}
      </div>
    );
  }

  // ⚠️ **写侧在本文件里没有了**(2026-09-09,PRD §3.5 D-6):系数改成两层之后,
  // 改它的地方只有场馆页(`/admin/venues`)—— 同一个数两处可改,两处必然显示得不一样,
  // 而这一页那一列的价值是**查**,不是**改**。原来的 `saveCoef` + 二次确认弹窗
  // 连同「改」按钮一起删掉了;别顺手加回来,那会让场馆页配的行价被逐游戏例外静默覆盖。

  // ---- Tenant view: publish toggles + cover image + category override ----
  const columns: ColumnsType<TenantGame> = [
    {
      title: '卡片图',
      key: 'image',
      width: 160,
      render: (_, r) => (
        <GameImageCell
          code={r.code}
          imageUrl={r.imageUrl}
          clearLabel="恢复使用平台默认图"
          canClear={!!r.hasOverride}
          onChanged={() => load()}
        />
      ),
    },
    { title: '游戏', dataIndex: 'name', width: COL_NAME, ellipsis: true, render: (v, r) => <span>{r.emoji} {v}</span> },
    // 代码:与平台游戏库那一列**同一个写法**(PO 2026-09-08 要求租户侧也看得见)。
    // 它是与供应商对单、在筛选框里精确定位一款游戏时唯一说得清的标识 ——
    // 名字会重(同一款游戏在几家聚合商下都叫同一个名),代码不会。
    // 内容中位 149 / 最大 175 → `COL.shortId`(160),**截断是设计内的**(悬停看全)。
    { title: '代码', dataIndex: 'code', width: COL.shortId, ellipsis: true, render: (v: string) => <Text code>{v}</Text> },
    { title: '类型', key: 'type', width: 90, render: (_, r) => typeTag(r) },
    {
      title: '分类',
      key: 'category',
      width: 170,
      render: (_, r) => (
        <Space direction="vertical" size={2}>
          <CategorySelect
            code={r.code}
            value={r.categoryId}
            hasOverride={r.hasCategoryOverride}
            isPlatform={false}
            categories={categories}
            busy={catBusy}
            setBusy={setCatBusy}
            onChanged={() => load()}
          />
          {!r.hasCategoryOverride && (
            <Text type="secondary" style={{ fontSize: 10 }}>当前:{r.categoryLabel}</Text>
          )}
        </Space>
      ),
    },
    {
      title: '二级分类',
      key: 'subcat',
      width: 150,
      render: (_, r) => <SubCatCell subId={view.subCatByGame[r.code]} subCats={subCats} kind={r.kind} provider={r.provider} />,
    },
    {
      title: '平台授权',
      dataIndex: 'allowed',
      width: 90,
      render: (a: boolean) => (a ? <Tag color="green">已授权</Tag> : <Tag color="red">未授权</Tag>),
    },
    {
      // ── 有效投注系数(战役 T03,PRD §3.1)───────────────────────────────
      // 列名用四个字,全称与解释进 Tooltip —— 「有效投注系数」六个字连表头内边距要 ~118px,
      // 正好卡在 `COL.tag`(120)的边上,浏览器一换字体就折行。
      title: '投注系数',
      key: 'coef',
      width: COL.tag,
      // **只读**(D-6):显示的是这一款此刻的**生效值**(例外 → 行价 → 100%,未归属 0)。
      // 改它去「游戏管理 · 场馆」页 —— 卡片顶部那句话带链接,不在每一行重复三千遍。
      render: (_, r) => <CoefCell bps={coefEff[r.code]} loading={coefLoading} />,
    },
    {
      // ── 租户侧也要看得见游戏状态(2026-08-28 P3)────────────────────────
      // 此前平台停用/上游维护之后,那款游戏从租户列表里**静默消失**,租户的配置还在
      // 但界面上没有任何解释 —— 与平台侧原来的问题是同一个,只是换到了租户视角。
      // 现在维护中/疑似退市会留在列表里(玩家端是遮罩卡),这一列告诉租户为什么。
      title: '游戏状态',
      key: 'state',
      // 130 → COL.tag 之上再留一档:这一格现在最多竖着叠三样(供应商未启用 / 币种 / 单款状态),
      // 最长的标签是「币种未同步」(5 字 + 内边距)。**每一格的元素数会随数据变**,
      // 但每一样都是标签、行高按最高那一档走,与「一格里元素数不许随数据变」那条
      // 要避免的「行高逐行不同」不是一回事(那条针对的是混排文本 + 标签)。
      width: COL.tag,
      render: (_, r) => {
        const st = gameStateOf(r);
        const off = <ProviderOffTag source={r.source} states={providerStates} />;
        // ⚠️ **判「有没有话说」要用状态值,不能用「那个组件返回了什么」**(2026-09-05 实机抓到)。
        // 第一版写的是 `const cur = <VendorCurrencyTag …/>` 再判 `!cur` —— 而 **React 元素恒为真**,
        // 哪怕组件内部 `return null`。于是 `!cur` 恒 false,「正常」那条分支**一次都走不到**,
        // 所有本来该写「正常」的行,这一格变成**空白**。
        // typecheck 绿、3388 条单测绿(没有一条渲染这一格),只有打开浏览器看 JILI 那几行才发现。
        const cs = vendorCurrencyState(r.source, vendorKeyOf(r.source ?? '', r.provider), currencyGates);
        const cur = cs === 'ok' ? null : (
          <VendorCurrencyTag source={r.source} vendorCode={r.provider} published={r.published} gates={currencyGates} />
        );
        // 三样都没有才是「正常」。少判币种那一样的话,币种不支持的行会显示成「正常」,
        // 而它的上架开关是灰的 —— 运营看到「正常但点不动」,无从判断该找谁。
        if (st.key === 'ok' && !publishGate(r.source, providerStates).blocked && cs === 'ok') {
          return <Text type="secondary">正常</Text>;
        }
        return (
          <Space direction="vertical" size={0}>
            {off}
            {cur}
            {st.key !== 'ok' && (
              <Tooltip title={st.tip}>
                <Tag color={st.color} style={{ marginInlineEnd: 0 }}>{st.label}</Tag>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      // 首页主推(2026-09-20):排在该厅首页楼层的**厂商卡之前**,序号小的在前、没序号的排后面,每厅最多显示 4 款。
      // 只对已上架的游戏有效 —— 没上架的游戏首页永远不出现,所以开关灰着并说明为什么(点不动的按钮必须说得出原因)。
      title: '首页主推',
      key: 'homeFeatured',
      width: 150,
      render: (_, r) => {
        const sw = (
          <Switch size="small" checked={!!r.homeFeatured} checkedChildren="主推" unCheckedChildren="否"
            disabled={saving === r.code || (!r.published && !r.homeFeatured)}
            onChange={(v) => setFeatured(r, { homeFeatured: v })} />
        );
        if (!r.published && !r.homeFeatured) {
          return <Tooltip title="先把这款游戏上架,再设为首页主推(没上架的游戏首页不会展示)"><span style={{ display: 'inline-block', cursor: 'not-allowed' }}>{sw}</span></Tooltip>;
        }
        return (
          <Space size={6}>
            {sw}
            {r.homeFeatured && (
              <Tooltip title="序号:小的排前面;留空 = 排在有序号的后面">
                <InputNumber size="small" min={0} max={9999} precision={0} controls={false} placeholder="序号" className="w-[60px]"
                  defaultValue={r.homeFeaturedSort ?? undefined}
                  onBlur={(e) => {
                    const raw = e.target.value.trim();
                    const n = raw === '' ? null : Number(raw);
                    if (n !== null && !Number.isFinite(n)) return;
                    if (n === (r.homeFeaturedSort ?? null)) return;
                    void setFeatured(r, { homeFeaturedSort: n });
                  }} />
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: '上架(对用户展示)',
      key: 'published',
      // **这一列由表头定宽,不由内容**:开关只要 67px,而表头这九个字要 157px ——
      // 按内容给会把表头折成两行。固定在右:表格横滚时上架开关必须一直够得着,
      // 它是这一页存在的理由。
      width: 160,
      fixed: 'right',
      render: (_, r) => {
        // 供应商未启用 / 厂牌币种不支持:**都只挡新上架,不挡下架** —— 已上架的要能撤下来,
        // 而「存量不支持的标黄不动」正需要这条路通着(运营看到黄标之后手动下架)。
        const providerOff = publishGate(r.source, providerStates).blocked && !r.published;
        const currencyOff = vendorCurrencyState(r.source, vendorKeyOf(r.source ?? '', r.provider), currencyGates) === 'unsupported'
          && !r.published;
        const sw = (
          <Switch
            checked={r.published}
            disabled={!r.allowed || providerOff || currencyOff || saving === r.code}
            loading={saving === r.code}
            checkedChildren="已上架"
            unCheckedChildren="未上架"
            onChange={(v) => togglePublish(r, v)}
          />
        );
        // 禁用态的 Switch 自己不触发 hover,Tooltip 挂不上去 —— 要套一层 span
        // (antd 的已知行为)。少这一层的形态是**开关灰着而没有任何原因**,
        // 那正是这道闸最该说话的时刻。
        const wrap = (title: string) => (
          <Tooltip title={title}><span style={{ display: 'inline-block' }}>{sw}</span></Tooltip>
        );
        if (providerOff) return wrap(`${PROVIDER_NOT_ENABLED_TAG}:开启连接是平台的动作,开了之后才能上架`);
        if (currencyOff) return wrap(vendorCurrencyUnsupportedHint((r.source && currencyGates[r.source]?.currency) || ''));
        return sw;
      },
    },
  ];

  // 租户侧 2026-08-28 也拆成两页(用户拍板),与平台侧同一条理由与同一套做法:
  // 分类是上线时配一次的东西(8 个),游戏上架是每天翻的(2366 款、服务端分页)——
  // 挤在一页时运营每次进来都要先滑过一整块不会动的分类卡。
  // 仍然用 `section` 拆而不是复制组件:复制一份的话分类卡改一次要改两处,必漂。
  return (
    <div>
      <Title level={3} style={{ marginTop: 0 }}>
        {section === 'categories' ? '分类管理' : '游戏上架'}
      </Title>
      <Paragraph type="secondary">
        {section === 'categories'
          ? '玩家端的游戏列表按分类分楼层展示。平台分类你可以在本站改名 / 排序 / 隐藏(只影响你自己的玩家),也可以另建私有分类;把游戏归到哪个分类在「游戏上架」页逐款设置。「首页显示」只管首页楼层:关掉后首页不再列这个厅,顶栏与游戏厅照常有、游戏照常能玩(与「隐藏」整站隐藏不同)。'
          : '从平台授权的可用游戏中勾选上架;只有「已授权且已上架」的游戏才会展示给你的用户。「首页主推」= 排在该厅首页楼层的厂商卡之前(每厅最多显示 4 款,序号小的在前),只对已上架的游戏有效。卡片图与分类不设置则跟随平台默认 —— 分类的改名 / 排序 / 新建在「分类管理」页。「投注系数」决定这款游戏的投注按百分之几计入流水,流水是返水的计算基数,默认 100%。'}
      </Paragraph>
      {section !== 'library' && (
        <CategoryManager categories={categories} counts={view.counts} visibleCounts={view.visibleCounts}
          isPlatform={false} vendors={vendors} vendorOverrides={vendorOverrides} vendorImages={vendorImages} subCats={subCats}
          onChanged={() => { loadCategories(); load(); }}
          onVendorChanged={() => { void loadVendors(); void loadSubCats(); }} />
      )}
      {section !== 'categories' && (
        <Card>
          {/* ── 系数概况(战役 T03)────────────────────────────────────────
              系数**只存例外**,而目录有两千多款、服务端分页 —— 光有那一列的话,
              运营永远不知道「到底有哪几款不是 100%」:要翻遍一百多页才数得出来。
              所以把例外**整份列在这里**(它天生只有几行),点一下就跳到那一款。
              「共 N 款」与目录页那个 `catalogTotal` 同源(各查一遍必漂)。 */}
          <Space size={8} wrap style={{ marginBottom: 12 }}>
            <Text type="secondary">
              投注系数:共 {coefTotal} 款 · 例外 {coefItems.length} 款
            </Text>
            {coefItems.length === 0
              ? <Text type="secondary">(没有例外,每款都跟着它所在场馆行的系数走)</Text>
              : coefItems.map((it) => (
                <Tag key={it.code} color={it.bps === 0 ? 'red' : 'orange'} style={{ cursor: 'pointer' }}
                  onClick={() => { tenant.setQ(it.code); }}>
                  {it.name ?? `${it.code}(已不在目录中)`} {it.bps / 100}%
                </Tag>
              ))}
          </Space>
          {/* ── 指路(PRD §3.5,D-6)────────────────────────────────────────
              这一列只读,所以必须说清**去哪儿改** —— 少了这句话,运营点不动这一列
              就以为是权限不够或者页面坏了。给的是**真链接**不是一句话:
              「运营点得到」是判据,写着地址让人自己去菜单里找不算。 */}
          <Paragraph type="secondary" style={{ marginBottom: 12 }}>
            这一列<b>只读</b>,显示的是每款游戏此刻的<b>生效系数</b>(逐游戏例外 → 它所在场馆行的行价 → 默认 100%;
            归不到任何场馆的一律 <b>0%</b>)。要改去 <Link href="/admin/venues"><b>游戏管理 · 场馆</b></Link> 页:
            那里按<b>场馆行</b>定价,新进来的游戏自动继承所在行的价;要让某一款不跟着行走,在那一页下方的
            「<b>游戏例外</b>」板块给它单独定价。
          </Paragraph>
          {Filters({ withStatus: true, withState: true })}
          <AdminTable<TenantGame> ghost rowKey="code" columns={columns} dataSource={tenant.items} loading={loading}
            pagination={pager}
            scroll={{ x: TENANT_TABLE_X }}
            rowSelection={{
              columnWidth: COL.select,
              selectedRowKeys: picked,
              preserveSelectedRowKeys: true,
              onChange: (keys) => setPicked(keys as string[]),
            }}
            // ── 币种闸的**整行**观感(T15)──────────────────────────────────
            // 标签只占一格,而运营是**扫一列**在找可上架的游戏 —— 整行的深浅才是
            // 「这一行现在能不能动」的第一眼信号。两个方向刻意相反:
            //   · 不支持且未上架 → 压暗(灰显):上不了架;
            //   · 不支持但已上架 → 黄底(标黄):**要你来决定**,不能被当成背景色滑过去。
            // 用 antd 的主题令牌取色,不裸写十六进制(admin-design:页面不许写品牌色值)。
            onRow={(r) => {
              const st = vendorCurrencyState(r.source, vendorKeyOf(r.source ?? '', r.provider), currencyGates);
              if (st !== 'unsupported') return {};
              return r.published
                ? { style: { background: token.colorWarningBg } }
                : { style: { opacity: 0.55 } };
            }}
            locale={{ emptyText: view.q || view.category !== 'all' || view.status !== 'all'
              ? '没有符合条件的游戏 —— 换个关键字,或把筛选放宽'
              : '这里是平台授权给本站的游戏目录,挑哪些上架给玩家。现在一款都没有 —— 通常是平台还没给本站授权,请联系平台' }} />
          {/* 与平台侧**同一个浮出条组件**。租户只能指派到自己建的二级 ——
              平台建的那些由平台维护,列出来也点不动,那是必定报错的入口。 */}
          <BulkBar
            count={picked.length}
            offPage={picked.filter((c) => !tenant.items.some((g) => g.code === c)).length}
            onClear={() => setPicked([])}
          >
            {/* ── 级联两级,**与平台侧同一套逻辑**(2026-08-29 用户要求)────────
                上一版这里只有一个「放进二级分类…」下拉(按一级分组的 option group),
                与平台侧的「先选一级、二级随之级联、一次确认连做两步」是两种读法 ——
                同一个人在两边来回时,每次都要重新理解这一格是干什么的。

                **租户确实能批量改一级**:它写的是 `TenantGame.categoryId`(本站覆盖),
                与租户单款那个分类下拉同语义。此前只有批量这条路是平台专用的,
                于是想把挑出来的十几款归到一个分类,只能一款一款点下拉。

                ⚠️ 二级只列**自己建的**:平台建的二级由平台维护,接口层明确拒绝
                (「二级分类不存在,或不由你维护」)—— 列出来就是个必定报错的入口。 */}
            <Select
              style={{ width: 170 }} placeholder="一级分类" allowClear
              value={bulkCat ?? null}
              disabled={assigning || picked.length === 0}
              // 换一级要把二级清掉 —— 不清的话二级还钉着一个不属于新一级的值
              // (与筛选框那次是同一个坑)。
              onChange={(v: string | null) => { setBulkCat(v ?? undefined); setBulkSub(undefined); }}
              options={categories.map((c) => ({ value: c.id, label: c.own ? c.label : `${c.label}(平台)` }))}
            />
            <Select
              style={{ width: 190 }} allowClear
              placeholder={bulkCat ? '二级分类(可选)' : '先选一级分类'}
              value={bulkSub ?? null}
              disabled={assigning || picked.length === 0 || !bulkCat}
              onChange={(v: string | null) => setBulkSub(v ?? undefined)}
              options={subCats.filter((x) => x.tenantId !== null && x.parentCategoryId === bulkCat)
                .map((x) => ({ value: x.id, label: `${x.label}(${x.count})` }))}
              notFoundContent={<Text type="secondary" style={{ fontSize: 12 }}>这个一级分类下你还没有自建二级 —— 在「分类管理」里展开它新建。平台建的二级由平台维护,你指派不了;厂商二级由游戏所属厂商自动决定。</Text>}
            />
            <Button type="primary" loading={assigning} disabled={picked.length === 0 || !bulkCat}
              onClick={() => confirmAssign(bulkCat!, bulkSub)}>指派</Button>
            <Tooltip title="撤销之前的手工指派:移出后这些游戏不再属于任何自建二级,回到只按「一级分类 + 厂商」归档。">
              <Button type="link" size="small" danger loading={assigning} disabled={picked.length === 0}
                onClick={() => confirmAssignSub(null)}>移出二级</Button>
            </Tooltip>
            {/* ── 上架 / 下架勾选的(2026-08-29 用户要求)────────────────────
                与筛选行那两个按钮**并存,不是替代**:
                  · 「批量上架筛选结果」= 一句话圈一大片(2342 款那种);
                  · 这两个        = 筛不出来的组合(挑三款试玩、上新的某几款)。
                此前只有前者,勾选框在租户侧只能用来指派二级 —— 勾完了没有上架入口,
                想上架三款就得回去一个个点开关。 */}
            <Button type="primary" loading={assigning} disabled={picked.length === 0}
              onClick={() => confirmPublishPicked(true)}>上架勾选的</Button>
            <Button danger loading={assigning} disabled={picked.length === 0}
              onClick={() => confirmPublishPicked(false)}>下架勾选的</Button>
          </BulkBar>
        </Card>
      )}
    </div>
  );
}
