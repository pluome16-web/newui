'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { COL, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import { AdminTable, AdminEmpty, AdminPageHeader, useAdminTime } from '@/components/admin';
import {
  App,
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PERMISSIONS, DEFAULT_ROLE_TEMPLATES, TENANT_SUPER_ROLE_NAME, roleEditableBy, permissionSummary } from '@/lib/permissions';
import { RESET_REASON_MAX, resetTwoFactorGreyReason, operatorIsLocked } from '@/lib/operatorSecuritySpec';

const { Title, Text } = Typography;

/**
 * 操作员表「操作」列里,「编辑 · 删除」两个链接占的**固定宽度前导槽**(2026-09-21 TW6,走查 #16)。
 * 100 = 实测两个小号链接各 42 + 它们之间与尾部各 8 的间距(1440 屏上「编辑」x=1144 → 「删除」1194 → 「重置两步验证」1244)。
 * 超管行的槽是空的,所以「重置两步验证」在每一行的左缘相同。链接的字数变了就要回来重量。
 */
const OPS_LEAD_SLOT = { display: 'inline-flex', alignItems: 'center', gap: 8, width: 100 } as const;

// ---- Types ----
interface OperatorRole {
  id: string;
  name: string;
}

interface Operator {
  id: string;
  email: string;
  name: string | null;
  status: 'ACTIVE' | 'SUSPENDED';
  isSuper: boolean;
  twoFactorEnabled: boolean;
  /** 只读(2026-09-21 T-tw78 #15):账号还在暴力破解锁定窗口内则非空(ISO 时刻串)。没有解锁能力,只读展示。 */
  lockedUntil: string | null;
  role: OperatorRole | null;
  createdAt: string;
}

interface Role {
  id: string;
  name: string;
  tenantId: string | null;
  permissions: string[];
  operatorCount: number;
}

// ---- API helper ----
async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  let payload: { ok: boolean; data?: T; error?: string };
  try {
    payload = await res.json();
  } catch {
    throw new Error('服务器响应异常');
  }
  if (!payload.ok) {
    throw new Error(payload.error || '请求失败');
  }
  return payload.data as T;
}

// Group permissions by their `.group` for the picker, preserving definition order.
//
// **给不出的权限置灰,不隐藏**(2026-09-01 盘点 #3)。隐藏会让运营以为这条权限不存在,
// 而它只是"你给不出" —— 两者对他的下一步动作完全不同(前者去提需求,后者去找超管)。
function groupedPermissions(grantable: string[]) {
  const ok = new Set(grantable);
  const groups: { group: string; options: { label: string; value: string; disabled?: boolean }[] }[] = [];
  const index = new Map<string, number>();
  for (const p of PERMISSIONS) {
    let i = index.get(p.group);
    if (i === undefined) {
      i = groups.length;
      index.set(p.group, i);
      groups.push({ group: p.group, options: [] });
    }
    groups[i].options.push({ label: p.label, value: p.key, disabled: !ok.has(p.key) });
  }
  return groups;
}

