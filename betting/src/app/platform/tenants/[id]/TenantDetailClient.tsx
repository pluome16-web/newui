'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { App, Alert, Button, Card, Col, Popconfirm, Row, Space, Statistic, Tabs, Tag, Typography } from 'antd';
import { AdminPageHeader, StatusTag, tenantStatusKey, useAdminTime } from '@/components/admin';
import { isLaunched, pendingLaunchSteps } from '@/lib/tenantLaunch';
import { playerSiteUrl, type SiteOrigin } from '@/lib/adminSiteUrl';
import { tzCities, tzOptionOf } from '@/lib/tenantTimezone';
import { DEFAULT_TZ_OFFSET_MIN } from '@/lib/reportWindow';
import { TenantConfigPanel } from '../TenantConfigPanel';
import { TenantGamesPanel } from '../TenantGamesPanel';

const { Text, Title } = Typography;

// 租户详情页(2026-07-31 批 5 拆页)。原来是**抽屉里再开抽屉**:列表 → 配置抽屉 → 游戏抽屉,
// 每层 480px、互相盖住、地址栏什么都不变 —— 平台运营看一个租户的全貌要开三层浮层,
// 而且没法把「某个租户」这件事发给同事。规范里「抽屉里不再开抽屉」就是为此写的。
//
// 顺序按**平台运营看一个租户时的问题顺序**排:
// 它是谁 + 它长什么样(概览与配置)→ 它能卖什么(游戏)→ 它欠我多少(计费)。
// 前两问 2026-08-28 合成一个 Tab —— 理由见下面 Tabs 那一段。
interface Tenant {
  id: string; slug: string; name: string; status: string;
  defaultCurrency: string; userCount: number; domains: string[];
  createdAt?: string;
  /** 结算时区(UTC 偏移分钟)。**null = 开通时没选**,当前按平台默认在跑 —— 不是 UTC+8 的同义词。 */
  timezone?: number | null;
  /**
   * 开通该租户时创建的管理员邮箱(取自开户审计)。
   * **null = 审计里没有这条开通记录**,不是"这个租户没有管理员" —— 界面要把两者说清楚。
   */
  initialAdminEmail?: string | null;
  /** 已上架游戏数(租户的动作) */
  publishedGames?: number;
  /** **平台已授权**游戏数 —— 与 domains、publishedGames 一起决定「开张了没有」 */
  allowedGames?: number;
}


