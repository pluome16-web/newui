import Link from 'next/link';
import { SupportEntry } from '@/components/aurora/SupportEntry';
import { NfggClockOutlined, NfggWarningOutlined, PcBackOutlined } from '@/components/ui/icons';
import { PcGameGlyph } from '@/components/lobby/GameTile';
import { LAUNCH_FAILURE_PLAYER_COPY, type LaunchFailureReason } from '@/lib/launchFailureSpec';

/**
 * 三方游戏**启动失败页**的展示层(2026-09-15 战役「三方游戏修复」T03,盘点 #8)。
 * 纯展示、无 hooks、无 IO —— 服务端页面直接渲染,单测用 `renderToStaticMarkup` 逐类喂。
 *
 * ── 为什么抽成组件 ─────────────────────────────────────────────────────────
 * 启动页有**两个**失败分支(本站未上架 / 向游戏商要地址失败)。各写一段 JSX 的话,
 * 「标题」「客服入口」「不印原文」三件事每件都要在两处各记一次,而漏掉的那一处不报错。
 * 收进这里之后,两个分支只剩「传哪个类别」这一个差别,`<h1>` 在全页也只有一个字面量。
 *
 * ── 只收类别,不收错误对象 ─────────────────────────────────────────────────
 * 此前页面把 `e.message` 原样印给玩家:「请联系技术:多为我方回调地址未登记」、后台菜单路径、
 * 对方英文原文、`provider_http_502`。这个组件的入参里**根本没有**错误对象,
 * 所以它结构上印不出原文 —— 文案只从 `LAUNCH_FAILURE_PLAYER_COPY` 来。
 *
 * ── 软 / 硬两档(2026-09-22 NFGG 手机批,设计稿 `failHtml`)─────────────────
 * 图标与底色跟着 `suggestSupport` 走,**不另造判据**:
 *  · 软(`suggestSupport=false`)= 等一等 / 换一款就解决得了 —— 时钟 + 强调色;
 *  · 硬(`suggestSupport=true`) = 玩家自己解决不了 —— 警示 + `--au-down`。
 * 反过来(按类别名硬编码一张表)的形态是「文案说换一款、图标却是红色警示」,
 * 而两处代码单看都对。CSS 只认 `data-tone="hard"`,软档走默认值。
 *
 * ── 客服入口按屏宽分两半 ───────────────────────────────────────────────────
 * 启动页是下注沉浸页:桌面顶栏隐藏(`aurora/gameRoutes.isBettingPath`),
 * 而客服悬浮球在 <1024px 被隐藏(`globals.css`)。只写一句「联系在线客服」的话,
 * **手机玩家在这一页一个客服入口都没有**(与忘记密码页 2026-09-05 同形)。
 *  · 勘误(2026-09-20,悬浮球先全端隐藏、晚上又加回桌面):这里渲染 `SupportEntry`,**手机与桌面都有**(它的 `link` 档去掉了 `lg:hidden`);
 *    桌面有球之后这里成了第二个门,有意保留(球会被弹窗盖住,代价只是多一行小字)。
 * 跟着租户有没有接客服走:没接的话两半都没有,文案也就不提客服。
 * ⚠️ **设计稿只在硬档给客服按钮,这里仍然全档都给** —— 2026-09-20 PO 定的「多一个门」
 * 比设计稿晚,且少一个门的代价落在玩家身上。要改回设计稿那半得 PO 拍板,别顺手统一。
 */
export function LaunchFailureView({ reason, supportEnabled, name, sub, vendor, code }: {
  reason: LaunchFailureReason;
  supportEnabled: boolean;
  /** 游戏名。**可能没有** —— 「本站未上架」那一支里目录里压根查无此码,那时只画返回键。 */
  name?: string;
  /** 分类标签。只有走到「向游戏商要地址」那一步才解析得出来。 */
  sub?: string;
  /** 厂商名 —— **只在电脑端游戏头显示**(PRD 2026-09-23-pc-nfgg-desktop 第 4 条);手机页头仍只写游戏名 + 分类。 */
  vendor?: string;
  /** 游戏代码 —— 电脑端游戏头的图标方块按它画与游戏厅卡片同一个 emoji;不给就写游戏名首字。 */
  code?: string;
}) {
  const copy = LAUNCH_FAILURE_PLAYER_COPY[reason];
  const hard = copy.suggestSupport;
  return (
    <div className="nfgg-provider-failure-page">
      {/* 手机上失败页也有游戏头(设计稿 `gheadFailHtml`):返回键 + 游戏名 + 分类。
          **这里不许出现 h1** —— 这一页的主语是「没能打开这款游戏」,那个 h1 在下面,
          全页只许有一个。所以不复用 `GameHeader`(它自带 h1),只画这一行。
          桌面保持原样(一张居中的玻璃卡,没有页头)。 */}
      <div className="nfgg-provider-failure-head lg:hidden">
        <Link href="/games" aria-label="返回游戏厅" className="au-icon-btn shrink-0 text-base">‹</Link>
        {name && (
          <span className="nfgg-provider-failure-head-t">
            <b>{name}</b>
            {sub && <i>{sub}</i>}
          </span>
        )}
      </div>
      {/* 电脑端(≥1024px,原型 `NFGG-PC-游戏启动页.html`):整页沉浸 —— 56px 游戏头 + 暗色舞台,
          下面那张卡在电脑端被样式改成舞台上的「失败遮罩」(`styles/pc/game.css`)。这里同样**不许出现 h1**。 */}
      <div className="pc-ghead hidden lg:flex">
        <Link href="/games" className="pc-back"><PcBackOutlined />返回大厅</Link>
        {name && (
          <div className="pc-gt">
            <span className="pc-gm" aria-hidden>{code ? <PcGameGlyph code={code} name={name} /> : name.slice(0, 1)}</span>
            <b>{name}</b>
            {vendor && <em className="pc-vendor">{vendor}</em>}
            {sub && <i>{sub}</i>}
          </div>
        )}
      </div>
      <div className="nfgg-provider-failure glass rounded-3xl px-6 py-10 text-center" data-tone={hard ? 'hard' : 'soft'}>
        <span className="nfgg-provider-failure-icon" aria-hidden>
          {hard ? <NfggWarningOutlined /> : <NfggClockOutlined />}
        </span>
        <h1 className="mt-4 text-base font-extrabold">没能打开这款游戏</h1>
        <p className="mt-2 text-sm" style={{ color: 'var(--au-sub)' }}>{copy.text}</p>
        {hard && supportEnabled && (
          <p className="mt-1 text-sm" style={{ color: 'var(--au-sub)' }}>多次打不开的话,请联系在线客服。</p>
        )}
        <div className="nfgg-provider-failure-actions">
          <Link href="/games" className="nfgg-provider-failure-primary au-ghost mt-4 inline-flex">回游戏列表</Link>
          {/* 电脑端「重试」(原型失败遮罩):重新打开本页 = 重新向游戏商申请一次会话。未上架那一类重试也没用,不给。 */}
          {reason !== 'unavailable' && <a href="" className="pc-btn pc-btn-pri pc-btn-sm hidden lg:inline-flex">重试</a>}
          {supportEnabled && <SupportEntry variant="link" />}
        </div>
      </div>
    </div>
  );
}
