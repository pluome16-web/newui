'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Alert, Button, Card, InputNumber, Modal, Space, Switch, Table, Tag, Tooltip, Typography,
} from 'antd';
import { ArrowLeftOutlined } from '@ant-design/icons';
import { AdminPageHeader, useAdminTime } from '@/components/admin';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';
import { COL_NAME } from '@/lib/adminColumnWidths';
import { GATE_DEFAULT_REQUIRED, defaultsOnGateToggle } from '@/lib/approvalPageSpec';
import { callJson, type ApprovalConfigView } from '../approvals/approvalsShared';

const { Text, Paragraph } = Typography;

// 审批设置(2026-09-22 从「审批待办」`/admin/approvals` 拆出;拆前原是那页最下方一张
// `SettingsCard`)。内容与判定口径**一字未改**,只是换了个外壳:原来靠 `#approval-settings`
// 锚点从待办页滚过来,现在是一个真实地址,两页互相各有一个跳转入口(这里的「返回审批待办」
// + 待办页页头与告警条的「审批设置」)。

/** 「返回审批待办」的地址。 */
const APPROVALS_PATH = '/admin/approvals';

export function ApprovalSettingsClient() {
  const router = useRouter();
  const [cfg, setCfg] = useState<ApprovalConfigView | null>(null);
  const [cfgErr, setCfgErr] = useState<string | null>(null);

  const loadCfg = useCallback(async () => {
    setCfgErr(null);
    try { setCfg(await callJson('/api/admin/approvals/config')); }
    catch (e) { setCfgErr(e instanceof Error ? e.message : '加载失败'); }
  }, []);
  useEffect(() => { void loadCfg(); }, [loadCfg]);

  return (
    <>
      <AdminPageHeader
        title="审批设置"
        desc="总开关,以及各类操作各自需要几个人批准。谁批得了取决于是否持有对应权限,见 操作员管理 / 角色权限。"
        extra={<Button icon={<ArrowLeftOutlined />} onClick={() => router.push(APPROVALS_PATH)}>返回审批待办</Button>}
      />
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        {cfgErr && (
          <Alert type="error" showIcon message="审批设置没加载出来" description={cfgErr}
            action={<Button size="small" onClick={() => void loadCfg()}>重试</Button>} />
        )}
        {cfg && <SettingsCard cfg={cfg} reload={loadCfg} />}
      </Space>
    </>
  );
}

// 审批设置那张表(每类动作一行)。「需要几人批准」那一格是输入框 + 「固定开启」标签,实测需要 300。
const SETTINGS_W = { label: COL_NAME, required: 300, approvers: COL_NAME } as const;
const SETTINGS_X = Object.values(SETTINGS_W).reduce((a, b) => a + b, 0);

