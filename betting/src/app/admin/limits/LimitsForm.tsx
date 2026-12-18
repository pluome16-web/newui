'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { App, Button, Card, Divider, Form, InputNumber, Space, Typography } from 'antd';
import { fmtUsd } from '@/components/admin/usdFormat';
import type { TenantOverrideFieldView } from '@/lib/providerLimitsSpec';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';
import { usdInputToCents } from './usdInputToCents';

// 展示默认值。**不能从 `lib/gameLimits.ts` / `lib/adjustLimits.ts` import** ——
// 那两个文件顶部就 `import { prisma }`,拉进客户端组件会把 Prisma 打进浏览器包。
// 所以这里与它们各存一份(拆分前的 SettingsForm 也是这么做的,原样搬过来)。
// 对齐关系:DEFAULT_MAX_BET_CENTS 500_000n / DEFAULT_MAX_PAYOUT_CENTS 10_000_000n /
// DEFAULT_MAX_ADJUST_PER_TX_CENTS 100_000n —— 改那边记得改这里,否则占位符会说谎。
const DEFAULT_GAME_MAX_BET_USD = 5000;
const DEFAULT_GAME_MAX_PAYOUT_USD = 100000;
const DEFAULT_ADJUST_MAX_PER_TX_USD = 1000;
// 对齐 `fundsGateValues.DEFAULT_RECON_REVIEW_THRESHOLD_CENTS`(10_000n = $100)——改那边记得改这里。
const DEFAULT_RECON_REVIEW_THRESHOLD_USD = 100;

// 资金限额(2026-08-31 从「系统配置 → 风险与额度」Tab 提为风控组的独立页 `/admin/limits`;
// 它 2026-08-10 才从「站点基础」拆成 Tab —— 拆对了类别,只是没拆到正确的菜单组)。
// 归属理由写在 `limits/page.tsx` 顶部,别在这里重复一遍。
//
// ── 页内分两个区块,判据是「拦住的是谁」 ──────────────────────────────────
//  · **玩家限额**(投注 / 派彩)= 拦玩家的敞口护栏,与「风控规则」页那两条报警线成对;
//  · **内控限额**(调额 / 人工入账)= 拦**自己人**,防运营手滑多打一个 0、防凭人输入造钱。
// 两块的读者与审批链都不一样,混成一列时运营分不出哪几行是在管自己。
//
// ── 最小充值金额不在这一页(2026-08-31 删)────────────────────────────────
// 它**不是风险闸,是经营参数**(低于链上手续费不值得入账),而且**「资金托管」页早就有
// 一个一模一样的输入框** —— 同一个 `config.deposit.minUsd`、两个页面、两个保存按钮,
// 而两处对"清空"的解释还不一样。现在统一到资金托管那一份(它与「启用哪些链」同页,
// 是充值配置的自然位置,且保存写的审计带具体数值)。搬走时**把「留空 = 回退平台默认」
// 这一档一起补到了那边** —— 拆页丢能力不是瘦身是截肢。
//
// 三态口径:**留空 = 未配置(回退平台默认)· 0 = 不限 · 有值 = 显式上限**。
// 后端按 `null` 清除该键,所以"留空"和"填 0"是两件不同的事,界面上必须说清楚。
//
// ── 这一页的输入框一格都不许带 `min` / `max`(T39,2026-09-30 PO 定 D-635)────────
// antd `InputNumber` 的 `min` / `max` 会把越界的键入在**失焦时悄悄改成边界值**再提交,页面照样说「已保存」——
// 实测单笔最高投注填 -5 存成 0(= 不限,放开方向)、复核门槛填 2,000,000 存成 1,000,000(T38 / T39 改前实机)。
// 范围**只有一份**:接口 zod `@/lib/tenantLimitsZod`,越界整次被拒,由 `notifyTenantSaveError` 原样说出
// 是哪一格、范围多少。这里把原值交上去,**不许**加回 `min` / `max`,也不许另写一份同义的前端校验(`rules`)——
// 两份范围迟早漂开。守卫 `test/limitsFormNoClamp.test.ts` 逐个 InputNumber 钉着。
//
// ── 小数位同理:不许加 `precision`,分为单位的换算不许四舍五入(T40,2026-09-30)──────────
// `precision` 会在失焦时把 `0.001` 改成 `0.00`;`Math.round(v * 100)` 会把 `0.001` 换成 0 分(= 不限)——
// 改前实测单笔最高投注填 0.001,提示「已保存」、库里存 0。换算走 `usdInputToCents`(合法值精确到分,
// 多余小数位原样交接口),「最多两位小数」只在接口 zod 判。守卫同一个文件。

