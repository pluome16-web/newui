'use client';
import { useCallback, useEffect, useState } from 'react';
import { useIsomorphicLayoutEffect } from '@/components/admin/isomorphicLayoutEffect';
import {
  App, Button, Card, Divider, Form, Input, Modal, Popconfirm, Space, Switch, Tag, Tooltip, Typography, Upload } from 'antd';
import {
  ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, EditOutlined, PlusOutlined, UploadOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';

import { AdminTable, AdminEmpty, AdminPageHeader, RefreshButton, useAdminTime } from '@/components/admin';
import { COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import { BANNER_DESK_HINT, BANNER_MOB_HINT, BANNER_MOB_FALLBACK_CROP_PCT, BANNER_MOB_FALLBACK_SAFE_PX, thumbSize } from '@/lib/bannerSpec';

const { Paragraph, Text } = Typography;

interface Banner {
  id: string;
  ctaHref: string | null;
  deskLightUrl: string | null;
  deskDarkUrl: string | null;
  mobLightUrl: string | null;
  mobDarkUrl: string | null;
  sortOrder: number;
  enabled: boolean;
}

interface FormValues {
  ctaHref?: string;
}

// 图槽:桌面亮(必填)/桌面暗/移动亮/移动暗。fileKey 提交字段名;removeKey 清除标记名。
type Slot = 'deskLight' | 'deskDark' | 'mobLight' | 'mobDark';
const SLOT_FILE: Record<Slot, string> = { deskLight: 'fileDeskLight', deskDark: 'fileDeskDark', mobLight: 'fileMobLight', mobDark: 'fileMobDark' };
const SLOT_REMOVE: Record<Slot, string> = { deskLight: '', deskDark: 'removeDeskDark', mobLight: 'removeMobLight', mobDark: 'removeMobDark' };
const SLOT_URL: Record<Slot, keyof Banner> = { deskLight: 'deskLightUrl', deskDark: 'deskDarkUrl', mobLight: 'mobLightUrl', mobDark: 'mobDarkUrl' };

function Thumb({ url, dark, wide }: { url: string | null; dark?: boolean; wide?: boolean }) {
  // 比例来自 `bannerSpec` 的同一份数字 —— 运营在列表里看到的形状就是玩家看到的形状。
  // 手写 `4:1 / 6:5` 的老写法在 2026-08-06 改比例时就会漂,而且不会有任何报错。
  const { width: w, height: h } = thumbSize(!!wide, wide ? 132 : 60);
  return (
    <div style={{
      width: w, height: h, borderRadius: 6, overflow: 'hidden',
      background: dark ? '#0b1020' : '#eef2f7',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      border: '1px solid rgba(0,0,0,.06)',
    }}>
      {url
        ? <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        : <span style={{ fontSize: 10, color: dark ? '#5b6b8c' : '#98a2b3' }}>未设</span>}
    </div>
  );
}

export function BannersClient() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<Banner[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Banner | 'new' | null>(null);
  const [files, setFiles] = useState<Partial<Record<Slot, File>>>({});
  const [removed, setRemoved] = useState<Partial<Record<Slot, boolean>>>({});
  const [form] = Form.useForm<FormValues>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/banners');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setRows(json.data.banners);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { load(); }, [load]);

  function openEditor(b: Banner | 'new') {
    setEditing(b);
    setFiles({});
    setRemoved({});
  }

  /**
   * 回填**不能写在 `openEditor` 里**(2026-09-09,T99-2):那一刻弹窗里的 `<Form>` 还没挂
   * (`destroyOnHidden` 关一次销毁一次),控制台会留一条
   * 「Instance created by `useForm` is not connected to any Form element」。
   *
   * ⚠️ 这一处是四个弹窗里**唯一回填真实数据**的(`ctaHref` 是运营配的跳转地址,
   * 存在数据库里、是对外资产)。实测值没丢(rc-field-form 的 store 先存着,Form 一挂就应用),
   * 所以修的是**噪音**不是数据 —— 但那条常驻报错会把这一页上别人的真报错埋掉。
   * 必须是 layout effect:普通 effect 在绘制后才跑,会闪一帧空的「跳转链接」。
   */
  useIsomorphicLayoutEffect(() => {
    if (!editing) return;
    if (editing === 'new') form.resetFields();
    else form.setFieldsValue({ ctaHref: editing.ctaHref ?? undefined });
  }, [editing, form]);

  async function submit(values: FormValues) {
    if (!editing) return;
    if (editing === 'new' && !files.deskLight) { message.error('请上传桌面·亮色 Banner 图'); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      if (values.ctaHref) fd.append('ctaHref', values.ctaHref);
      (Object.keys(SLOT_FILE) as Slot[]).forEach((slot) => {
        if (files[slot]) fd.append(SLOT_FILE[slot], files[slot]!);
        if (removed[slot] && SLOT_REMOVE[slot]) fd.append(SLOT_REMOVE[slot], '1');
      });

      const url = editing === 'new' ? '/api/admin/banners' : `/api/admin/banners/${editing.id}`;
      const res = await fetch(url, { method: editing === 'new' ? 'POST' : 'PUT', body: fd });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      message.success('已保存');
      setEditing(null);
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(b: Banner, enabled: boolean) {
    setBusy(true);
    try {
      const fd = new FormData();
      if (b.ctaHref) fd.append('ctaHref', b.ctaHref);
      fd.append('enabled', enabled ? '1' : '0');
      const res = await fetch(`/api/admin/banners/${b.id}`, { method: 'PUT', body: fd });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  async function move(b: Banner, dir: 'up' | 'down') {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/banners/${b.id}/move`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  async function remove(b: Banner) {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/banners/${b.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '删除失败');
      message.success('已删除');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '删除失败');
    } finally {
      setBusy(false);
    }
  }

  const columns: ColumnsType<Banner> = [
    {
      title: '桌面图(宽)',
      key: 'desk',
      width: 170,
      render: (_, b) => (
        <Space size={6}>
          <Thumb url={b.deskLightUrl} wide />
          <Thumb url={b.deskDarkUrl} wide dark />
        </Space>
      ),
    },
    {
      // 移动图是 2.16:1 的**横版**(列头曾是「竖」,那是已废弃的竖版旧口径留下的字,会让运营按错比例做图)。
      title: '移动图(横)',
      key: 'mob',
      // 200:要放得下「缺移动图 · 手机端左右各裁 N%」那枚角标(150 只够两张缩略图)
      width: 200,
      render: (_, b) => (
        <Space direction="vertical" size={4}>
          <Space size={6}>
            <Thumb url={b.mobLightUrl} />
            <Thumb url={b.mobDarkUrl} dark />
          </Space>
          {/* 判据只看**亮色**移动图:只传了暗色的话,白天那一档照样拿桌面图去裁。
              红字在编辑弹窗里,运营不点开看不见;存量正是「当初只传了桌面图」那一批,列表上不标就没有地方告诉他。 */}
          {!b.mobLightUrl && (
            <Tooltip title={`没传移动·亮色图,手机上会拿桌面图居中裁,左右各裁掉 ${BANNER_MOB_FALLBACK_CROP_PCT}%,图上的字通常会丢。补传一张 ${BANNER_MOB_HINT} 即可。`}>
              <Tag color="error" style={{ marginInlineEnd: 0 }}>缺移动图 · 手机端左右各裁 {BANNER_MOB_FALLBACK_CROP_PCT}%</Tag>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: '跳转链接',
      key: 'href',
      // 原先不写宽、靠 scroll.x 手抄的 830 给它留了 196 的余量;改成显式档位 + 截断悬停看全。
      width: COL_TEXT,
      ellipsis: true,
      render: (_, b) => b.ctaHref
        ? <Text code style={{ fontSize: 12 }}>{b.ctaHref}</Text>
        : <Text type="secondary" style={{ fontSize: 12 }}>不跳转</Text>,
    },
    {
      title: '启用',
      key: 'enabled',
      width: 76,
      render: (_, b) => <Switch checked={b.enabled} onChange={(v) => toggleEnabled(b, v)} disabled={busy} />,
    },
    {
      title: '排序',
      key: 'sort',
      width: 92,
      render: (_, b, i) => (
        <Space size={4}>
          <Button size="small" icon={<ArrowUpOutlined />} disabled={busy || i === 0} onClick={() => move(b, 'up')} />
          <Button size="small" icon={<ArrowDownOutlined />} disabled={busy || i === rows.length - 1} onClick={() => move(b, 'down')} />
        </Space>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 96,
      render: (_, b) => (
        <Space size={4}>
          <Button size="small" icon={<EditOutlined />} onClick={() => openEditor(b)} />
          <Popconfirm title="删除该 Banner?" onConfirm={() => remove(b)}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const editingBanner = editing !== null && editing !== 'new' ? editing : null;

  // 单个图槽上传控件。
  function SlotUpload({ slot, label, required, dark }: { slot: Slot; label: string; required?: boolean; dark?: boolean }) {
    const currentUrl = editingBanner ? (editingBanner[SLOT_URL[slot]] as string | null) : null;
    const picked = files[slot];
    const isRemoved = removed[slot];
    const canRemove = !required;
    return (
      <div style={{ minWidth: 200 }}>
        <div style={{ marginBottom: 4 }}>
          <Text style={{ fontSize: 13 }}>{label}</Text>
          {required ? <Text type="danger"> *</Text> : <Text type="secondary" style={{ fontSize: 12 }}>(选填)</Text>}
        </div>
        <Space direction="vertical" size={6} style={{ width: '100%' }}>
          {currentUrl && !picked && !isRemoved && (
            <Space>
              <img src={currentUrl} alt="" style={{ height: 36, maxWidth: 150, borderRadius: 5, objectFit: 'cover', background: dark ? '#0b1020' : '#eef2f7' }} />
              {canRemove && <Button size="small" danger onClick={() => setRemoved((r) => ({ ...r, [slot]: true }))}>移除</Button>}
            </Space>
          )}
          {isRemoved && <Text type="warning" style={{ fontSize: 12 }}>保存后将移除,按回退规则取图</Text>}
          <Upload
            accept="image/png,image/jpeg,image/webp"
            maxCount={1}
            beforeUpload={(f) => { setFiles((s) => ({ ...s, [slot]: f })); setRemoved((r) => ({ ...r, [slot]: false })); return false; }}
            onRemove={() => setFiles((s) => { const n = { ...s }; delete n[slot]; return n; })}
            fileList={picked ? [{ uid: '1', name: picked.name }] : []}
          >
            <Button size="small" icon={<UploadOutlined />}>{currentUrl || picked ? '替换' : '选择'}</Button>
          </Upload>
        </Space>
      </div>
    );
  }

  return (
    <div>
      <AdminPageHeader title="Banner 配置" desc="首页大厅轮播图;按屏幕与昼夜自动取图,只有「桌面·亮色图」必填,其余按回退规则取。" />
      {/* 玩家端首页已恢复渲染 Banner(2026-09-20 亚洲版首页;此前 2026-08-15 起首页是静态稿、这里挂着一条「暂不展示」的告知,
          防的是「运营配了、玩家端一点反应都没有」的假配置面 —— 现在首页真的读这份数据,那条告知已随之删除,
          `test/banner.test.ts` 改钉首页接线)。 */}
      <Paragraph type="secondary">
        首页大厅轮播 Banner(纯图片):手机<Text strong>铺满整个浏览器宽度</Text>,电脑显示在<Text strong>首页主栏第一块</Text>。玩家端<Text strong>按屏幕自动取图</Text>:
        桌面建议 <Text strong>{BANNER_DESK_HINT}</Text>(电脑端按这个比例等比缩放;<Text strong>四张齐传时</Text>两端都不裁,缺移动图时手机端会裁,见编辑弹窗里的红字),
        移动建议 <Text strong>{BANNER_MOB_HINT}</Text>。昼/夜再各配一张(暗色图选填):
        <Text strong>暗色图必须完全不透明</Text>(它直接盖在亮色图上,带透明区会混色),且<Text strong>与亮色图同版式、同位置</Text>(昼夜切换是 0.25 秒交叉淡入,错位会抖)。
        <Text strong>只有「桌面·亮色图」必填</Text>,其余不传按回退规则取图(移动缺省→用桌面图,暗色缺省→用亮色图)。启用中的按排序轮播;一条都没有时首页顶部这一块不显示。图片 PNG/JPG/WebP,单张 ≤5MB。
      </Paragraph>
      <Card
        title={`共 ${rows.length} 条 · 启用 ${rows.filter((b) => b.enabled).length} 条`}
        extra={<Space size={8}><RefreshButton onClick={load} loading={loading} /><Button type="primary" icon={<PlusOutlined />} onClick={() => openEditor('new')}>新建 Banner</Button></Space>}
      >
        <AdminTable<Banner> ghost rowKey="id" columns={columns} dataSource={rows} loading={loading} pagination={false} scroll={{ x: sumColumnWidths(columns) }}
          locale={{ emptyText: <AdminEmpty text="还没有配置 Banner。一条都没有时,玩家首页顶部这一块不显示 —— 不会有任何占位图。" /> }} />
      </Card>

      <Modal
        open={editing !== null}
        title={editing === 'new' ? '新建 Banner' : '编辑 Banner'}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={busy}
        width={620}
        destroyOnHidden
      >
        <Form<FormValues> form={form} layout="vertical" onFinish={submit}>
          <Divider orientation="left" style={{ margin: '4px 0 12px' }}>桌面横幅图(建议 {BANNER_DESK_HINT},电脑端按这个比例缩放)</Divider>
          <Space size={24} wrap>
            <SlotUpload slot="deskLight" label="亮色图(昼)" required />
            <SlotUpload slot="deskDark" label="暗色图(夜)" dark />
          </Space>

          <Divider orientation="left" style={{ margin: '16px 0 12px' }}>移动图(建议 {BANNER_MOB_HINT},不传则用桌面图)</Divider>
          <Paragraph type="danger" style={{ marginTop: -4, fontSize: 12 }}>
            留空会拿桌面图填手机位:两端比例不同,手机上<Text strong type="danger">左右各裁掉 {BANNER_MOB_FALLBACK_CROP_PCT}%</Text>,图上的字通常会丢。
            确实要留空,就把主体与文字放在桌面画布的第 {BANNER_MOB_FALLBACK_SAFE_PX.from}~{BANNER_MOB_FALLBACK_SAFE_PX.to} 像素之间。
          </Paragraph>
          <Space size={24} wrap>
            <SlotUpload slot="mobLight" label="亮色图(昼)" />
            <SlotUpload slot="mobDark" label="暗色图(夜)" dark />
          </Space>

          <Divider style={{ margin: '16px 0 12px' }} />
          <Form.Item label="跳转链接(选填)" name="ctaHref" extra="点击整张 Banner 跳转的地址;留空则不跳转。例:/checkin、/vip、/games/launch/xxx" style={{ marginBottom: 0 }}>
            <Input maxLength={300} placeholder="例:/checkin" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
