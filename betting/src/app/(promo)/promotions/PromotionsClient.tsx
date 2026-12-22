'use client';
import { useState } from 'react';
import Link from 'next/link';
import {
  GiftOutlined, ReloadOutlined, RocketOutlined, UserOutlined,
  NfggGiftOutlined, NfggEgameOutlined, NfggLiveOutlined, NfggSportsOutlined,
  NfggFishingOutlined, NfggBoardcardOutlined, NfggLotteryOutlined,
  NfggCryptoIndexOutlined, NfggInhouseOutlined,
} from '@/components/ui/icons';
// 卡片上那几句话来自**共享文案层**,不在本文件里拼(2026-08-09 抽出):
// 后台「玩家会看到什么」预览调的是同一份 —— 各拼一遍的形态是两处措辞不一致,
// 而先写错的那一处通常是玩家看的这一处。
import { headline, termChips } from '@/lib/promoPlayerCopy';
import { formatUsd } from '@/lib/money';
// 截止日按新加坡时间切日,与 /v2 优惠页同一份函数(X15 · D-712):两页同一条活动的日期必须对得上。
import { sgDay, sgEndShownAt } from '@/lib/singaporeTime';
import { EnrollButton } from './EnrollButton';
import { ApplyButton, CancelApplyButton } from './ApplyButton';
import type { PromoState } from '@/lib/promoStates';
// 品类清单**从零依赖叶子模块引**,不在这里手抄一份 union —— 抄一份的话,
// 加新品类时这里不会编译报错,而卡片会静默少一档(图标、筛选胶囊、行动按钮全缺)。
import type { PromoKind } from '@/lib/promoKinds';
import { PROMO_APPLICATION_STATUS_TEXT, type PromoApplicationStatusKey } from '@/lib/promoApplicationStates';
import { NfggStateCard } from '@/components/aurora/NfggStateCard';
import { Modal } from '@/components/ui/Modal';

// 活动页客户端层(2c C6):chips 过滤 + 卡片渲染。数据由 RSC 传入(单一读侧
// 解析器 promoPlayer.ts),这里**只做展示** —— 不发请求、不算金额。
//
// 设计稿已确认的两点:①「已参与/已结束」灰显排尾部,不折叠不消失(玩家常问
// "我是不是错过了");②返现卡显示预计金额,但**必须**带「预计 · 以实际结算为准」
// —— 展示的是本结算期至今的估算,结算前净亏还会变(口径见 promoPlayer.ts 文件头)。

export interface PromoView {
  id: string;
  // ⚠️ `kind` 仍用 `PromoKind`,**不抄一份 union** —— 抄一份的话加新品类时这里不会编译报错,
  // 而卡片会静默少一档(图标、筛选胶囊、行动按钮全缺)。设计稿那一版正是抄了一份。
  kind: PromoKind;
  /** 活动明确绑定的一级游戏分类(手机左轨按它分组;空数组 = 「综合」)。 */
  categoryKeys: string[];
  name: string;
  description: string | null;
  /** 状态清单**从零依赖叶子模块引**,不在这里手抄一份 union ——
   *  抄一份的话,加新状态时这里不会编译报错,而卡片会静默少一档(自审第 10 条)。 */
  state: PromoState;
  /** 要跟玩家解释的那一句(参加不了的原因 / 本期不参与结算 / 目前不符合参与条件)。措辞由服务端给,页面不自己拼。 */
  stateNote: string | null;
  /** 「你已于 X 月 X 日参与本活动」。**服务端按租户时区算好的整句**,null = 没报名
   *  或这条活动不要求报名。页面不自己格式化日期 —— 按浏览器时区算会与服务端直出的
   *  那一版对不上,那就是水合失败。 */
  enrolledNote: string | null;
  /** 这个玩家在这条活动上最近那一张发放申请(批 3)。null = 不要审核 / 还没有单。
   *  状态清单同样**从零依赖叶子模块引**,不在这里手抄 union。 */
  application: { id: string; status: PromoApplicationStatusKey; amountCents: string } | null;
  /** 这条活动要不要玩家自己点「申请领取」。 */
  applyCta: boolean;
  /** 玩家下一步要做什么。`bind` = 去绑定收款地址(批 4)。 */
  participation: 'deposit' | 'bet' | 'bind' | null;
  terms: {
    percent: number | null; maxBonus: string | null; minDeposit: string | null;
    wageringMultiplier: number | null; expiryDays: number | null;
    /** 每人限领次数 + 周期。**取代原来的 `oncePerUser` 布尔** —— 它把「限领 3 次」
     *  也渲染成「每人 1 次」,是对玩家的错误陈述(2026-08-01 修)。 */
    perUserMax: number | null; perUserPeriod: string | null;
    /** 加成活动(批 4b):加哪一样、多给多少(万分比)。 */
    boostKind: string | null; boostBps: number | null;
    /** 仅投注类:限定游戏(null=全部)、是否只在中奖时发、最低单注(已换算成美元)。 */
    betGame: { code: string; name: string } | null;
    betWinOnly: boolean | null; minBet: string | null;
    betBasis: 'perBet' | 'perRound' | null;
    /** 限定的**全部**游戏(空 = 不限)。多游戏活动的文案读它 —— 只读 betGame 的话
     *  会把「仅限骰子、登高」说成「任意支持的游戏」,与下方参与条件自相矛盾。 */
    betGames: Array<{ code: string; name: string }>;
    /** 活动条件逐条翻成的玩家话(§3.5)。**必须全部显示** —— 少一句就是玩家照着做拿不到钱。 */
    eventTerms: string[];
    withdrawalTerms: string[];
    period: string | null; cashPayout: boolean | null;
    /** 阶梯档位(已换算成美元字符串),按门槛升序。 */
    tiers: Array<{ min: string; bonus: string }> | null;
    /** 第 N 次充值的百分比,下标 0 = 第 1 次。 */
    ladderPercents: number[] | null;
    /** 仅游戏挑战:机制人话名、目标值、目标单位(cents = 金额档)、限定游戏码。 */
    challengeKind: string | null; challengeTarget: number | null;
    challengeUnit: string | null; challengeLabel: string | null;
    challengeGame: string | null; challengeGameName: string | null;
  };
  progress: { basis: string; estimated: string; periodLabel: string } | null;
  endsAt: string | null;
}