export function TenantDetailClient({ tenantId, siteOrigin, initialTab = 'overview' }: {
  tenantId: string;
  /**
   * 初始 Tab,**由服务端从地址栏解析后传下来**(2026-08-27 拆 Tab)。
   *
   * 不在客户端读 `window.location.search`:服务端拿不到,两边首渲染取到不同值 =
   * 水合失败(这一页刚为同一类问题炸过一次,见 `lib/adminSiteUrl` 的说明)。
   * Tab 进地址栏是为了**能把某一段发给同事** —— 与报表页「视图进 URL」同一条口径。
   */
  initialTab?: string;
  /** 同 TenantManager:协议与端口由服务端算好传下来,不许读 `window.location`。 */
  siteOrigin: SiteOrigin;
}) {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [t, setT] = useState<Tenant | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<string>(initialTab);
  // 切 Tab 用 replaceState 而不是路由跳转 —— 切一下不该在浏览器历史里堆一条。
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    q.set('tab', tab);
    window.history.replaceState(null, '', `${window.location.pathname}?${q}`);
  }, [tab]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await fetch('/api/admin/tenants').then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '加载失败');
      const found = (j.data.tenants as Tenant[]).find((x) => x.id === tenantId) ?? null;
      setT(found);
    } catch (e) { message.error(e instanceof Error ? e.message : '加载失败'); }
    finally { setLoading(false); }
  }, [tenantId, message]);
  useEffect(() => { void load(); }, [load]);

  async function toggleStatus() {
    if (!t) return;
    const next = t.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      const j = await fetch(`/api/admin/tenants/${t.id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: next }),
      }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '操作失败');
      message.success(next === 'SUSPENDED' ? '已停用租户' : '已启用租户');
      await load();
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
  }

  if (loading && !t) return <div style={{ padding: 24 }}>加载中…</div>;
  if (!t) {
    return (
      <div>
        <AdminPageHeader title="租户详情" desc="找不到这个租户。" />
        {/* 原来写的是「租户不存在**或已被删除**」——而平台根本没有删除租户的功能
            (只有停用/启用)。那半句会让运营去找一条并不存在的操作记录。 */}
        <Alert
          type="warning" showIcon
          message="找不到这个租户 —— 请核对地址里的编号"
          description={<Link href="/platform/tenants">← 回到租户列表</Link>}
        />
      </div>
    );
  }

  return (
    <div>
      <AdminPageHeader
        title={t.name}
        desc={`租户编号 ${t.slug} · 平台侧的租户档案。庄家优势、返佣、VIP 等由租户自己在其后台配置。`}
        extra={
          <Space>
            <Link href="/platform/tenants"><Button>返回列表</Button></Link>
            <Popconfirm
              title={t.status === 'ACTIVE' ? '停用该租户?' : '启用该租户?'}
              description={t.status === 'ACTIVE' ? '停用后该租户的玩家将无法访问站点。' : undefined}
              okText="确定" cancelText="取消" onConfirm={toggleStatus}
            >
              <Button danger={t.status === 'ACTIVE'}>{t.status === 'ACTIVE' ? '停用租户' : '启用租户'}</Button>
            </Popconfirm>
          </Space>
        }
      />

      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        {/* ── 零、还没开张的话,先说这件事 ─────────────────────────
            一个刚开完户的租户:零域名、零上架,而**没绑域名时它的管理员无处可登**
            (后台按域名分离)。此前平台侧没有任何地方说过这件事,开户成功的提示
            读起来像已经能用了。判定与文案单源 `tenantLaunch.ts`,与列表那一列、
            开户成功弹窗同一份 —— 各写一遍的话,三处会开始说不一样的话。 */}
        {(() => {
          const st = { domains: t.domains?.length ?? 0, allowedGames: t.allowedGames ?? 0, publishedGames: t.publishedGames ?? 0 };
          if (isLaunched(st)) return null;
          const steps = pendingLaunchSteps(st);
          return (
            <Alert
              type="warning"
              showIcon
              message={`这个租户还没开张 —— 还差 ${steps.length} 步`}
              description={
                <div>
                  <ol style={{ paddingLeft: 20, margin: '4px 0 0' }}>
                    {steps.map((x) => (
                      <li key={x.key} style={{ marginBottom: 6 }}>
                        {/* 落点是 **Tab 而不是锚点**:页面拆 Tab 之后,目标可能在一个
                            没渲染的 Tab 里,`#anchor` 点了什么都不会发生。 */}
                        <a onClick={(e) => { e.preventDefault(); setTab(x.tab); }} href={`?tab=${x.tab}`}>
                          <strong>{x.label}</strong>
                        </a>
                        <div style={{ fontSize: 12, color: '#8c8c8c' }}>{x.why}</div>
                      </li>
                    ))}
                  </ol>
                </div>
              }
            />
          );
        })()}

        {/* ── 拆成 Tab(2026-08-27 用户拍板)────────────────────────────────
            改之前四段平铺在一条竖线上,实测整页 **130 屏**,其中「游戏授权」占 128 屏
            (2366 款游戏全铺、不分页)。但问题不只是高度 —— 这四段的**阅读频率、
            修改频率、责任人**都不同:档案与基础配置是「看一眼、顺手改一处」的同一件事
            (2026-08-28 合并成一个 Tab),游戏授权是另一件独立的事。
            判据:**一个 Tab = 运营会单独来做的一件事**,不是为了分而分。

            用 Tab 而不是折叠面板:折叠只把高度藏起来,信息仍然「都在这一页」,
            而且展开状态不进地址栏、没法把某一段发给同事。 */}
        <Tabs
          activeKey={tab}
          onChange={setTab}
          // **切走就卸载**。antd 默认把访问过的 Tab 一直挂在 DOM 里,而「游戏授权」那一面
          // 是 2366 行、约 11 万像素 —— 运营点过一次,它就跟着整个会话不放
          // (滚动、查找、无障碍遍历全都要走过它)。这一页正是为了不再一次性铺开才拆的 Tab,
          // 挂着不卸等于只解决了「第一屏」。
          // 代价:切回来要重新取一次数。对这三个面都可接受(各自都是一次查询)。
          destroyOnHidden
          items={[
            {
              key: 'overview',
              // 概览与基础配置合并(2026-08-28 用户拍板)。拆 Tab 时按「一个 Tab =
              // 运营会单独来做的一件事」分,而这两段实际是**同一件事的两半**:
              // 概览末尾那句「还没有绑定域名 —— 在下方『租户基础配置』里绑定」指的就是它,
              // 分在两个 Tab 时那个「下方」根本不在同一屏(开张待办也得靠一条 Tab 跳转补位)。
              // 合并后读→改在一屏内闭环,而高度可控:这两段加起来远小于「游戏授权」那一面。
              label: '概览与配置',
              children: (
                <>
            <Card title="概览">
              <Row gutter={[16, 16]}>
                <Col xs={12} lg={6}><Statistic title="状态" valueRender={() => <StatusTag status={tenantStatusKey(t.status)} fallback={t.status} />} value=" " /></Col>
                <Col xs={12} lg={6}><Statistic title="注册玩家" value={t.userCount} /></Col>
                <Col xs={12} lg={6}><Statistic title="结算币种" value={t.defaultCurrency} /></Col>
                <Col xs={12} lg={6}><Statistic title="开通时间" valueStyle={{ fontSize: 16 }} value={T.dateTime(t.createdAt, '—')} /></Col>
              </Row>
              {/* ── 结算时区 ──────────────────────────────────────────
                  开通租户时**必填**、之后**任何人都不能改**(2026-08-14 用户拍板),却在平台侧
                  没有任何地方看得见 —— 而平台是唯一做过这个决定的人,事后连自己选了什么都查不到。
                  放这里而不是塞进上面那行 Statistic:它要说两件事(值 / 是不是当初真选过),
                  一个数字格装不下,而拆成「有值才显示」会让概览的元素数随数据变(后台规范)。 */}
              <div style={{ marginTop: 16 }}>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>结算时区</Text>
                <Space size={8} wrap>
                  {(() => {
                    const eff = t.timezone ?? DEFAULT_TZ_OFFSET_MIN;
                    const opt = tzOptionOf(eff);
                    if (!opt) return <Text type="danger">UTC 偏移 {eff} 分钟 —— 不是标准时区,请平台运营核对</Text>;
                    // 「当初有没有真选过」由右边那个橙色标签负责说,这里只说是哪个时区
                    // (`tzCities` 会去掉样例里的「(默认)」—— 理由见那个函数)。
                    const cities = tzCities(eff);
                    return (
                      <span>
                        <Text style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{opt.label}</Text>
                        <Text type="secondary" style={{ marginLeft: 8 }}>{cities}</Text>
                      </span>
                    );
                  })()}
                  {t.timezone == null && <Tag color="orange">开通时未选定</Tag>}
                  <Tag>开通时定 · 不可修改</Tag>
                </Space>
                {/* 说明写成**看得见的一行**,不挂 Tooltip:藏在悬停后面等于没有。 */}
                <Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 12 }}>
                  决定这个租户的「一天」从几点开始:日结返水、签到、亏损返现、每日提现额度、全部报表都按它切。
                  开通租户时选定,之后任何人都不能改(平台也不能)—— 改了会让历史报表整体重新归日,
                  而已结算的返水、签到、返现不会跟着动。
                  {t.timezone == null && ' 本租户开通时没有选定(建于「开通必填时区」之前),现在按平台默认 UTC+8 在结算;如果这不是客户要的口径,只能重开一个租户。'}
                </Text>
              </div>
    
              {/* ── 开通时创建的管理员账号 ─────────────────────────────
                  平台开户时亲手创建的那个邮箱,此前**只在创建成功的提示里闪一次**,之后平台
                  任何地方都查不到 —— 而算子列表按组织隔离(平台只看得见平台自己的账号),
                  那是设计不是缺陷。所以这里显示的是**开户审计里的历史事实**,不是租户当前的
                  账号名单:回答「我当初给的是哪个邮箱」,而不去碰隔离边界。 */}
              <div style={{ marginTop: 16 }}>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>开通时创建的管理员账号</Text>
                {t.initialAdminEmail
                  ? <Text style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{t.initialAdminEmail}</Text>
                  : <Text type="secondary">查不到 —— 审计里没有这个租户的开通记录(多半是早期建的)</Text>}
                <Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 12 }}>
                  开通那一刻登记的账号,只作查询用。之后租户可能改了名字、加了别的账号或停用了它 ——
                  平台不查看租户的账号名单,这里也不提供改密码或改绑。
                </Text>
              </div>
    
              <div style={{ marginTop: 16 }}>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>前台访问地址</Text>
                {t.domains?.length ? (
                  <Space direction="vertical" size={2}>
                    {t.domains.map((h) => (
                      <Typography.Link key={h} href={playerSiteUrl(h, siteOrigin)} target="_blank" rel="noreferrer" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                        {playerSiteUrl(h, siteOrigin)}
                      </Typography.Link>
                    ))}
                  </Space>
                ) : (
                  <Text type="secondary">还没有绑定域名 —— 在下方「租户基础配置」里绑定后,玩家访问该域名即进入本租户</Text>
                )}
              </div>
            </Card>
                  <TenantConfigPanel tenantId={t.id} onSaved={load} />
                </>
              ),
            },
            {
              key: 'games',
              label: '游戏授权',
              children: <TenantGamesPanel tenantId={t.id} tenantName={t.name} />,
            },
            {
              key: 'billing',
              label: '计费',
              children: (
                <Card>
                  {/* 计费尚未开发。这一段**现在就留出落点**是刻意的(用户 2026-08-27 决定保留),
                      但**不留假控件**:只有一句说明,没有点了没反应的按钮或空表格。 */}
                  <Text type="secondary">
                    按租户计费(月费 / 流水分成 / 账单)尚未开发。做出来之后账单与结算会出现在这一段,
                    现在这一块是空的不是出错。
                  </Text>
                </Card>
              ),
            },
          ]}
        />
      </Space>
    </div>
  );
}
