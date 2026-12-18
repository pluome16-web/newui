import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// 头像的守卫(2026-07-26 用户实拍:换了头像,顶栏那个和个人中心左菜单那个都没变)。
//
// ## 缺陷长什么样
//
// 全站有 5 处画头像圆,**只有 2 处读了 `avatarUrl`**,其余 3 处各自写了一遍
// 「渐变底 + 首字母」。玩家换头像后那 3 处永远显示首字母 —— 不报错、不闪烁、
// 不缺数据,看起来就像**没保存成功**。typecheck 看不见(没少传必填 prop,
// 因为压根没有这个 prop)、单测不渲染、E2E 断的是接口有没有存进去。
//
// 这类漏的特征是**每一处单看都写得对,错在"少了一个分支"**。所以修法不是逐处补,
// 而是把回退逻辑收进 `ui/Avatar.tsx` 一个组件里,让第 6 处不可能再忘。
// 下面两条钉的就是这个收编本身。

const AVATAR = 'src/components/ui/Avatar.tsx';

function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

function sh(cmd: string): string {
  return execSync(cmd, { encoding: 'utf8', shell: '/bin/bash' }).trim();
}

test('头像只有一处画法 —— 别的文件不许自己拼渐变圆', () => {
  // 前置:被守的那处真的还在,且真的有「有图用图」的分支
  // (否则下面那条"别处没有"是拿一个空概念在比)。
  const src = codeOf(AVATAR);
  assert.match(src, /avatarUrl\s*\)/, `${AVATAR} 里找不到 avatarUrl 分支 —— 收编没了,守卫会空转`);
  assert.match(src, /<img\s/, `${AVATAR} 不再渲染 <img> —— 有头像也画不出来`);

  // 判据:头像圆的渐变底色写法,全仓库只允许出现在 Avatar.tsx。
  // 用 grep -l 拿文件,再过滤注释 —— 注释里提一嘴不算实现(本项目踩过三次的空转形态)。
  const files = (sh(`grep -rl "au-a3), var(--au-a1)" src/ 2>/dev/null || true`) || '')
    .split('\n').filter(Boolean);
  assert.ok(files.includes(AVATAR), '连 Avatar.tsx 自己都没扫到 —— grep 没匹配上,守卫会空转');

  const rogue = files.filter((f) => f !== AVATAR && codeOf(f).includes('au-a3), var(--au-a1)'));
  assert.deepEqual(rogue, [],
    `这些文件自己画了头像圆,玩家换头像后它们不会变:${rogue.join(' · ')} —— 改用 <Avatar>`);
});

test('每一处 <Avatar> 都必须接上 avatarUrl', () => {
  // 收编只解决"回退逻辑写错",不解决"根本没把字段传下来"。
  // 用了组件却不传 avatarUrl,渲染结果和从前一模一样(永远首字母)—— 同一个缺陷换了层皮。
  //
  // 按**导入来源**筛,不按标签名:后台 `AdminShell` 用的是 antd 的同名 `<Avatar>`,
  // 那是另一个组件、也不该读玩家头像。只看导入了 `ui/Avatar` 的文件。
  const files = (sh(`grep -rl "components/ui/Avatar" src/ 2>/dev/null || true`) || '')
    .split('\n').filter(Boolean).filter((f) => f !== AVATAR);
  // 第 5 处原本是**旧首页**(实时投注行里的玩家头像)。2026-08-16 起首页是静态稿、没有头像;
  // 2026-09-20 亚洲版首页接回数据,**但没有把「实时投注行」接回来**(PO 定删掉实时大奖,首页不再出现任何他人头像),
  // 所以第 5 处不会回来 —— 现存的消费方就是 4 处,下限按事实是 4(原 PRD 写「4 → 5」是错的,那个 5 的前提是首页有头像)。
  // 这条下限守的是「有人退回手写头像圆」,4 处各自被扫到就够。
  const floor = 4;
  assert.ok(files.length >= floor,
    `只扫到 ${files.length} 个文件用了共用头像组件,少于已知的 ${floor} 处 —— 要么有人退回手写,要么 grep 没匹配上`);

  const naked: string[] = [];
  for (const f of files) {
    for (const m of codeOf(f).matchAll(/<Avatar\b[\s\S]*?\/>/g)) {
      if (!/avatarUrl\s*=/.test(m[0])) naked.push(f);
    }
  }
  assert.deepEqual(naked, [],
    `这些地方用了 <Avatar> 但没传 avatarUrl,等于还是只画首字母:${naked.join(' · ')}`);
});
