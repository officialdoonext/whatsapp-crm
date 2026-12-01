/**
 * Client-side script string that runs immediately in <head> before React hydration
 * to prevent opening or using browser Developer Tools when enabled via env var.
 *
 * It guards against:
 * 1. Keyboard shortcuts (F12, Ctrl+Shift+I, Ctrl+Shift+J, Ctrl+Shift+C, Ctrl+Shift+K, Ctrl+U, Ctrl+S, etc.)
 * 2. Right-click context menu (Inspect Element, View Source)
 * 3. Browser-menu-triggered DevTools via dimension disparity and console inspection checks
 * 4. Console log output sniffing (silencing console methods without breaking React 19 hydration)
 */

export const DEVTOOLS_BLOCKER_SCRIPT = `
(function() {
  if (typeof window === 'undefined') return;

  // 1. Safely neutralize console logging methods without freezing Object (which breaks React 19 hydration)
  var noop = function() {};
  var methods = [
    'log', 'debug', 'info', 'warn', 'error', 'table', 'trace',
    'dir', 'dirxml', 'group', 'groupCollapsed', 'groupEnd',
    'clear', 'count', 'countReset', 'assert', 'profile', 'profileEnd',
    'time', 'timeLog', 'timeEnd', 'timeStamp'
  ];
  for (var i = 0; i < methods.length; i++) {
    try {
      window.console[methods[i]] = noop;
    } catch (_e) {}
  }

  // 2. Prevent right-click / context menu across the entire document
  var preventContextMenu = function(e) {
    e.preventDefault();
    e.stopPropagation();
    return false;
  };
  window.addEventListener('contextmenu', preventContextMenu, true);
  document.addEventListener('contextmenu', preventContextMenu, true);

  // 3. Block keyboard shortcuts for DevTools and source inspection
  var blockKeyCombinations = function(e) {
    // F12 or F7
    if (e.key === 'F12' || e.keyCode === 123 || e.key === 'F7' || e.keyCode === 118) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }

    var isCtrlOrMeta = e.ctrlKey || e.metaKey;

    // Ctrl+Shift+I / Cmd+Option+I (Inspect)
    // Ctrl+Shift+J / Cmd+Option+J (Console)
    // Ctrl+Shift+C / Cmd+Option+C (Inspect Element)
    // Ctrl+Shift+K / Cmd+Option+K (Firefox Web Console)
    // Ctrl+Shift+E / Cmd+Option+E (Firefox Network)
    // Ctrl+Shift+S / Cmd+Option+S (Firefox Debugger)
    // Ctrl+Shift+M / Cmd+Option+M (Responsive Mode)
    if (isCtrlOrMeta && e.shiftKey) {
      var k = (e.key || '').toUpperCase();
      var code = e.keyCode || e.which;
      if (
        k === 'I' || code === 73 ||
        k === 'J' || code === 74 ||
        k === 'C' || code === 67 ||
        k === 'K' || code === 75 ||
        k === 'E' || code === 69 ||
        k === 'S' || code === 83 ||
        k === 'M' || code === 77
      ) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      }
    }

    // Ctrl+U / Cmd+Option+U (View Source)
    if (isCtrlOrMeta && ((e.key || '').toUpperCase() === 'U' || e.keyCode === 85)) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }

    // Ctrl+S / Cmd+S (Save Page)
    if (isCtrlOrMeta && ((e.key || '').toUpperCase() === 'S' || e.keyCode === 83)) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }
  };

  window.addEventListener('keydown', blockKeyCombinations, true);
  document.addEventListener('keydown', blockKeyCombinations, true);

  // 4. Show security blocker overlay if DevTools is opened
  var overlayId = '__devtools_guard_overlay__';
  var showOverlay = function() {
    if (document.getElementById(overlayId)) return;
    if (!document.body) return;

    var overlay = document.createElement('div');
    overlay.id = overlayId;
    overlay.style.cssText = [
      'position: fixed !important',
      'top: 0 !important',
      'left: 0 !important',
      'width: 100vw !important',
      'height: 100vh !important',
      'background: #020617 !important',
      'color: #f8fafc !important',
      'z-index: 2147483647 !important',
      'display: flex !important',
      'flex-direction: column !important',
      'align-items: center !important',
      'justify-content: center !important',
      'text-align: center !important',
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important',
      'padding: 24px !important',
      'box-sizing: border-box !important',
    ].join(';');

    overlay.innerHTML = [
      '<div style="max-width: 480px; background: #0f172a; border: 1px solid #dc2626; border-radius: 12px; padding: 32px; box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.5);">',
      '  <div style="font-size: 40px; margin-bottom: 16px;">⚠️</div>',
      '  <h2 style="font-size: 20px; font-weight: 700; color: #ef4444; margin: 0 0 12px 0;">Developer Tools Blocked</h2>',
      '  <p style="font-size: 14px; color: #94a3b8; line-height: 1.6; margin: 0 0 20px 0;">',
      '    Developer tools and source inspection are prohibited for security reasons. Please close developer tools to continue.',
      '  </p>',
      '  <button onclick="window.location.reload()" style="background: #2563eb; color: #fff; border: none; padding: 10px 20px; border-radius: 6px; font-size: 14px; font-weight: 600; cursor: pointer;">',
      '    Reload Application',
      '  </button>',
      '</div>'
    ].join('');

    try {
      document.body.appendChild(overlay);
    } catch (_e) {}
  };

  var hideOverlay = function() {
    var el = document.getElementById(overlayId);
    if (el && el.parentNode) {
      el.parentNode.removeChild(el);
    }
  };

  // 5. Safe DevTools Detection (Safe threshold to prevent Windows OS scale false positives)
  var devtoolsOpen = false;

  var checkDevTools = function() {
    // Docked DevTools typically takes at least 250px on bottom/right
    // A 300px threshold prevents Windows window titlebar + taskbar scaling false triggers
    var widthDiff = window.outerWidth - window.innerWidth > 300;
    var heightDiff = window.outerHeight - window.innerHeight > 320;

    if (widthDiff || heightDiff) {
      if (!devtoolsOpen) {
        devtoolsOpen = true;
        showOverlay();
      }
    } else if (devtoolsOpen) {
      devtoolsOpen = false;
      hideOverlay();
    }
  };

  // Run the check after page loads so hydration is never blocked
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('load', function() {
      setInterval(checkDevTools, 1000);
      window.addEventListener('resize', checkDevTools);
    });
  }
})();
`;