// 活动类型的短名。**每一档品类都要在这里有一格** —— 写成 `Record<PromoKind, …>`,加品类时 typecheck 当场红。
// 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 9 条):原来它喂电脑端那一排「活动类型筛选胶囊」
// (FILTERS / FILTER_RANK / FilterIcon)。电脑端照原型改成左侧「游戏分类」竖条(与手机同一套分组),
// 那一排胶囊连同三样常量一起删了;这张表现在喂电脑卡片头上的类型标签(原型 `.ty`)。
const KIND_LABEL: Record<PromoKind, string> = {
  deposit: '充值送',
  bet: '投注送',
  challenge: '游戏挑战',
  boost: '比例加成',
  cashback: '返现',
  signup: '新手 / 绑定',
  // 「存款达标」而不是「累计存款」:筛选胶囊上只有四五个字的位置,
  // 而玩家要区分的是它与「充值送」的差别 —— 那个是充一笔就送,这个是攒够才送。
  depositTier: '存款达标',
};
export interface PromoCategoryView { key: string; label: string }

const CATEGORY_GRADIENT: Record<string, string> = {
  all: 'linear-gradient(140deg,#7B5CFF,#C7407F)',
  egame: 'linear-gradient(140deg,#2F6BFF,#22B8E6)',
  live: 'linear-gradient(140deg,#E5397A,#F0902B)',
  sports: 'linear-gradient(140deg,#0E9F6E,#5BD99A)',
  fishing: 'linear-gradient(140deg,#0891B2,#38BDF8)',
  boardcard: 'linear-gradient(140deg,#8B5CF6,#EC4899)',
  lottery: 'linear-gradient(140deg,#F59E0B,#EF4444)',
  cryptoindex: 'linear-gradient(140deg,#B68A00,#8ABF3E)',
  inhouse: 'linear-gradient(140deg,#5B3DF6,#2F6BFF)',
};

// ⚠️ 这张表按 `PromoKind` 全量写(`Record<PromoView['kind'], …>`),**少一档就编译不过** ——
// 设计稿那一版把品类抄成了一个五项的 union,于是 `signup` / `depositTier` 两档静默没有渐变
// (卡片会掉成透明底)。这正是本文件上方那句注释警告的形态,合入时由类型当场挡下。
const PROMO_KIND_GRADIENT: Record<PromoView['kind'], string> = {
  deposit: 'linear-gradient(140deg,#7B5CFF,#C7407F)',
  signup: 'linear-gradient(140deg,#5B3DF6,#2F6BFF)',
  depositTier: 'linear-gradient(140deg,#C7407F,#F59E0B)',
  cashback: 'linear-gradient(140deg,#F59E0B,#EF4444)',
  bet: 'linear-gradient(140deg,#2F6BFF,#22B8E6)',
  challenge: 'linear-gradient(140deg,#0E9F6E,#22B8E6)',
  boost: 'linear-gradient(140deg,#8B5CF6,#EC4899)',
};

