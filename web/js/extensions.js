// Explicit, local, trusted frontend extension registry (apiVersion: 1).
// Never auto-executes code from GDS, workspace files, or remote URLs.
// Isolates optional panels, commands, canvas overlays, state, and bilingual i18n bundles.

import { applyI18n, registerI18nBundle, unregisterI18nBundle } from './i18n.js';

export const EXTENSION_API_VERSION = 1;

const modules = new Map();
const commands = new Map();
const changeListeners = new Set();

function notifyRegistryChange() {
  for (const fn of changeListeners) {
    try {
      fn();
    } catch (err) {
      console.error('[WaferStudioExtensions] listener error:', err);
    }
  }
}

export function onExtensionsChange(fn) {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

/**
 * Register a local UI extension module explicitly.
 * @param {object} descriptor
 * @param {string} descriptor.id - Unique module identifier (lowercase alphanumeric, dashes, underscores)
 * @param {number} [descriptor.apiVersion=1]
 * @param {string} [descriptor.version='0.1.0']
 * @param {string[]} [descriptor.dependencies=[]]
 * @param {{en?: Record<string,string>, zh?: Record<string,string>}} [descriptor.i18n]
 * @param {string} [descriptor.mountSlot='inspector']
 * @param {(container: HTMLElement, ctx: object) => (void | (() => void))} [descriptor.mountPanel]
 * @param {Record<string, Function>} [descriptor.commands]
 * @param {(ctx2d: CanvasRenderingContext2D, scene: object) => void} [descriptor.drawOverlay]
 * @param {(state: object) => void} [descriptor.onStateChange]
 * @param {() => void} [descriptor.unmount]
 */
export function registerExtension(descriptor, runtimeCtx = null) {
  if (!descriptor || typeof descriptor !== 'object') {
    throw new Error('Extension descriptor must be an object.');
  }
  const id = String(descriptor.id || '').trim();
  if (!/^[a-z0-9][a-z0-9_-]{1,47}$/.test(id)) {
    throw new Error(`Invalid extension id "${id}".`);
  }
  const apiVersion = descriptor.apiVersion ?? EXTENSION_API_VERSION;
  if (apiVersion !== EXTENSION_API_VERSION) {
    throw new Error(`Extension "${id}" targets apiVersion ${apiVersion}, expected ${EXTENSION_API_VERSION}.`);
  }
  if (modules.has(id)) {
    throw new Error(`Extension "${id}" is already registered.`);
  }
  const deps = Array.isArray(descriptor.dependencies) ? descriptor.dependencies : [];
  for (const dep of deps) {
    if (!modules.has(dep)) {
      throw new Error(`Extension "${id}" missing dependency "${dep}".`);
    }
  }

  if (descriptor.i18n) {
    registerI18nBundle(id, descriptor.i18n);
  }

  const registeredCmds = [];
  if (descriptor.commands && typeof descriptor.commands === 'object') {
    for (const [cmdName, fn] of Object.entries(descriptor.commands)) {
      if (typeof fn !== 'function') continue;
      const fullCmd = `${id}.${cmdName}`;
      commands.set(fullCmd, fn);
      registeredCmds.push(fullCmd);
    }
  }

  let mountedHost = null;
  let mountCleanup = null;
  if (typeof descriptor.mountPanel === 'function' && typeof document !== 'undefined') {
    const slot = descriptor.mountSlot || 'inspector';
    const parent = document.querySelector(`[data-extension-slot="${slot}"]`) || document.querySelector('.inspector');
    if (parent) {
      mountedHost = document.createElement('div');
      mountedHost.dataset.extensionId = id;
      mountedHost.className = 'extension-host';
      parent.appendChild(mountedHost);
      mountCleanup = descriptor.mountPanel(mountedHost, runtimeCtx || {}) || null;
      applyI18n(mountedHost);
    }
  }

  const record = {
    id,
    apiVersion,
    version: String(descriptor.version || '0.1.0'),
    dependencies: deps,
    mountSlot: descriptor.mountSlot || 'inspector',
    enabled: descriptor.enabled !== false,
    provides: [
      descriptor.mountPanel ? 'panel' : null,
      registeredCmds.length ? 'commands' : null,
      typeof descriptor.drawOverlay === 'function' ? 'canvas-overlay' : null,
      descriptor.i18n ? 'i18n' : null
    ].filter(Boolean),
    commands: registeredCmds,
    drawOverlay: typeof descriptor.drawOverlay === 'function' ? descriptor.drawOverlay : null,
    onStateChange: typeof descriptor.onStateChange === 'function' ? descriptor.onStateChange : null,
    unmount: typeof descriptor.unmount === 'function' ? descriptor.unmount : null,
    mountCleanup,
    mountedHost
  };

  modules.set(id, record);
  notifyRegistryChange();
  return { id, apiVersion, enabled: record.enabled, provides: record.provides };
}

export function unregisterExtension(id) {
  const record = modules.get(id);
  if (!record) return false;
  // Prevent removing a module if another registered extension depends on it
  for (const other of modules.values()) {
    if (other.id !== id && other.dependencies.includes(id)) {
      throw new Error(`Cannot unregister "${id}": depended on by "${other.id}".`);
    }
  }
  try {
    if (typeof record.mountCleanup === 'function') record.mountCleanup();
    if (typeof record.unmount === 'function') record.unmount();
  } finally {
    if (record.mountedHost && record.mountedHost.parentNode) {
      record.mountedHost.parentNode.removeChild(record.mountedHost);
    }
    for (const cmd of record.commands) commands.delete(cmd);
    unregisterI18nBundle(id);
    modules.delete(id);
    notifyRegistryChange();
  }
  return true;
}

export function setExtensionEnabled(id, enabled) {
  const record = modules.get(id);
  if (!record) return false;
  record.enabled = Boolean(enabled);
  if (record.mountedHost) {
    record.mountedHost.hidden = !record.enabled;
  }
  notifyRegistryChange();
  return true;
}

export function listExtensions() {
  return [...modules.values()].map((m) => ({
    id: m.id,
    apiVersion: m.apiVersion,
    version: m.version,
    enabled: m.enabled,
    dependencies: [...m.dependencies],
    mountSlot: m.mountSlot,
    provides: [...m.provides],
    commands: [...m.commands]
  }));
}

export function runExtensionCommand(fullName, ...args) {
  const fn = commands.get(fullName);
  if (!fn) throw new Error(`Unknown extension command "${fullName}".`);
  return fn(...args);
}

export function drawExtensionOverlays(ctx2d, scene) {
  for (const mod of modules.values()) {
    if (!mod.enabled || !mod.drawOverlay) continue;
    try {
      ctx2d.save();
      mod.drawOverlay(ctx2d, scene);
    } catch (err) {
      console.error(`[WaferStudioExtensions] overlay error in ${mod.id}:`, err);
    } finally {
      ctx2d.restore();
    }
  }
}

export function notifyExtensionsStateChange(snapshot) {
  for (const mod of modules.values()) {
    if (!mod.enabled || !mod.onStateChange) continue;
    try {
      mod.onStateChange(snapshot);
    } catch (err) {
      console.error(`[WaferStudioExtensions] state error in ${mod.id}:`, err);
    }
  }
}
