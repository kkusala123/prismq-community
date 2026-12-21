const SHIELD_ID = 'ksb-antidebug-shield';

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], .oj-editor, pre, code'
    )
  );
}

function showShieldOverlay(): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (document.getElementById(SHIELD_ID)) return;

  const overlay = document.createElement('div');
  overlay.id = SHIELD_ID;
  overlay.setAttribute('aria-hidden', 'true');
  Object.assign(overlay.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '2147483647',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px',
    textAlign: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.90)',
    backdropFilter: 'blur(14px)',
    WebkitBackdropFilter: 'blur(14px)',
    color: '#F8FAFC',
    fontFamily:
      "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif",
  });

  const title = document.createElement('div');
  title.textContent = '调试保护已触发';
  Object.assign(title.style, {
    fontSize: '18px',
    fontWeight: '700',
    marginBottom: '8px',
  });

  const desc = document.createElement('div');
  desc.textContent = '检测到开发者工具调试中断，为保护题库版权与考试公平，请关闭控制台后继续使用。';
  Object.assign(desc.style, {
    fontSize: '13px',
    lineHeight: '1.6',
    maxWidth: '380px',
    color: '#CBD5E1',
  });

  overlay.appendChild(title);
  overlay.appendChild(desc);
  document.body.appendChild(overlay);
}

function hideShieldOverlay(): void {
  if (typeof document === 'undefined') return;
  const el = document.getElementById(SHIELD_ID);
  if (el) el.remove();
}

/**
 * 构建期会在 ksb-js-obfuscator 中将 `globalThis.__KSB_DBG_MARKER__ = 1`
 * 替换为真实 `debugger` 语句：
 * - 未开启 DevTools 时 <1ms 直接返回，绝不误报
 * - 开启 DevTools（Console / Network / Sources / Elements）后立即触发「已在调试器中暂停」并测出耗时
 */
function runDebuggerTrap(): number {
  const t0 = performance.now();
  try {
    (globalThis as Record<string, unknown>).__KSB_DBG_MARKER__ = 1;
  } catch {
    return 0;
  }
  return performance.now() - t0;
}

/**
 * 生产环境网页端反调试防护：
 * - 拦截 F12 / Ctrl+Shift+I/J/C / Ctrl+U 等快捷键
 * - 非输入/代码编辑器区域禁右键，保留 input/textarea/OJ 编辑器右键粘贴等正常操作
 * - 周期性触发真实 debugger 断电陷阱，配合耗时检测联动可逆遮罩，未开 DevTools 零误报
 */
export function initWebAntiDebug(): void {
  if (typeof window === 'undefined' || !import.meta.env.PROD) return;
  try {
    if (window.sessionStorage?.getItem('prismq_debug_bypass') === '1') {
      return;
    }
  } catch {
    // ignore storage restriction
  }

  if ((window as { PrismQNative?: unknown }).PrismQNative) return;
  if (/PrismQAndroid\//i.test(navigator.userAgent)) return;

  const noop = () => undefined;
  try {
    console.log = noop;
    console.debug = noop;
    console.info = noop;
  } catch {
    // ignore read-only console properties
  }

  window.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      const key = e.key.toUpperCase();
      const ctrlOrMeta = e.ctrlKey || e.metaKey;
      const isF12 = e.key === 'F12' || e.keyCode === 123;
      const isInspectShortcut =
        ctrlOrMeta && e.shiftKey && (key === 'I' || key === 'J' || key === 'C');
      const isViewSource = ctrlOrMeta && !e.shiftKey && key === 'U';

      if (isF12 || isInspectShortcut || isViewSource) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );

  window.addEventListener(
    'contextmenu',
    (e: MouseEvent) => {
      if (isEditableElement(e.target)) return;
      e.preventDefault();
    },
    true
  );

  let cleanStreak = 0;

  const tick = () => {
    if (document.visibilityState !== 'visible') return;
    const elapsed = runDebuggerTrap();
    if (elapsed > 80) {
      cleanStreak = 0;
      showShieldOverlay();
    } else if (document.getElementById(SHIELD_ID)) {
      cleanStreak += 1;
      if (cleanStreak >= 2) {
        hideShieldOverlay();
      }
    }
  };

  // 页面加载稍后立即布防一次，并每秒持续巡检；不借助任何外/内窗口差或 console getter，确保零误报
  const bootTimer = window.setTimeout(tick, 350);
  const timer = window.setInterval(tick, 1000);

  window.addEventListener(
    'beforeunload',
    () => {
      window.clearTimeout(bootTimer);
      window.clearInterval(timer);
    },
    { once: true }
  );
}
