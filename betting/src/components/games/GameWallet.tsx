'use client';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { openWallet } from '@/components/WalletModals';
import { needsBalancePoll, PROVIDER_POLL_MS } from '@/components/aurora/gameRoutes';
import { formatUsd } from '@/lib/money';
import { isNewSignal } from '@/lib/lowBalanceSignalSpec';
import { NfggExpandOutlined, WalletOutlined } from '@/components/ui/icons';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import { enterGameFullscreen, exitGameFullscreen, isGameFullscreen } from './gameFullscreen';

// 游戏头右侧的钱包区(2026-07-30 游戏页全沉浸的配套):顶栏三行在下注页整体隐藏后,
// 账户条上的两样刚需 —— **余额**与**充值** —— 由这里承接;可选再带一个原生全屏按钮。
//
// · 余额监听 `wallet:changed`(与钱包页余额卡同一套路):下注/派彩/充值到账后自动刷新。
// · **三方游戏页额外轮询**(2026-08-17 补):`wallet:changed` 只有我方页面会发,而三方游戏
//   跑在跨源 iframe 里 —— 玩家在里面下注、派彩,我方页面收不到任何信号,余额会从进游戏那一刻
//   起冻住。这条轮询本是 2026-07-29 为此加的,但它加在顶栏的 `BalanceCapsule` 上,
//   而**次日**(07-30)下注页全沉浸、顶栏整体隐藏、余额改由本组件承接 —— 轮询就此被架空,
//   守卫只钉了那个文件所以一直绿。2026-08-17 cryptogame 演示环境实机复现:玩家投球扣了钱,
//   这里的数字不动。**错的余额比不显示更糟 —— 玩家会信它。**
// · 充值走 `openWallet('deposit')` 弹窗 —— 全站充值入口已统一为独立页,**游戏内是唯一
//   保留弹窗的例外**(2026-07-27 用户拍板):玩家正在牌局里,跳走等于丢掉这一局。
// · **三方游戏里余额不足 → 退全屏 + 弹充值**(2026-09-05 task-02,PO 定方案 A「我方侧」):
//   画面里的「余额不足」是游戏自己画的,我方收不到;而全屏后连这里的「充值」按钮都看不见 ——
//   那一刻玩家零入口。信号来自钱包:两家 deduct 拒「余额不足」前落一条,`/api/wallet` 回
//   `lowBalanceAt`(只给本人),这条轮询拿到**没见过的新值**就 `exitFullscreen` + `openWallet('deposit')`。
//   同一条信号只弹一次(记住上次处理过的值);首屏拿到的值只做基线、不弹 —— 那是进页面之前的事。
//   只在三方页(`poll` 为真)做:自研/六合彩有各自的游戏内弹窗,信号也只有三方钱包会写。
// · 全屏:`fullscreenTargetId` 指向游戏画面容器(iframe 外壳传),浏览器原生 fullscreen;
//   自研画布页不传即不渲染按钮(用户 2026-07-30 只要求 iframe 页加)。
export function GameWallet({ fullscreenTargetId, pcSide }: {
  fullscreenTargetId?: string;
  /**
   * 电脑端游戏头右侧的「▤ 侧板」钮(原型 `.ghead .r #sideBtn`)。自研页给它(开合投注侧板,`on` = 侧板正开着);
   * 三方页不给 —— 三方页侧板(最近游戏 / 同厂商 / 投注记录)系统还没有,点击走「正在接入」。
   */
  pcSide?: { on: boolean; onToggle: () => void };
}) {
  const [balance, setBalance] = useState<string | null>(null);
  // 三方游戏页专用轮询(见组件头注释)。判定与间隔都取自 `gameRoutes` 单源 ——
  // 自研游戏页不轮询是对的:那边下注走我方接口,会发 `wallet:changed`。
  const pathname = usePathname();
  const poll = needsBalancePoll(pathname);
  const loading = useRef(false);
  // 上一次处理过的余额不足信号;`undefined` = 还没拿过首屏(首屏的值只做基线)。
  // 用 ref 不用 state:判「是不是新的」要读**此刻**的真值,state 的镜像落后一拍会连弹两次。
  const lastSignal = useRef<string | null | undefined>(undefined);

  const load = useCallback(async () => {
    // 首屏挂载与浏览器 focus 可能同一毫秒触发；上一轮未结束时直接复用它的结果，
    // 避免向同一个钱包接口并发打一模一样的请求。
    if (loading.current) return;
    loading.current = true;
    try {
      // `no-store` 不能省:轮询拿到浏览器缓存的旧余额,表现与「没刷新」一模一样。
      const res = await fetch('/api/wallet', { cache: 'no-store' });
      const json = await res.json();
      if (!json.ok) return;
      setBalance(json.data.display as string);
      const incoming = (json.data.lowBalanceAt ?? null) as string | null;
      if (lastSignal.current === undefined) { lastSignal.current = incoming; return; } // 首屏基线
      if (!poll || !isNewSignal(lastSignal.current, incoming)) return;
      lastSignal.current = incoming;
      // 先退全屏再弹:弹窗挂在 body 上,而全屏元素是 #game-stage —— 不退的话弹窗在全屏层**后面**,看不见。
      // **必须走单源**:只收原生的话,伪全屏(iOS)那一档退不掉,玩家会卡在一个看不见充值弹窗的全屏里。
      if (fullscreenTargetId) await exitGameFullscreen(fullscreenTargetId);
      openWallet('deposit');
    } catch { /* 余额加载失败不打断游戏,下次 wallet:changed 再试 */ }
    finally { loading.current = false; }
  }, [poll, fullscreenTargetId]);

  useEffect(() => {
    void load();
    const onChanged = () => void load();
    const onVisible = () => { if (!document.hidden) void load(); };
    window.addEventListener('wallet:changed', onChanged);
    window.addEventListener('focus', onChanged);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('wallet:changed', onChanged);
      window.removeEventListener('focus', onChanged);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  useEffect(() => {
    if (!poll) return;
    const id = setInterval(() => {
      if (!document.hidden) void load(); // 标签页在后台不拉,回到前台由 wallet:changed / 重挂载补
    }, PROVIDER_POLL_MS);
    return () => clearInterval(id);
  }, [poll, load]);

  // 进 / 退全屏走单源 `gameFullscreen`(2026-09-23):原来这里直接调
  // `element.requestFullscreen()`,而 **iOS 上这个方法根本不存在** —— 外面那道
  // `typeof === 'function'` 闸直接跳过,手机上点了没反应、零提示(PO 实机报的就是它)。
  // 单源里三档按顺序退:标准 → webkit 前缀 → 伪全屏(CSS 铺满视口),所以一定有反应。
  const toggleFullscreen = useCallback(() => {
    if (!fullscreenTargetId) return;
    void (isGameFullscreen(fullscreenTargetId)
      ? exitGameFullscreen(fullscreenTargetId)
      : enterGameFullscreen(fullscreenTargetId));
  }, [fullscreenTargetId]);

  const displayedBalance = balance === null ? '…' : formatUsd(balance);
  // 电脑端余额胶囊上的「↻ 刷新」(原型 `.wallet .rf`):就是再调一次同一个 `load`,转半圈给个回应。
  const [spinning, setSpinning] = useState(false);
  const refresh = useCallback(() => {
    setSpinning(true);
    void load();
    setTimeout(() => setSpinning(false), 500);
  }, [load]);

  return (
    <>
      {fullscreenTargetId && (
        <div className="nfgg-provider-wallet lg:hidden">
          <span className="nfgg-provider-wallet-balance" aria-label="余额" aria-live="polite">
            <i>余额</i><b>{displayedBalance}</b>
          </span>
          <button type="button" className="nfgg-provider-wallet-action nfgg-provider-wallet-deposit" aria-label="充值" onClick={() => openWallet('deposit')}>
            <WalletOutlined />
          </button>
          <button type="button" className="nfgg-provider-wallet-action" aria-label="全屏" onClick={toggleFullscreen}>
            <NfggExpandOutlined />
          </button>
        </div>
      )}
      {/* 电脑端(≥1024px,PRD 2026-09-23-pc-nfgg-desktop,原型游戏头 `.mid .wallet` + `.r` 全屏钮):
          余额 · ↻ 刷新 · 充值 胶囊 + 全屏。行为与改版前的桌面那一份逐项相同(同一个 `load` / `openWallet` / 全屏单源),
          只换了长相。手机那一份(上面的 `nfgg-provider-wallet`)不动;自研页的游戏头在手机上整块不渲染。 */}
      <div className="pc-gwallet hidden shrink-0 items-center lg:flex">
        <div className="pc-gwpill">
          {/* 加载中给占位符,不给 `$0.00` —— 「还没拿到」和「真的是 0」对玩家是两件事。 */}
          <b aria-label="余额">{displayedBalance}</b>
          <button type="button" className={`pc-rf${spinning ? ' spin' : ''}`} aria-label="刷新余额" onClick={refresh}>↻</button>
          <button type="button" className="pc-dep" onClick={() => openWallet('deposit')}>充值</button>
        </div>
        <div className="pc-gr">
          <button type="button" aria-label="侧板" title="侧板" className={pcSide?.on ? 'on' : undefined}
            onClick={pcSide ? pcSide.onToggle : () => openComingSoon({ feature: '游戏侧板', description: '最近游戏 / 同厂商 / 投注记录侧板正在接入。' })}>▤</button>
          {fullscreenTargetId && (
            <button type="button" aria-label="全屏" title="全屏" onClick={toggleFullscreen}>⛶</button>
          )}
        </div>
      </div>
    </>
  );
}