/** 三方游戏资金闸一组(每家真的读这三个值的供应商一组;平台值与「已存值是否生效」由服务端按取值层算好)。 */
export interface ProviderGateGroup {
  provider: string;
  name: string;
  fields: TenantOverrideFieldView[];
}

interface FormValues {
  depositManualCreditMaxUsd: number | null;
  reconReviewThresholdUsd: number | null;
  gameMaxBet: number | null;
  gameMaxPayout: number | null;
  adjustMaxPerTx: number | null;
  /** 供应商 → 键 → 美元(表单里敲的数);提交时换成分。 */
  providerLimits: Record<string, Record<string, number | null>>;
}

interface TenantConfig {
  deposit?: { manualCreditMaxUsd?: number | null } | null;
  recon?: { reviewThresholdUsd?: number | null } | null;
  gameLimits?: { maxBetCents?: number | null; maxPayoutCents?: number | null } | null;
  adjustLimits?: { maxPerTxCents?: number | null } | null;
  providerLimits?: Record<string, Record<string, number | null> | null> | null;
}

/**
 * config → 表单值。**分/元换算只有这一份**,`initialValues`(首屏)与 `hydrate`(保存后回填)
 * 共用它 —— 各写一遍的形态是「首屏显示 $50、保存后变成 $5000」,而两处代码单看都对。
 */
function toFormValues(config?: TenantConfig | null): FormValues {
  const c = config ?? null;
  const providerLimits: Record<string, Record<string, number | null>> = {};
  for (const [provider, over] of Object.entries(c?.providerLimits ?? {})) {
    providerLimits[provider] = {};
    for (const [k, v] of Object.entries(over ?? {})) providerLimits[provider][k] = v != null ? v / 100 : null;
  }
  return {
    depositManualCreditMaxUsd: c?.deposit?.manualCreditMaxUsd != null ? c.deposit.manualCreditMaxUsd : null,
    reconReviewThresholdUsd: c?.recon?.reviewThresholdUsd != null ? c.recon.reviewThresholdUsd : null,
    gameMaxBet: c?.gameLimits?.maxBetCents != null ? c.gameLimits.maxBetCents / 100 : null,
    gameMaxPayout: c?.gameLimits?.maxPayoutCents != null ? c.gameLimits.maxPayoutCents / 100 : null,
    adjustMaxPerTx: c?.adjustLimits?.maxPerTxCents != null ? c.adjustLimits.maxPerTxCents / 100 : null,
    providerLimits,
  };
}

/** 三方资金闸一格下面那句说明:这一格拦什么 + 平台值 + 只能调严 + (已存值未生效时)红字。 */
function gateExtra(f: TenantOverrideFieldView) {
  const isThreshold = f.key === 'negativeBalanceThresholdCents';
  const unlimited = !isThreshold && f.platformCents === '0';
  const what = f.key === 'unanchoredMaxPerTxCents'
    ? '对方发来、前面没有对应下注的入账(赠金、调整等),单笔超过它照常入账,但玩家进资金保护态、等人工放行。'
    : f.key === 'unanchoredMaxPerDayCents'
      ? '同上,按玩家、按对方交易时间的 GMT+0 自然日累计。'
      : '三方退款把玩家余额扣成负数、跌到它以下时,玩家进资金保护态:提现与下注被拒,充值补平后自动解除。';
  const rule = unlimited
    ? '平台值为不限:填了就按你填的执行;留空 = 不限。'
    : isThreshold
      ? `平台值 ${fmtUsd(f.platformCents)},只能调严(填 ${fmtUsd(f.platformCents)} 到 0 之间,越接近 0 越早进保护态);留空 = 用平台值。`
      : `平台值 ${fmtUsd(f.platformCents)},只能调严(填不超过它的数);留空 = 用平台值。`;
  return (
    <>
      {what}{rule}
      {f.storedIgnored && (
        <div>
          <Typography.Text type="danger">
            {`已存值 ${fmtUsd(f.storedCents)} 比平台值宽,当前没有生效 —— 实际按 ${fmtUsd(f.effectiveCents)} 执行。改成不超过平台值的数或清空后保存即可。`}
          </Typography.Text>
        </div>
      )}
    </>
  );
}

