import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { isGameAvailable } from '@/lib/games';
import { getProviderGame, ELITEHUBZ_PROVIDER } from '@/lib/providerGames';
import { ehDemoStateNow } from '@/lib/ehDemo';
import { EH_CHANNEL_LABEL } from '@/lib/ehDemoSpec';
import { launchProviderGame } from '@/integrations/launch';
import { uaPlatform } from '@/integrations/gameAggregator';
import { clientIp } from '@/lib/clientIp';
import { deviceModelLabel } from '@/lib/loginDeviceSpec';
import { GameHeader } from '@/components/games/GameHeader';
import { GameWallet } from '@/components/games/GameWallet';
import { GameFrame } from '@/components/games/GameFrame';
import { prisma } from '@/lib/prisma';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { launchFailureReason } from '@/lib/launchFailureSpec';
import { LaunchFailureView } from '@/components/games/LaunchFailureView';
import { isSupportEnabled } from '@/lib/supportIntegration';
import { loadCategoryMaps, resolveCategory } from '@/lib/gameCategories';
import { gameVipTag } from '@/lib/vipView';
import { gameWagerTag } from '@/lib/wagerPlayerView';
import { ACCOUNT_CURRENCY } from '@/lib/money';
import { providerLabel } from '@/app/games/providers';

