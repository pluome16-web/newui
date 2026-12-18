'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { BgColorsOutlined, CloseOutlined } from '@/components/ui/icons';
import {
  SKINS, MOODS, FONTS, DEFAULT_MOOD, DEFAULT_FONT, SKIN_STORAGE_KEY,
  fontHref, parseSkinState, type SkinState,
} from '@/lib/skinSpec';
import { isBettingPath } from './gameRoutes';
import { useDayNight } from './useDayNight';
import { SKIN_OPEN_EVENT } from '@/lib/openSkin';

/**
 * 前台换肤面板 —— 给客户当场演示「这套玩家端能换成各种品牌风格」(PRD 2026-09-19-player-skin-switcher)。
 * 取代原首页主题坞(已删除):配色、日夜搬到这里,并且**整站生效**。
 * 勘误(2026-09-19 定稿后,PO 调整):原先还搬来了首页的「横 / 竖浏览」,已去掉 —— 首页固定竖向。
 * 勘误(2026-09-20):那套横向引擎原本留在首页静态稿的生成物里(零入口),静态稿已随亚洲版首页删除,引擎一并没了;
 * 首页现在是接真实数据的页面、**四档气质全跟**,面板里也不再对首页说「首页为固定版式」。
 * 配色也不再分「默认 / FGG / NFGG」三组、不列 Aurora 那一块:它与「星云」相近,缺省就是它,回去靠「恢复默认」。
 *
 * ── 边界(每条都对应一个坑)──────────────────────────────────────────────────
 * ① **真值是 `<html>` 上的属性,不是本组件的 state。** 打开面板时从 DOM 读一次,点击时写 DOM;
 *    state 只是给按钮上色的镜像(与原主题坞「当前值从 DOM 读」同一条判据)。
 * ② **只写 `sessionStorage`,不发请求、不碰租户配置。** 同一标签页换页 / 刷新保持,关掉即回默认 ——
 *    下一位客户打开时应该是干净的默认状态(PRD §3.6)。明暗不归这里存:它走 `useDayNight`
 *    (玩家自己的偏好,`localStorage`),「恢复默认」也**不动明暗**。
 * ③ **所有访客可见**(PO 选 C),但**下注沉浸页不渲染把手** —— 游戏画面是主舞台;皮肤照样生效。
 * ④ **把手不占右下角**:那里是移动端底部 Tab 的「我的」与桌面客服球(frontend-aurora 第三方浮层条)。
 * ⑤ **不加遮罩**:客户要一边点一边看整页效果,遮罩会把被换肤的东西盖住。点面板外面即收起。
 */

function readState(): SkinState {
  const el = document.documentElement;
  return parseSkinState({ skin: el.dataset.skin, mood: el.dataset.mood, font: el.dataset.font });
}

function ensureFont(font: string | undefined) {
  const href = fontHref(font);
  if (!href || document.getElementById(`au-font-${font}`)) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.id = `au-font-${font}`;
  l.href = href;
  document.head.appendChild(l);
}

/** 写 DOM + 写会话存储。缺省值(glass / sans,以及不选配色 = Aurora)一律「不写属性」,含义就是没点过。 */
function applyState(next: SkinState) {
  const el = document.documentElement;
  const set = (name: string, v: string | undefined) => {
    if (v) el.setAttribute(name, v);
    else el.removeAttribute(name);
  };
  set('data-skin', next.skin);
  set('data-mood', next.mood && next.mood !== DEFAULT_MOOD ? next.mood : undefined);
  set('data-font', next.font && next.font !== DEFAULT_FONT ? next.font : undefined);
  ensureFont(next.font);
  try {
    const clean = readState();
    if (clean.skin || clean.mood || clean.font) sessionStorage.setItem(SKIN_STORAGE_KEY, JSON.stringify(clean));
    else sessionStorage.removeItem(SKIN_STORAGE_KEY);
  } catch { /* 隐私模式:切换照常生效,只是刷新后不保持 */ }
}

