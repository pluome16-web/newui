import { requirePlayerUiV2 } from './gate';

// `/v2` 占位页:只为让「开关开 → /v2 可访问」能被验证。首页任务会整个替换它,这里不放设计稿内容、不取数。
// 第一句调开关闸:布局与页面并行渲染,只靠布局挡不住页面本身执行(见 `./gate.ts`)。
export default async function PlayerUiV2Placeholder() {
  await requirePlayerUiV2();
  return (
    <main>
      <h1>新版玩家前端</h1>
    </main>
  );
}