// Provider game launcher: mints a wallet token, asks the aggregator for the
// gameURL, and embeds it. Works for the mock RGS and real PP alike (real PP
// returns its own hosted gameURL, loaded in the same iframe).
export default async function LaunchPage({ params }: { params: { code: string } }) {
  let user;
  try {
    user = await requireUser();
  } catch {
    redirect('/login');
  }

  const code = decodeURIComponent(params.code);
  const tenant = await tenantById(user.tenantId);
  if (!tenant) redirect('/');

  const game = await getProviderGame(code);
  const available = await isGameAvailable(tenant.id, code);
  // 失败页的客服入口跟着租户有没有接客服走(与布局注入悬浮球、忘记密码页同一个判定)。
  const supportEnabled = isSupportEnabled(tenant);

  if (!game || !available) {
    // 这一支原来**不发失败事件**(盘点 #16):玩家点了、没打开,而行为数据里什么都没有。
    // 类别单列 `unavailable`,与「对方侧下架 / 我方目录已下架」分开 —— 那两类在 launchProviderGame 里判。
    AnalyticsEvents.gameLaunchFailed(prisma, {
      tenantId: tenant.id, userId: user.id, game: code, kind: 'provider', reason: 'unavailable',
    }).catch(() => {});
    return <LaunchFailureView reason="unavailable" supportEnabled={supportEnabled} name={game?.name} />;
  }

  // 分类解析上移到取启动地址**之前**(2026-09-22):失败页的页头也要写分类(设计稿 `gheadFailHtml`),
  // 而那一支在 catch 里 —— 留在下面的话 catch 分支拿不到它。查询没变,只是早了几行。
  const catMaps = await loadCategoryMaps(tenant.id);
  const tg = await prisma.tenantGame.findUnique({
    where: { tenantId_gameCode: { tenantId: tenant.id, gameCode: code } },
    select: { categoryId: true },
  });
  const cat = resolveCategory(catMaps, { gameCode: code, kind: 'provider', providerCategory: game.category, tenantOverrideId: tg?.categoryId });

  let gameURL: string;
  try {
    gameURL = await launchProviderGame({
      tenantId: tenant.id,
      userId: user.id,
      gameCode: code,
      currency: ACCOUNT_CURRENCY,
      language: 'zh',
      // 端类型如实透传:供应商不校验、原样交给游戏前端渲染,写死 web 会让手机玩家拿到桌面布局
      platform: uaPlatform(headers().get('user-agent')),
      // 来源 IP 只有这一刻取得到(回调来自对方服务器)。取法与全站同一个实现,
      // 不在这里手读转发头 —— 那条路本仓库栽过(取最左项 = 让玩家自报 IP)。
      clientIp: clientIp(headers(), { trustForwarded: true }),
      // 设备一行字(2026-09-14,PO 要求显示机器型号)。**复用登录提醒那套解析**,不另造。
      // Client Hints 只有 Chromium 系会发、且要先在响应头里申请(见 `next.config.mjs` 的 Accept-CH);
      // Safari 不发 —— iPhone 那一格因此拿不到型号,这是浏览器的限制,不是漏了。
      deviceLabel: deviceModelLabel(headers().get('user-agent'), {
        model: headers().get('sec-ch-ua-model'),
        platform: headers().get('sec-ch-ua-platform'),
        platformVersion: headers().get('sec-ch-ua-platform-version'),
      }).label,
      // 对外来源原值(D-251):EliteHubz 拿它拼「返回地址」。**这里不核归属** ——
      // 核在适配器里(`launchBackUrlSpec`),这样任何调用方传什么进去都绕不过那道闸。
      requestOrigin: { host: headers().get('host'), proto: headers().get('x-forwarded-proto') },
    });
  } catch (e) {
    // 失败也要留痕(2026-09-05 task-03,盘点 #13):此前失败没有任何事件,「25 次打开里几次是红字」无从知道。
    // `reason` 只记**类别**(`launchFailureReason`),不记 `e.message` 原文 —— 原文可能带对方接口地址。
    // telemetry 档,.catch 吞:埋点挂了也要把错误页给玩家。
    AnalyticsEvents.gameLaunchFailed(prisma, {
      tenantId: tenant.id, userId: user.id, game: code, kind: 'provider', reason: launchFailureReason(e),
    }).catch(() => {});
    // **玩家页不许再印错误原文**(盘点 #8):原文写给运营与日志 ——「请联系技术」、后台菜单路径、
    // 对方英文原文、`provider_http_502` 都曾原样印在这里。埋点那边早就只记类别,页面没跟上。
    // 组件入参里没有错误对象,只有类别,所以结构上印不出原文。
    return (
      <LaunchFailureView reason={launchFailureReason(e)} supportEnabled={supportEnabled} name={game.name} sub={cat.label} vendor={game.vendorName ?? providerLabel(game.provider)} code={game.code} />
    );
  }

  // 行为埋点(地基批 3):三方与自研走**同一个 type**,kind 区分 —— 分成两个 type 的话
  // 「这个玩家今天开了几个游戏」要在消费侧做并集,而并集迟早会有人漏一半。
  // **只在真的拿到启动地址之后才算「打开」**(2026-09-05 task-03):它原来写在 `launchProviderGame` 之前,
  // 于是对方接口挂着的那一个月里,「打开游戏」照涨、漏斗照绿。守卫钉住次序(test/gameLaunchTelemetry.test.ts)。
  AnalyticsEvents.gameLaunched(prisma, { tenantId: tenant.id, userId: user.id, game: code, kind: 'provider' }).catch(() => {});

  // 传玩家:返水标签按他自己那一档取(见 `gameVipTag` 文件头,战役 T07)。
  const vipTag = await gameVipTag(tenant, code, 'provider', user);
  // 打码标签(PRD §3.6,战役 T10):**只在玩家有进行中奖金时**才有值。
  // ⚠️ **自研详情页 `games/[game]` 有同样的一处** —— 两个落点各钉一条守卫(纪律 ②⁷)。
  const wagerTag = await gameWagerTag(tenant, code, 'provider', user);
  // 副标题**不带来源**(2026-09-14 PO 定):原来第二段是厂商/聚合商显示名(如「EliteHubz(聚合)」),
  // 那是我方的接入渠道,不是玩家关心的信息。游戏卡副标题与后台里的厂商名不受影响。
  const sub = [cat.label, vipTag, wagerTag].filter(Boolean).join(' · ');
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop 第 4 条):**电脑端**游戏头照原型显示厂商名(`GameHeader` 的 `pc.vendor`,
  // 只在 ≥1024px 渲染)。手机与上面这行 `sub` 仍不带来源(09-14 那条对手机仍然有效)。
  // 口径与游戏卡副标题同一个:对方报的厂牌名,没有就退回接入方的注册表显示名 —— 不写死任何厂商名。
  const pcVendor = game.vendorName ?? providerLabel(game.provider);
  // ── 试玩通道标识(2026-09-04 task-07,盘点 #2)──────────────────────────────
  // EliteHubz 走试玩通道时,这局**不经钱包、不产生任何账本流水**,而画面里的下注/派彩看起来与真玩一模一样。
  // 此前玩家页面上没有任何东西说这件事 —— 余额不动、零提示。标识读的与 `/start` 传 `Demo` 的是**同一个函数**
  // (`ehDemoStateNow`),不在页面里另判 env;词从 `EH_CHANNEL_LABEL` 取,与服务状况页那一行同源。
  // 只用 Tailwind 工具类 + `--au-*` 令牌,不写裸色值、不引任何组件库(玩家端规范)。
  const ehDemo = game.provider === ELITEHUBZ_PROVIDER && (await ehDemoStateNow()).effective;
  const demoChip = ehDemo ? (
    <span
      data-testid="eh-demo-chip"
      title="试玩模式:这局不使用真实余额,输赢都不会记入账户"
      className="inline-flex shrink-0 items-center rounded-pill border px-2 py-0.5 text-xs font-bold leading-none"
      style={{ color: 'var(--au-tag)', background: 'var(--au-chip)', borderColor: 'color-mix(in srgb, var(--au-tag) 40%, transparent)' }}
    >
      {EH_CHANNEL_LABEL.demo}
    </span>
  ) : undefined;

  return (
    // 整页占满一屏:唯一还要减掉的是外壳的上下留白(layout 的 `py-3` = 12+12)。
    // **2026-08-17 之前这里是 `calc(100dvh-150px)`** —— 那个 150 是手写的经验值,
    // 把「游戏头 + 间距 + 外壳留白」拍脑袋加了个总数。它有两个毛病:①谁改了游戏头的高度
    // 它就悄悄不准(画面要么被挤出滚动条、要么底下留一条缝),而不会有任何报错;
    // ②它算多了 —— 当时同一页底下还有页脚与给底部 Tab 让路的 96px,两者加起来把画面又往上压了一截。
    // 现在改成 flex:游戏头占自己那点高度,画面用 `flex-1` 吃掉剩下的全部,**没有需要维护的数字**。
    // 手机那一档由 `.nfgg-provider-game` 覆盖高度:顶栏与底部 Tab 在手机上都回来了(NFGG),
    // 各自的高度读 `--au-head-h` / `--au-tabbar-*`,仍然不写经验值。桌面两者都不渲染,
    // `--au-head-h` 被 `.au-head-off` 归零,所以这一行的 `100dvh-24px` 在桌面仍然是对的。
    // 电脑端(≥1024px)`pc-gpage` 把整页铺满视口(原型 `body.immersive .gpage`):56px 游戏头 + 16:9 舞台,样式在 `styles/pc/game.css`。
    <div className="nfgg-provider-game flex h-[calc(100dvh-24px)] flex-col gap-3 pc-gpage">
      {/* `variant="provider"` / `mobileSub` 是**手机那一档**的开关(NFGG 设计稿 `gheadHtml`):
          手机上游戏头是一条扁平行(方块返回键 + 游戏名 + 副标题 + 余额 + 充值 + 全屏),
          不是桌面那颗玻璃胶囊;试玩标识跟着副标题走到第二行,不跟标题挤在一起。
          ⚠️ 两个 prop 与 `.nfgg-provider-game-head` 是**同一件事的两半**:props 在组件里、
          样式在 `globals.css` 的 <1024px 块里。2026-09-22 之前样式和 props 都写好了、
          **这里一个都没传** —— 手机上于是渲染出桌面形态,而 typecheck 与单测全绿。 */}
      <GameHeader
        backHref="/games"
        variant="provider"
        name={game.name}
        sub={sub}
        mobileSub={sub}
        chips={demoChip}
        right={<GameWallet fullscreenTargetId="game-stage" />}
        pc={{ vendor: pcVendor, code: game.code }}
      />
      {/* **通栏**(2026-08-17):游戏画面不受外壳那根内容列(`--au-col-max`)的限制,横向铺满浏览器 ——
          宽屏上原来两侧各留着一大片空白。用 `.au-bleed` 基元,**不许自己写 `100vw`**:
          那个值含滚动条宽度,会把文档撑宽、页面能左右拖(`.au-shell` 的 `overflow-x: clip` 兜的正是这 15px)。
          通栏与圆角/玻璃外框互斥 —— 贴着屏幕两边的圆角只会露出四个缺口,所以这里不再有圆角与内边距。
          `min-h-0` 不能少:flex 子项的默认最小高度是内容高度,不写它 `flex-1` 收不下去。 */}
      <div id="game-stage" className="au-bleed flex min-h-0 flex-1 overflow-hidden bg-black pc-gstage">
        {/* 画面本体在 `GameFrame` 里(客户端组件),**不许在这里直接写 iframe**:
            `gameURL` 是每渲染一次就向供应商重开一局的**一次性地址**,直接当 prop 喂给 iframe 的话,
            任何一次整页重渲都会把玩家正在玩的那一局换掉(2026-09-04 实撞,见 gameFrameSpec.ts)。 */}
        <GameFrame code={code} src={gameURL} title={game.name} vendor={pcVendor} />
      </div>
    </div>
  );
}