export function SkinPanel() {
  const pathname = usePathname() ?? '';
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) handleRef.current?.focus();
  }, []);

  // 外部调起(个人中心「设置 · 配色 / 气质 / 字体」那一行)。**只收一个信号,不收状态** ——
  // 状态源仍然只有本组件一家,见 `lib/openSkin.ts` 的说明。
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(SKIN_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(SKIN_OPEN_EVENT, onOpen);
  }, []);

  // 打开时把焦点给面板(DOM 同步由 `SkinControls` 挂载时做 —— 面板每次打开都重新挂载)。
  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
  }, [open]);

  // Esc 与点外面收起。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(true); };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || handleRef.current?.contains(t)) return;
      close(false);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open, close]);

  if (isBettingPath(pathname)) return null;

  return (
    <>
      <button
        ref={handleRef}
        type="button"
        onClick={() => (open ? close(false) : setOpen(true))}
        aria-expanded={open}
        aria-controls="au-skin-panel"
        aria-label="换肤演示"
        title="换肤演示"
        /* 把手**只在电脑上**(`hidden lg:flex`)。勘误(2026-09-22,PO 实机):
           手机版面是通栏卡片,右缘就是内容 —— 这根竖条压在余额卡的「昨日返水」金额和
           未登录欢迎卡的「已有账号」上面。与 AI 客服悬浮球 2026-08-10 那次同一个形态,也照它同一个办法处理:
           **手机隐藏把手,手机的门放在「我的 · 设置 · 配色 / 气质 / 字体」那一行**(它派 `au:skin-open`,
           下面那个面板照常在手机上打开,所以能力没有消失,只是没有了常驻浮层)。
           ⚠️ 面板本身**不许**跟着 `lg:` 隐藏 —— 那才是真的把手机的换肤能力删掉。 */
        className="glass fixed right-0 top-1/2 z-50 hidden w-9 -translate-y-1/2 flex-col items-center justify-center gap-1 rounded-l-2xl border-r-0 py-2.5 lg:right-4 lg:flex lg:w-11 lg:gap-1.5 lg:rounded-full lg:border-r lg:py-3"
        style={{ color: 'var(--au-ink)' }}
      >
        <BgColorsOutlined />
        {/* 两端都写「换肤」二字(PO 2026-09-19:手机上只有图标看不出是干什么的) */}
        <span className="text-xs font-semibold" style={{ writingMode: 'vertical-lr', color: 'var(--au-sub)' }}>换肤</span>
      </button>

      {open && (
        <div
          id="au-skin-panel"
          ref={panelRef}
          tabIndex={-1}
          role="dialog"
          aria-label="换肤演示"
          className="glass-pop fixed inset-x-3 bottom-24 z-50 max-h-[60vh] overflow-y-auto rounded-2xl p-4 outline-none lg:inset-x-auto lg:bottom-auto lg:right-[4.5rem] lg:top-1/2 lg:max-h-[80vh] lg:w-[340px] lg:-translate-y-1/2"
          style={{ color: 'var(--au-ink)' }}
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="text-base font-bold">换肤演示</span>
            <button type="button" onClick={() => close(true)} className="au-icon-btn" aria-label="关闭换肤面板">
              <CloseOutlined />
            </button>
          </div>

          <SkinControls />
          <p className="mt-2 text-xs" style={{ color: 'var(--au-sub)' }}>默认为 Aurora 原色。只影响当前浏览器标签页,关掉标签页即恢复默认。</p>
        </div>
      )}
    </>
  );
}

/**
 * 外观四维(配色 / 明暗 / 气质 / 字体)+「恢复默认」—— **一份**,换肤面板与手机「演示」面板(`DemoPanel`,
 * PRD 2026-09-23-mobile-demo-panel)共用。真值仍是 `<html>` 上的属性(见文件头 ①),这里的 state 只是按钮上色的镜像:
 * 挂载时从 DOM 读一次,点击时写 DOM 再回读。**不许在别处再写一份选项表**(两份必然漂)。
 */
export function SkinControls() {
  const [state, setState] = useState<SkinState>({});
  const [mode, toggleMode] = useDayNight();
  // 挂载时从 DOM 同步一次(首帧脚本可能已经按会话恢复过)。
  useEffect(() => { setState(readState()); }, []);

  function pick(patch: SkinState) {
    applyState({ ...readState(), ...patch });
    setState(readState());
  }

  function resetAll() {
    applyState({});
    setState({});
  }

  const skinOn = state.skin;
  const moodOn = state.mood ?? DEFAULT_MOOD;
  const fontOn = state.font ?? DEFAULT_FONT;

  return (
    <>
      <Section title="配色">
        {/* 一排 10 个,不分组;缺省(Aurora 原色)时一个都不高亮 */}
        <div className="flex flex-wrap">
          {SKINS.map((s) => {
            const on = skinOn === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => pick({ skin: s.id })}
                aria-pressed={on}
                aria-label={`配色:${s.label}`}
                title={s.label}
                className="grid h-11 w-11 place-items-center"
              >
                <span
                  className="relative block h-7 w-7 rounded-full"
                  style={{
                    background: `linear-gradient(135deg, ${s.inputs.c1}, ${s.inputs.c2})`,
                    boxShadow: on ? '0 0 0 2px var(--au-glass-pop), 0 0 0 4px var(--au-ink)' : 'none',
                  }}
                />
              </button>
            );
          })}
        </div>
      </Section>

      <Section title="明暗">
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="au-seg" data-outline={mode !== 'light'} data-active={mode === 'light'}
            aria-pressed={mode === 'light'} onClick={() => { if (mode !== 'light') toggleMode(); }}>明亮</button>
          <button type="button" className="au-seg" data-outline={mode !== 'dark'} data-active={mode === 'dark'}
            aria-pressed={mode === 'dark'} onClick={() => { if (mode !== 'dark') toggleMode(); }}>暗黑</button>
        </div>
      </Section>

      <Section title="气质">
        <div className="flex flex-wrap gap-1.5">
          {MOODS.map((m) => (
            <button key={m.id} type="button" className="au-seg" data-outline={moodOn !== m.id} data-active={moodOn === m.id}
              aria-pressed={moodOn === m.id} onClick={() => pick({ mood: m.id })}>{m.label}</button>
          ))}
        </div>
      </Section>

      <Section title="字体">
        <div className="flex flex-wrap gap-1.5">
          {FONTS.map((f) => (
            <button key={f.id} type="button" className="au-seg" data-outline={fontOn !== f.id} data-active={fontOn === f.id}
              aria-pressed={fontOn === f.id} onClick={() => pick({ font: f.id })}
              style={f.family ? { fontFamily: f.family } : undefined}>{f.label}</button>
          ))}
        </div>
      </Section>

      <button type="button" onClick={resetAll} className="au-ghost mt-1 w-full">恢复默认</button>
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-3">
      <h2 className="mb-1.5 text-sm font-semibold" style={{ color: 'var(--au-sub)' }}>{title}</h2>
      {children}
    </section>
  );
}
