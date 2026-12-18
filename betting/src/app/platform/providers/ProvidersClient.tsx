'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Alert, App, Button, Card, Col, Input, Modal, Row, Select, Space, Switch, Tag, Tooltip, Typography,
} from 'antd';
import { AdminPageHeader, StatusTag, useAdminTime } from '@/components/admin';
import { DISABLE_REASONS, disableReasonLabel } from '@/lib/gameStateSpec';
import {
  INTEGRATION_STATE_TEXT, PROBE_SCOPE_TEXT, PROVIDER_TEST_LIMIT, PROVIDER_SYNC_LIMIT, ELITEHUBZ_PROVIDER,
  probeScopeOf, formatProbeDetail,
  type ProbeResult, type ProviderCardJson, type SyncRunResult,
} from '@/lib/providerConsoleSpec';
import { CATALOG_SYNC, SYNC_INTERVAL_FIELD, SYNC_INTERVAL_MIN_MINUTES } from '@/lib/providerIntegrationSpec';
import { PROVIDER_CAPS } from '@/lib/providerCapabilities';
import { fmtEvery } from '@/lib/cronSpec';
import { EH_DEMO_BLOCKED_TEXT, EH_CHANNEL_LABEL, type EhDemoState } from '@/lib/ehDemoSpec';

const { Text, Paragraph } = Typography;

// 平台侧「游戏供应商接入」(task-06,PRD §3.5):一家一张卡。
//
// 四态、文案、探针档位全部来自 `providerConsoleSpec` / `providerIntegrationSpec` —— 本文件**不写任何四态字面量**
// (守卫钉住)。密钥项永远只显示「已配置(最后更新时间)」+ 掩码,输入框留空 = 不改。
//
// 卡片一列竖排而不是三列并排:每张卡里是一份 4~5 项的表单加两行结果,三列并排在 1350 宽下每列只剩 ~330px,
// 输入框会被压成一截;竖排让每张卡都用满内容列的宽度(同屏各页宽度一致那条口径)。

interface ToggleDraft { card: ProviderCardJson; reason: string | undefined }

// EliteHubz 试玩通道开关(task-07,裁决 D-16):
// 服务器 `.env` 的 `ELITEHUBZ_DEMO` 是总闸,这个开关是二次控制;总闸关着时开关锁死,并把「为什么点了没用」
// 说出来 —— 那句话不是这里编的,是判定层给的(`blockedReason` → `EH_DEMO_BLOCKED_TEXT`)。
// 试玩通道下玩家的下注**不经钱包、不产生账本流水**,而画面看起来与真玩一模一样 ——
// 所以「开」的方向要二次确认,「关」(切回真钱)不拦。
function EhDemoSwitch() {
  const { message, modal } = App.useApp();
  const [state, setState] = useState<EhDemoState | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/platform/providers/demo');
      const json = await res.json();
      if (json.ok) setState(json.data);
    } catch { /* 读不到就不渲染,不打扰 */ }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!state) return null;

  const apply = async (on: boolean) => {
    setBusy(true);
    try {
      const res = await fetch('/api/platform/providers/demo', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: ELITEHUBZ_PROVIDER, on }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      setState(json.data);
      message.success(json.data.effective ? `已切到${EH_CHANNEL_LABEL.demo}通道` : `已切到${EH_CHANNEL_LABEL.real}通道`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const onChange = (on: boolean) => {
    if (!on) { apply(false); return; }
    modal.confirm({
      title: '确认切到试玩通道?',
      okText: '已知悉,切到试玩',
      okButtonProps: { danger: true },
      cancelText: '取消',
      content: (
        <Paragraph style={{ marginBottom: 0 }}>
          试玩通道下玩家的下注<b>不经钱包、不产生任何账本流水</b>,也不计返水与打码,而画面看起来与真玩一模一样。
          仅在没有真实玩家的实例上用于演示;玩家页面会带「{EH_CHANNEL_LABEL.demo}」标识。
        </Paragraph>
      ),
      onOk: () => apply(true),
    });
  };

  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }} data-testid="eh-demo-switch">
      <Space wrap>
        <Text strong>试玩通道</Text>
        <Switch
          checked={state.adminOn}
          disabled={busy || !state.serverAllows}
          loading={busy}
          checkedChildren="开"
          unCheckedChildren="关"
          onChange={onChange}
        />
        {state.channel === 'demo'
          ? <Tag color="orange">当前:{EH_CHANNEL_LABEL.demo}通道 · 不经钱包、无账本流水</Tag>
          : <Tag color="green">当前:{EH_CHANNEL_LABEL.real}通道</Tag>}
      </Space>
      {/* 总闸拦下时:说清为什么、怎么才能开。**这一句是判定层给的,不是这里编的**。 */}
      {!state.serverAllows && state.blockedReason ? (
        <Alert type="info" showIcon message="这个开关当前不起作用" description={EH_DEMO_BLOCKED_TEXT[state.blockedReason]} />
      ) : null}
    </Space>
  );
}