// ---- Permission picker (shared by create/edit role) ----
function PermissionPicker({
  value,
  onChange,
  grantable,
}: {
  value?: string[];
  onChange?: (v: string[]) => void;
  /** 当前操作员**给得出**的权限(服务端算,见 `/api/admin/roles` GET)。 */
  grantable: string[];
}) {
  const selected = value ?? [];
  const groups = useMemo(() => groupedPermissions(grantable), [grantable]);
  const grantableSet = useMemo(() => new Set(grantable), [grantable]);
  // 有没有给不出的?没有就不显示那句说明(全权限的超管不该看到一句与他无关的话)。
  const hasLocked = useMemo(() => PERMISSIONS.some((p) => !grantableSet.has(p.key)), [grantableSet]);

  // **模板要按同一集合过滤**:给不全的模板不出现在下拉里,不能让人点了才知道。
  const templates = useMemo(
    () => DEFAULT_ROLE_TEMPLATES.filter((t) => t.permissions.every((k) => grantableSet.has(k))),
    [grantableSet],
  );

  const applyTemplate = (perms: string[]) => {
    onChange?.([...perms]);
  };

  const setGroup = (groupValues: string[], groupKeys: string[]) => {
    // 置灰项由 antd 挡住不会进 groupValues;这里仍然过滤一道 —— 别让"界面挡住了"
    // 成为唯一的保证(服务端也校验,三处一致)。
    const others = selected.filter((k) => !groupKeys.includes(k));
    onChange?.([...others, ...groupValues.filter((k) => grantableSet.has(k))]);
  };

  return (
    <div>
      <div style={{ marginBottom: 12 }}>
        <Space wrap>
          <span style={{ color: 'rgba(0,0,0,0.45)' }}>应用模板：</span>
          <Select
            style={{ minWidth: 180 }}
            placeholder="选择模板预填权限"
            allowClear
            options={templates.map((t) => ({ label: t.name, value: t.name }))}
            onChange={(name) => {
              const t = templates.find((x) => x.name === name);
              if (t) applyTemplate(t.permissions);
              else onChange?.([]);
            }}
          />
        </Space>
        {hasLocked ? (
          <div style={{ marginTop: 8, color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>
            置灰的权限你自己不具备,因此不能授予他人；需要的话请联系超级管理员。
          </div>
        ) : null}
      </div>
      <div
        style={{
          maxHeight: 360,
          overflowY: 'auto',
          border: '1px solid #f0f0f0',
          borderRadius: 8,
          padding: 12,
        }}
      >
        {groups.map((g) => {
          const groupKeys = g.options.map((o) => o.value);
          const groupValues = selected.filter((k) => groupKeys.includes(k));
          return (
            <div key={g.group} style={{ marginBottom: 16 }}>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>{g.group}</div>
              <Checkbox.Group
                options={g.options}
                value={groupValues}
                onChange={(vals) => setGroup(vals as string[], groupKeys)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

// (2026-07-31 批 5 拆页)原为一页两个 Tab。拆成**两个菜单项、两个地址**:
// 「操作员管理」= 谁能进后台;「角色权限」= 每个角色能做什么。运营找权限时想的是后者,
// 而它原来藏在操作员页的第二个 Tab 里。
//
// **组件按段渲染,没有物理拆成两个文件**:两段的新建/编辑弹窗与权限选择器交织在一起,
// 硬拆要重写权限编辑那几个弹窗 —— 那是资损面(改错=某个角色悄悄多了权限),
// 而产品上要的是「两个入口两个地址」,这一点 section 已经做到。将来要真拆,
// 先给权限编辑补 E2E 再动。
export function OperatorsClient({ isPlatform, section, meId, meIsSuper }: {
  isPlatform: boolean;
  section: 'operators' | 'roles';
  /** 当前登录的操作员。「重置两步验证」的置灰判定要用(不能重置自己 · 非超管不能动超管)。 */
  meId: string;
  meIsSuper: boolean;
}) {
  const T = useAdminTime();
  const { message } = App.useApp();

  const [operators, setOperators] = useState<Operator[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  // 当前操作员**给得出**的权限(服务端算)。初值给空数组:拉到之前一切置灰,
  // 而不是先画成"全都能给"再收回去 —— 后者会让人以为权限被系统收走了。
  const [grantable, setGrantable] = useState<string[]>([]);
  const [opLoading, setOpLoading] = useState(false);
  const [roleLoading, setRoleLoading] = useState(false);

  // Operator modals
  const [createOpOpen, setCreateOpOpen] = useState(false);
  const [createOpForm] = Form.useForm();
  const [createOpSaving, setCreateOpSaving] = useState(false);

  const [editOp, setEditOp] = useState<Operator | null>(null);
  const [editOpForm] = Form.useForm();
  const [editOpSaving, setEditOpSaving] = useState(false);

  // 替人重置两步验证(T36)。表单起始为空(原因必填,没有要回填的值),所以没有回填时机问题。
  const [resetOp, setResetOp] = useState<Operator | null>(null);
  const [resetForm] = Form.useForm<{ reason: string }>();
  const [resetSaving, setResetSaving] = useState(false);

  // Role modals
  const [createRoleOpen, setCreateRoleOpen] = useState(false);
  const [createRoleForm] = Form.useForm();
  const [createRoleSaving, setCreateRoleSaving] = useState(false);

  const [editRole, setEditRole] = useState<Role | null>(null);
  const [editRoleForm] = Form.useForm();
  const [editRoleSaving, setEditRoleSaving] = useState(false);

  const loadOperators = useCallback(async () => {
    setOpLoading(true);
    try {
      const data = await apiFetch<{ operators: Operator[] }>('/api/admin/operators');
      setOperators(data.operators);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载操作员失败');
    } finally {
      setOpLoading(false);
    }
  }, [message]);

  const loadRoles = useCallback(async () => {
    setRoleLoading(true);
    try {
      const data = await apiFetch<{ roles: Role[]; grantable?: string[] }>('/api/admin/roles');
      setRoles(data.roles);
      setGrantable(data.grantable ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载角色失败');
    } finally {
      setRoleLoading(false);
    }
  }, [message]);

  useEffect(() => {
    // 角色页不拉操作员列表;操作员页**必须**拉角色 —— 新建操作员要选角色,
    // 不拉的话下拉是空的(运营会以为"没有角色可选")。
    if (section === 'operators') loadOperators();
    loadRoles();
  }, [loadOperators, loadRoles]);

  const roleSelectOptions = useMemo(
    () => roles.map((r) => ({ label: r.name, value: r.id })),
    [roles],
  );


  // ---- Operator: create ----
  const submitCreateOp = async () => {
    let values: { email: string; password: string; name?: string; roleId?: string };
    try {
      values = await createOpForm.validateFields();
    } catch {
      return;
    }
    setCreateOpSaving(true);
    try {
      await apiFetch<{ id: string }>('/api/admin/operators', {
        method: 'POST',
        body: JSON.stringify({
          email: values.email,
          password: values.password,
          name: values.name || undefined,
          roleId: values.roleId || undefined,
        }),
      });
      message.success('操作员已创建');
      setCreateOpOpen(false);
      createOpForm.resetFields();
      await loadOperators();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '创建失败');
    } finally {
      setCreateOpSaving(false);
    }
  };

  // ---- Operator: edit ----
  const openEditOp = (op: Operator) => {
    setEditOp(op);
    editOpForm.setFieldsValue({
      name: op.name ?? '',
      status: op.status,
      roleId: op.role?.id ?? null,
      password: '',
    });
  };

  const submitEditOp = async () => {
    if (!editOp) return;
    let values: {
      name?: string;
      status?: 'ACTIVE' | 'SUSPENDED';
      roleId?: string | null;
      password?: string;
    };
    try {
      values = await editOpForm.validateFields();
    } catch {
      return;
    }

    const patch: Record<string, unknown> = {};
    const newName = (values.name ?? '').trim();
    if (newName !== (editOp.name ?? '')) patch.name = newName;
    if (values.status && values.status !== editOp.status) patch.status = values.status;

    const newRoleId = values.roleId ?? null;
    const curRoleId = editOp.role?.id ?? null;
    if (newRoleId !== curRoleId) patch.roleId = newRoleId;

    if (values.password && values.password.length > 0) patch.password = values.password;

    if (Object.keys(patch).length === 0) {
      message.info('没有需要保存的更改');
      return;
    }

    setEditOpSaving(true);
    try {
      await apiFetch<{ updated: boolean }>(`/api/admin/operators/${editOp.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      message.success('操作员已更新');
      setEditOp(null);
      editOpForm.resetFields();
      await loadOperators();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '更新失败');
    } finally {
      setEditOpSaving(false);
    }
  };

  const submitResetTwoFactor = async () => {
    if (!resetOp) return;
    let values: { reason: string };
    try {
      values = await resetForm.validateFields();
    } catch {
      return;
    }
    setResetSaving(true);
    try {
      await apiFetch<{ reset: boolean }>(`/api/admin/operators/${resetOp.id}/reset-2fa`, {
        method: 'POST',
        body: JSON.stringify({ reason: values.reason.trim() }),
      });
      message.success(`已重置 ${resetOp.email} 的两步验证,他所有设备上的登录已下线`);
      setResetOp(null);
      resetForm.resetFields();
      await loadOperators();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '重置失败');
    } finally {
      setResetSaving(false);
    }
  };

  const deleteOp = async (op: Operator) => {
    try {
      await apiFetch<{ deleted: boolean }>(`/api/admin/operators/${op.id}`, {
        method: 'DELETE',
      });
      message.success('操作员已删除');
      await loadOperators();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '删除失败');
    }
  };

  // ---- Role: create ----
  const submitCreateRole = async () => {
    let values: { name: string; permissions?: string[] };
    try {
      values = await createRoleForm.validateFields();
    } catch {
      return;
    }
    setCreateRoleSaving(true);
    try {
      await apiFetch<{ id: string }>('/api/admin/roles', {
        method: 'POST',
        body: JSON.stringify({
          name: values.name,
          permissions: values.permissions ?? [],
        }),
      });
      message.success('角色已创建');
      setCreateRoleOpen(false);
      createRoleForm.resetFields();
      await loadRoles();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '创建失败');
    } finally {
      setCreateRoleSaving(false);
    }
  };

  // ---- Role: edit ----
  const openEditRole = (role: Role) => {
    setEditRole(role);
  };

  const submitEditRole = async () => {
    if (!editRole) return;
    let values: { name: string; permissions?: string[] };
    try {
      values = await editRoleForm.validateFields();
    } catch {
      return;
    }
    setEditRoleSaving(true);
    try {
      await apiFetch<{ updated: boolean }>(`/api/admin/roles/${editRole.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: values.name,
          permissions: values.permissions ?? [],
        }),
      });
      message.success('角色已更新');
      setEditRole(null);
      editRoleForm.resetFields();
      await loadRoles();
      // role name may have changed; refresh operators so their role label updates.
      await loadOperators();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '更新失败');
    } finally {
      setEditRoleSaving(false);
    }
  };

  const deleteRole = async (role: Role) => {
    try {
      await apiFetch<{ deleted: boolean }>(`/api/admin/roles/${role.id}`, {
        method: 'DELETE',
      });
      message.success('角色已删除');
      await loadRoles();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '删除失败');
    }
  };

  // ---- Columns ----
  const operatorColumns: ColumnsType<Operator> = [
    // 「姓名」2026-08-24 并进本格,做成上下两行 —— 与用户管理页「账号 / 昵称」同一形态。
    // 原来两列并排,列宽和 1060 > 可用 982、默认横滚;合并后省下整整一列(140px)。
    // **没有值时渲染「—」占位**(不是整个消失):一格里元素的数量不许随数据变,
    // 否则行高逐行不同,眼睛找不到稳定的行节奏(规范点名过的头号根因)。
    {
      title: '账号 / 姓名',
      dataIndex: 'email',
      key: 'email',
      width: COL_NAME + 60,
      render: (email: string, r: { name: string | null }) => (
        <Space direction="vertical" size={0}>
          <Text>{email}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>{r.name || '—'}</Text>
        </Space>
      ),
    },
    {
      title: '角色',
      key: 'role',
      width: COL.tag + 60,
      render: (_: unknown, op: Operator) => (
        <Space size={4} wrap>
          <span>{op.role?.name || '—'}</span>
          {op.isSuper && <Tag color="gold">超级管理员</Tag>}
        </Space>
      ),
    },
    {
      // 锁定态(2026-09-21 T-tw78 #15):暴力破解锁定期内的账号原来与真正正常的账号都显示绿色
      // 「正常」,运营看不出这个号此刻登不进去。只读展示,不带解锁按钮(解锁能力进 roadmap)。
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: COL.tag,
      render: (status: Operator['status'], op: Operator) => {
        if (status === 'ACTIVE' && operatorIsLocked(op.lockedUntil)) {
          return <Tag color="orange">已锁定至 {T.dateTime(op.lockedUntil).slice(11)}</Tag>;
        }
        return status === 'ACTIVE' ? (
          <Tag color="green">正常</Tag>
        ) : (
          <Tag color="red">已停用</Tag>
        );
      },
    },
    {
      title: '2FA',
      dataIndex: 'twoFactorEnabled',
      key: 'twoFactorEnabled',
      width: COL.num,
      render: (on: boolean) => (on ? <Tag color="green">是</Tag> : <Tag>否</Tag>),
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: COL.datetime,
      render: (v: string) => T.cell(v),
    },
    {
      title: '操作',
      key: 'actions',
      width: COL.ops(3),
      fixed: 'right',
      render: (_: unknown, op: Operator) => {
        // 「重置两步验证」:**点不动时置灰并说明原因**(不许隐藏、不许不说话)。判定与服务端读同一份
        // `resetTwoFactorGreyReason`;Tooltip 要包在外层可交互容器上(disabled 按钮收不到鼠标事件)。
        const grey = resetTwoFactorGreyReason({ id: meId, isSuper: meIsSuper }, op);
        const resetBtn = grey ? (
          <Tooltip title={grey}>
            <span style={{ display: 'inline-block', cursor: 'not-allowed' }}>
              <Button type="link" size="small" disabled style={{ pointerEvents: 'none' }}>重置两步验证</Button>
            </span>
          </Tooltip>
        ) : (
          <Button type="link" size="small" onClick={() => setResetOp(op)}>重置两步验证</Button>
        );
        // 超管行原来只有一个「—」(不许编辑 / 删除);现在只多这一个动作 —— 超管丢了验证器,出口就在这。
        // 「编辑 · 删除」占一个**固定宽度的前导槽**:超管行没有这两个,槽留空,于是「重置两步验证」
        // 在每一行都落在同一个 x(原来超管行的那一个链接比别的行靠左 100px,列内对不齐,走查 #16,TW6)。
        // 只对齐,不改「行操作平铺几个」的取舍。
        if (op.isSuper || op.role?.name === TENANT_SUPER_ROLE_NAME) {
          return <Space size={0}><span style={OPS_LEAD_SLOT} />{resetBtn}</Space>;
        }
        return (
          <Space size={0}>
            <span style={OPS_LEAD_SLOT}>
              <Button type="link" size="small" onClick={() => openEditOp(op)}>
                编辑
              </Button>
              <Popconfirm
                title="删除操作员"
                description={`确定删除 ${op.email} 吗？`}
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => deleteOp(op)}
              >
                <Button type="link" size="small" danger>
                  删除
                </Button>
              </Popconfirm>
            </span>
            {resetBtn}
          </Space>
        );
      },
    },
  ];

  const roleColumns: ColumnsType<Role> = [
    {
      title: '角色名',
      dataIndex: 'name',
      key: 'name',
      width: COL_NAME,
      render: (name: string) => (
        <Space size={6}>
          <span>{name}</span>
          {name === TENANT_SUPER_ROLE_NAME && <Tag color="gold">系统角色</Tag>}
        </Space>
      ),
    },
    {
      title: '权限数',
      key: 'permCount',
      width: COL.num,
      render: (_: unknown, role: Role) =>
        role.name === TENANT_SUPER_ROLE_NAME ? <Tag color="green">全部租户权限</Tag> : role.permissions.length,
    },
    {
      title: '操作员数',
      dataIndex: 'operatorCount',
      key: 'operatorCount',
      width: COL.num,
    },
    {
      title: '操作',
      key: 'actions',
      width: COL.ops(2),
      render: (_: unknown, role: Role) => {
        // The 超级管理员 role is locked: all tenant permissions, immutable.
        if (role.name === TENANT_SUPER_ROLE_NAME) {
          return <span style={{ color: 'rgba(0,0,0,0.25)' }}>系统角色,不可修改</span>;
        }
        // **严格口径**(2026-09-01 盘点 #3):角色里只要有一条你给不出的权限,整个不给编辑
        //(包括只改名字)—— 编辑表单会全量回填现有权限,"只改名字"也会连带提交越权项。
        // 与服务端 `roleEditableBy` 是**同一个纯函数**,不在这里重算一套口径。
        const editable = roleEditableBy(role.permissions, grantable, isPlatform);
        return (
          <Space>
            <Tooltip
              title={editable.ok ? '' : `该角色含你不具备的权限(${permissionSummary(editable.blocking)}),请由超级管理员修改`}
            >
              {/* antd 的 disabled 按钮 pointer-events 被禁,Tooltip 收不到事件 ——
                  必须包一层可接收事件的元素,否则"为什么点不了"这句话运营永远看不到。 */}
              <span style={{ display: 'inline-block' }}>
                <Button type="link" size="small" disabled={!editable.ok} onClick={() => openEditRole(role)}>
                  编辑权限
                </Button>
              </span>
            </Tooltip>
            {/* 删除与编辑同一道闸:两套规矩会长成「你改不了它,但你能删了它」,
                而删除更不可逆。服务端也各自校验一遍(界面是体验,不是闸)。 */}
            {editable.ok ? (
              <Popconfirm
                title="删除角色"
                description={`确定删除角色「${role.name}」吗？`}
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => deleteRole(role)}
              >
                <Button type="link" size="small" danger>
                  删除
                </Button>
              </Popconfirm>
            ) : (
              <Tooltip title={`该角色含你不具备的权限(${permissionSummary(editable.blocking)}),请由超级管理员删除`}>
                <span style={{ display: 'inline-block' }}>
                  <Button type="link" size="small" danger disabled>
                    删除
                  </Button>
                </span>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
  ];

  return (
    <div>
      {section === 'operators' ? (
        <>
          <AdminPageHeader
            title="操作员管理"
            desc={isPlatform
              ? '谁能登录平台后台。每个账号绑定一个角色,角色决定他能做什么 —— 权限在「角色权限」页配置。'
              : '谁能登录本租户后台。每个账号绑定一个角色,角色决定他能做什么 —— 权限在「角色权限」页配置。'}
          />
          <Card>
            {/* 新建类主操作放**列表工具栏左侧**(2026-09-08 PO 拍板全后台统一):
                新建出来的东西出现在下面这张表里,按钮就该挨着它,不必让运营
                把视线从页面右上角拉回列表。判据见 `admin-design`。 */}
            <AdminTable<Operator> ghost reload={loadOperators}
              headerTitle={<Button type="primary" onClick={() => setCreateOpOpen(true)}>新建操作员</Button>}
              rowKey="id"
              loading={opLoading}
              columns={operatorColumns}
              dataSource={operators}
              scroll={{ x: sumColumnWidths(operatorColumns) }}
              pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
              locale={{ emptyText: <AdminEmpty text="还没有操作员 —— 点「新建操作员」开第一个后台账号" /> }}
            />
          </Card>
        </>
      ) : (
        <>
          <AdminPageHeader
            title="角色权限"
            desc="每个角色能做什么。改一个角色的权限会立即影响所有绑定该角色的操作员,不需要他们重新登录。"
          />
          <Card>
            <AdminTable<Role> ghost reload={loadRoles}
              headerTitle={<Button type="primary" onClick={() => setCreateRoleOpen(true)}>新建角色</Button>}
              rowKey="id"
              loading={roleLoading}
              columns={roleColumns}
              dataSource={roles}
              scroll={{ x: sumColumnWidths(roleColumns) }}
              pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
              locale={{ emptyText: <AdminEmpty text="还没有角色 —— 至少建一个角色,才能给操作员分配权限" /> }}
            />
          </Card>
        </>
      )}

      {/* Create operator */}
      <Modal
        title="新建操作员"
        open={createOpOpen}
        onOk={submitCreateOp}
        confirmLoading={createOpSaving}
        onCancel={() => {
          setCreateOpOpen(false);
          createOpForm.resetFields();
        }}
        okText="创建"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={createOpForm} layout="vertical" preserve={false}>
          <Form.Item
            name="email"
            label="邮箱"
            rules={[
              { required: true, message: '请输入邮箱' },
              { type: 'email', message: '邮箱格式不正确' },
            ]}
          >
            <Input placeholder="operator@example.com" autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="password"
            label="初始密码"
            rules={[
              { required: true, message: '请输入初始密码' },
              { min: 8, message: '密码至少 8 位' },
            ]}
          >
            <Input.Password placeholder="至少 8 位" autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="name" label="姓名（可选）">
            <Input placeholder="姓名" />
          </Form.Item>
          <Form.Item name="roleId" label="角色（可选）">
            <Select allowClear placeholder="选择角色" options={roleSelectOptions} loading={roleLoading} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Edit operator */}
      <Modal
        title={editOp ? `编辑操作员 · ${editOp.email}` : '编辑操作员'}
        open={!!editOp}
        onOk={submitEditOp}
        confirmLoading={editOpSaving}
        onCancel={() => {
          setEditOp(null);
          editOpForm.resetFields();
        }}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={editOpForm} layout="vertical" preserve={false}>
          <Form.Item name="name" label="姓名">
            <Input placeholder="姓名" />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select
              options={[
                { label: '正常', value: 'ACTIVE' },
                { label: '停用', value: 'SUSPENDED' },
              ]}
            />
          </Form.Item>
          <Form.Item name="roleId" label="角色">
            <Select
              allowClear
              placeholder="选择角色（清空表示无角色）"
              options={roleSelectOptions}
              loading={roleLoading}
            />
          </Form.Item>
          <Form.Item
            name="password"
            label="重置密码（可选）"
            rules={[
              {
                validator: (_, value) =>
                  !value || value.length >= 8
                    ? Promise.resolve()
                    : Promise.reject(new Error('密码至少 8 位')),
              },
            ]}
          >
            <Input.Password placeholder="留空表示不修改" autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 重置两步验证:动的是别人账号的登录门槛,原因必填、说清后果 */}
      <Modal
        title={resetOp ? `重置两步验证 · ${resetOp.email}` : '重置两步验证'}
        open={!!resetOp}
        onOk={submitResetTwoFactor}
        confirmLoading={resetSaving}
        onCancel={() => {
          setResetOp(null);
          resetForm.resetFields();
        }}
        okText="确认重置"
        okButtonProps={{ danger: true }}
        cancelText="取消"
        destroyOnHidden
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Text>
            重置后,这个账号的两步验证被清空,<b>所有设备上的登录立即下线</b>,本人会收到通知。
            {resetOp?.isSuper ? '他是超级管理员,下次登录必须先重新绑定两步验证才能使用后台。' : ''}
          </Text>
          <Form form={resetForm} layout="vertical" preserve={false}>
            <Form.Item
              name="reason"
              label="重置原因(必填,会写进审计)"
              rules={[
                { required: true, whitespace: true, message: '请填写重置原因' },
                { max: RESET_REASON_MAX, message: `最多 ${RESET_REASON_MAX} 个字` },
              ]}
            >
              <Input.TextArea rows={3} maxLength={RESET_REASON_MAX} showCount placeholder="例如:本人手机丢失,已电话核实身份" />
            </Form.Item>
          </Form>
        </Space>
      </Modal>

      {/* Create role */}
      <Modal
        title="新建角色"
        open={createRoleOpen}
        onOk={submitCreateRole}
        confirmLoading={createRoleSaving}
        onCancel={() => {
          setCreateRoleOpen(false);
          createRoleForm.resetFields();
        }}
        okText="创建"
        cancelText="取消"
        width={640}
        destroyOnHidden
      >
        <Form form={createRoleForm} layout="vertical" preserve={false}>
          <Form.Item
            name="name"
            label="角色名"
            rules={[{ required: true, message: '请输入角色名' }]}
          >
            <Input placeholder="例如：财务" />
          </Form.Item>
          <Form.Item name="permissions" label="权限">
            <PermissionPicker grantable={grantable} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Edit role */}
      <Modal
        title={editRole ? `编辑权限 · ${editRole.name}` : '编辑权限'}
        open={!!editRole}
        onOk={submitEditRole}
        confirmLoading={editRoleSaving}
        onCancel={() => {
          setEditRole(null);
          editRoleForm.resetFields();
        }}
        okText="保存"
        cancelText="取消"
        width={640}
        destroyOnHidden
      >
        <Form
          key={editRole?.id ?? 'closed'}
          form={editRoleForm}
          layout="vertical"
          preserve={false}
          initialValues={editRole ? { name: editRole.name, permissions: [...editRole.permissions] } : undefined}
        >
          <Form.Item
            name="name"
            label="角色名"
            rules={[{ required: true, message: '请输入角色名' }]}
          >
            <Input placeholder="角色名" />
          </Form.Item>
          <Form.Item name="permissions" label="权限">
            <PermissionPicker grantable={grantable} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
