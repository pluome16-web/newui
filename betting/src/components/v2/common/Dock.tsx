'use client';

import { usePathname } from 'next/navigation';
import type { V2DockKey } from '@/lib/v2/actions';
import { v2NavActive } from '@/components/v2/pages/auth/homeBehind';

/**
 * 手机底栏(设计稿 `#dock` 里的 `.bottom-nav`)—— /v2 页面写法的**样板**(见 `v2-page-pattern.md` §6)。
 *
 * 写法要点(每个页面单照此办):
 * · 结构与类名照搬设计稿模板(`view-guest` 等末尾那段 `.bottom-nav`),`data-n` / Figma 内部编号不搬;
 * · 交互只写 `data-action`,点击由外壳的 `V2SurfacesProvider` 统一分派(`@/lib/v2/actions`),组件里不写 onClick;
 * · 素材走 `/v2/assets/<文件名>`;选中态按地址算(`v2NavActive`:登录 / 注册页背后挂首页 → 「首页」,其余取 `v2DockActive`;
 *   与宽屏侧栏同一份,X12 · D-712),不读浏览器才有的值,服务端直出即正确。
 *
 * 五个入口与设计稿一致:首页 · 游戏 · 充值 · 优惠 · 我的。
 * 游戏:在大厅里时动作换成 `search`、文案标「游戏，搜索游戏」(设计稿:再点一次「游戏」搜游戏,由大厅页 P3 注册);
 * 充值:第二批才做,首批点它弹「暂未开放」(`actions.ts`);我的:未登录去 `/v2/login?next=/v2/me`。
 */

type Item = {
  key: V2DockKey;
  label: string;
  action: string;
  icon: string;
  iconOn: string;
  /** 选中时文字用的类(设计稿里首页 / 游戏 / 充值是 f63,优惠 / 我的是 f364)。 */
  labelOn: string;
};

const ITEMS: readonly Item[] = [
  { key: 'home', label: '首页', action: 'home', icon: 'e1de4.svg', iconOn: 'cb8c4.svg', labelOn: 'f63' },
  { key: 'games', label: '游戏', action: 'games/slots', icon: 'games.svg', iconOn: '07270.svg', labelOn: 'f63' },
  { key: 'deposit', label: '充值', action: 'deposit', icon: '86e43.svg', iconOn: '1fbc3.svg', labelOn: 'f63' },
  { key: 'offers', label: '优惠', action: 'offers', icon: 'aa85a.svg', iconOn: '7c059.svg', labelOn: 'f364' },
  { key: 'account', label: '我的', action: 'account', icon: '0ae48.svg', iconOn: 'e2c68.svg', labelOn: 'f364' },
];

const asset = (file: string) => `/v2/assets/${file}`;

export default function Dock() {
  const active = v2NavActive(usePathname() ?? '');
  return (
    <div className="f161 bottom-nav" role="navigation" aria-label="底部导航">
      {ITEMS.map((it) => {
        const on = it.key === active;
        // 设计稿:在大厅里「游戏」那一项的动作是 search(再点一次搜游戏)。
        const inLobby = on && it.key === 'games';
        const icon = <img alt="" className="f6" src={asset(on ? it.iconOn : it.icon)} draggable={false} decoding="async" />;
        return (
          <div
            key={it.key}
            className="f124"
            data-action={inLobby ? 'search' : it.action}
            role="button"
            tabIndex={0}
            aria-label={inLobby ? '游戏，搜索游戏' : it.label}
            aria-current={on ? 'page' : undefined}
          >
            {it.key === 'home'
              ? <div className="f125"><div className="f126">{icon}</div></div>
              : <div className="f127">{icon}</div>}
            <p className={on ? it.labelOn : 'f128'}>{it.label}</p>
          </div>
        );
      })}
    </div>
  );
}
