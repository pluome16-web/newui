/**
 * 从模型输出里取出 JSON。
 *
 * 模型**经常**违反「不要代码块围栏」这条(所有供应商都一样),所以这里必须能剥围栏 ——
 * 把这种最常见的情况判成"输出不可用",等于把一个已知会发生的事做成随机失败。
 *
 * 2026-08-08 从 `campaignDraft.ts` 搬到这里,原文一字未改。理由:它与「挑模板」那套
 * 提示词无关,是所有提示词共用的解析动作;而模板那一套在批 5 会整个删掉,
 * 留在里面的话,删的那一天要么连它一起删(下一份提示词失去解析)、
 * 要么为了它保住一个已退役的文件。
 */
export function extractJson(text: string): unknown | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced ? fenced[1] : text).trim();
  // 前后可能还有一句"好的,这是配置:" —— 从第一个 { 取到最后一个 }
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}
