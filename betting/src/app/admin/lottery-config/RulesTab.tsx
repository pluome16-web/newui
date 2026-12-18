'use client';
import { useCallback, useDeferredValue, useEffect, useState } from 'react';
import { App, Button, Col, Input, Popconfirm, Row, Space, Typography } from 'antd';
import { AdminEmpty } from '@/components/admin';
import { LotteryRuleMarkdown } from '@/lib/lotteryRuleMarkdown';
import { RULE_DOC_MAX_CHARS, countRuleChars, groupThousands, ruleDocIntent } from '@/lib/lotteryRuleDocSpec';
import { useAdminTime } from '@/components/admin/adminTime';

// 六合彩配置页 · 「玩法规则」页签(2026-09-13 战役「六合彩修复」T16,PRD 2026-09-11-lottery-history-and-rules §3.2.1)。
// 左边写 markdown、右边实时预览(桌面并排、窄屏上下)。预览渲染的是**玩家弹层同一个组件** `LotteryRuleMarkdown`,
// 只是外层样式换成后台的 `.admin-md` —— 所以运营在这里看到的元素与玩家看到的一一对应。
// 字数与超限判定走纯层 `lotteryRuleDocSpec`,与接口的拒绝同一个函数。

const { Text } = Typography;
const PANE_HEIGHT = 520;

export function RulesTab({ canManage }: { canManage: boolean }) {
  const { message } = App.useApp();
  const t = useAdminTime();
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [meta, setMeta] = useState<{ updatedBy: string | null; updatedAt: string | null }>({ updatedBy: null, updatedAt: null });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const preview = useDeferredValue(text);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const j = await fetch('/api/admin/lottery/rules', { cache: 'no-store' }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error);
      setSaved(j.data.content);
      setText(j.data.content);
      setMeta({ updatedBy: j.data.updatedBy, updatedAt: j.data.updatedAt });
    } catch (e) { setLoadError(e instanceof Error ? e.message : '加载失败'); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const chars = countRuleChars(text);
  const intent = ruleDocIntent(text);
  const dirty = saved !== null && text !== saved;
  // 清空一篇已经发布的规则 = 玩家端入口当场消失,要确认一次;本来就是空的不用问。
  const confirmClear = intent.kind === 'clear' && !!saved && saved.trim() !== '';

  const save = async () => {
    setSaving(true);
    try {
      const j = await fetch('/api/admin/lottery/rules', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text }),
      }).then((r) => r.json());
      if (!j.ok) { message.error(j.error); return; }
      if (j.data.action === 'cleared') message.success('玩法规则已清空 —— 玩家端不再显示「玩法规则」入口');
      else message.success(`玩法规则已保存(${groupThousands(j.data.chars)} 字),玩家端立即生效`);
      await load();
    } catch { message.error('保存失败,请稍后重试'); } finally { setSaving(false); }
  };

  if (loadError) return <AdminEmpty text={`玩法规则加载失败:${loadError}`} action={load} actionLabel="重试" />;
  if (saved === null) return <div style={{ padding: 24 }}>加载中…</div>;

  // 要确认的那一种(清空已发布的规则)由 Popconfirm 接管点击,按钮自己不再挂 onClick —— 否则点一下就直接保存了。
  const saveBtn = (onClick?: () => void) => (
    <Button type="primary" loading={saving} disabled={!canManage || !dirty} onClick={onClick}>
      {intent.kind === 'clear' ? '清空并保存' : '保存规则'}
    </Button>
  );

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Text type="secondary">
        玩家在六合彩页标题旁点「玩法规则」看到的就是右边的样子。支持标题、列表、表格、引用、分隔线、链接、行内代码;
        <b>不支持 HTML 与图片</b>(写了会原样显示成文字),链接只认 http / https / mailto。<b>清空保存 = 玩家端不显示入口</b>,平台不提供默认文案。
      </Text>
      <Row justify="space-between" align="middle" gutter={[16, 8]}>
        <Col>
          <Text type="secondary">{meta.updatedAt ? `上次保存:${t.dateTime(meta.updatedAt)}(${t.tzLabel})· ${meta.updatedBy ?? '—'}` : '还没有保存过'}</Text>
        </Col>
        <Col>
          <Space size="middle">
            <Text type={intent.kind === 'tooLong' ? 'danger' : 'secondary'} className="font-mono tabular-nums">
              {groupThousands(chars)} / {groupThousands(RULE_DOC_MAX_CHARS)} 字
            </Text>
            {canManage && (confirmClear
              ? <Popconfirm title="清空后玩家端「玩法规则」入口会消失,确定保存?" okText="清空" okButtonProps={{ danger: true }} onConfirm={save}>{saveBtn()}</Popconfirm>
              : saveBtn(() => void save()))}
          </Space>
        </Col>
      </Row>
      {intent.kind === 'tooLong' && <Text type="danger">{intent.message}</Text>}
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>Markdown 原文</Text>
          <Input.TextArea
            value={text} disabled={!canManage} status={intent.kind === 'tooLong' ? 'error' : undefined}
            onChange={(e) => setText(e.target.value)} spellCheck={false}
            placeholder={'# 玩法规则\n\n## 特码\n\n- 开出号码为 49 时,两面、色波、半波退还本金\n\n| 玩法 | 赔率 |\n|---|---|\n| 特码 | 48.8 |'}
            style={{ height: PANE_HEIGHT, resize: 'none', fontFamily: 'var(--font-mono), ui-monospace, monospace', fontSize: 13 }}
          />
        </Col>
        <Col xs={24} lg={12}>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>玩家端预览</Text>
          <div style={{ height: PANE_HEIGHT, overflow: 'auto', border: '1px solid #f0f0f0', borderRadius: 8, padding: 16 }}>
            {preview.trim()
              ? <LotteryRuleMarkdown source={preview} className="admin-md" />
              : <AdminEmpty text="还没写规则 —— 玩家端不会显示「玩法规则」入口" />}
          </div>
        </Col>
      </Row>
    </Space>
  );
}