// ── 审批设置 ────────────────────────────────────────────────────────────────
function SettingsCard({ cfg, reload }: { cfg: ApprovalConfigView; reload: () => Promise<void> }) {
  const T = useAdminTime();
  const [enabled, setEnabled] = useState(cfg.enabled);
  const [required, setRequired] = useState<Record<string, number>>(cfg.required);
  const [saving, setSaving] = useState(false);
  /** 刚拨开总开关时,自动补成默认人数的类别数(0 = 没补 / 不用说明)。 */
  const [filled, setFilled] = useState(0);
  useEffect(() => { setEnabled(cfg.enabled); setRequired(cfg.required); setFilled(0); }, [cfg]);

  // 总开关关着时接口回的是**生效值**(各类 0),运营只拨开关、不逐类改数就保存,存进去的就是「闸开着、各类 0 人」。
  // 所以**拨开的那一刻**把非固定开启且为 0 的类别补成默认人数(`defaultsOnGateToggle`;只补表单里的值,
  // 保存仍走原接口与原判定,服务端不改数)。只在这一下补:运营随后显式改回 0、再保存,值保持 0。
  const toggleGate = (on: boolean) => {
    const r = defaultsOnGateToggle({ wasEnabled: enabled, nowEnabled: on, required, actions: cfg.actions });
    setEnabled(on);
    setRequired(r.required);
    setFilled(on ? r.filled : 0);
  };

  const dirty = enabled !== cfg.enabled
    || cfg.actions.some((a) => (required[a.key] ?? 1) !== (cfg.required[a.key] ?? 1));

  const save = async (confirmCancel = false) => {
    setSaving(true);
    try {
      const d = await callJson('/api/admin/approvals/config', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled, required, confirmCancel }),
      });
      // 关总开关 / 调低人数也算放松管控(Q8 = A):闸开着时它们会被转成审批单,
      // 这一卡片上的开关与人数**必须回读服务端的值**,否则运营看到自己刚拨的那一下还在。
      notifyTenantSave(d, d.cancelled > 0 ? `已保存,并撤销了 ${d.cancelled} 条待审申请` : '审批设置已保存', () => void reload());
      await reload();
    } catch (e) {
      const msg = e instanceof Error ? e.message : '保存失败';
      // 关闸会撤销在途申请 —— 后端先返回 409 让人确认,不静默撤销。
      if (/待审申请将被撤销/.test(msg)) {
        Modal.confirm({
          title: '关闭后,待审申请会被撤销', content: msg, okText: '确认关闭', cancelText: '再想想',
          onOk: () => save(true),
        });
      } else {
        notifyTenantSaveError(e);
      }
    } finally { setSaving(false); }
  };


  return (
    <Card title="审批设置">
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {!cfg.enabled && (
          <Alert type="info" showIcon message="审批闸已关闭,除「固定开启」的几类外,操作都直接执行"
            description="打开之后,这几类操作会变成「一个人提交、另一个人批准」。" />
        )}
        {/* 近 7 天**所有**放松过管控的配置保存都列出来(T13b / PRD §3.3)——
            原来只读最近一条 `approval.config` 的标记,下一次正常保存就把它盖掉,
            于是「上周三谁把自动放行额度调高了」再也看不见。而这条告警条存在的全部理由,
            就是让绕过变成一件被记录且显眼的事。 */}
        {cfg.weakenings.length > 0 && (
          <Alert
            type="warning" showIcon
            message={`近 7 天有 ${cfg.weakenings.length} 次改动降低了管控`}
            description={
              <Space direction="vertical" size={2} style={{ width: '100%' }}>
                {cfg.weakenings.map((w, i) => (
                  <Text key={`${w.at}-${i}`}>
                    {T.dateTime(w.at)} · {w.by ?? '未知操作人'} · {w.labels.length > 0 ? w.labels.join('、') : '(未记录具体项)'}
                    {w.soloExit ? ' · 单人放行(审批人再也凑不齐,走了防锁死出口)' : w.viaApproval ? ' · 已经过审批' : ''}
                  </Text>
                ))}
              </Space>
            }
          />
        )}
        <div>
          <Space>
            <Switch checked={enabled} disabled={!cfg.canEdit} onChange={toggleGate} />
            <Text strong>启用审批闸</Text>
            <Text type="secondary">
              本租户当前有 {cfg.approvers} 名可当审批人的在职操作员(启用至少需要 {cfg.minApprovers} 名)
            </Text>
          </Space>
          {filled > 0 && (
            <Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
              已为 {filled} 类补上默认的 {GATE_DEFAULT_REQUIRED} 人,可在表里逐类调整;保存之后才生效。
            </Paragraph>
          )}
          {cfg.approvers < cfg.minApprovers && (
            <Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
              人数不够时打不开:审批闸要求提交人和批准人是两个不同的账号。请先到 操作员管理 添加一名操作员,
              并在 角色权限 里给他勾上「审批待办」。
            </Paragraph>
          )}
        </div>

        {/* 「1」的含义只能靠读者自己对:是提交人之外再要 1 个别人批准,不是「两个人」(走查 #42,TW6)。 */}
        <Paragraph type="secondary" style={{ margin: 0 }}>
          「需要几人批准」指提交人之外还需要几个人批准:填 1 = 另一个人批准后才生效;填 0 = 这一类不需要审批,提交人自己操作就直接执行。
        </Paragraph>
        <Table
          size="middle" rowKey="key" pagination={false} dataSource={cfg.actions}
          scroll={{ x: SETTINGS_X }}
          columns={[
            { title: '操作类型', dataIndex: 'label', width: SETTINGS_W.label },
            {
              // 固定开启的那几类:**下限 1、总开关关着也能改**(T15)。做成与别的类同一个输入框、
              // 只换下限与说明,是为了不让运营在两种控件之间猜哪个是哪个。
              title: '需要几人批准(提交人之外)', width: SETTINGS_W.required,
              render: (_: unknown, a: { key: string; alwaysOn: boolean; approverCount: number }) => (
                <Space>
                  <InputNumber
                    min={a.alwaysOn ? 1 : 0} max={10} disabled={!cfg.canEdit || (!enabled && !a.alwaysOn)}
                    value={required[a.key] ?? 1}
                    onChange={(v) => setRequired((s) => ({ ...s, [a.key]: Number(v ?? (a.alwaysOn ? 1 : 0)) }))}
                  />
                  {a.alwaysOn
                    ? (
                      <Tooltip title="这一类在并入审批之前本来就是「一个人发起、另一个人确认」,所以不跟总开关走,也不能设成 0。可以调高。">
                        <Tag color="blue">固定开启 · 不受总开关影响</Tag>
                      </Tooltip>
                    )
                    : (required[a.key] ?? 1) === 0 && <Tag>该类不需要审批</Tag>}
                </Space>
              ),
            },
            {
              // **单独一列**,不跟上一格挤(T15 实机量出来的):挤在一起时「固定开启」那一行
              // 要换四行、行高 188 而别的行 86 —— 一格里的内容随数据变长把行高拉开,
              // 正是「整页看着乱」的头号根因(admin-design)。每行恒定一个元素,没有值也写得出 0 名。
              title: '批得了这一类的人', width: SETTINGS_W.approvers,
              render: (_: unknown, a: { key: string; alwaysOn: boolean; approverCount: number }) => (
                <Text type="secondary">{a.approverCount} 名在职操作员</Text>
              ),
            },
          ]}
        />

        {cfg.canEdit && (
          <Space>
            <Button type="primary" loading={saving} disabled={!dirty} onClick={() => void save()}>保存设置</Button>
            {cfg.lastChange && (
              <Text type="secondary">
                最近一次变更:{cfg.lastChange.by} · {T.dateTime(cfg.lastChange.at)}
              </Text>
            )}
          </Space>
        )}
        {!cfg.canEdit && <Text type="secondary">只有具备「管理租户设置」权限的人能改这里。</Text>}
      </Space>
    </Card>
  );
}
