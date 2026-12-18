'use client';
export { AdminPageHeader as PageTitle } from '@/components/admin';

// 旧页头名。**实现已收编到 `components/admin` 的 AdminPageHeader**(2026-07-31 批 2):
// 两个页头组件并存 = 两套形态,正是后台改版要消灭的东西。这里保留名字只为不动 8 个
// 调用点的 import;新页面一律直接用 AdminPageHeader。
//
// 原注释里的教训仍然成立、且已迁到 AdminPageHeader 文件头:antd 组件在 RSC 里经
// barrel import 会**运行时**炸,typecheck 与 build 都不报,只有打开页面才 500
// (2026-07-25 拆「系统配置」时实测)。所以页头必须是 client 组件。
