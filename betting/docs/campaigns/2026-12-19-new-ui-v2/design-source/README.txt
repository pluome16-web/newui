设计稿原件(只读参考,Figma 导出的单文件演示)。
- pc-h5.html = 「W国际-PC与H5-本地预览」(以它为主)
- app.html = 「W国际-App-交互版」(只补差异)
不要编辑;不要把演示里的写死账号带进代码。

2026-12-19 PO 定(plan.md D-673 ①):两份原件(7.8 MB + 4.5 MB)已移出工作树,只留在提交 7e8edf1 里。
要用时取到被忽略或仓库外的目录,不要放回这里:
  mkdir -p .tmp-<任务>/design-source
  git show 7e8edf1:betting/docs/campaigns/2026-12-19-new-ui-v2/design-source/pc-h5.html > .tmp-<任务>/design-source/pc-h5.html
  git show 7e8edf1:betting/docs/campaigns/2026-12-19-new-ui-v2/design-source/app.html   > .tmp-<任务>/design-source/app.html
素材 / 样式管线脚本照旧能跑,显式传 --src .tmp-<任务>/design-source(scripts/v2-assets.mjs · scripts/v2-styles.mjs)。
