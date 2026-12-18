'use client';
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { createPortal } from 'react-dom';
import { useDayNight } from '@/components/aurora/useDayNight';
import { isBettingPath } from '@/components/aurora/gameRoutes';
import { enterDemoSlot } from '@/components/aurora/DemoPanel';
import { openSkinPanel } from '@/lib/openSkin';

/** 原型 `#dock` 的三颗主题色块(曜蓝 / 霓虹紫 / 翡翠金),色值是原型写死的「内容」,见 shell.css `.pc-sw-*`。 */
const SWATCHES = [
  { id: 'aurora', title: '曜蓝' },
  { id: 'violet', title: '霓虹紫' },
  { id: 'jade', title: '翡翠金' },
] as const;

/**
 * 电脑端右侧竖排控制台(原型 `#dock`,右 22px 垂直居中的胶囊)。
 *
 * 勘误(2026-09-23,PO 定电脑端严格照原型):原来把原型的三颗主题色块合成一颗「换肤」、只留日夜 / 演示 / 回顶,
 * 现在按钮组照原型的样子与尺寸画齐:「主题」三颗 26px 色块 · 日夜 🌙/☀️ · 「演示」👤 🧲 🎞 · 回顶 ↑。功能接到现有的:
 *  · 三颗色块 → 都调起**现有**换肤面板(`openSkinPanel`,状态仍只由 `SkinPanel` 一家管,这里不另写选项表、不直接改配色);
 *    选中圈照原型挂在「曜蓝」上,只在玩家没换过配色(`<html data-skin>` 不存在 = 默认那一套)时出现;
 *  · 日 / 夜 → `useDayNight`(全站唯一读写口径,与换肤面板里那组按钮自动同步);
 *  · 👤 → 直接进入演示 1;🧲(吸附强弱)/ 🎞(动效档位)按首页原型交互,只在首页出现;
 *    「演示」这一组整组只在租户开了演示模式时出现(`demo` 由根布局按 `demoSlotsAvailable` 算好传进来);
 *  · 回到顶部。
 *
 * 下注沉浸页:换肤面板与演示入口在那里都不渲染(游戏画面是主舞台),所以这两组跟着隐藏,日夜与回顶保留。
 */
