#!/usr/bin/env python3
"""验收会话证伪用:review-mutate.py <文件> <旧串文件> <新串文件> <期望命中次数>
旧/新串从文件读(避免 shell 转义);命中次数不等于期望就不改、退非零。"""
import sys
path, old_f, new_f, n = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
src = open(path, encoding='utf-8').read()
old = open(old_f, encoding='utf-8').read().rstrip('\n')
new = open(new_f, encoding='utf-8').read().rstrip('\n')
c = src.count(old)
if c != n:
    print(f'命中 {c} 次,期望 {n},不改'); sys.exit(3)
open(path, 'w', encoding='utf-8').write(src.replace(old, new))
print(f'已替换 {c} 处:{path}')
