// 在仓库根目录跑:node docs/campaigns/2026-09-13-循环引用告警/verify/scripts/probe-isequal.cjs
const isEqual = require('rc-util/lib/isEqual').default;
const orig = console.error; let n = 0; console.error = (...a) => { n++; };
function run(label, prev, next) { n = 0; const r = isEqual(prev, next); console.log(label.padEnd(58), 'isEqual=', r, ' 告警次数=', n); }
const E = []; const name = ['f'];
const meta = (errors, warnings, extra={}) => ({ touched: true, validating: false, errors, warnings, name, validated: true, destroy: undefined, ...extra });
run('A 外部赋值:缓存(E,E) → 新(E,E)', meta(E,E), meta(E,E));
run('B 外部赋值:缓存(校验后 [],[]) → 新(E,E)', meta([],[]), meta(E,E));
run('C 校验完成:缓存(E,E) → 新(校验后 [],[])', meta(E,E), meta([],[]));
run('D 校验完成:缓存(E,E) → 新(["必填"],[])', meta(E,E), meta(['必填'],[]));
run('E 首次:缓存 null → 新(E,E)', null, meta(E,E));
run('F 真·值不同且无共享:缓存([],[]) → 新([],[])', meta([],[]), meta([],[]));
console.error = orig;
