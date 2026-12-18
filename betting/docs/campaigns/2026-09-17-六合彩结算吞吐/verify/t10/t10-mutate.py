# T10 证伪用的改写器:把文件里**恰好一处** old 换成 new;找不到或不止一处就失败(改不上的证伪不算数)。
# 用法:python3 t10-mutate.py <文件> <old> <new>
import sys

path, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
src = open(path, encoding='utf8').read()
n = src.count(old)
if n != 1:
    sys.exit(f'[mutate] {path}:要替换的片段出现 {n} 次(应恰好 1 次)—— 这次证伪没有改上,不算数')
open(path, 'w', encoding='utf8').write(src.replace(old, new))
print(f'[mutate] {path}:已改写 1 处')
