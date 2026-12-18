import type { ReactNode } from 'react';
import '../w2.css';
import './shell.css';

/**
 * /v2 新玩家前端的外壳(战役「新玩家前端 /v2 接入」T01b)。
 *
 * 照搬设计稿 `#app` 那一层骨架(design-diff.md §1.1 末行):`#scroller>#stage` · `#dock` · `#auth-layer` ·
 * `#panel` · `#toast`,外加宽屏版由演示脚本插在最前面的 `#pc`。**只有结构与样式**:
 * 不含交互逻辑、不取数、不挂路由 —— 交互、视图路由、宽屏的 JS 判定(`.pc-app` 类)都是 T02 的事。
 *
 * 根元素是 `.w2`(设计稿的 html/body 层;样式全部收在它之下,见 `scripts/v2-styles.mjs` 的映射表),
 * 里面才是 `main#app`(设计稿的手机框 / 宽屏画布)。二者不能合成一个元素:body 把 #app 居中成手机框,
 * 宽屏的 `.pc-app` 也挂在 #app 上。
 *
 * 手机 / 宽屏切换先只做 CSS 层(`≥1024px`,PRD §2 目标②),写在同目录 `shell.css`。
 */
export type V2ShellProps = {
  /** `main#app` 的无障碍名称。设计稿原文带「演示」字样,不进产出,由调用方给。 */
  label?: string;
  /** 手机视图的内容,放进 `#stage`。 */
  children?: ReactNode;
  /** 手机底栏,放进 `#dock`。 */
  dock?: ReactNode;
  /** 宽屏视图的内容,放进 `#pc`(<1024px 时不显示)。 */
  pc?: ReactNode;
};

export default function V2Shell({ label, children, dock, pc }: V2ShellProps) {
  return (
    <div className="w2">
      <main id="app" aria-label={label}>
        <div id="pc">{pc}</div>
        <div id="scroller">
          <div id="stage">{children}</div>
        </div>
        <div id="dock">{dock}</div>
        <div id="auth-layer" hidden />
        <section id="panel" hidden />
        <div id="toast" role="status" aria-live="polite" />
      </main>
    </div>
  );
}
