// HELIOS loopback API client.
// Session token is kept strictly in memory (never logged, stored, or exposed to DOM).

let sessionToken = '';
export const presetKey = new URLSearchParams(location.search).get('preset') || '';
const request = (url, init) => fetch(presetKey ? url + '?preset=' + encodeURIComponent(presetKey) : url, init);

export async function openPreset(preset) {
  const response = await request('/api/preset', {
    method: 'POST', headers: authHeaders({'Content-Type':'application/json'}),
    body: JSON.stringify({preset})
  });
  return parseJsonResponse(response);
}

export class ApiError extends Error {
  constructor(status, message, data = null) {
    super(message || `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = data?.code || null;
    this.field = data?.field || null;
    this.hint = data?.hint || null;
    this.issues = Array.isArray(data?.issues) ? data.issues : null;
    this.data = data;
  }
}

export function setSessionToken(token) {
  if (typeof token === 'string' && token.length > 0) {
    sessionToken = token;
  }
}

export function hasSessionToken() {
  return sessionToken.length > 0;
}

async function parseJsonResponse(response) {
  let data = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!response.ok) {
    const errMsg = typeof data?.error === 'string'
      ? data.error
      : data?.error?.message || response.statusText || `HTTP ${response.status}`;
    throw new ApiError(response.status, errMsg, data);
  }
  if (data && typeof data.token === 'string' && data.token) {
    setSessionToken(data.token);
  }
  return data;
}

function authHeaders(extra = {}) {
  const headers = { ...extra };
  if (sessionToken) {
    headers['X-Wafer-Token'] = sessionToken;
  }
  return headers;
}

export async function apiInit() {
  const res = await request('/api/init', { method: 'GET', cache: 'no-store' });
  return parseJsonResponse(res);
}

// UI preferences belong to the installation, so this request is independent of the preset.
export async function apiSetTheme(theme) {
  const res = await fetch('/api/ui/theme', {
    method: 'POST',
    keepalive: true,
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ theme })
  });
  return parseJsonResponse(res);
}

export async function apiProfiles() {
  const res = await request('/api/profiles', { method: 'GET', cache: 'no-store' });
  return parseJsonResponse(res);
}

export async function apiModulesList() {
  const res = await request('/api/modules', { method: 'GET', cache: 'no-store' });
  return parseJsonResponse(res);
}

export async function apiModulesRun({ id, plan, base_sha256 }) {
  const res = await request('/api/modules/run', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ id, plan, base_sha256 })
  });
  return parseJsonResponse(res);
}

export async function apiImport(files) {
  const form = new FormData();
  for (const file of files) {
    form.append('files', file, file.name);
  }
  const res = await request('/api/import', {
    method: 'POST',
    headers: authHeaders(),
    body: form
  });
  return parseJsonResponse(res);
}

export async function apiDemo(silicon = false) {
  const res = await request(silicon ? '/api/demo-silicon' : '/api/demo', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({})
  });
  return parseJsonResponse(res);
}

export async function apiRescanInputs() {
  const res = await request('/api/rescan_inputs', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({})
  });
  return parseJsonResponse(res);
}

export async function apiPlanArrange({ plan, base_sha256, mode, confirm_rebuild_groups }) {
  const res = await request('/api/plan/arrange', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ plan, base_sha256, mode, confirm_rebuild_groups })
  });
  return parseJsonResponse(res);
}

export async function apiPlanCheck({ plan, base_sha256 }) {
  const res = await request('/api/plan/check', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ plan, base_sha256 })
  });
  return parseJsonResponse(res);
}

export async function apiPlanSave({ plan, base_sha256 }) {
  const res = await request('/api/plan/save', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ plan, base_sha256 })
  });
  return parseJsonResponse(res);
}

export async function apiPlanPreview({ plan, base_sha256 }) {
  const res = await request('/api/plan/preview', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ plan, base_sha256 })
  });
  return parseJsonResponse(res);
}

export async function apiPlanExport({ plan, base_sha256, preview_sha256 }) {
  const res = await request('/api/plan/export', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ plan, base_sha256, preview_sha256 })
  });
  return parseJsonResponse(res);
}

export async function apiDesktopArtifact(action, exportId, name) {
  const res = await request('/api/desktop/artifact', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ action, export_id: exportId, name })
  });
  return parseJsonResponse(res);
}

export async function apiGroup(payload) {
  return featureRequest('/api/group', payload);
}

export async function apiFrameCheck(payload) {
  return featureRequest('/api/frame-check', payload);
}

async function featureRequest(path, payload) {
  const res = await request(path, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res);
}
