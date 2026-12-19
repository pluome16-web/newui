// 两种仓库形状的临时 git 仓库夹具(战役 new-ui-v2 T00d,从 T00c `test/repoShape.test.ts` 的做法抽出)。
//
// 为什么要两种形状:本仓库的脚本历来默认「git 根 = 项目根」,在原开发机上恒绿;导入后项目落在子目录 `betting/`,
// 同一个病在提交检查、发布说明、取号脚本上各撞了一次(L-213 · L-215 · L-217),每一次在「项目在根」的仓库里都是绿的。
// 所以凡是跑 git 的脚本,端到端用例都在两种形状下各断一遍:
//   · 根形状:项目就是 git 根(原开发机的形状);
//   · 子目录形状:git 根在上一层、项目在 `betting/`(本仓库现在的形状)。
// 被测脚本**原样拷进**临时仓库的 `scripts/`:它们按自己所在位置求项目目录,这正是要验的那一半。
// 临时仓库建在系统临时目录的子目录里,由调用方在 `after` 里删;不在本仓库里 `git init`。

import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PROJECT_DIR } from '../scripts/repo-shape.mjs';

export type ShapeRepo = { top: string; proj: string };

/** 两种形状:[标签, 项目是否在子目录]。用例按它循环,断言粒度到每种形状一条。 */
export const SHAPES = [['根形状', false], ['子目录形状', true]] as const;

// 测试进程可能跑在 git 钩子里,继承来的 GIT_DIR / GIT_INDEX_FILE 会把临时仓库的命令指回本仓库。
export const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) as NodeJS.ProcessEnv;

export function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...args], {
    cwd, encoding: 'utf8', env: CLEAN_ENV, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** 新建一个临时根目录(realpath,调用方 `after(() => rmSync(…))`)。 */
export function makeScratch(tag: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), `${tag}-`)));
}

/**
 * 在 `scratch/name` 建一个临时仓库;`sub` 为真时项目在 `betting/` 子目录。
 * 把本仓库 `scripts/` 下的 `scripts` 原样拷进项目的 `scripts/`;`files` 是项目相对路径 → 内容,写好后提交一次。
 */
export function makeShapeRepo(scratch: string, name: string, sub: boolean, scripts: string[], files: Record<string, string>): ShapeRepo {
  const top = join(scratch, name);
  const proj = sub ? join(top, 'betting') : top;
  mkdirSync(join(proj, 'scripts'), { recursive: true });
  gitIn(top, 'init', '-q');
  for (const f of scripts) copyFileSync(join(PROJECT_DIR, 'scripts', f), join(proj, 'scripts', f));
  writeProject(proj, files);
  gitIn(top, 'add', '-A');
  gitIn(top, 'commit', '-q', '-m', 'init');
  return { top, proj };
}

/** 往项目里写一批文件(项目相对路径)。 */
export function writeProject(proj: string, files: Record<string, string>): void {
  for (const [p, s] of Object.entries(files)) {
    mkdirSync(dirname(join(proj, p)), { recursive: true });
    writeFileSync(join(proj, p), s);
  }
}
