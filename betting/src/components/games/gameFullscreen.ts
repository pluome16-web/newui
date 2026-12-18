'use client';

/**
 * 游戏画面「全屏」的**唯一实现**(2026-09-23,PO 实机报「手机上点了没反应」)。
 *
 * ── 为什么点了没反应 ───────────────────────────────────────────────────────
 * 原来只有一条路:`element.requestFullscreen()`,并且外面包着
 * `if (typeof target.requestFullscreen === 'function')`。**iOS 上元素全屏 API 根本不存在**
 * (整条 WebKit 线只给 `<video>` 开了 `webkitEnterFullscreen`),于是那道闸直接跳过 ——
 * 不报错、不提示、什么都不发生。老 Safari 上则是名字带 `webkit` 前缀,同样落空。
 * 而这类缺陷**只有拿真手机点一下才看得见**:typecheck 不看运行时有没有这个方法,
 * 单测不渲染,E2E 断的是发没发钱。
 *
 * ── 三档,按顺序退 ─────────────────────────────────────────────────────────
 * ① 标准 `requestFullscreen`(Chrome / Firefox / 新 Safari 桌面);
 * ② `webkitRequestFullscreen`(老 Safari / 一些安卓内嵌浏览器);
 * ③ **都没有 → 退到「伪全屏」**:给画面容器挂一个类,把它 `position:fixed` 铺满视口。
 *    iOS 上地址栏仍在(浏览器不让页面收起它),但画面确实吃满了可视区 —— 这是这条路的**上限**,
 *    不是没做完。
 *
 * ── 为什么要收成一个模块 ───────────────────────────────────────────────────
 * 「进全屏」在按钮那边(`GameWallet`),「退全屏的按钮要不要画」在画面那边(`GameFrame`),
 * 「余额不足先退全屏再弹充值」在轮询那边 —— **三处都要知道此刻是不是全屏**。
 * 各判一次的形态是:伪全屏进去了,而退出按钮不画、充值弹窗被盖住,玩家卡在里面出不来。
 * 所以状态只有这一份,变化统一由 `game:fullscreen` 事件广播。
 */

/** 伪全屏时挂在画面容器上的类。层级要压过顶栏与底部 Tab(都是 z-40),但低于弹窗(z-100)。 */
export const PSEUDO_FS_CLASS = 'nfgg-pseudo-fs';

type El = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};
type Doc = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

const FS_EVENT = 'game:fullscreen';

function nativeElement(): Element | null {
  const d = document as Doc;
  return d.fullscreenElement ?? d.webkitFullscreenElement ?? null;
}

function announce() {
  window.dispatchEvent(new CustomEvent(FS_EVENT));
}

/** 此刻这个容器是不是全屏(原生或伪全屏)。 */
export function isGameFullscreen(targetId: string): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.getElementById(targetId);
  if (!el) return false;
  return nativeElement() === el || el.classList.contains(PSEUDO_FS_CLASS);
}

/** 进全屏。三档按顺序退,伪全屏一定成功 —— 所以这个动作**不会**出现「点了没反应」。 */
export async function enterGameFullscreen(targetId: string): Promise<void> {
  const el = document.getElementById(targetId) as El | null;
  if (!el) return;
  try {
    if (typeof el.requestFullscreen === 'function') { await el.requestFullscreen(); return; }
    if (typeof el.webkitRequestFullscreen === 'function') { await el.webkitRequestFullscreen(); return; }
  } catch {
    // 浏览器暴露了 API 却拒绝(内嵌浏览器 / 自动化环境 / 没有用户手势)—— 退到伪全屏,别把玩家卡住
  }
  el.classList.add(PSEUDO_FS_CLASS);
  document.documentElement.classList.add(PSEUDO_FS_CLASS);
  announce();
}

/** 退全屏。原生与伪全屏都要收 —— 只收一种的话,另一种下玩家出不来。 */
export async function exitGameFullscreen(targetId: string): Promise<void> {
  const el = document.getElementById(targetId);
  if (el?.classList.contains(PSEUDO_FS_CLASS)) {
    el.classList.remove(PSEUDO_FS_CLASS);
    document.documentElement.classList.remove(PSEUDO_FS_CLASS);
    announce();
  }
  if (nativeElement()) {
    const d = document as Doc;
    try {
      if (typeof d.exitFullscreen === 'function') await d.exitFullscreen();
      else if (typeof d.webkitExitFullscreen === 'function') await d.webkitExitFullscreen();
    } catch { /* 已经不在全屏了 */ }
  }
}

/**
 * 订阅全屏状态变化。**三个来源都要听**:标准事件、webkit 前缀事件、以及伪全屏自己发的那条。
 * 少听一个的表现是「退出按钮该出现时没出现」,而代码单看都对。
 */
export function onGameFullscreenChange(cb: () => void): () => void {
  document.addEventListener('fullscreenchange', cb);
  document.addEventListener('webkitfullscreenchange', cb);
  window.addEventListener(FS_EVENT, cb);
  return () => {
    document.removeEventListener('fullscreenchange', cb);
    document.removeEventListener('webkitfullscreenchange', cb);
    window.removeEventListener(FS_EVENT, cb);
  };
}
