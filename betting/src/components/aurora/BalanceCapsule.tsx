'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ReloadOutlined } from '@/components/ui/icons';
import { needsBalancePoll, PROVIDER_POLL_MS } from '@/components/aurora/gameRoutes';
import { formatUsd } from '@/lib/money';

// 三方游戏页的判定与轮询间隔取自 `gameRoutes` 单源(2026-08-17 收编)——
// 这一页的余额有两个落点(顶栏胶囊 + 页内 GameWallet),各写一份的形态是「改了一处、
// 另一处还按老间隔轮询」,而玩家只看得到其中一个数字。

// 顶栏余额玻璃胶囊:**点余额进交易记录**,旁边一个手动刷新。
//
// 内嵌的「+ 快捷充值」圆钮已移除 —— 行一现在有明确的「存款」按钮(WalletActions),
// 两个入口做同一件事只会让人犹豫点哪个。
//
// 自动刷新四通道:wallet:changed 事件 / iframe postMessage / window focus / **三方游戏页轮询**。
//
// 为什么必须有第四条(2026-07-29 实机发现):真三方游戏跑在**跨源 iframe** 里,前三条全都够不着 ——
// `wallet:changed` 只有我方页面会发;postMessage 是**我方自定义协议**,只有自家 mock 在发,
// 真游戏方不知道也不会发;而玩家一直在同一个窗口里玩,焦点从没离开过。
// 结果:玩家连下几十注,顶栏还显示进游戏时那个数字 —— **错的数字比没有更糟**,玩家会信它。
// 轮询只在三方游戏页开启、离开即停、标签页隐藏时跳过,不给其余页面添无谓请求。
//
// 手动刷新按钮保留:轮询有最长 10s 的滞后,玩家需要一个「我现在就要确认」的动作
// (桌面显示;移动端行一宽度不够,隐藏)。
/** 余额真的变了时广播新值(`detail` = 与 `/api/wallet` 的 `display` 同一口径的小数串)。 */
export const BALANCE_EVENT = 'wallet:balance';