export function ProvidersClient() {
  const { message, modal } = App.useApp();
  const T = useAdminTime();
  const [cards, setCards] = useState<ProviderCardJson[]>([]);
  const [loading, setLoading] = useState(true);
  /** 表单草稿:provider → 字段键 → 输入值。密钥项的草稿是**运营新输入的明文**,保存后清空。 */
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [lastProbe, setLastProbe] = useState<Record<string, ProbeResult>>({});
  const [lastSync, setLastSync] = useState<Record<string, SyncRunResult>>({});
  const [toggleDraft, setToggleDraft] = useState<ToggleDraft | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/platform/providers');
      const j = await r.json();
      if (!j.ok) { message.error(j.error || '读取失败'); return; }
      const list = j.data.providers as ProviderCardJson[];
      setCards(list);
      // 草稿以服务端的非密钥项明文为底;密钥项草稿一律空(留空 = 不改)。
      setDrafts(Object.fromEntries(list.map((c) => [
        c.provider,
        Object.fromEntries(c.fields.map((f) => [f.key, f.secret ? '' : f.value])),
      ])));
    } finally { setLoading(false); }
  }, [message]);

  useEffect(() => { void load(); }, [load]);

  function replaceCard(next: ProviderCardJson) {
    setCards((cs) => cs.map((c) => (c.provider === next.provider ? next : c)));
    setDrafts((d) => ({
      ...d,
      [next.provider]: Object.fromEntries(next.fields.map((f) => [f.key, f.secret ? '' : f.value])),
    }));
  }

  async function save(card: ProviderCardJson) {
    setBusy(card.provider);
    try {
      const set = drafts[card.provider] ?? {};
      const res = await fetch('/api/platform/providers', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: card.provider, set }),
      });
      const j = await res.json();
      if (!j.ok) { message.error(j.error || '保存失败'); return; }
      replaceCard(j.data.provider);
      message.success(`已保存 ${card.name} 的参数`);
    } finally { setBusy(null); }
  }

  async function clearSecret(card: ProviderCardJson, key: string, label: string) {
    modal.confirm({
      title: `清除 ${card.name} 的${label}?`,
      content: '清除后这一项变成「未配置」;连接开着时会被拒绝 —— 先关闭连接再清。',
      okText: '清除', okButtonProps: { danger: true },
      onOk: async () => {
        const res = await fetch('/api/platform/providers', {
          method: 'PUT', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider: card.provider, clearSecrets: [key] }),
        });
        const j = await res.json();
        if (!j.ok) { message.error(j.error || '清除失败'); return; }
        replaceCard(j.data.provider);
        message.success(`已清除 ${card.name} 的${label}`);
      },
    });
  }

  async function test(card: ProviderCardJson) {
    setBusy(card.provider);
    try {
      const res = await fetch('/api/platform/providers/test', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: card.provider }),
      });
      const j = await res.json();
      if (!j.ok) { message.error(j.error || '测试失败', 8); return; }
      const r = j.data.result as ProbeResult;
      setLastProbe((m) => ({ ...m, [card.provider]: r }));
      (r.ok ? message.success : message.warning)(`${card.name}:${formatProbeDetail(r)}`, 8);
      await load();
    } finally { setBusy(null); }
  }

  // 「立即同步」(task-20)。**跑完要显示计数**,只说「成功」的话「同步了 0 款」与「同步了 3366 款」
  // 长得一模一样。EliteHubz 实测约 50 秒,所以要二次确认(告诉运营会等多久 + 一小时只能点一次)。
  async function runSync(card: ProviderCardJson) {
    setBusy(card.provider);
    try {
      const res = await fetch('/api/platform/providers/sync', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: card.provider }),
      });
      const j = await res.json();
      if (!j.ok) { message.error(j.error || '同步失败', 10); return; }
      const r = j.data.result as SyncRunResult;
      setLastSync((m) => ({ ...m, [card.provider]: r }));
      replaceCard(j.data.provider);
      message.success(`${card.name}:同步完成,用时 ${(r.ms / 1000).toFixed(1)} 秒 —— 明细见卡片上的「最近一次同步」`, 8);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '同步失败', 10);
    } finally { setBusy(null); }
  }

  function onSync(card: ProviderCardJson) {
    modal.confirm({
      title: `立即同步 ${card.name} 的游戏目录?`,
      okText: '开始同步',
      cancelText: '取消',
      content: (
        <Paragraph style={{ marginBottom: 0 }}>
          现在就去拉对方的完整目录并核对上下架(EliteHubz 实测约 <b>50 秒</b>,期间请不要关页面)。
          每家<b>每 {SYNC_INTERVAL_MIN_MINUTES} 分钟只能点 {PROVIDER_SYNC_LIMIT.limit} 次</b> ——
          一次同步要拉对方几千款目录并下载上千张封面,连点的代价全在对方身上。
        </Paragraph>
      ),
      onOk: () => runSync(card),
    });
  }

  async function submitToggle(card: ProviderCardJson, enabled: boolean, reason: string | null) {
    setBusy(card.provider);
    try {
      const res = await fetch('/api/platform/providers/toggle', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: card.provider, enabled, disabledReason: reason }),
      });
      const j = await res.json();
      if (!j.ok) { message.error(j.error || '操作失败', 8); return false; }
      replaceCard(j.data.provider);
      message.success(enabled
        ? `${card.name} 的连接已开启 —— 玩家能开新局了`
        : `${card.name} 的连接已关闭 —— 该供应商全部游戏不能开新局;在飞的派彩、结算照常。已发运维告警`, 8);
      return true;
    } finally { setBusy(null); }
  }

  function onSwitch(card: ProviderCardJson, next: boolean) {
    if (next) {
      modal.confirm({
        title: `开启 ${card.name} 的连接?`,
        content: '开启后玩家能在该供应商的游戏里开新局。参数错了的表现是启动被拒或回调验签失败 —— 建议先点「测试连接」。',
        okText: '开启',
        onOk: () => submitToggle(card, true, null),
      });
      return;
    }
    setToggleDraft({ card, reason: undefined });
  }

  return (
    <div>
      <AdminPageHeader
        title="游戏供应商接入"
        desc="三家供应商的接口参数、签名密钥、连接开关都在这里。关闭 = 玩家不能开新局,在飞的派彩、结算、冲正、退款照常;关闭原因决定玩家端是遮罩(上游维护)还是整卡消失(其余三档)。密钥保存后任何页面都不再显示。"
      />

      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        {cards.map((card) => {
          const text = INTEGRATION_STATE_TEXT[card.state];
          const draft = drafts[card.provider] ?? {};
          const scope = probeScopeOf(card.provider);
          const probe = lastProbe[card.provider];
          const sync = lastSync[card.provider];
          // **按登记表判有没有目录同步**(`providerCapabilities` 是纯表,客户端安全;
          // 服务端那张 `providerRegistry` 带 server-only,守卫钉住两张表键集相等)。
          // 没有目录同步的家 **按钮根本不渲染**,不是渲染了点不动。
          const syncMeta = PROVIDER_CAPS[card.provider]?.catalogSync ? CATALOG_SYNC[card.provider] : undefined;
          // 总闸命中时开关照库值显示但不给点:点了也没用,而「点了没反应」正是要避免的形态。
          const switchLocked = text.switchLocked || busy === card.provider;
          return (
            <Card
              key={card.provider}
              loading={loading}
              title={(
                <Space size={8}>
                  <span>{card.name}</span>
                  <StatusTag status={text.tag} />
                  {card.disabledReason && !card.enabled && (
                    <Tag style={{ marginInlineEnd: 0 }}>原因:{disableReasonLabel(card.disabledReason)}</Tag>
                  )}
                  {card.configSource === 'env-migrated' && (
                    <Tooltip title="这一行是首次读取时从服务器 .env 自动导入的;之后 .env 不再被读取,以这里为准。">
                      <Tag color="blue" style={{ marginInlineEnd: 0 }}>导自服务器 .env</Tag>
                    </Tooltip>
                  )}
                </Space>
              )}
              extra={(
                <Space>
                  <Text type="secondary">连接</Text>
                  <Switch
                    checked={card.enabled}
                    disabled={switchLocked}
                    loading={busy === card.provider}
                    checkedChildren="开"
                    unCheckedChildren="关"
                    onChange={(v) => onSwitch(card, v)}
                  />
                </Space>
              )}
            >
              <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                <Alert
                  type={text.alert}
                  showIcon
                  message={text.hint}
                  description={card.readError ? `读取失败:${card.readError}` : undefined}
                />

                <Text type="secondary">
                  在库 {card.stats.inLibrary} 款 · 被租户上架 {card.stats.publishedByTenants} 款
                  {card.updatedAt ? ` · 最后修改 ${T.dateTime(card.updatedAt)}${card.updatedBy ? `(${card.updatedBy})` : ''}` : ''}
                </Text>

                {/* 试玩通道开关**只在 EliteHubz 这张卡**(按 provider 键判,不按数组下标):别家没有这条通道。 */}
                {card.provider === ELITEHUBZ_PROVIDER && <EhDemoSwitch />}

                <Row gutter={[16, 12]}>
                  {card.fields.map((f) => (
                    <Col key={f.key} xs={24} lg={12}>
                      <Space direction="vertical" size={4} style={{ width: '100%' }}>
                        <Text strong>
                          {f.label}
                          {f.required && <Text type="danger"> *</Text>}
                          {!f.required && <Text type="secondary">(选填)</Text>}
                        </Text>
                        {f.secret ? (
                          <Space.Compact style={{ width: '100%' }}>
                            <Input.Password
                              value={draft[f.key] ?? ''}
                              onChange={(e) => setDrafts((d) => ({ ...d, [card.provider]: { ...d[card.provider], [f.key]: e.target.value } }))}
                              placeholder={f.configured ? `${f.value} 已配置 —— 留空 = 不改,填入新值即更换` : '未配置,粘贴对方给的密钥'}
                              autoComplete="new-password"
                            />
                            {f.configured && (
                              <Button danger onClick={() => clearSecret(card, f.key, f.label)} disabled={busy === card.provider}>清除</Button>
                            )}
                          </Space.Compact>
                        ) : (
                          <Input
                            value={draft[f.key] ?? ''}
                            onChange={(e) => setDrafts((d) => ({ ...d, [card.provider]: { ...d[card.provider], [f.key]: e.target.value } }))}
                            placeholder={f.required ? '必填' : '留空 = 用默认值'}
                          />
                        )}
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {f.secret && f.configured
                            ? `已配置${f.updatedAt ? `,最后更新 ${T.dateTime(f.updatedAt)}` : ''}。出于安全,保存后任何页面都不再显示。`
                            : ''}
                          {f.hint ? `${f.secret && f.configured ? ' ' : ''}${f.hint}` : ''}
                          {/* 「默认周期」是每家各一个数,写在服务端那条 job 上;这里从登记表取,不在页面手抄。 */}
                          {f.key === SYNC_INTERVAL_FIELD && syncMeta
                            ? ` 这家的默认周期是每 ${fmtEvery(syncMeta.defaultMs)}一次。`
                            : ''}
                        </Text>
                      </Space>
                    </Col>
                  ))}
                </Row>

                <Space wrap>
                  <Button type="primary" loading={busy === card.provider} onClick={() => save(card)}>保存参数</Button>
                  <Tooltip title={`每家每分钟最多 ${PROVIDER_TEST_LIMIT.limit} 次;${scope ? PROBE_SCOPE_TEXT[scope] : ''}`}>
                    <Button loading={busy === card.provider} onClick={() => test(card)}>测试连接</Button>
                  </Tooltip>
                  {/* 没有目录同步的家**不渲染这颗按钮**(不是渲染了点不动)。 */}
                  {syncMeta && (
                    <Tooltip title={`现在就去拉一次完整目录并核对上下架;每家每 ${SYNC_INTERVAL_MIN_MINUTES} 分钟最多 ${PROVIDER_SYNC_LIMIT.limit} 次。定时那条是每 ${fmtEvery(syncMeta.defaultMs)}一次(可在上面「目录同步周期」里改)。`}>
                      <Button loading={busy === card.provider} onClick={() => onSync(card)}>立即同步</Button>
                    </Tooltip>
                  )}
                  {scope && <Text type="secondary">{PROBE_SCOPE_TEXT[scope]}</Text>}
                </Space>

                <Paragraph style={{ marginBottom: 0 }}>
                  <Text type="secondary">最近一次测试:</Text>{' '}
                  {card.lastCheckAt ? (
                    <Space size={6} wrap>
                      <Tag color={card.lastCheckOk ? 'green' : 'red'} style={{ marginInlineEnd: 0 }}>{card.lastCheckOk ? '通' : '不通'}</Tag>
                      <Text>{T.dateTime(card.lastCheckAt)}</Text>
                      <Text code>{card.lastCheckDetail ?? '—'}</Text>
                    </Space>
                  ) : <Text type="secondary">还没测过</Text>}
                  {probe && !card.lastCheckAt && <Text code>{formatProbeDetail(probe)}</Text>}
                </Paragraph>

                {/* 同步结果**逐项列出来**:只说「成功」的话,同步了 0 款和同步了 3366 款长得一模一样。 */}
                {sync && (
                  <Alert
                    type="success"
                    showIcon
                    message={`最近一次同步:用时 ${(sync.ms / 1000).toFixed(1)} 秒`}
                    description={sync.counts.length > 0 ? (
                      <Space size={[12, 4]} wrap>
                        {sync.counts.map((c) => (
                          <Text key={c.key}>{c.label} <Text strong>{c.value}</Text></Text>
                        ))}
                      </Space>
                    ) : <Text code>{sync.raw}</Text>}
                  />
                )}
              </Space>
            </Card>
          );
        })}
      </Space>

      {/* 关闭连接:原因必填(四档,与单款停用同一套),确认键用危险色 —— 这是会停掉一家收入的动作。 */}
      <Modal
        open={toggleDraft !== null}
        title={toggleDraft ? `关闭 ${toggleDraft.card.name} 的连接?` : ''}
        okText="已核实,关闭"
        okButtonProps={{ danger: true, disabled: !toggleDraft?.reason, loading: busy === toggleDraft?.card.provider }}
        cancelText="取消"
        onCancel={() => setToggleDraft(null)}
        onOk={async () => {
          if (!toggleDraft?.reason) return;
          const ok = await submitToggle(toggleDraft.card, false, toggleDraft.reason);
          if (ok) setToggleDraft(null);
        }}
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Text>
            关闭后该供应商全部游戏不能开新局(启动 / 钱包认证 / 下注拒);在飞的派彩、结算、冲正、退款照常。
            会发一条运维告警。
          </Text>
          <div>
            <Text strong>关闭原因 <Text type="danger">*</Text></Text>
            <Select
              style={{ width: '100%', marginTop: 4 }}
              placeholder="选一个原因(决定玩家端是遮罩还是消失)"
              value={toggleDraft?.reason}
              onChange={(v) => setToggleDraft((d) => (d ? { ...d, reason: v } : d))}
              options={DISABLE_REASONS.map((r) => ({ value: r.key, label: r.label }))}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              「上游维护」→ 玩家端显示遮罩卡「维护中」;其余三档 → 整卡消失。后台游戏库里仍然看得见,整批标「供应商未启用」。
            </Text>
          </div>
        </Space>
      </Modal>
    </div>
  );
}
