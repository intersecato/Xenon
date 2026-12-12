// Persistent screen IDs (OBS-style) across Windows, Linux, and macOS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  readWindowsMonitors, attachScreenIds, listScreensWithIds, resolveScreenIndex,
} = require('../screens/screen-id.js');

const utf16Arr = (str) => Array.from(Buffer.from(str + '\0', 'utf16le')).reduce((out, _, i, b) => (i % 2 === 0 ? out.concat([b[i] | (b[i + 1] << 8)]) : out), []);

test('readWindowsMonitors maps GDI \\\\.\\DISPLAYx to hardware DeviceID and friendly label via koffi', () => {
  const map = readWindowsMonitors([{ name: 'DISPLAY1' }, { name: 'DISPLAY5' }], () => ({
    size: 840,
    fn: (dev, _num, dd) => {
      if (dev === '\\\\.\\DISPLAY1') {
        dd.DeviceID = utf16Arr(String.raw`MONITOR\GSM5B7F\{4d36e96e-e325-11ce-bfc1-08002be10318}\0001`);
        dd.DeviceString = utf16Arr('LG ULTRAGEAR');
        return 1;
      }
      if (dev === '\\\\.\\DISPLAY5') {
        dd.DeviceID = utf16Arr(String.raw`MONITOR\DELA1C2\{4d36e96e-e325-11ce-bfc1-08002be10318}\0002`);
        dd.DeviceString = utf16Arr('Generic PnP Monitor');
        return 1;
      }
      return 0;
    },
  }));
  assert.deepEqual(map.get('DISPLAY1'), {
    id: String.raw`MONITOR\GSM5B7F\{4d36e96e-e325-11ce-bfc1-08002be10318}\0001`,
    label: 'LG ULTRAGEAR',
  });
  assert.deepEqual(map.get('DISPLAY5'), {
    id: String.raw`MONITOR\DELA1C2\{4d36e96e-e325-11ce-bfc1-08002be10318}\0002`,
    label: 'Generic PnP Monitor',
  });
});

test('Windows persistent ID survives DISPLAY renumbering after reconnect', () => {
  const hwId = String.raw`MONITOR\GSM5B7F\{4d36e96e-e325-11ce-bfc1-08002be10318}\0001`;
  // Before reconnect: monitor is DISPLAY2 at index 1.
  const before = attachScreenIds([
    { index: 0, name: 'DISPLAY1', primary: true, width: 1920, height: 1080 },
    { index: 1, name: 'DISPLAY2', primary: false, width: 2560, height: 1440 },
  ], {
    platform: 'win32',
    winMap: new Map([['DISPLAY2', { id: hwId, label: 'LG ULTRAGEAR' }]]),
  });
  assert.equal(before[1].id, hwId);
  assert.equal(before[1].label, 'LG ULTRAGEAR (2560x1440)');

  // After reconnect: Windows renumbers it to DISPLAY5 at index 0.
  const after = attachScreenIds([
    { index: 0, name: 'DISPLAY5', primary: false, width: 2560, height: 1440 },
    { index: 1, name: 'DISPLAY1', primary: true, width: 1920, height: 1080 },
  ], {
    platform: 'win32',
    winMap: new Map([['DISPLAY5', { id: hwId, label: 'LG ULTRAGEAR' }]]),
  });
  assert.deepEqual(resolveScreenIndex(after, hwId), { ok: true, monitor: 0 });
});

test('Linux keeps xrandr connector name as persistent id', async () => {
  const screens = await listScreensWithIds({
    platform: 'linux',
    list: async () => [
      { index: 0, name: 'eDP-1', primary: true, width: 1920, height: 1080 },
      { index: 1, name: 'DP-1', primary: false, width: 2560, height: 1440 },
    ],
  });
  assert.equal(screens[1].id, 'DP-1');
  assert.equal(screens[1].label, 'DP-1 (2560x1440)');
  assert.deepEqual(resolveScreenIndex(screens, 'DP-1'), { ok: true, monitor: 1 });
});

test('macOS disambiguates duplicate display names by resolution', () => {
  const screens = attachScreenIds([
    { index: 0, name: 'Studio Display', primary: true, width: 5120, height: 2880 },
    { index: 1, name: 'Studio Display', primary: false, width: 2560, height: 1440 },
  ], { platform: 'darwin' });
  assert.equal(screens[0].id, 'Studio Display@5120x2880');
  assert.equal(screens[1].id, 'Studio Display@2560x1440');
  assert.deepEqual(resolveScreenIndex(screens, 'Studio Display@2560x1440'), { ok: true, monitor: 1 });
});

test('resolveScreenIndex handles active, main (no guessing), and disconnected monitor', () => {
  const list = [
    { index: 0, id: 'm0', name: 'DP-1', primary: false },
    { index: 1, id: 'm1', name: 'HDMI-1', primary: true },
  ];
  assert.deepEqual(resolveScreenIndex(list, undefined), { ok: true, monitor: undefined });
  assert.deepEqual(resolveScreenIndex(list, 'active'), { ok: true, monitor: undefined });
  assert.deepEqual(resolveScreenIndex(list, 'main'), { ok: true, monitor: 1 });
  // When no monitor is marked primary, "main" does not guess index 0.
  assert.deepEqual(resolveScreenIndex([{ index: 0, id: 'm0', primary: false }], 'main'), { ok: true, monitor: undefined });
  assert.deepEqual(resolveScreenIndex(list, 'missing-id'), { ok: false, error: 'no_monitor' });
});
