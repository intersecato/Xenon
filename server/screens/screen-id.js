'use strict';
// Persistent screen identifiers (OBS-style) that survive monitor reconnections
// and OS renumbering: hardware DeviceID on Windows (via koffi + user32.dll),
// connector output (DP-1, HDMI-1) on Linux, and display name (+ dimensions
// when duplicated) on macOS.

const { listScreens } = require('./list-screens.js');

let _enumDisplayDevices = null;
let _ddSize = 0;

function loadWinEnum() {
  if (_enumDisplayDevices) return { fn: _enumDisplayDevices, size: _ddSize };
  const koffi = require('koffi');
  const DD = koffi.struct('XN_DISPLAY_DEVICEW', {
    cb: 'uint32',
    DeviceName: koffi.array('uint16', 32),
    DeviceString: koffi.array('uint16', 128),
    StateFlags: 'uint32',
    DeviceID: koffi.array('uint16', 128),
    DeviceKey: koffi.array('uint16', 128),
  });
  _ddSize = koffi.sizeof(DD);
  _enumDisplayDevices = koffi.load('user32.dll').func(
    'int __stdcall EnumDisplayDevicesW(str16, uint32, _Inout_ XN_DISPLAY_DEVICEW *, uint32)',
  );
  return { fn: _enumDisplayDevices, size: _ddSize };
}

function readUtf16(arr) {
  if (!arr || !arr.length) return '';
  return Buffer.from(Uint16Array.from(arr).buffer).toString('utf16le').split('\0')[0].trim();
}

function normDisplayKey(dev) {
  return String(dev || '').replace(/^\\\\\.\\/, '').trim();
}

/**
 * Query Windows `EnumDisplayDevicesW` via koffi for each GDI display name.
 * @param {Array<{ name?: string }>} screens
 * @param {() => { fn: Function, size: number }} [loader]
 */
function readWindowsMonitors(screens, loader = loadWinEnum) {
  /** @type {Map<string, { id: string, label: string }>} */
  const map = new Map();
  let api;
  try { api = loader(); } catch { return map; }
  for (const s of screens || []) {
    const key = normDisplayKey(s && s.name);
    if (!key) continue;
    try {
      const dd = { cb: api.size };
      if (!api.fn('\\\\.\\' + key, 0, dd, 0)) continue;
      const id = readUtf16(dd.DeviceID);
      const label = readUtf16(dd.DeviceString);
      if (id) map.set(key, { id, label });
    } catch { /* skip unreadable display */ }
  }
  return map;
}

function formatLabel(base, s) {
  const name = String(base || s.name || '').trim() || `Display ${Number(s.index || 0) + 1}`;
  return s.width > 0 && s.height > 0 ? `${name} (${s.width}x${s.height})` : name;
}

function attachScreenIds(screens, { platform = process.platform, winMap = new Map() } = {}) {
  const list = Array.isArray(screens) ? screens : [];
  const nameCounts = new Map();
  for (const s of list) {
    const n = String((s && s.name) || '');
    nameCounts.set(n, (nameCounts.get(n) || 0) + 1);
  }
  return list.map((s) => {
    const name = String((s && s.name) || '');
    if (platform === 'win32') {
      const hw = winMap.get(normDisplayKey(name));
      const id = (hw && hw.id) || name;
      const friendly = hw && hw.label && !/^Generic PnP Monitor$/i.test(hw.label) ? hw.label : name;
      return { ...s, id, label: formatLabel(friendly, s) };
    }
    const dup = (nameCounts.get(name) || 0) > 1;
    const id = dup && s.width > 0 && s.height > 0 ? `${name}@${s.width}x${s.height}` : name;
    return { ...s, id, label: formatLabel(name, s) };
  });
}

async function listScreensWithIds({
  list = listScreens,
  readWin = readWindowsMonitors,
  platform = process.platform,
} = {}) {
  const screens = await list();
  const winMap = platform === 'win32' ? await Promise.resolve(readWin(screens)).catch(() => new Map()) : new Map();
  return attachScreenIds(screens, { platform, winMap });
}

/**
 * Resolve `'active'`, `'main'`, or a persistent screen id to a capture engine
 * monitor index. `'main'` never guesses when no screen is marked primary.
 * @param {Array<{ index: number, primary?: boolean, id?: string, name?: string }>} screens
 * @param {string | undefined} wanted
 * @returns {{ ok: true, monitor: number | undefined } | { ok: false, error: 'no_monitor' }}
 */
function resolveScreenIndex(screens, wanted) {
  const w = typeof wanted === 'string' ? wanted.trim() : '';
  if (!w || w === 'active') return { ok: true, monitor: undefined };
  const list = Array.isArray(screens) ? screens : [];
  if (w === 'main') {
    const primary = list.find((s) => s && s.primary === true);
    return { ok: true, monitor: primary ? primary.index : undefined };
  }
  const match = list.find((s) => s && (s.id === w || s.name === w));
  if (!match) return { ok: false, error: 'no_monitor' };
  return { ok: true, monitor: match.index };
}

module.exports = {
  readWindowsMonitors,
  attachScreenIds,
  listScreensWithIds,
  resolveScreenIndex,
};
