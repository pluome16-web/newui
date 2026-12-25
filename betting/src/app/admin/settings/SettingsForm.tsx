'use client';
import { useEffect, useRef, useState } from 'react';
import { useIsomorphicLayoutEffect } from '@/components/admin/isomorphicLayoutEffect';
import {
  App,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Space,
  Switch,
  Typography,
} from 'antd';
import { tzCities, tzOptionOf, tzPreviewAt } from '@/lib/tenantTimezone';
import { DEFAULT_TZ_OFFSET_MIN } from '@/lib/reportWindow';
import { playerUiV2Enabled } from '@/lib/playerUiV2Config';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';



type LogoSlot = 'wide' | 'mark';

interface TenantConfig {
  brandName?: string;
  logoWideId?: string;
  logoMarkId?: string;
  bigWinMultiplier?: number;
  timezone?: number;
  deposit?: { minUsd?: number };
  gameLimits?: { maxBetCents?: number; maxPayoutCents?: number };
  adjustLimits?: { maxPerTxCents?: number };
  /** 新版玩家前端 /v2 开关;未配 = 关(`playerUiV2Config.playerUiV2Enabled`,只认 `=== true`)。 */
  playerUiV2?: boolean;
  [k: string]: unknown;
}

// 自研游戏敞口护栏的展示默认(与 src/lib/gameLimits.ts 的 DEFAULT_* 对齐;此处为 USD)。
const DEFAULT_GAME_MAX_BET_USD = 5000;
const DEFAULT_GAME_MAX_PAYOUT_USD = 100000;
// 后台调额单笔上限的展示默认(与 src/lib/adjustLimits.ts 的 DEFAULT_MAX_ADJUST_PER_TX_CENTS 对齐)。
const DEFAULT_ADJUST_MAX_PER_TX_USD = 1000;
interface Tenant {
  id: string;
  slug: string;
  name: string;
  defaultCurrency: string;
  config: TenantConfig | null;
}

interface FormValues {
  name: string;
  brandName?: string;
  bigWinMultiplier?: number | null;
  defaultCurrency: string;
}



const imgUrl = (id?: string) => (id ? `/api/games/image/${id}` : null);

/**
 * 「启用新版玩家前端」开关下面那句说明(X11 · §7 Q10 = A · D-706 / D-707)。
 *   · `hiddenHalls`:在 /v2 看不到的平台厅名 —— 服务端按 hallMap 的 `V2_HALL_MAP` 从内置分类表取(`config/page.tsx`),这里不另写;
 *   · `origin`:本页所在地址。租户后台开在租户自己的域名上(`PLATFORM_ADMIN_HOST` 只把平台后台分出去),
 *     所以它就是玩家能用的地址;服务端渲染那一刻拿不到(null)时只写通用说法「本站地址 + /v2」。
 */
export function playerUiV2Help(hiddenHalls: readonly string[], origin: string | null): string {
  const address = origin ? `「本站地址 + /v2」进入新版页面(本站即 ${origin}/v2)` : '「本站地址 + /v2」进入新版页面';
  // 没有分类 / 租户自建分类那半句(§7 Q11 7①A · D-712):同一套规则(只露 `V2_HALL_MAP` 对上的厅)也会让这两种游戏看不到(D-708 偏差 1),
  // 与厅名无关,所以厅名列表为空时也写。
  const named = hiddenHalls.length ? `「${hiddenHalls.join('」「')}」分类的游戏在新版里不显示(大厅和搜索都看不到);` : '';
  const others = hiddenHalls.length
    ? '没有分类、或放在租户自建分类里的游戏,新版同样不显示。'
    : '没有分类、或放在租户自建分类里的游戏在新版里不显示(大厅和搜索都看不到)。';
  return `开启后,玩家访问${address};旧版页面不受影响。关闭时 /v2 不可访问(显示页面不存在)。${named}${others}要在新版露出请到「游戏上架」把游戏改到其它分类。切换即时保存。`;
}

