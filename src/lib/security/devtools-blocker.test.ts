import { describe, it, expect } from 'vitest';
import { DEVTOOLS_BLOCKER_SCRIPT } from './devtools-blocker';

describe('DevTools Blocker Script', () => {
  it('contains critical keyboard shortcut blocking (F12, Inspect, View Source)', () => {
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('F12');
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('contextmenu');
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('keydown');
    // Ctrl+Shift+I / J / C / K / E / S / M
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('73'); // 'I'
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('74'); // 'J'
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('67'); // 'C'
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('85'); // 'U'
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('83'); // 'S'
  });

  it('contains console suppression and freeze', () => {
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('window.console');
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('Object.freeze(window.console)');
  });

  it('contains active debugger trap and dimension detection', () => {
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('debugger');
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('outerWidth - window.innerWidth');
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('outerHeight - window.innerHeight');
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('setInterval');
  });

  it('contains security overlay elements', () => {
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('__devtools_guard_overlay__');
    expect(DEVTOOLS_BLOCKER_SCRIPT).toContain('Developer Tools Blocked');
  });
});