export function PcDock({ demo }: { demo: boolean }) {
  const pathname = usePathname() ?? '';
  const [mode, toggleMode] = useDayNight();
  const betting = isBettingPath(pathname);
  const home = pathname === '/';
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);
  const [snapHard, setSnapHard] = useState(true);
  const [motionFull, setMotionFull] = useState(true);
  const [feedback, setFeedback] = useState<{ label: string; level: string; detail: string } | null>(null);
  const feedbackTimer = useRef<number | undefined>(undefined);
  // 面板自己的「点外面收起」在 pointerdown 时就把它关了,紧接着的 click 若再发「打开」就会立刻弹回来 ——
  // 所以在 pointerdown 那一刻先记下它原本开没开,开着的话这一次点击就只当「收起」。
  const skinWasOpen = useRef(false);
  // 选中圈:真值是 `<html data-skin>`(换肤面板写它),这里只读、跟着变
  const [skinned, setSkinned] = useState(false);
  useEffect(() => {
    const el = document.documentElement;
    const read = () => setSkinned(el.hasAttribute('data-skin'));
    read();
    const mo = new MutationObserver(read);
    mo.observe(el, { attributes: true, attributeFilter: ['data-skin'] });
    return () => mo.disconnect();
  }, []);

  // 首页原型的演示控制:吸附档位随路由进入首页时重置,动效档位保存在本机。
  useEffect(() => {
    const root = document.documentElement;
    let motion: 'full' | 'low' = 'full';
    try {
      const saved = localStorage.getItem('nfgg-motion');
      const lowHardware = (navigator.hardwareConcurrency || 8) <= 4 || ((navigator as Navigator & { deviceMemory?: number }).deviceMemory || 8) <= 4;
      motion = saved === 'full' || saved === 'low' ? saved : (lowHardware || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'low' : 'full');
    } catch {
      motion = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'low' : 'full';
    }
    // 原型的吸附档位仅作用于本次页面会话,每次进入首页都从「强」开始。
    root.dataset.snap = 'hard';
    root.dataset.motion = motion;
    setSnapHard(true);
    setMotionFull(motion === 'full');
  }, [pathname]);

  const toggleSnap = () => {
    const hard = !snapHard;
    setSnapHard(hard);
    document.documentElement.dataset.snap = hard ? 'hard' : 'soft';
    setFeedback(hard
      ? { label: '滚动吸附：', level: '强', detail: ' · 每次滚动精准停靠到下一分区' }
      : { label: '滚动吸附：', level: '弱', detail: ' · 只在靠近分区边缘时吸附' });
    window.clearTimeout(feedbackTimer.current);
    feedbackTimer.current = window.setTimeout(() => setFeedback(null), 2200);
  };

  const toggleMotion = () => {
    const full = !motionFull;
    setMotionFull(full);
    document.documentElement.dataset.motion = full ? 'full' : 'low';
    if (!full) {
      // 原型切到省动效时会立刻清掉视差写入的位移,避免浮卡停在偏移位置。
      document.querySelectorAll<HTMLElement>('.pc-home [data-depth]').forEach((element) => { element.style.translate = ''; });
      document.querySelectorAll<HTMLElement>('.pc-home .pc-bcard, .pc-home .pc-magnet').forEach((element) => { element.style.transform = ''; });
    }
    try { localStorage.setItem('nfgg-motion', full ? 'full' : 'low'); } catch { /* 偏好存储不可用时仍保持本页状态 */ }
    setFeedback(full
      ? { label: '动效：', level: '全', detail: ' · 视差 / 光斑漂移 / 浮卡浮动全开' }
      : { label: '动效：', level: '省', detail: ' · 关视差与光斑漂移，只留跑马灯；演示机卡顿时用这档' });
    window.clearTimeout(feedbackTimer.current);
    feedbackTimer.current = window.setTimeout(() => setFeedback(null), 2200);
  };

  useEffect(() => () => window.clearTimeout(feedbackTimer.current), []);

  const toTop = () => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  };

  const enterDemo = async () => {
    if (demoBusy) return;
    setDemoBusy(true);
    setDemoError(null);
    try {
      await enterDemoSlot(1);
    } catch (e) {
      setDemoError(e instanceof Error ? e.message : '切换失败,请稍后再试');
      setDemoBusy(false);
    }
  };

  return (<>
    <div className={`pc-dock${betting ? ' pc-immersive' : ''}`} role="toolbar" aria-label="页面控制">
      {!betting && (
        <>
          <span className="pc-dock-lab">主题</span>
          {SWATCHES.map((s, i) => (
            <button
              key={s.id}
              type="button"
              className={`pc-sw pc-sw-${s.id}`}
              data-on={i === 0 && !skinned}
              title={`${s.title} · 换肤`}
              aria-label={`换肤(${s.title})`}
              onPointerDown={() => { skinWasOpen.current = !!document.getElementById('au-skin-panel'); }}
              onClick={() => { if (!skinWasOpen.current) openSkinPanel(); skinWasOpen.current = false; }}
            />
          ))}
          <span className="pc-dock-div" />
        </>
      )}
      <button
        type="button"
        className="pc-dock-btn"
        title={mode === 'light' ? '当前:日间模式' : '当前:夜间模式'}
        aria-label={mode === 'light' ? '切到夜间' : '切到日间'}
        onClick={toggleMode}
      >
        {mode === 'light' ? '☀️' : '🌙'}
      </button>
      {demo && !betting && (
        <>
          <span className="pc-dock-div" />
          <span className="pc-dock-lab">演示</span>
          <button type="button" className="pc-dock-btn" title="进入演示 1" aria-label={demoBusy ? '正在进入演示 1' : '进入演示 1'} disabled={demoBusy} onClick={enterDemo}>
            👤
          </button>
          {demoError && <span className="pc-dock-lab pc-dock-error" role="alert">{demoError}</span>}
          {home && (
            <>
              <button type="button" className="pc-dock-btn" data-on={snapHard} aria-pressed={snapHard} title="滚动吸附：强（精准停靠）/ 弱（靠近才吸）" aria-label={`滚动吸附：${snapHard ? '强' : '弱'}`} onClick={toggleSnap}>
                🧲
              </button>
              <button type="button" className="pc-dock-btn" data-on={motionFull} aria-pressed={motionFull} title="动效：全 / 省（演示机卡顿、浮卡抖动时切省）" aria-label={`动效：${motionFull ? '全' : '省'}`} onClick={toggleMotion}>
                🎞
              </button>
            </>
          )}
        </>
      )}
      <span className="pc-dock-div" />
      <button type="button" className="pc-dock-btn" title="回到顶部" aria-label="回到顶部" onClick={toTop}>
        ↑
      </button>
    </div>
      {feedback && createPortal(
        <div className="pc-toast hidden lg:flex" data-show="true" role="status" aria-live="polite">
          <i className="pc-ti" aria-hidden>i</i><span>{feedback.label}<b>{feedback.level}</b>{feedback.detail}</span>
        </div>, document.body
      )}
    </>
  );
}
