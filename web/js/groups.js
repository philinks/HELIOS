// Rigid assembly poses are derived from one origin plus integer quarter turns.
import { chipBbox, normalizeRot } from './geometry.js';

export function quarterTurn(x, y, rot) {
  return [[x, y], [-y, x], [-x, -y], [y, -x]][normalizeRot(rot)];
}

export function groupFor(plan, chipId) {
  return plan.groups.find(group => group.members.some(member => member.chip_id === chipId));
}

export function expandSelection(plan, ids) {
  const result = new Set(ids);
  for (const group of plan.groups) {
    if (group.members.some(member => ids.has(member.chip_id))) {
      for (const member of group.members) result.add(member.chip_id);
    }
  }
  return result;
}

export function applyGroupPose(plan, group, chips = new Map(plan.chips.map(chip => [chip.id, chip]))) {
  for (const member of group.members) {
    const chip = chips.get(member.chip_id);
    const [dx, dy] = quarterTurn(member.dx_um, member.dy_um, group.rot);
    chip.x = group.x_um + dx;
    chip.y = group.y_um + dy;
    chip.rot = normalizeRot(group.rot + member.rot);
  }
}

export function reconcileGroups(plan, catalogMap) {
  if (!plan.groups.length) return;
  const chips = new Map(plan.chips.map(chip => [chip.id, chip]));
  for (const group of plan.groups) {
    const members = group.members.map(member => chips.get(member.chip_id));
    const anchor = members[0];
    const [dx, dy] = quarterTurn(group.members[0].dx_um, group.members[0].dy_um, group.rot);
    if (Math.abs(anchor.x - (group.x_um + dx)) > 1e-8) group.x_um = anchor.x - dx;
    if (Math.abs(anchor.y - (group.y_um + dy)) > 1e-8) group.y_um = anchor.y - dy;
    applyGroupPose(plan, group, chips);
    const owner = plan.col_boxes.find(col => members.every(chip => {
      const [x0, y0, x1, y1] = chipBbox(chip, catalogMap);
      return x0 >= col.x0 - 1e-8 && x1 <= col.x1 + 1e-8 && y0 >= col.y0 - 1e-8 && y1 <= col.y1 + 1e-8;
    }));
    for (const chip of members) chip.col_id = owner?.id ?? null;
  }
}