// 两个 logo 槽,**按屏宽分工**(2026-08-31 用户指出文案已过时)。勘误:原文写「侧栏 logo:
// 展开态宽 logo / 收起态方形标记」—— 那是 2026-07-25 删掉的桌面侧栏留下的说法,现在没有
// 展开收起这回事,两个槽是**两端各一个**:
//   · wide = 长方形,玩家端 **Web(桌面)** 顶栏用(`TopBar` 的 `hidden lg:inline-flex`)
//   · mark = 正方形,玩家端 **移动端** 顶栏用(`TopBar` 的 `lg:hidden`)
// 所以文案必须说"哪一端";说成一个不存在的开关,运营会去找那个开关。
// 任一槽未配置 → 玩家端回退到品牌名文字(Web)/ 品牌名首字母渐变方块(移动),两个槽都是选填。
function LogoUpload({ slot, label, hint, url, onChanged }: {
  slot: LogoSlot;
  label: string;
  hint: string;
  url: string | null;
  onChanged: () => void;
}) {
  const { message } = App.useApp();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function upload(file: File) {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set('slot', slot);
      fd.set('file', file);
      const res = await fetch('/api/admin/tenant/logo', { method: 'POST', body: fd });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '上传失败');
      message.success('已上传');
      onChanged();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '上传失败');
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/tenant/logo?slot=${slot}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '清除失败');
      message.success('已清除');
      onChanged();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '清除失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Form.Item label={label} extra={hint}>
      <Space align="center" wrap>
        <div
          style={{
            // 缩略图按建议尺寸的真实比例画(长方形 240×64 = 3.75:1,正方形 1:1)——
            // 运营在这里看到的形状就该是玩家看到的形状。
            width: slot === 'wide' ? 210 : 56,
            height: 56,
            border: '1px dashed #d9d9d9',
            borderRadius: 8,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: '#fafafa',
            overflow: 'hidden',
          }}
        >
          {url
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={url} alt={label} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
            : <Typography.Text type="secondary" style={{ fontSize: 12 }}>未设置</Typography.Text>}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) upload(f);
          }}
        />
        <Button onClick={() => fileRef.current?.click()} loading={busy}>
          {url ? '更换' : '上传'}
        </Button>
        {url && <Button danger onClick={clear} disabled={busy}>清除</Button>}
      </Space>
    </Form.Item>
  );
}

