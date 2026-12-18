# T26 证伪:在独立 worktree(argv[1])里逐例拆一样东西 → 跑守卫 → 字节级备份恢复 → cmp。
# 每例的备份在拆之前当场 cp,用完即删;恢复不用 git。每例要求:红(或按设计不红)且报错点名被拆的那一项。
# 用法:python3 falsify.py <worktree> <输出目录>
import filecmp, json, os, re, shutil, subprocess, sys

FW, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
TEST = 'test/adminTenantDateTimeInput.test.ts'
WM = 'src/app/admin/withdrawals/WithdrawalsManager.tsx'
PK = 'src/components/admin/TenantDateTimePicker.tsx'
LIB = 'src/lib/tenantWallTime.ts'
LD = 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx'
PB = 'src/app/admin/promo-rules/PromoBuilder.tsx'

# (编号, 名字, 文件, 旧片段 | None=追加到文件尾, 新片段, 预期红?, 报错里必须出现的字样)
CASES = [
  ('F1', '付款时间换回裸DatePicker', WM, "<TenantDateTimePicker style={{ width: '100%' }} disableFuture />",
   "<DatePicker showTime style={{ width: '100%' }} disabledDate={(d) => d.valueOf() > Date.now()} />", True,
   ['付款时间没用 TenantDateTimePicker disableFuture', 'src/app/admin/withdrawals/WithdrawalsManager.tsx:867']),
  ('F2', '别的后台文件加一个DatePicker-showTime', PB, None, "\nexport const T26Probe = () => <DatePicker\n  showTime\n/>;\n", True,
   ['src/app/admin/promo-rules/PromoBuilder.tsx:', '换成 src/components/admin/TenantDateTimePicker.tsx']),
  ('F3', '只写在注释里-不该红', PB, None, "\n{/* <DatePicker showTime /> */}\n// <DatePicker showTime />\n/*\n  <DatePicker.RangePicker showTime />\n*/\n", False, []),
  ('F4', '别的后台文件加ProFormDateTimePicker', PB, None, "\nexport const T26Probe2 = () => <ProFormDateTimePicker name=\"at\" />;\n", True,
   ['src/app/admin/promo-rules/PromoBuilder.tsx:', 'ProFormDateTimePicker']),
  ('F5', '付款时间去掉disableFuture', WM, "<TenantDateTimePicker style={{ width: '100%' }} disableFuture />",
   "<TenantDateTimePicker style={{ width: '100%' }} />", True, ['付款时间没用 TenantDateTimePicker disableFuture']),
  ('F6', '组件未来判定改回浏览器本地时刻', PK, "(d: Dayjs) => futureWallLimits(partsOf(d), tzOffsetMin, Date.now()).dayDisabled",
   "(d: Dayjs) => d.valueOf() > Date.now()", True, ['「未来的日子不可选」没按租户墙钟判']),
  ('F7', '组件不传disableFuture也禁未来', PK, "disabledDate={disableFuture ? (d: Dayjs) => futureWallLimits(partsOf(d), tzOffsetMin, Date.now()).dayDisabled : undefined}",
   "disabledDate={(d: Dayjs) => futureWallLimits(partsOf(d), tzOffsetMin, Date.now()).dayDisabled}", True, ['或不传 disableFuture 时不再是 undefined']),
  ('F8', 'T08建期截止加上disableFuture', LD, "<TenantDateTimePicker style={{ width: '100%' }} />",
   "<TenantDateTimePicker style={{ width: '100%' }} disableFuture />", True, ['建期弹窗被加了「不能选未来」']),
  ('F9', '纯层按UTC而不是租户墙钟判此刻', LIB, "const now = instantToWall(new Date(nowMs), tzOffsetMin)!;",
   "const now = instantToWall(new Date(nowMs), 0)!;", True, ['未来判定按租户墙钟', '未来判定跨日']),
  ('F10', '提交处改回toISOString', WM, "paidAt: v.paidAt ?? '',", "paidAt: v.paidAt ? new Date(v.paidAt).toISOString() : '',", True,
   ['付款时间没原样交给接口']),
  ('F11', '付款时间标签去掉时区', WM, "label={`付款时间(${T.tzLabel})`}", "label={`付款时间`}", True, ['付款时间的标签没带租户时区']),
  ('F12', '扫描面丢掉app-admin', TEST, r"const SCAN = /^src\/(app\/admin|app\/platform|components\/admin)\/.*\.tsx$/;",
   r"const SCAN = /^src\/(app\/adminX|app\/platform|components\/admin)\/.*\.tsx$/;", True, ['扫描面塌了']),
  ('F13', '守卫不再滤块注释', TEST, r".replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))", ".replace(/$^/g, (m) => m)", True,
   ['注释里的不算']),
]

summary = []
for cid, name, rel, old, new, expect_red, subs in CASES:
    path = os.path.join(FW, rel)
    bak = f'{path}.bak-{cid}'
    shutil.copy2(path, bak)
    src = open(path, encoding='utf8').read()
    if old is None:
        mutated = src + new
    else:
        assert src.count(old) >= 1, f'{cid}: 锚点不在 {rel}'
        mutated = src.replace(old, new, 1)
    assert mutated != src, f'{cid}: 没改动'
    open(path, 'w', encoding='utf8').write(mutated)
    assert new in open(path, encoding='utf8').read(), f'{cid}: 回读没有新片段'
    r = subprocess.run(['npx', 'tsx', '--test', TEST], cwd=FW, capture_output=True, text=True)
    out = r.stdout + r.stderr
    shutil.copy2(bak, path)
    same = filecmp.cmp(bak, path, shallow=False)
    os.remove(bak)
    assert same, f'{cid}: 恢复后与备份不一致'
    fail = int((re.search(r'^# fail (\d+)', out, re.M) or [0, '-1'])[1])
    red = r.returncode != 0 and fail > 0
    named = all(s in out for s in subs)
    ok = (red == expect_red) and (named if expect_red else True)
    open(os.path.join(OUT, f'falsify-{cid}-{name}.txt'), 'w', encoding='utf8').write(out)
    row = {'id': cid, 'name': name, 'file': rel, 'expectRed': expect_red, 'exit': r.returncode, 'fail': fail,
           'notOk': re.findall(r'^not ok \d+ - (.+)$', out, re.M), 'named': named, 'restoredByteEqual': same, 'verdict': 'OK' if ok else 'BAD'}
    summary.append(row)
    print(json.dumps(row, ensure_ascii=False))

open(os.path.join(OUT, 'falsify-summary.jsonl'), 'w', encoding='utf8').write('\n'.join(json.dumps(x, ensure_ascii=False) for x in summary) + '\n')
print('ALL-OK' if all(x['verdict'] == 'OK' for x in summary) else 'SOME-BAD')
