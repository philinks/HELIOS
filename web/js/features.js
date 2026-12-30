import { t } from './i18n.js';
import { isPreviewValid, state } from './state.js';

export const TITLE_LIMIT = 160;

export function titleProblem({ mask_title: title, write_title_to_gds: write }) {
  if ([...title].length > TITLE_LIMIT || /[\p{C}\p{Z}]/u.test(title.replaceAll(' ', ''))) {
    return 'title.printable';
  }
  if (write && (!title.trim() || /[^\x20-\x7e]/.test(title))) return 'title.ascii';
  return null;
}

export function currentSpacing() {
  return !state.gestureActive && isPreviewValid() ? state.readback?.column_spacing : null;
}

export function diagnosticText(detail) {
  const code = detail?.code;
  if (code === 'COLUMN_GROWTH_CONFLICT') {
    const [first, second] = detail?.issues?.[0]?.ids ?? [];
    if (first && second) return t('columns.growthConflict', { first, second });
  }
  const key = 'diagnostic.' + code;
  const translated = code ? t(key) : '';
  const caption = translated !== key ? translated : '';
  const parts = [];
  if (code) parts.push('[' + code + ']');
  if (caption) parts.push(caption);
  const message = detail?.message;
  if (message && message !== caption) parts.push(message);
  if (detail?.field) parts.push(t('diagnostic.field', { field: detail.field }));
  if (detail?.hint) parts.push(detail.hint);
  if (detail?.ids?.length) parts.push(detail.ids.join(', '));
  return parts.join(' · ') || String(detail ?? '');
}

const EN = {
  "groups.merge": "Merge Horizontal",
  "groups.edit": "Edit Group",
  "groups.formCol": "Form Col",
  "groups.split": "Split Group",
  "groups.name": "Group name",
  "groups.defaultName": "Group",
  "groups.rebuildTitle": "Rebuild layout?",
  "groups.rebuildBody": "Auto Arrange will rebuild the layout and remove existing groups.",
  "groups.offsetX": "Local X (µm)",
  "groups.offsetY": "Local Y (µm)",
  "title.version": "+Ver",
  "title.default": "Default",
  "title.writeGds": "Write auxiliary GDS text",
  "title.focus": "Edit wafer title",
  "spacing.heading": "Column Spacing",
  "spacing.layers": "Clearance layers (layer/datatype)",
  "spacing.pending": "Run Preview to read spacing from GDS.",
  "spacing.empty": "No columns",
  "spacing.lower": "Lower chip",
  "spacing.upper": "Upper chip",
  "spacing.pitch": "Center pitch (µm)",
  "spacing.bbox": "Bbox gap (µm)",
  "spacing.clearance": "Same-X clearance (µm)",
  "spacing.csv": "Download spacing CSV",
  "spacing.empty_column": "Empty column",
  "spacing.single_member": "One chip in column",
  "spacing.no_layers_selected": "No measurement layers selected",
  "spacing.empty_layer_geometry": "Selected layers contain no area geometry for one or both chips",
  "spacing.no_common_x": "No common X interval",
  "spacing.invalidLayers": "Use layer/datatype pairs separated by commas.",
  "frame.layer": "Frame layer (layer/datatype)",
  "frame.check": "Check existing frame",
  "frame.four_sides": "Complete rectangular sides",
  "frame.closed_ring": "Closed rectangular ring",
  "frame.closed_path": "Closed rectangular path",
  "frame.incomplete": "Incomplete rectangular sides",
  "frame.unknown": "Unknown",
  "chip.source": "Source GDS",
  "groups.rigidColumn": "This column contains a group. Move the group or split it before compacting the column."
};

export function label(key) {
  const translated = t(key);
  return translated === key ? EN[key] ?? key : translated;
}

export function translateFeatures(root = document) {
  const attributes = [
    ['data-feature-label', 'featureLabel', 'textContent'],
    ['data-feature-title', 'featureTitle', 'title'],
    ['data-feature-aria-label', 'featureAriaLabel', 'aria-label'],
    ['data-feature-placeholder', 'featurePlaceholder', 'placeholder']
  ];
  for (const [dataAttribute, dataKey, target] of attributes) {
    for (const element of root.querySelectorAll(`[${dataAttribute}]`)) {
      const key = element.dataset[dataKey];
      if (!key) continue;
      if (target === 'aria-label') element.setAttribute(target, label(key));
      else element[target] = label(key);
    }
  }
}

export function parseLayers(value) {
  if (!value.trim()) return [];
  const pairs = value.trim().split(/\s*,\s*/).map(item => item.match(/^(\d{1,5})\s*\/\s*(\d{1,5})$/));
  if (pairs.length > 256 || pairs.some(pair => !pair || +pair[1] > 65535 || +pair[2] > 65535)) return null;
  return pairs.map(pair => [+pair[1], +pair[2]]);
}

const spacingFields = ['lower_chip_id', 'upper_chip_id', 'center_pitch_um', 'bbox_gap_um', 'same_x_clearance_um'];

export function renderSpacing(report) {
  const host = document.getElementById('columnSpacingReport');
  const button = document.getElementById('btnColumnSpacingCsv');
  if (!host || !button) return;
  host.replaceChildren();
  button.disabled = !report?.columns.length;
  if (!report?.columns.length) {
    host.textContent = label(report ? 'spacing.empty' : 'spacing.pending');
    return;
  }
  for (const col of report.columns) {
    const heading = document.createElement('h3');
    heading.textContent = col.name;
    host.append(heading);
    if (col.reason) {
      const detail = document.createElement('p');
      detail.textContent = label('spacing.' + col.reason);
      host.append(detail);
      continue;
    }
    for (const row of col.pairs) {
      const list = document.createElement('dl');
      list.className = 'spacing-pair';
      spacingFields.forEach((key, i) => {
        const field = document.createElement('dt');
        const value = document.createElement('dd');
        field.textContent = label('spacing.' + ['lower', 'upper', 'pitch', 'bbox', 'clearance'][i]);
        const current = row[key];
        value.textContent = typeof current === 'number' ? String(Number(current.toPrecision(12)))
          : current ?? (row.reason ? label('spacing.' + row.reason) : '—');
        list.append(field, value);
      });
      host.append(list);
    }
  }
}

export function downloadSpacing(report) {
  if (!report?.columns.length) return;
  const rows = [['col_id', 'column', ...spacingFields, 'reason']];
  for (const col of report.columns) {
    for (const row of col.pairs.length ? col.pairs : [{}]) {
      rows.push([col.col_id, col.name, ...spacingFields.map(key => row[key]), row.reason ?? col.reason]);
    }
  }
  const csv = rows.map(row => row.map(value => {
    const safe = typeof value === 'string' && /^[\t\r\n]|^\s*[=+@\-]/.test(value) ? "'" + value : value ?? '';
    return '"' + String(safe).replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv + '\r\n'], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'column_spacing.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
