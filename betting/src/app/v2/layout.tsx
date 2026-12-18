import { requirePlayerUiV2 } from './gate';

// 新版玩家前端 `/v2` 的路由布局。开关关着 → `/v2` 下任何地址 404(闸与理由见 `./gate.ts`)。
// 外壳(设计稿顶栏 / 底栏)不在这里套:组件在 `src/components/v2/`,接进来是后续任务的事。
export default async function PlayerUiV2Layout({ children }: { children: React.ReactNode }) {
  await requirePlayerUiV2();
  return <>{children}</>;
}
