# T08 证伪:逐个拆掉守卫守的东西,跑 test/lotteryAdminTzInput.test.ts,看它红没红、报错点没点到被拆的那一项。
# 每一例:拆之前**当场** cp 一份新备份(不复用上一例)→ 改 → 跑 → 用备份恢复(不用 git)→ 逐字节比对。
# 串行:测试会读所有被守的文件,两例同时改就分不清是谁造成的红。
# 用法:python3 falsify.py <仓库根> <raw 输出目录> <备份目录>
import filecmp, json, os, pathlib, shutil, subprocess, sys

ROOT, OUT, BAK = (pathlib.Path(a) for a in sys.argv[1:4])
DRAWS = 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx'
CONFIG = 'src/app/admin/lottery-config/LotteryConfigTabs.tsx'
PICKER = 'src/components/admin/TenantDateTimePicker.tsx'
VIEW = 'src/lib/lotteryAdminView.ts'
WALL = 'src/lib/tenantWallTime.ts'

CASES = [
    ('F1-截止换回裸DatePicker', DRAWS,
     "            <TenantDateTimePicker style={{ width: '100%' }} />\n          </Form.Item>\n          <Form.Item\n            name=\"drawDate\"",
     "            <DatePicker showTime style={{ width: '100%' }} />\n          </Form.Item>\n          <Form.Item\n            name=\"drawDate\"",
     '截止投注时间换回了裸 DatePicker'),
    ('F2-开盘换回裸DatePicker', DRAWS,
     "            <TenantDateTimePicker style={{ width: '100%' }} />\n          </Form.Item>\n          <Text type=\"secondary\">",
     "            <DatePicker showTime style={{ width: '100%' }} />\n          </Form.Item>\n          <Text type=\"secondary\">",
     '开盘时间换回了裸 DatePicker'),
    ('F3-默认模板读顶层五行', CONFIG, 'wuxing={labels.wuxing} />', 'wuxing={cfg.wuxing} />', '默认模板编辑器又读配置顶层'),
    ('F4-本期赔率读顶层五行', DRAWS, 'wuxing={oddsLabels?.wuxing} />', 'wuxing={cfg?.wuxing} />', '本期赔率编辑器又读配置顶层'),
    ('F5-冲正提示写死', DRAWS, "act(d.id, 'reverse', reverseDoneNotice)",
     "act(d.id, 'reverse', '已整期冲正:回收派彩、退还本金、反转返佣/XP,已通知本期玩家')", '冲正成功提示没有按回包'),
    ('F6-冲正提示不带失败次数', VIEW, "  if (n === 0) return { level: 'success', text: REVERSE_DONE_TEXT };",
     "  return { level: 'success', text: REVERSE_DONE_TEXT };", '冲正提示:场馆解析失败 >0 多一句并换成警示'),
    ('F7-组件直接toISOString', PICKER, 'onChange?.(at.toISOString());', 'onChange?.(d.toISOString());', '又把浏览器本地时区的 dayjs 直接 toISOString'),
    ('F8-换算偏移方向写反', WALL, '- tzOffsetMin * 60_000);', '+ tzOffsetMin * 60_000);', '租户墙钟 → UTC:同日 / 跨日 / 跨年 / 负偏移 / 半小时偏移'),
]

OUT.mkdir(parents=True, exist_ok=True)
BAK.mkdir(parents=True, exist_ok=True)
for name, rel, old, new, expect in CASES:
    p = ROOT / rel
    bak = BAK / f'{name}.bak'
    shutil.copyfile(p, bak)
    src = p.read_text(encoding='utf-8')
    hits = src.count(old)
    if hits != 1:
        print(json.dumps({'case': name, 'error': f'锚点命中 {hits} 次,本例未执行'}, ensure_ascii=False))
        os.remove(bak)
        continue
    p.write_text(src.replace(old, new), encoding='utf-8')
    r = subprocess.run(['npx', 'tsx', '--test', 'test/lotteryAdminTzInput.test.ts'], cwd=ROOT, capture_output=True, text=True)
    out = r.stdout + r.stderr
    (OUT / f'falsify-{name}.txt').write_text(out + f'\nEXIT={r.returncode}\n', encoding='utf-8')
    shutil.copyfile(bak, p)
    same = filecmp.cmp(bak, p, shallow=False)
    os.remove(bak)
    not_ok = [l.strip() for l in out.splitlines() if l.lstrip().startswith('not ok')]
    print(json.dumps({'case': name, 'exit': r.returncode, 'notOk': not_ok, 'expectNamed': expect in out, 'restoredIdentical': same}, ensure_ascii=False))
