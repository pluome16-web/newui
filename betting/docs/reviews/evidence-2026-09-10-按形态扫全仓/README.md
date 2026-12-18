# 原始运行输出 · 战役「按形态扫全仓」收口(2026-09-10)

- **在哪跑的**:`git worktree add --detach <临时目录> fd7b80d`(收口提交,干净检出)+ 软链 `node_modules`,不在主工作树。
- **怎么取的退出码**:每条命令 `cmd > 文件 2>&1; echo "EXIT=$?" >> 文件`,**不经管道**(本战役四个会话各在 `| tail; echo $?` 上栽过一次)。
- 文件:`typecheck.txt`(`npm run typecheck`)· `npm-test.txt`(`npm test`,看末尾 `# tests` 总数不只看 `# fail`)· `docs-check.txt`(`npm run docs:check`)。
- 三份末尾都是 `EXIT=0`;单测 `# tests 4178 / # pass 4178 / # fail 0`。
- 各单自己的证伪记录不在这里 —— 在四份分诊件与守卫文件头部注释里(输入包 §4 列了落点)。