export function BalanceCapsule({ initial }: { initial: string }) {
  const [balance, setBalance] = useState(initial);
  const [spinning, setSpinning] = useState(false);
  const pathname = usePathname();
  const router = useRouter();
  const inProviderGame = needsBalancePoll(pathname);
  // 上一次已知的余额。**用 ref 不用 state** —— 下面要在拿到新值的那一刻同步比一次,
  // 而 state 在同一轮里还是旧的。
  const lastRef = useRef(initial);
  // 「这一页是不是三方游戏页」的镜像。**用 ref 不用直接读 inProviderGame** ——
  // `refresh` 的依赖必须留在 `[router]`:把 pathname 派生值加进依赖,每次导航都会重建
  // 这个回调,而轮询的 effect 依赖它、会跟着重建定时器(相当于每次导航重置一次轮询周期)。
  const inGameRef = useRef(false);
  useEffect(() => { inGameRef.current = inProviderGame; }, [inProviderGame]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/wallet', { cache: 'no-store' });
      const json = await res.json();
      if (!json.ok) return;
      const next = json.data.display as string;
      if (next === lastRef.current) return; // 没变就什么都不做
      lastRef.current = next;
      setBalance(next);
      // 电脑端顶栏(`PcNav` 的余额胶囊)只**收**这一条广播,不自己拉 /api/wallet、不自己重渲 ——
      // 「钱变了 → 整页重算」仍然只挂在本组件这一处(PRD 2026-09-23-pc-nfgg-desktop)。
      window.dispatchEvent(new CustomEvent(BALANCE_EVENT, { detail: next }));
      // ── 余额真的变了 → **让这一页服务端算出来的数也跟着变**(2026-09-01)────────
      //
      // 修的是用户实拍的一个形态:签到成功后**顶栏 $340、页面上 $140**,同屏两个说法。
      // 成因是两处余额来源根本不同 —— 顶栏这个胶囊是客户端组件,监听 `wallet:changed`
      // 后重拉;而「账户总览」的可用余额、左侧会员卡的可用余额都是**服务端渲染**的,
      // 在出页面那一刻就定死了,没有任何东西让它重算。而左侧会员卡长在 `(member)` 布局里
      // —— 所以**任何会员页**上做完一个资金动作,那个数都是旧的。
      //
      // **为什么修在这里,而不是在每个发起资金动作的地方各加一次 `router.refresh()`**:
      // 实测全站有 7 处发 `wallet:changed`,其中只有 3 处配了整页重渲 ——
      // 连「签到」这一个功能的两个入口都不一致(大厅签到条刷了,账户总览的签到面板没刷)。
      // 那是个**名单式**的做法:每加一个资金入口就要有人记得回来补一行。
      // 而**只有这个组件知道「钱真的变了」**(它是唯一在比对新旧值的地方),
      // 把重渲挂在这个事实上,新增入口不必再记得任何事。
      //
      // 只在**值真的变了**时触发,所以充值页那个 5 秒轮询在没人充值时不会每轮重渲。
      //
      // ── 但三方游戏页必须整页排除(2026-09-04,用户实拍「玩着玩着页面自己刷新」)─────
      // 那一页的 `gameURL` 是**每渲染一次就向供应商重开一局**的一次性地址,整页重渲
      // = 玩家正在玩的那一局被换掉。而玩家在三方游戏里**每一注都在改余额**,
      // 于是上面那道「没变就不做」的闸在这一页根本拦不住 —— 实测同一款游戏被
      // 每十几秒重启一次。`GameFrame` 那一层已经把地址冻住(不会再换局),这里再断一刀
      // 是因为**这一页压根没有要同步的服务端余额**:顶栏在这一页是隐藏的,
      // 玩家看到的余额来自页内 `GameWallet`(客户端组件,自己会轮询)——
      // 重渲在这里只有代价(多铸一个令牌、多打一次供应商 launch),没有收益。
      if (inGameRef.current) return;
      router.refresh();
    } catch {
      /* 保留上次已知余额 */
    }
  }, [router]);

  const manualRefresh = useCallback(async () => {
    setSpinning(true);
    await refresh();
    setSpinning(false);
  }, [refresh]);

  useEffect(() => {
    const onEvent = () => refresh();
    const onMessage = (e: MessageEvent) => {
      if (e.data && typeof e.data === 'object' && e.data.type === 'wallet:changed') refresh();
    };
    window.addEventListener('wallet:changed', onEvent);
    window.addEventListener('message', onMessage);
    window.addEventListener('focus', onEvent);
    return () => {
      window.removeEventListener('wallet:changed', onEvent);
      window.removeEventListener('message', onMessage);
      window.removeEventListener('focus', onEvent);
    };
  }, [refresh]);

  // 三方游戏页专用轮询(见组件头注释)。**离开页面即停** —— 依赖 inProviderGame,
  // 路由一变 effect 就重跑并清掉上一个定时器,不会留下后台空转。
  useEffect(() => {
    if (!inProviderGame) return;
    const id = setInterval(() => {
      if (!document.hidden) refresh(); // 标签页在后台时不拉,回到前台由 focus 通道补一次
    }, PROVIDER_POLL_MS);
    return () => clearInterval(id);
  }, [inProviderGame, refresh]);

  return (
    <div className="au-cap shrink-0 !py-1 !pl-3 !pr-1.5 sm:!pl-3.5">
      <Link href="/wallet" className="transition-opacity hover:opacity-75" title="查看交易记录">
        <span className="text-sm">{formatUsd(balance)}</span>
      </Link>
      <button
        type="button"
        onClick={manualRefresh}
        aria-label="刷新余额"
        title="刷新余额"
        className="hidden h-6 w-6 items-center justify-center rounded-full text-xs transition-colors sm:flex"
        style={{ color: 'var(--au-sub)' }}
      >
        <span className={spinning ? 'inline-block animate-spin' : 'inline-block'}><ReloadOutlined /></span>
      </button>
    </div>
  );
}
