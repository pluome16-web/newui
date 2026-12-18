import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { ehDemoChannelState, setEhDemoChannel } from '@/lib/providerConsole';

// EliteHubz 试玩通道的后台开关(task-07,裁决 D-16)。长在「游戏供应商接入」页 EliteHubz 那张卡上。
//
// **平台级**:通道是平台与对方之间的事,一切就是全平台所有租户一起切;准入 = `providers.manage` + `isPlatform`
// (与本目录其余三个接口同一口径)。判定在 `ehDemoSpec.ts`(无 IO、有单测),这两个方法只搬运。
// 总闸(`ELITEHUBZ_DEMO`)关着时也允许改 —— 界面会显示总闸状态与原因(`blockedReason`),不会误以为已生效。

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { isPlatform } = await adminScope('providers.manage');
    if (!isPlatform) return jsonError('仅平台侧可管理游戏供应商接入', 403);
    return jsonOk(await ehDemoChannelState());
  } catch (e) { return handleError(e); }
}

const schema = z.object({ provider: z.string().min(1), on: z.boolean() });

export async function PUT(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope('providers.manage');
    if (!isPlatform) return jsonError('仅平台侧可管理游戏供应商接入', 403);
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误:需要 { provider, on: true|false }', 400);
    return jsonOk(await setEhDemoChannel(parsed.data.provider, parsed.data.on, operator.email));
  } catch (e) { return handleError(e); }
}
