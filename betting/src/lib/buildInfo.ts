/**
 * 构建版本号的**口径层**(纯函数,无 IO,不带 `server-only`)。
 *
 * `/api/health` 靠它回报「跑起来的是哪次构建」,运维据此确认发布有没有生效 ——
 * 本项目栽过:实例没起来而 curl 返回 200,那是另一个旧进程(纪律 ①′)。
 *
 * ── 为什么文件名和解析都收在这里 ────────────────────────────────────────────
 * 写入端(`scripts/gen-build-info.ts`)与读取端(健康接口)必须用**同一个**文件名和键名。
 * 第一版是各写一遍 + 源码守卫扫「两边都出现过这个字符串」—— **证伪时没红**:
 * 生成脚本的注释里就写着那个文件名,改掉真正的字面量照样命中(纪律 ②ʸ)。
 * 同理「读不到就回 unknown」那条,断言只是「这段里出现过 unknown」,
 * 而回退分支上一行也有一个,删掉兜底照样绿(纪律 ②⁷)。
 *
 * 所以改成:**名字是共用常量(漂移不可能)· 判定是能喂真实输入跑一遍的纯函数**。
 */

/** 构建时写、运行时读的那个文件。写入端与读取端都从这里取,不许各写一遍。 */
export const BUILD_INFO_FILE = '.build-info.json';

export interface BuildInfo {
  /** 短提交号;带 `-dirty` = 构建时工作区有未提交改动(有人在服务器上直接改过文件)。 */
  commit: string;
  /** 构建时刻(ISO)。 */
  builtAt: string;
}

/** 拿不到时的取值。**如实说不知道,绝不编一个** —— 编出来的版本号会让运维以为发布成功了。 */
export const UNKNOWN_BUILD: BuildInfo = { commit: 'unknown', builtAt: 'unknown' };

/**
 * 解析构建信息。**任何异常都回落到 `UNKNOWN_BUILD`,不抛** ——
 * 健康接口是探针,不能因为读不到版本号就 500(那会让编排系统误判实例已死)。
 *
 * @param raw 文件内容;读不到文件时传 `null`。
 */
export function parseBuildInfo(raw: string | null): BuildInfo {
  if (!raw) return UNKNOWN_BUILD;
  try {
    const j = JSON.parse(raw) as Partial<BuildInfo>;
    // 空串 / 非字符串都当没有 —— 半个值比没有更难排查。
    const commit = typeof j.commit === 'string' && j.commit.trim() ? j.commit.trim() : UNKNOWN_BUILD.commit;
    const builtAt = typeof j.builtAt === 'string' && j.builtAt.trim() ? j.builtAt.trim() : UNKNOWN_BUILD.builtAt;
    return { commit, builtAt };
  } catch {
    return UNKNOWN_BUILD;
  }
}