export function SettingsForm({ v2HiddenHalls }: { v2HiddenHalls: readonly string[] }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // 新版玩家前端开关:**点了就存**(与小游戏开关同一写法),不跟下面那颗「保存设置」走 ——
  // 也不在存完后整份回填表单,否则品牌名里还没保存的输入会被服务端旧值盖掉。
  const [v2On, setV2On] = useState(false);
  const [v2Saving, setV2Saving] = useState(false);
  // 开关说明里的真实 /v2 地址:挂载后才读 `location`(服务端渲染没有它,首帧写通用说法,避免水合不一致)。
  const [origin, setOrigin] = useState<string | null>(null);
  useEffect(() => { setOrigin(window.location.origin); }, []);
  // 只读回显。**仍然显示「按这个时区现在是几点」** —— 光看 `UTC+7` 没人能确认这是不是
  // 自己要的那个,而这一项已经不能改了,看错的代价只会更大。
  const tzEffective = tenant?.config?.timezone ?? DEFAULT_TZ_OFFSET_MIN;
  const tzReadonlyText = tenant
    ? [tzOptionOf(tzEffective)?.label ?? `UTC 偏移 ${tzEffective} 分钟`, tzCities(tzEffective), `现在是 ${tzPreviewAt(new Date(), tzEffective)}`]
      .filter(Boolean).join(' · ')
    : '';

  // ── 回填只做「记下来」,真正写进表单在下面那个 effect 里 ────────────────────
  // 直接在这里 `form.setFieldsValue` 会在控制台留一条
  // 「Instance created by `useForm` is not connected to any Form element」——
  // 因为下面那张 `<Card loading>` 在加载期渲染的是骨架屏,**`<Form>` 还没挂**,
  // 而 rc-field-form 在表单方法被调用后用一个 `setTimeout` 检查「挂上没有」。
  // 它是一场**竞速**:React 把重渲染排在调度器队列里(MessageChannel),
  // 而那个检查排在 `setTimeout(0)` 上 —— 谁先到不确定,所以这条报错**时有时无**,
  // 机器越忙越容易出现(本机实测 5/5)。值不会丢(store 先存着,Form 挂上时接管),
  // 所以它一直只是一条报错 —— 而一条常驻报错会把这一页上别人的真报错埋掉。
  //
  // ── 「换了一份租户」≠「要把表单整份回填」(2026-12-21 T09d)──────────────────
  // 下面那个 effect 依赖 `tenant`,所以**任何** `setTenant` 都会让它重跑 `setFieldsValue`,
  // 把品牌名 / 大奖倍率里运营正在改、还没点「保存设置」的值换回服务端旧值,一句提示都没有。
  // 本页有三个「点了就存」的动作(新版开关、两个 Logo 槽的上传 / 清除),它们存完只需要
  // 刷新自己那一格的回显,**不许**顺手冲掉别的输入。于是回填改成**显式要求**:
  //   · `hydrate(t)`        = 换数据 + 要求回填 —— 只给首次加载、「保存设置」成功、转审批后的回读用;
  //   · `refreshTenant()`   = 静默换数据、不回填、不出骨架屏 —— 给 Logo 上传 / 清除用;
  //   · 新版开关            = 只 `setV2On`,连 `tenant` 都不换。
  // 实测(T09d,修前):改品牌名不保存 → 上传方形 Logo → 品牌名被换回旧值。
  const refillWanted = useRef(false);
  function hydrate(t: Tenant) {
    refillWanted.current = true;
    adopt(t);
  }
  function adopt(t: Tenant) {
    setTenant(t);
    setV2On(playerUiV2Enabled(t.config)); // 与 /v2 路由守卫同一个读取函数,口径只有一份
  }

  // 表单已经挂上之后再回填:effect 在**提交之后**跑,那时 `loading` 已是 false、
  // `<Form>` 已经渲染过,不再有竞速。`loading` 也进依赖 —— 万一将来两个 setState
  // 不在同一批(中间加了 await),这里会等到它真的翻成 false 再写。
  //
  // ⚠️ **必须是 layout effect,不能用普通 useEffect**:普通 effect 在**绘制之后**才跑,
  // 于是会闪一帧空输入框 —— 这正是 `LimitsForm` 里那条注释反对「挂载后再 setFieldsValue」
  // 的理由(空输入框在那些页面上的含义是「留空 = 用平台默认」,闪的那一下说的是反话)。
  // layout effect 在绘制**之前**同步跑完,没有那一帧。服务端不跑 layout effect(React 会警告),
  // 所以按环境退回 useEffect —— 与 `vendor/pro-layout-breakpoint` 里的写法同一个形状。
  useIsomorphicLayoutEffect(() => {
    if (!tenant || loading) return;
    if (!refillWanted.current) return; // 只有 `hydrate` 要过回填才写;即时保存动作换 `tenant` 不触发
    refillWanted.current = false;
    form.setFieldsValue({
      // 名称已改成只读(直接读 tenant.name),不再进表单值 —— 留着会让
      // 「表单里有这个值」和「它不可提交」并存,下一个人会以为漏了提交。
      brandName: tenant.config?.brandName ?? '',
      bigWinMultiplier: tenant.config?.bigWinMultiplier != null ? tenant.config.bigWinMultiplier : 50,
      // 回显不再依赖它(表单里是只读的 USD),保留读取只为不改动其余字段的形状。
      // 留空(null)= 未配置,回退平台默认;有值才是显式配置(0=不限)。不再把默认值烘焙进输入框。
    });
  }, [tenant, loading, form]);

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
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Logo 上传 / 清除之后的回显刷新:不翻 `loading`(否则 `<Card loading>` 换成骨架屏、整张表单卸掉一次),
  // 也不要求回填 —— 见上面 `hydrate` 那段。
  async function refreshTenant() {
    try {
      const res = await fetch('/api/admin/tenant');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      adopt(json.data);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    }
  }

  async function toggleV2(on: boolean) {
    setV2Saving(true);
    try {
      const res = await fetch('/api/admin/tenant', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ playerUiV2: on }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      // 开关位置按服务端回的那一份回读,不按点击意图写死(与小游戏开关同一口径)。
      const back = () => setV2On(playerUiV2Enabled(json.data?.config));
      back();
      // 提示走本页 `App.useApp()` 的 message(静态 message 读不到主题上下文,控制台会报一条 antd 警告)。
      notifyTenantSave(json.data, `已${on ? '开启' : '关闭'}新版玩家前端`, back, message);
    } catch (e) {
      notifyTenantSaveError(e, '保存失败', message);
    } finally {
      setV2Saving(false);
    }
  }

  async function onFinish(values: FormValues) {
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        // 名称归平台维护(见上面那段说明)—— 不再提交,接口层也已拦住。
        // 币种已不可改(固定 USD)—— 不再从表单提交,免得把一个假值写回库里。
        brandName: values.brandName ?? '',
      };
      if (values.bigWinMultiplier != null) {
        body.bigWinMultiplier = Math.round(values.bigWinMultiplier);
      }
      // 结算时区**不在这里提交** —— 它只在建租户那一刻写一次,接口层已不再接受该字段。
      // gameLimits / adjustLimits **不在这里提交** —— 已搬到「风险与额度」Tab。
      // 接口按「键缺失 = 不动」处理,所以这张表单保存时不会碰那三个护栏。
      const res = await fetch('/api/admin/tenant', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      hydrate(json.data);
      // 传本页的 message 实例:静态 message 会在控制台留一条 antd「Static function can not consume context」(T09d 实机读到)。
      notifyTenantSave(json.data, '已保存', load, message);
    } catch (e) {
      notifyTenantSaveError(e, '保存失败', message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card loading={loading}>
      {/* 本表单只出现在「系统配置 → 基础设置」Tab 里,页头已由 ConfigClient 提供;
          自己再写一个 h3 就是页面上的第二个标题(2026-07-31 实机拍到)。 */}
      <Typography.Paragraph type="secondary">
        配置品牌外观与大奖阈值。结算币种固定 USD,不可修改。
      </Typography.Paragraph>

      <Form<FormValues>
        form={form}
        layout="vertical"
        onFinish={onFinish}
        style={{ maxWidth: 520 }}
      >
        {/* 这个字段叫「租户编号」,不叫 slug(2026-08-31 用户指出)。
            同一个字段在平台侧的「新建租户」弹窗与租户列表里一直叫租户编号,
            只有这一页还挂着英文原名 —— 同一个东西两个名字,运营对不上是哪个。
            平台新建租户时运营手填的就是它,不是系统生成的。 */}
        {tenant && (
          <Form.Item label="租户编号(不可修改)">
            <Input value={tenant.slug} disabled />
          </Form.Item>
        )}

        {/* ── 名称 vs 品牌名:两拨人看的两个东西(2026-08-27 定归属)──────────
              · **名称**   = 平台给这个租户的内部标签。只出现在后台页头、平台租户列表、
                审批通知、游戏方结算分摊表里 —— **玩家永远看不到**。归平台维护:
                租户改得动它的话,平台的列表与结算口径会跟着变而平台不知道谁改的。
              · **品牌名** = 玩家看到的名字(顶栏、页脚、浏览器标题、登录提醒邮件署名)。
                归租户自己配 —— 那是租户的生意。
              回退关系写在 `lib/tenant.ts` 的 `tenantBrandName`:
              `brandName || name || '博彩平台'` —— **留空就会把内部名称露给玩家**,
              所以下面那句说明必须留着(库里现在正有几个租户是空的)。 */}
        {tenant && (
          <Form.Item
            label="名称(平台维护,不可修改)"
            extra="平台给本租户的内部标识:只出现在后台、审批与结算里,玩家看不到。如需更改请联系平台。"
          >
            <Input value={tenant.name} disabled />
          </Form.Item>
        )}

        <Form.Item
          label="品牌名"
          name="brandName"
          extra="玩家看到的名字:站点顶栏、页脚、浏览器标题、邮件署名都用它。留空的话玩家会看到上面那个内部名称。"
        >
          <Input placeholder="显示给玩家的品牌名" />
        </Form.Item>

        {/* 【已退役 2026-08-10】「客服联系方式」输入框随 AI 客服接入一起删除。
            玩家端的客服入口配置在「AI 客服」那一页。
            【勘误 2026-09-05,FP-04】原文写「现在是全局悬浮球」—— 只有桌面是;
            移动端悬浮球被隐藏(那里是底部 Tab 的「我的」),入口在个人中心 / 登录弹窗。 */}

        <LogoUpload
          slot="wide"
          label="Logo · 长方形(Web 端)"
          hint="玩家端 Web(桌面)顶栏左上角显示。建议 240×64 透明底 PNG,≤256KB。未设置则显示品牌名文字。"
          url={imgUrl(tenant?.config?.logoWideId)}
          onChanged={refreshTenant}
        />

        <LogoUpload
          slot="mark"
          label="Logo · 正方形(移动端)"
          hint="玩家端移动端顶栏左上角显示的方形标记。建议 64×64 透明底 PNG,≤256KB。未设置则显示品牌名首字母方块。"
          url={imgUrl(tenant?.config?.logoMarkId)}
          onChanged={refreshTenant}
        />

        {/* 【已退役 2026-09-19 PO 拍板】「玩家端配色」三选一(星云 / 炽焰 / 翡翠)与更早的「主题色」取色器。
            玩家端的配色从此只认前台换肤面板,首页也一样(PRD 2026-09-19-player-skin-switcher §3.2);
            留着这一项就是「后台能选、玩家端不读」的假配置面。接口层同批不再接受 `fggScheme`,
            库里已存的旧值原样留着、无人读取。 */}

        {/* ── 币种不是一个可选项(2026-08-27 用户拍板)────────────────────────
            原来这里是个下拉,而 `tenant.defaultCurrency` **不驱动任何东西**:
            业务层零消费,玩家端零引用,余额/下注/派彩/账本一律 `ACCOUNT_CURRENCY = 'USD'`。
            租户选成 BTC,界面显示 BTC,而实际全是 USD —— 假配置面,比缺选项糟得多。
            现在只读回显,并把真实口径写出来。 */}
        <Form.Item label="结算币种">
          <Input value="USD" disabled />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            全平台以 USD 记账。玩家充 USDT / USDC 等稳定币按 1:1 折成 USD 入账;充人民币按下单时锁定的牌价折算,牌价在「资金托管 → 法币支付」里填。
            结算币种不可修改;要支持别的记账币种需要平台侧改造。
          </Typography.Text>
        </Form.Item>

        <Form.Item
          label="大奖倍率阈值(×)"
          name="bigWinMultiplier"
          extra="玩家端实时投注流「大奖」栏目的判定标准:单局派彩 ≥ 投注额 × 该倍数才算大奖(服务端筛选)。默认 ×50;调低大奖更常见(氛围热闹),调高更稀有(含金量高)。"
        >
          <InputNumber min={2} max={1_000_000} step={1} style={{ width: '100%' }} placeholder="默认 50" />
        </Form.Item>

        {/* 新版玩家前端(PRD 2026-12-19-new-ui-v2-integration §3.4 · §11 D):按租户灰度,未配 = 关。
            生效处是 `/v2` 的开关闸 `src/app/v2/gate.ts`(每个 layout / page 都调;关着 → /v2 下任何地址 404);本页也读它来显示开关状态。 */}
        <Form.Item
          label="启用新版玩家前端(/v2)"
          extra={playerUiV2Help(v2HiddenHalls, origin)}
        >
          <Switch
            checked={v2On}
            loading={v2Saving}
            disabled={!tenant}
            onChange={toggleV2}
            checkedChildren="开"
            unCheckedChildren="关"
            aria-label="启用新版玩家前端(/v2)"
          />
        </Form.Item>

        {/* **结算时区:只读**(2026-08-14 用户拍板,取代 ADR-42 批五的「首充后冻结」)。
            此前是个可改到首笔真实充值为止的选择器。改成建租户时定死、此后谁都不能改 ——
            包括平台。理由是这个量根本不该有「改」这个动作:它决定「一天」从几点开始,
            一改,历史报表整体重新归日,而已结算的返水、签到、返现不会跟着动,两边从此对不上,
            且没有任何东西会报错。**唯一的写入点是建租户那一刻**(平台必填,见
            `/api/admin/tenants` POST);接口层不再接受这个字段,所以这里也不留控件 ——
            留一个点了没用的选择器比没有更糟。 */}
        <Form.Item label="结算时区(建站时定,不可修改)">
          <Input value={tzReadonlyText} disabled />
        </Form.Item>
        <Typography.Paragraph type="secondary" style={{ marginTop: -12 }}>
          决定「一天」从几点开始 —— 日结返水、签到、亏损返现、每日提现额度、全部报表的日界都按它切。
          由平台在开通租户时选定,之后任何人都不能改(包括平台):改了会让历史报表整体重新归日,
          而已结算的返水、签到、返现不会跟着动。
          {tenant?.config?.timezone == null && ' 本租户开通时没有选定,按平台默认 UTC+8 结算。'}
        </Typography.Paragraph>

        {/* 【已搬走 2026-08-10】最小充值金额 / 单笔最高投注 / 最高派彩 / 单笔调整余额上限 四项
            已拆到「系统配置 → 风险与额度」Tab(`config/LimitsForm.tsx`)。
            它们是资金护栏,与品牌名、Logo 不是一类东西,也不该共用一个保存按钮。 */}

        <Form.Item>
          <Space>
            <Button type="primary" htmlType="submit" loading={saving}>
              保存设置
            </Button>
          </Space>
        </Form.Item>
      </Form>
    </Card>
  );
}