export function LimitsForm({ initialConfig, providerGates = [] }: {
  /**
   * **首屏配置,服务端直出**(与风控规则 / 提现规则 / 签到同型)。挂载时不再打一次接口 ——
   * 省掉那一个往返,也不再有「先显示占位符、一瞬后跳成真实值」的闪动。
   * 这一页闪动的代价比别处大:占位符写的是"留空=平台默认 $5000",
   * 而真实值可能是 $200 —— 闪的那一下运营会以为自己配的上限没保存住。
   */
  initialConfig?: Record<string, unknown> | null;
  /** 三方游戏资金闸(T02)。服务端直出;保存后 `router.refresh()` 让「已存值未生效」那句跟着更新。 */
  providerGates?: ProviderGateGroup[];
} = {}) {
  const { message } = App.useApp();
  const router = useRouter();
  const [form] = Form.useForm<FormValues>();
  const [loading, setLoading] = useState(!initialConfig);
  const [saving, setSaving] = useState(false);
  const seeded = useRef(!!initialConfig);

  function hydrate(t: { config?: TenantConfig | null }) {
    form.setFieldsValue(toFormValues(t.config));
  }

  async function load() {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/tenant');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      hydrate(json.data);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // 首屏已由服务端直出并经 `initialValues` 进了 HTML —— 这里**什么都不做**。
    // (写成"挂载后再 setFieldsValue 一次"的话,值虽然对,但首屏那一帧仍是空输入框,
    //  而空输入框在这一页的含义是「留空 = 用平台默认」—— 闪的那一下说的是反话。)
    if (seeded.current) { seeded.current = false; return; }
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onFinish(values: FormValues) {
    setSaving(true);
    try {
      // **只提交这三项。** 接口按「键缺失 = 不动」处理,所以这里不会顺手改掉
      // 品牌名或时区 —— 这正是把它们拆开的收益之一。
      const body = {
        depositManualCreditMaxUsd: values.depositManualCreditMaxUsd == null ? null : values.depositManualCreditMaxUsd,
        reconReviewThresholdUsd: values.reconReviewThresholdUsd == null ? null : values.reconReviewThresholdUsd,
        gameLimits: {
          maxBetCents: values.gameMaxBet == null ? null : usdInputToCents(values.gameMaxBet),
          maxPayoutCents: values.gameMaxPayout == null ? null : usdInputToCents(values.gameMaxPayout),
        },
        adjustLimits: {
          maxPerTxCents: values.adjustMaxPerTx == null ? null : usdInputToCents(values.adjustMaxPerTx),
        },
        // 三方资金闸:只提交页面上列出的那几家、那几格。比平台宽的新值由接口在锁内拒绝(整笔不存)。
        ...(providerGates.length > 0 ? {
          providerLimits: Object.fromEntries(providerGates.map((g) => [g.provider, Object.fromEntries(g.fields.map((f) => {
            const v = values.providerLimits?.[g.provider]?.[f.key];
            return [f.key, v == null ? null : usdInputToCents(v)];
          }))])),
        } : {}),
      };
      const res = await fetch('/api/admin/tenant', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      hydrate(json.data);
      // 放松了管控的那几项可能被转成审批单、值还没变 —— 由共用提示说清楚并在确认后回读(T13b)。
      // 传页面自己的 `message`(`App.useApp()`):静态 message 会在控制台留「Static function can not consume context」。
      notifyTenantSave(json.data, '已保存', load, message);
      if (providerGates.length > 0) router.refresh();
    } catch (e) {
      notifyTenantSaveError(e, '保存失败', message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card loading={loading}>
      <Typography.Paragraph type="secondary">
        <b>越线即拒绝</b>的资金闸 —— 与「风控规则」页的<b>报警线</b>是两回事:那边越线只是通知运营,这里越线动作当场被拒。<b>留空 = 用平台默认,填 0 = 不限,填数字 = 显式数值</b> —— 留空和填 0 不是一回事。填负数、超出范围或超过两位小数的数时整次不保存,并提示是哪一格、范围多少。
      </Typography.Paragraph>

      <Form<FormValues> form={form} layout="vertical" onFinish={onFinish} disabled={saving} style={{ maxWidth: 560 }}
        initialValues={toFormValues(initialConfig as TenantConfig | null)}>

        {/* ── 玩家限额:拦玩家的敞口护栏 ────────────────────────────────────
            这两条与「风控规则」页的「大额投注告警」「大额中奖告警」是同一批维度的
            **另一个数**:那边越线报警,这里越线拒绝。两页的说明互相点名,别删。 */}
        <Divider orientation="left" orientationMargin={0} style={{ marginTop: 0 }}>
          <Typography.Text strong>玩家限额</Typography.Text>
          <Typography.Text type="secondary" style={{ fontWeight: 400, fontSize: 12 }}> · 拦玩家:越线的下注直接被拒</Typography.Text>
        </Divider>

        <Form.Item
          label="单笔最高投注($)"
          name="gameMaxBet"
          extra={`自研游戏敞口护栏:单笔投注超过该额直接拒绝。留空 = 用平台默认(约 $${DEFAULT_GAME_MAX_BET_USD.toLocaleString()});填 0 = 不限;大额场景填具体上限。`}
        >
          <InputNumber step={100} style={{ width: '100%' }} placeholder={`留空=平台默认 $${DEFAULT_GAME_MAX_BET_USD.toLocaleString()}`} />
        </Form.Item>

        <Form.Item
          label="单笔最高派彩($)"
          name="gameMaxPayout"
          extra={`自研游戏敞口护栏:按本注最大可能倍数在下注前估算,潜在派彩超过该额直接拒绝(防 Limbo 等无封顶倍数把庄家押爆)。留空 = 用平台默认(约 $${DEFAULT_GAME_MAX_PAYOUT_USD.toLocaleString()});填 0 = 不限。`}
        >
          <InputNumber step={1000} style={{ width: '100%' }} placeholder={`留空=平台默认 $${DEFAULT_GAME_MAX_PAYOUT_USD.toLocaleString()}`} />
        </Form.Item>

        {/* ── 内控限额:拦的是自己人 ────────────────────────────────────────
            这两条防的不是玩家,是**运营手滑**(多打一个 0)与**凭人输入造钱**。
            与玩家限额分开是因为读者和审批链都不一样 —— 混成一列时,
            运营看不出这一页里有哪几行是在管自己。 */}
        <Divider orientation="left" orientationMargin={0}>
          <Typography.Text strong>内控限额</Typography.Text>
          <Typography.Text type="secondary" style={{ fontWeight: 400, fontSize: 12 }}> · 拦运营自己:越线的后台操作直接被拒</Typography.Text>
        </Divider>

        <Form.Item
          label="单笔调整余额上限($)"
          name="adjustMaxPerTx"
          extra={`后台「调整用户余额」的内控护栏:单笔金额(按绝对值,加钱扣钱同一把尺子)超过该额直接拒绝,超过一半时还要输入用户名二次确认。留空 = 用平台默认(约 $${DEFAULT_ADJUST_MAX_PER_TX_USD.toLocaleString()});填 0 = 不限。`}
        >
          <InputNumber step={100} style={{ width: '100%' }} placeholder={`留空=平台默认 $${DEFAULT_ADJUST_MAX_PER_TX_USD.toLocaleString()}`} />
        </Form.Item>

        {/* 人工入账的单笔上限(2026-08-30 起叫「手工补记」上限;2026-09-19 T11 升为「人工入账」,配置键 `deposit.manualCreditMaxUsd` 不改名)。
            今天管:确认到账(法币 / 加密)· 手工补记。**导入结算文件不在里面**:T5(2026-09-25)起导入只读核对、一分不入账
            (`manualDeposit.ts` 头部),说明里不再列它(T41 走查前修复第 1 条)。
            它与「人工调额」是**两把尺子**:调额是运营主动给钱,人工入账是补一笔已经到账的钱,
            能接受的规模不一样,共用一个数会逼人按更严的那个配。
            ⚠️ 留空 = 默认 $1,000(D-326 Q1:原来「留空 = 不限」是护栏最少的造钱路径),填 0 才是不限。 */}
        <Form.Item
          label="人工入账单笔上限($)"
          name="depositManualCreditMaxUsd"
          extra="管人工入账:确认到账(法币 / 加密)、手工补记;向 SGPay 反查的金额来自通道,不受它管。留空 = 默认 $1,000;填 0 = 不限;填正数 = 该值。人工入账是凭人输入造钱、链上没有凭据可回滚,不建议设成不限。"
        >
          <InputNumber step={100} style={{ width: '100%' }} placeholder="留空 = 默认 $1,000" />
        </Form.Item>

        {/* 差错复核门槛(T30,D-417/D-447):对账差错台「确认不追回 / 确认无需处理 / 转技术」这类
            判断型关单,差额达到它(或本身是严重单)时要另一个人批准才能关闭;登记为商户出金 /
            不明来款退回不论金额一律要复核,不受这个数影响。
            ⚠️ 与上面「人工入账单笔上限」刻意不同:这里**没有「填 0 = 不限」这一档**——
            留空 = 默认 $100;填 0 / 负数 → 接口拒绝整次保存并说原因;要放宽复核范围只能把这个数调高,
            且调高本身要走「放松管控」审批(与提现规则等其它资金闸同一套)。
            ⚠️ **不许给这一格加 `min` / `max`**(T38 起;T39 推广到全页,见文件头):实测填 0 → 存成 $0.01、
            填 2,000,000 → 存成 1,000,000,页面照样提示「已保存」。「必须大于 0」「最多 $1,000,000」只有一份口径:
            接口 zod(`@/lib/tenantLimitsZod` 的 `reconReviewThresholdUsd`),被拒时整次不保存并说原因。 */}
        <Form.Item
          label="差错复核门槛($)"
          name="reconReviewThresholdUsd"
          extra={`对账差错台里「确认不追回 / 确认无需处理 / 转技术」这类要人判断的关单:差额达到它、或本身是严重单,提交后要另一个人批准才能真正关闭,提交人不能批自己的单;「登记为商户出金」「不明来款退回」不论金额一律要复核。留空 = 默认 $${DEFAULT_RECON_REVIEW_THRESHOLD_USD};必须大于 0,填 0 或负数不会保存(这里没有「不限」这一档)。调高会放松管控,按既有规则走审批。`}
        >
          <InputNumber step={10} style={{ width: '100%' }} placeholder={`留空 = 默认 $${DEFAULT_RECON_REVIEW_THRESHOLD_USD}`} />
        </Form.Item>

        {/* ── 三方游戏资金闸(2026-09-15 T02,盘点 #6)─────────────────────────────
            拦的是**对方发来的钱**:没有前置下注的入账、把余额压成负数的退款。
            平台在供应商卡上定上限,这里**只能调严**(接口在锁内拒宽,取值层也取更严)。
            平台值与「已存值是否生效」来自服务端(`tenantProviderLimitsView`),这里不另算。 */}
        {providerGates.length > 0 && (
          <Divider orientation="left" orientationMargin={0}>
            <Typography.Text strong>三方游戏资金闸</Typography.Text>
            <Typography.Text type="secondary" style={{ fontWeight: 400, fontSize: 12 }}> · 拦对方发来的钱:平台定上限,这里只能调严</Typography.Text>
          </Divider>
        )}
        {providerGates.map((g) => (
          <div key={g.provider}>
            <Typography.Paragraph strong style={{ marginBottom: 8 }}>{g.name}</Typography.Paragraph>
            {g.fields.map((f) => {
              const isThreshold = f.key === 'negativeBalanceThresholdCents';
              const unlimited = !isThreshold && f.platformCents === '0';
              return (
                <Form.Item key={f.key} label={`${f.label}($)`} name={['providerLimits', g.provider, f.key]} extra={gateExtra(f)}>
                  <InputNumber
                    step={100}
                    style={{ width: '100%' }}
                    placeholder={unlimited ? '留空 = 不限' : `留空=平台值 ${fmtUsd(f.platformCents)}`}
                  />
                </Form.Item>
              );
            })}
          </div>
        ))}

        <Form.Item>
          <Space>
            <Button type="primary" htmlType="submit" loading={saving}>保存</Button>
          </Space>
        </Form.Item>
      </Form>
    </Card>
  );
}
