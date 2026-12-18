// 复制到剪贴板 —— **全站唯一的写剪贴板出口**(玩家端与后台共用,`test/clipboardFallback.test.ts` 钉住)。
//
// 为什么不能直接 `navigator.clipboard.writeText`:它**只在安全来源(https / localhost)存在**。
// 演示环境与局域网联调都走 `http://`(见 operations.md「局域网联调」),那里 `navigator.clipboard`
// 是 undefined,调用当场抛 TypeError —— 原来的 `CopyButton` 把它 catch 掉什么都不说,
// 表现是「点了没反应」,而本机 `localhost` 算安全来源,开发时永远复现不了(2026-09-13 演示环境实撞)。
//
// 所以两级:能用异步 API 就用;不存在或被拒(权限 / 非用户手势)再退回 `execCommand('copy')`。
// 后者已被标为弃用,但各主流浏览器在非安全来源下仍支持,是这里唯一可用的路。
// 返回是否真的复制成功 —— 调用方必须据此给信号,不许再「失败了什么都不说」。

export async function copyText(text: string): Promise<boolean> {
  if (typeof window !== 'undefined' && window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 权限被拒等:退回下面的旧路径 */
    }
  }
  return legacyCopy(text);
}

function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '0';
  ta.style.opacity = '0';
  ta.style.pointerEvents = 'none';
  // 弹窗(充值弹窗等)若做了焦点圈定,挂在 body 上的输入框拿不到选区 —— 挂进当前所在的对话框里。
  const active = document.activeElement;
  const host = (active instanceof Element && active.closest('[role="dialog"],[aria-modal="true"]')) || document.body;
  host.appendChild(ta);
  try {
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length); // iOS Safari 只认这一句
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    host.removeChild(ta);
    if (active instanceof HTMLElement) active.focus();
  }
}