// 电脑端活动卡的渐变头(原型 `ART` 四组,PO 2026-09-23 定配图一律照原型占位图,不用运营上传的活动图)。
// 按活动 id 散列取,同一条活动每次同一张。
const DESKTOP_ART = [
  'linear-gradient(140deg,#2F6BFF,#22B8E6)',
  'linear-gradient(140deg,#7B5CFF,#C7407F)',
  'linear-gradient(140deg,#F59E0B,#EF4444)',
  'linear-gradient(140deg,#0E9F6E,#5BD99A)',
];
function desktopArt(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return DESKTOP_ART[h % DESKTOP_ART.length];
}

function CategoryIcon({ categoryKey }: { categoryKey: string }) {
  if (categoryKey === 'egame') return <NfggEgameOutlined />;
  if (categoryKey === 'live') return <NfggLiveOutlined />;
  if (categoryKey === 'sports') return <NfggSportsOutlined />;
  if (categoryKey === 'fishing') return <NfggFishingOutlined />;
  if (categoryKey === 'boardcard') return <NfggBoardcardOutlined />;
  if (categoryKey === 'lottery') return <NfggLotteryOutlined />;
  if (categoryKey === 'cryptoindex') return <NfggCryptoIndexOutlined />;
  if (categoryKey === 'inhouse') return <NfggInhouseOutlined />;
  return <NfggGiftOutlined />;
}

const STATE_BADGE: Record<PromoView['state'], { label: string; tone: 'tag' | 'up' | 'dim' }> = {
  // 「可报名」用高亮色(`tag`)而不是灰:它是最需要玩家动手的一档。
  enrollable: { label: '可报名', tone: 'tag' },
  // 「可申请」与「可报名」同理用高亮:它也是「不动手就永远拿不到」的一档(批 3 申请制)。
  applicable: { label: '可申请', tone: 'tag' },
  // 「审核中」用 `up` 而不是 `dim`:钱还在路上,不是没戏了 —— 灰掉会让玩家以为黄了。
  reviewing: { label: '审核中', tone: 'up' },
  available: { label: '可参与', tone: 'tag' },
  running: { label: '进行中', tone: 'up' },
  participated: { label: '已参与', tone: 'dim' },
  // 「名额已满」而不是「已结束」:活动还在跑,只是这个玩家参加不了 ——
  // 说成「已结束」的话,明天可能重新有名额(每日上限那一档)的玩家就不会再来看。
  outside: { label: '未到参与时段', tone: 'dim' },
  full: { label: '名额已满', tone: 'dim' },
};

function Badge({ state }: { state: PromoView['state'] }) {
  const b = STATE_BADGE[state];
  const color = b.tone === 'up' ? 'var(--au-up)' : b.tone === 'tag' ? 'var(--au-tag)' : 'var(--au-sub)';
  return (
    <span
      className="rounded-pill px-2.5 py-0.5 text-xs font-bold"
      style={{ background: 'var(--au-chip)', color }}
    >
      {b.label}
    </span>
  );
}

/** 挑战活动的「去玩」落点。彩票玩法码是 `hk6:<play>`,它的页面不在 /games 下 ——
 *  照抄自研游戏的路径会给玩家一个 404,而按钮文案还写着「去玩」。 */
function gameHrefOf(code: string | null | undefined): string {
  if (!code) return '/games';
  return code.startsWith('hk6:') ? '/lottery/hk6' : `/games/${code}`;
}

