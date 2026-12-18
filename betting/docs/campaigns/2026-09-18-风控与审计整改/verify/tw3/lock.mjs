// TW3 实机辅助:对夹具里某个操作员连错密码,触发**真的锁号后果**(审计 + 给本人与「管理操作员」持有者发通知)。
// 登录接口每 5 分钟限流 8 次,锁号阈值 5 次:这里恰好打 5 次错的,不多打。
// 用法:node lock.mjs <token 文件> <谁> [端口=3160]
import { readFileSync } from 'node:fs';

const [file, who, port = '3160'] = process.argv.slice(2);
const { emails } = JSON.parse(readFileSync(file, 'utf8'));
if (!emails[who]) { console.error(`没有这个夹具身份:${who}`); process.exit(2); }
for (let i = 1; i <= 5; i++) {
  const res = await fetch(`http://localhost:${port}/api/admin/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: emails[who], password: `wrong-password-${i}`, side: 'tenant' }),
  });
  console.log(`第 ${i} 次错误登录 -> ${res.status} ${(await res.text()).slice(0, 120)}`);
}
const again = await fetch(`http://localhost:${port}/api/admin/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: emails[who], password: 'wrong-password-6', side: 'tenant' }),
});
console.log(`锁定后再试 -> ${again.status} ${(await again.text()).slice(0, 160)}`);
