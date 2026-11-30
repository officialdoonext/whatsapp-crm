'use client';

import { useEffect, useState } from 'react';

/**
 * DevToolsBlocker Client Component
 *
 * When NEXT_PUBLIC_BLOCK_DEVTOOLS is set to 'true', this component enforces:
 * - Disabling of Context Menu (Right Click)
 * - Interception of F12, Ctrl+Shift+I/J/C/K/E/S/M, Ctrl+U, Ctrl+S
 * - Docked and detached DevTools detection
 * - Anti-debugger loop trap
 * - Blocker full-screen modal
 */
export function DevToolsBlocker() {
  const isEnabled =
    process.env.NEXT_PUBLIC_BLOCK_DEVTOOLS === 'true' ||
    process.env.NEXT_PUBLIC_DISABLE_DEVTOOLS === 'true';

  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (!isEnabled) return;

    // 1. Context menu suppression
    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      return false;
    };

    // 2. Keyboard shortcut suppression
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F12' || e.keyCode === 123 || e.key === 'F7' || e.keyCode === 118) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      }

      const isCtrlOrMeta = e.ctrlKey || e.metaKey;

      if (isCtrlOrMeta && e.shiftKey) {
        const key = (e.key || '').toUpperCase();
        const code = e.keyCode || e.which;
        if (
          key === 'I' || code === 73 ||
          key === 'J' || code === 74 ||
          key === 'C' || code === 67 ||
          key === 'K' || code === 75 ||
          key === 'E' || code === 69 ||
          key === 'S' || code === 83 ||
          key === 'M' || code === 77
        ) {
          e.preventDefault();
          e.stopPropagation();
          return false;
        }
      }

      if (isCtrlOrMeta && ((e.key || '').toUpperCase() === 'U' || e.keyCode === 85)) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      }

      if (isCtrlOrMeta && ((e.key || '').toUpperCase() === 'S' || e.keyCode === 83)) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      }
    };

    window.addEventListener('contextmenu', handleContextMenu, true);
    window.addEventListener('keydown', handleKeyDown, true);

    // 3. DevTools detection loop
    const checkInterval = setInterval(() => {
      const threshold = 160;
      const widthDiff = window.outerWidth - window.innerWidth > threshold;
      const heightDiff = window.outerHeight - window.innerHeight > threshold;

      if (widthDiff || heightDiff) {
        setBlocked(true);
        return;
      }

      const start = performance.now();
      try {
        (function () {}).constructor('debugger')();
      } catch {
        try {
          debugger;
        } catch {
          // ignore
        }
      }
      const end = performance.now();

      if (end - start > 100) {
        setBlocked(true);
        // Trap the execution
        try {
          (function () {}).constructor('debugger')();
        } catch {
          // ignore
        }
      }
    }, 500);

    return () => {
      window.removeEventListener('contextmenu', handleContextMenu, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      clearInterval(checkInterval);
    };
  }, [isEnabled]);

  if (!isEnabled || !blocked) {
    return null;
  }

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      className="fixed inset-0 z-[2147483647] flex flex-col items-center justify-center bg-slate-950 p-6 text-center text-slate-100 backdrop-blur-xl"
    >
      <div className="max-w-md rounded-xl border border-red-600 bg-slate-900 p-8 shadow-2xl">
        <div className="mb-4 text-4xl">⚠️</div>
        <h2 className="mb-3 text-xl font-bold text-red-500">Developer Tools Prohibited</h2>
        <p className="mb-6 text-sm text-slate-400 leading-relaxed">
          Access to developer tools, code inspection, and source viewing is strictly disabled for security.
          Please close developer tools to resume using the application.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-lg bg-red-600 px-5 py-2.5 text-sm font-semibold text-white shadow-md transition hover:bg-red-700 focus:outline-none"
        >
          Reload Page
        </button>
      </div>
    </div>
  );
}