function FullPromoCard({ p, loggedIn }: { p: PromoView; loggedIn: boolean }) {
  // 「发完了」与「已参与」都灰显:两者都不是玩家现在能动的活动。
  // **灰显而不是消失** —— 消失会让玩家以为活动没了,跑去问客服。
  //
  // ⚠️ **`enrollable` 不在这一行里,这是有意的**(2026-09-13 报名制):它恰恰是最需要
  // 玩家动手的一档,灰显等于劝退。加新状态时先问「这一档玩家还能不能动」再决定加不加。
  const dim = p.state === 'participated' || p.state === 'full' || p.state === 'outside';
  return (
    <div className={`nfgg-promo-card glass rounded-3xl p-4 ${dim ? 'opacity-60' : ''}`}>
      <div className="nfgg-promo-card-head flex items-center gap-2.5">
        <span
          className="nfgg-promo-card-art flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-base"
          style={{ background: 'var(--au-chip)', color: dim ? 'var(--au-sub)' : 'var(--au-tag)' }}
          aria-hidden
        >
          {p.kind === 'cashback' ? <ReloadOutlined />
            : p.kind === 'bet' ? <RocketOutlined />
              /* 加成不是「送你一份礼物」,是「你今后拿得更多」—— 用礼物图标会与
                 「发一笔奖金」混起来,而这条活动今天一分不发。 */
              : p.kind === 'boost' ? <RocketOutlined />
                /* 账户类(批 4)用「人」而不是礼物:玩家一眼要看出这是「跟我这个账号有关」
                   的那一类,而不是又一张充值送。 */
                : p.kind === 'signup' ? <UserOutlined /> : <GiftOutlined />}
        </span>
        <h3 className="min-w-0 flex-1 truncate text-sm font-extrabold" style={{ color: 'var(--au-ink)' }}>{p.name}</h3>
        <Badge state={p.state} />
      </div>

      <p className="nfgg-promo-card-copy mt-2 text-xs leading-relaxed" style={{ color: 'var(--au-sub)' }}>{headline(p)}</p>

      <div className="nfgg-promo-card-terms mt-2.5 flex flex-wrap gap-x-3.5 gap-y-1 text-[11px]" style={{ color: 'var(--au-sub)' }}>
        {termChips(p).map((t) => <span key={t}>{t}</span>)}
      </div>

      {/* **阶梯明细**:阶梯活动的全部信息就在这些档里 —— 只显示一行「充值即送」等于什么都没说。
          后台列表早就把它展开成「满 $X 送 $Y」,玩家页此前一个都没读。 */}
      {p.terms.tiers ? (
        <div className="mt-3 rounded-2xl px-3 py-2.5" style={{ background: 'var(--au-chip)' }}>
          <p className="text-xs font-bold" style={{ color: 'var(--au-sub)' }}>档位明细</p>
          <ul className="mt-1.5 space-y-1">
            {p.terms.tiers.map((t) => (
              <li key={t.min} className="flex items-baseline justify-between text-xs">
                <span style={{ color: 'var(--au-sub)' }}>
                  满 <b className="font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{formatUsd(t.min)}</b>
                </span>
                <span className="font-mono font-extrabold tabular-nums" style={{ color: 'var(--au-prize)' }}>送 {formatUsd(t.bonus)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {p.terms.ladderPercents ? (
        <div className="mt-3 rounded-2xl px-3 py-2.5" style={{ background: 'var(--au-chip)' }}>
          <p className="text-xs font-bold" style={{ color: 'var(--au-sub)' }}>前 {p.terms.ladderPercents.length} 次充值</p>
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
            {p.terms.ladderPercents.map((pct, i) => (
              <span key={i} className="text-xs" style={{ color: 'var(--au-sub)' }}>
                第 {i + 1} 次 <b className="font-mono tabular-nums" style={{ color: 'var(--au-tag)' }}>{pct}%</b>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {/* 参与条件:活动配置里的条件**逐条**列出来。
          **刻意不并进上面的标签行** —— 那一行 `slice(0, 4)` 截断,而截断掉的
          可能正是「须赔率不低于 5 倍」这种决定发不发钱的一条:玩家照着做拿不到钱,
          而后台三面全绿。所以这里不设上限、不折叠(§3.5)。 */}
      {p.terms.eventTerms.length > 0 ? (
        <div className="mt-3 rounded-2xl px-3 py-2.5" style={{ background: 'var(--au-chip)' }}>
          <div className="text-xs" style={{ color: 'var(--au-sub)' }}>参与条件</div>
          <ul className="mt-1 space-y-0.5">
            {p.terms.eventTerms.map((t) => (
              <li key={t} className="text-xs leading-relaxed" style={{ color: 'var(--au-ink)' }}>· {t}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* 提现附加条件。**与「参与条件」分开一块** —— 它说的是拿到奖励之后的事,
          混进参与条件框里会让玩家读不出「这是我领了之后要背的」(2026-09-13 实机验收)。
          **参与之前就要看得见**,所以不折叠、不截断,与参与条件同一条处理。 */}
      {p.terms.withdrawalTerms.length > 0 ? (
        <div className="mt-3 rounded-2xl px-3 py-2.5" style={{ background: 'var(--au-chip)' }}>
          <div className="text-xs" style={{ color: 'var(--au-sub)' }}>提现附加条件</div>
          <ul className="mt-1 space-y-0.5">
            {p.terms.withdrawalTerms.map((t) => (
              <li key={t} className="text-xs leading-relaxed" style={{ color: 'var(--au-ink)' }}>· {t}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* 挑战进度:玩家最想看的一行。**返现那块的文案对它全错**(「本期累计净亏 / 预计返现」),
          所以分开渲染而不是复用 —— 复用会让连中活动显示成一张返现卡。 */}
      {p.kind === 'challenge' && p.progress ? (
        <div className="mt-3 rounded-2xl px-3 py-2.5" style={{ background: 'var(--au-chip)' }}>
          <div className="flex items-baseline justify-between text-xs" style={{ color: 'var(--au-sub)' }}>
            <span>我的进度</span>
            <span className="font-mono text-sm font-extrabold tabular-nums" style={{ color: 'var(--au-amt)' }}>
              {/* 金额换算一律在服务端做完(金额红线:玩家端不碰 BigInt、不做除法)。
                  这里再除一次 100 就是除了两遍 —— 而两遍都"看起来像个金额"。 */}
              {p.progress.periodLabel === 'amount'
                ? `${formatUsd(p.progress.basis)} / ${formatUsd(p.progress.estimated)}`
                : `${p.progress.basis} / ${p.progress.estimated}`}
            </span>
          </div>
          <p className="mt-1.5 text-xs" style={{ color: 'var(--au-sub)' }}>
            {p.terms.challengeKind === 'activeDays'
              ? '按最近一次投注统计;中断后从头累计。'
              : '达标后自动发放,发放后重新累计。'}
          </p>
        </div>
      ) : null}

      {p.kind !== 'challenge' && p.progress ? (
        <div className="mt-3 rounded-2xl px-3 py-2.5" style={{ background: 'var(--au-chip)' }}>
          <div className="flex items-baseline justify-between text-xs" style={{ color: 'var(--au-sub)' }}>
            <span>本期累计净亏</span>
            <span className="font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{formatUsd(p.progress.basis)}</span>
          </div>
          <div className="mt-1 flex items-baseline justify-between text-xs" style={{ color: 'var(--au-sub)' }}>
            <span>预计返现</span>
            <span className="font-mono text-sm font-extrabold tabular-nums" style={{ color: 'var(--au-amt)' }}>{formatUsd(p.progress.estimated)}</span>
          </div>
          <p className="mt-1.5 text-xs" style={{ color: 'var(--au-sub)' }}>
            按本期至今估算,以实际结算为准;结算前净亏变动会影响金额。
          </p>
        </div>
      ) : null}

      {p.state === 'available' && (p.kind === 'deposit' || (p.kind === 'boost' && p.participation === 'deposit')) ? (
        <div className="mt-3">
          <Link href="/wallet/deposit" className="au-btn text-xs">去充值</Link>
        </div>
      ) : null}
      {/* **投注类的下一个动作是下注,不是充值**:限定了游戏就直接进那一页,
          没限定就进游戏厅。给它「去充值」的按钮等于把玩家引到一个不会触发活动的地方。 */}
      {p.state === 'available' && (p.kind === 'bet' || (p.kind === 'boost' && p.participation === 'bet')) ? (
        <div className="mt-3">
          {/* **地址走 gameHrefOf 这一份判定** —— 六合彩玩法码形如 `hk6:tema`,
              照抄 `/games/<code>` 会落到一个 404(2026-08-08 实机撞到;挑战类早就
              修过同一条,投注类当时漏了)。多游戏时不猜去哪一款,落游戏厅。 */}
          <Link href={gameHrefOf(p.terms.betGame?.code)} className="au-btn text-xs">
            {p.terms.betGame ? `去玩${p.terms.betGame.name}` : '去玩游戏'}
          </Link>
        </div>
      ) : null}
      {/* **绑定类的下一个动作是去绑收款地址**(批 4)。给它「去充值」的按钮等于把玩家
          引到一个不会触发活动的地方(2026-08-01 那次事故就是这个形态)。
          注册 / 当日首次登录**刻意没有按钮**:那两件事已经发生了,没有可点的下一步。 */}
      {p.state === 'available' && p.kind === 'signup' && p.participation === 'bind' ? (
        <div className="mt-3">
          <Link href="/wallet/addresses" className="au-btn text-xs">去绑定收款地址</Link>
        </div>
      ) : null}
      {/* 挑战活动的下一个动作同样是下注。六合彩玩法码形如 `hk6:tema`,游戏页在
          /lottery/hk6,不能照抄自研游戏的 /games/<code>(那是一个 404)。 */}
      {p.state === 'available' && p.kind === 'challenge' ? (
        <div className="mt-3">
          <Link href={gameHrefOf(p.terms.challengeGame)} className="au-btn text-xs">去玩游戏</Link>
        </div>
      ) : null}
      {/* **要报名但还没报**:这一档只给一颗「参与活动」,**不给「去充值 / 去玩游戏」** ——
          先让他报名,再引导他去做那件事。两颗一起出的话玩家会先点后者,
          充完却因为没报名一分拿不到,而页面上一切正常(PRD §3.5)。 */}
      {p.state === 'enrollable' ? <EnrollButton ruleId={p.id} loggedIn={loggedIn} /> : null}
      {/* **要申请但还没申请**:与报名那一档同理,这一档只给一颗「申请领取」,
          **不给「去充值 / 去玩游戏」** —— 两颗一起出的话玩家会先去玩,回来才发现
          这笔钱本来就要他自己申请。 */}
      {p.state === 'applicable' ? <ApplyButton ruleId={p.id} loggedIn={loggedIn} /> : null}
      {/* **审核中**:必须说出来。不说的话玩家看到的是一张什么都点不了的卡,
          会以为申请没交上去,然后去找客服。撤回按钮给他一条退路。 */}
      {p.state === 'reviewing' && p.application ? (
        <>
          <p className="mt-3 text-xs" style={{ color: 'var(--au-tag)' }}>
            你的申请正在人工审核(当前状态:{PROMO_APPLICATION_STATUS_TEXT[p.application.status]}),通过后会自动到账。
          </p>
          {/* 运营已经点了「批准发放」之后就撤不了了 —— 那一档不给按钮,免得点了只拿到一句报错。 */}
          {p.application.status === 'PENDING' ? <CancelApplyButton applicationId={p.application.id} /> : null}
        </>
      ) : null}
      {/* 报过名的活动要看得出来 —— 否则玩家不知道自己点过没有,会反复点。 */}
      {p.enrolledNote ? (
        <p className="mt-3 text-xs" style={{ color: 'var(--au-tag)' }}>{p.enrolledNote}</p>
      ) : null}
      {p.state === 'participated' ? (
        <div className="mt-3">
          <Link href="/bonus" className="au-ghost text-xs">查看我的奖金</Link>
        </div>
      ) : null}
      {/* 名额发完了。**必须说出来,而且不给「去充值」按钮** —— 照常给按钮的形态是
          玩家充完一分没拿到,而页面从头到尾看起来都正常。
          `running` 那一档是周期返现「本期不参与结算」:此时没有预计金额,不说原因就只剩一张空卡。
          其余三档是「你目前不符合参与条件」(X23):按钮照给,只把话说在前面。 */}
      {(p.state === 'full' || p.state === 'outside' || p.state === 'running'
        || p.state === 'available' || p.state === 'enrollable' || p.state === 'applicable') && p.stateNote ? (
        <p className="mt-3 text-xs" style={{ color: 'var(--au-sub)' }}>{p.stateNote}</p>
      ) : null}
    </div>
  );
}

/**
 * 活动时段那一句(不含「已参与」说明)。手机卡片与电脑卡片共用。
 * 截止日按**新加坡时间**切(`sgDay`),不是截 ISO 串的前 10 位 —— 那是按 UTC 切日,
 * 结束时刻落在新加坡 0–8 点时会比 /v2 早一天。卡面只到日、不写时区字样(写法不变)。
 * 结束时刻先经 `sgEndShownAt` 减 1ms(X21:存的是「结束日次日 00:00」),与 /v2 同一个函数。
 */
export function windowLabel(p: Pick<PromoView, 'endsAt'>): string {
  if (!p.endsAt) return '长期有效';
  return `截止 ${sgDay(sgEndShownAt(new Date(p.endsAt)))}`;
}

function mobileWindowLabel(p: PromoView): string {
  if (p.enrolledNote) return p.enrolledNote;
  return windowLabel(p);
}

/** 活动归哪个游戏分类:「综合」(`all`)= 没有明确绑分类的全站活动,**不是「全部」**。两端的分类竖条共用这一个判定。 */
function inCategory(promo: PromoView, categoryKey: string): boolean {
  return categoryKey === 'all' ? promo.categoryKeys.length === 0 : promo.categoryKeys.includes(categoryKey);
}

function mobileStateLabel(p: PromoView): string {
  if (p.state === 'running') return '自动发放';
  return STATE_BADGE[p.state].label;
}

function MobilePromoAction({ p, loggedIn }: { p: PromoView; loggedIn: boolean }) {
  if (p.state === 'enrollable') return <EnrollButton ruleId={p.id} loggedIn={loggedIn} compact />;
  if (p.state === 'available') {
    if (p.kind === 'deposit' || (p.kind === 'boost' && p.participation === 'deposit')) {
      return <Link href="/wallet/deposit" className="nfgg-promo-action" data-tone="primary">去参加</Link>;
    }
    if (p.kind === 'bet' || p.kind === 'challenge' || (p.kind === 'boost' && p.participation === 'bet')) {
      return <Link href={gameHrefOf(p.terms.betGame?.code ?? p.terms.challengeGame)} className="nfgg-promo-action" data-tone="primary">去参加</Link>;
    }
  }
  if (p.state === 'running') return <span className="nfgg-promo-action" data-tone="quiet">自动参与</span>;
  if (p.state === 'participated') return <Link href="/bonus" className="nfgg-promo-action" data-tone="quiet">已参与</Link>;
  return null;
}

function MobilePromoCard({ p, loggedIn, categoryKey }: { p: PromoView; loggedIn: boolean; categoryKey: string }) {
  const [detailOpen, setDetailOpen] = useState(false);
  const dim = p.state === 'participated' || p.state === 'full' || p.state === 'outside';
  const artKey = categoryKey === 'all' ? (p.categoryKeys[0] ?? 'all') : categoryKey;
  return (
    <>
      <article className="nfgg-promo-mobile-card glass" data-done={dim || undefined}>
        <button type="button" className="nfgg-promo-mobile-main" onClick={() => setDetailOpen(true)} aria-label={`查看${p.name}完整条件`}>
          <span className="nfgg-promo-mobile-art" style={{ background: p.categoryKeys.length > 0 ? (CATEGORY_GRADIENT[artKey] ?? CATEGORY_GRADIENT.all) : PROMO_KIND_GRADIENT[p.kind] }}>
            <CategoryIcon categoryKey={artKey} />
            <i>{mobileStateLabel(p)}</i>
          </span>
          <span className="nfgg-promo-mobile-copy">
            <b>{p.name}</b>
            <span>{headline(p)}</span>
            <small>{mobileWindowLabel(p)}</small>
          </span>
        </button>
        <span className="nfgg-promo-mobile-cta"><MobilePromoAction p={p} loggedIn={loggedIn} /></span>
      </article>
      <Modal
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={`${p.name}完整条件`}
        maxWidth="max-w-md"
        sheet
      >
        <div className="nfgg-promo-detail-modal"><FullPromoCard p={p} loggedIn={loggedIn} /></div>
      </Modal>
    </>
  );
}

/**
 * 电脑端活动卡(2026-09-23 PC 改版,原型 `NFGG-PC-优惠中心` 的 `.pc`):上面一块 110px 渐变头
 * (类型标签 · 状态 · 活动名),下面是正文。**正文就是 `FullPromoCard` 本身** —— 条款、档位、进度、
 * 行动按钮一个都不另写(那几颗按钮的判定被守卫逐颗钉着,抄一份就是两套);它自己的头部与玻璃底
 * 在电脑样式里收掉(`pc-pcb`),名字与状态由渐变头来说。
 */
function DesktopPromoCard({ p, loggedIn }: { p: PromoView; loggedIn: boolean }) {
  const dim = p.state === 'participated' || p.state === 'full' || p.state === 'outside';
  return (
    <article className="pc-pcard" data-dim={dim || undefined}>
      <div className="pc-pcv" style={{ background: desktopArt(p.id) }}>
        <span className="pc-pcv-ty">{KIND_LABEL[p.kind]}</span>
        <span className="pc-pcv-st">{mobileStateLabel(p)}</span>
        <h4>{p.name}</h4>
      </div>
      <div className="pc-pcb">
        <span className="pc-pcb-win">📆 {windowLabel(p)}</span>
        <FullPromoCard p={p} loggedIn={loggedIn} />
      </div>
    </article>
  );
}

export function PromotionsClient({ promos, categories, loggedIn, checkinEnabled = true, failed = false }: {
  promos: PromoView[];
  categories: PromoCategoryView[];
  loggedIn: boolean;
  /** 租户开着每日签到吗(T13)。空态那句「先去每日签到领奖励」是**第五处签到入口** ——
   *  关掉之后还留着它,就是把玩家推去一个写着「暂未开放」的页面。默认 true 与
   *  `checkinEnabled()` 的「未配 = 开」同向。 */
  checkinEnabled?: boolean;
  failed?: boolean;
}) {
  // 两端都按**游戏一级分类**分组(「综合」= 没有明确 `event.category` 的全站活动,不是「全部」)。
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 9 条):原来电脑端按**活动类型**筛
  // (充值送 / 投注送 …),两个轴刻意不同;电脑端照原型改成左侧 120px 分类竖条,与手机同一套分组、
  // 同一个判定(`inCategory`)。两端共用一个选中值 —— 窗口跨断点拉宽时停在同一类上。
  const [mobileCategory, setMobileCategory] = useState('all');
  const mobileCategories = [{ key: 'all', label: '综合' }, ...categories];
  const mobileShown = promos.filter((promo) => inCategory(promo, mobileCategory));

  return (
    <>
      <div className="nfgg-promotions-mobile lg:hidden">
        <nav className="nfgg-promo-category-rail" aria-label="活动游戏分类">
          {mobileCategories.map((category) => {
            const count = promos.filter((promo) => inCategory(promo, category.key)).length;
            return (
              <button key={category.key} type="button" data-active={mobileCategory === category.key || undefined} onClick={() => setMobileCategory(category.key)}>
                <span className="nfgg-promo-category-icon" style={{ background: CATEGORY_GRADIENT[category.key] ?? CATEGORY_GRADIENT.all }}>
                  <CategoryIcon categoryKey={category.key} />
                </span>
                <span>{category.label}</span>
                <small>{count}</small>
              </button>
            );
          })}
        </nav>
        <div className="nfgg-promo-mobile-list">
          {!loggedIn && promos.length > 0 ? <span className="sr-only">登录后可查看参与状态与返现进度。</span> : null}
          {failed ? (
            <NfggStateCard tone="error" title="活动信息加载失败" description="当前没有读取到最新活动，请检查网络后重新加载。" actionLabel="重新加载" onAction={() => location.reload()} />
          ) : mobileShown.length === 0 ? (
            <div className="nfgg-promo-mobile-empty glass">
              <NfggGiftOutlined aria-hidden />
              <b>这一类暂时没有活动</b>
              <span>换一个分类看看，新活动上线后会显示在这里。</span>
            </div>
          ) : mobileShown.map((promo) => <MobilePromoCard key={promo.id} p={promo} loggedIn={loggedIn} categoryKey={mobileCategory} />)}
        </div>
      </div>

      {/* 电脑端(2026-09-23 PC 改版,原型 `.pwrap`):左 120px 分类竖条(吸顶)+ 右两列卡片。 */}
      <div className="hidden lg:block">
        <div className="pc-pwrap">
          <nav className="pc-pcat" aria-label="活动游戏分类">
            {mobileCategories.map((category) => (
              <button key={category.key} type="button" data-active={mobileCategory === category.key || undefined} onClick={() => setMobileCategory(category.key)}>
                <span className="pc-pcat-dot" style={{ background: CATEGORY_GRADIENT[category.key] ?? CATEGORY_GRADIENT.all }} aria-hidden />
                <span className="min-w-0 truncate">{category.label}</span>
                <span className="pc-pcat-n">{promos.filter((promo) => inCategory(promo, category.key)).length}</span>
              </button>
            ))}
          </nav>
          <div className="min-w-0">
            {!loggedIn && promos.length > 0 ? <p className="pc-note mb-3">登录后可查看参与状态与返现进度。</p> : null}
            {failed ? (
              <NfggStateCard tone="error" title="活动信息加载失败" description="当前没有读取到最新活动，请检查网络后重新加载。" actionLabel="重新加载" onAction={() => location.reload()} />
            ) : mobileShown.length === 0 ? (
              <div className="pc-offbox">
                <span className="pc-offbox-eg" aria-hidden>🎈</span>
                <h3>这一类下暂时没有进行中的活动。</h3>
                <p>换一个分类看看,新活动上线会第一时间出现在这里。{checkinEnabled ? '你可以先去每日签到领取奖励。' : ''}</p>
                <div className="pc-offbox-acts">
                  {checkinEnabled && <Link href="/checkin" className="au-btn">去签到</Link>}
                  <Link href="/" className="au-ghost">回大厅</Link>
                </div>
              </div>
            ) : (
              <div className="pc-pcards">
                {mobileShown.map((promo) => <DesktopPromoCard key={promo.id} p={promo} loggedIn={loggedIn} />)}
              </div>
            )}
            <p className="pc-note mt-3">左侧「<b>综合</b>」是<b>不限游戏分类</b>的全站活动,不是「全部」;其余按游戏分类列出。</p>
          </div>
        </div>
      </div>
    </>
  );
}
