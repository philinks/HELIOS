"""Persistent rigid placements and plan-only group operations."""

from math import hypot, isclose, sqrt
from uuid import uuid4

from .model import ValidationError, number, object_value, records, source_hash, source_key, text


def rotation(value):
    if type(value) is not int or value not in range(4):
        raise ValidationError("Group rotation must be 0–3 counterclockwise quarter turns.", field="groups.rot")
    return value


def turn(x, y, rot):
    return ((x, y), (-y, x), (-x, -y), (y, -x))[rot]


def world(group, member):
    dx, dy = turn(member["dx_um"], member["dy_um"], group["rot"])
    return group["x_um"] + dx, group["y_um"] + dy, (group["rot"] + member["rot"]) % 4


def validate_groups(value, chips):
    by_id = {chip["id"]: chip for chip in chips}
    claimed = set()
    groups = []
    for row in records(value, "groups"):
        group = dict(id=row["id"], name=text(row.get("name"), "group name", empty=False),
                     x_um=number(row.get("x_um"), "group x (µm)"), y_um=number(row.get("y_um"), "group y (µm)"),
                     rot=rotation(row.get("rot")), members=[])
        members = row.get("members")
        if not isinstance(members, list) or not 2 <= len(members) <= len(chips):
            raise ValidationError("A layout group needs at least two chips.", field="groups.members")
        for entry in members:
            entry = object_value(entry, "group member")
            chip_id = text(entry.get("chip_id"), "chip_id", empty=False)
            member = dict(chip_id=chip_id, raw_source=source_key(entry.get("raw_source")),
                          source_sha256=source_hash(entry.get("source_sha256")),
                          dx_um=number(entry.get("dx_um"), "local X (µm)"),
                          dy_um=number(entry.get("dy_um"), "local Y (µm)"), rot=rotation(entry.get("rot")))
            chip = by_id.get(chip_id)
            if chip is None or chip_id in claimed or any(chip[key] != member[key]
                                                       for key in ("raw_source", "source_sha256")):
                raise ValidationError(f"Invalid group member source or chip ID: {member['raw_source']} ({chip_id}).",
                                      field="groups.members")
            x, y, rot = world(group, member)
            if (rot != chip["rot"] or not isclose(x, chip["x"], abs_tol=1e-8, rel_tol=0)
                    or not isclose(y, chip["y"], abs_tol=1e-8, rel_tol=0)):
                raise ValidationError(f"Group transform differs for {chip_id}.", field="groups.members")
            claimed.add(chip_id)
            group["members"].append(member)
        if len({by_id[m["chip_id"]]["col_id"] for m in group["members"]}) > 1:
            raise ValidationError("Members of a group must share the same column assignment.", field="groups.members")
        groups.append(group)
    return groups


def _gap_shift(first, second, clearance, pushed, gap, grid, preserve_existing=False):
    horizontal = clearance - pushed
    if horizontal >= gap + grid:
        return 0
    vertical = max(0, first[1] - second[3], second[1] - first[3])
    # Both centers may snap independently. common_grid includes the nominal
    # grid, so their relative rounding error is bounded by one nominal step.
    safe_vertical = max(0, vertical - grid)
    if safe_vertical >= gap:
        return 0
    needed = sqrt(gap * gap - safe_vertical * safe_vertical) + grid
    if preserve_existing and hypot(max(0, clearance), vertical) < gap:
        needed = min(needed, clearance)
    return max(0, needed - horizontal)


def _chip_body(chip, sources):
    from .geometry import shift

    source = sources.get((chip["raw_source"], chip["source_sha256"]))
    if source is None:
        return None
    w, h = source["w"], source["h"]
    if chip["rot"] % 2:
        w, h = h, w
    return shift((-w / 2, -h / 2, w / 2, h / 2), chip["x"], chip["y"])


def _grid_envelope(box, grid, margin):
    from .geometry import EPS

    aligned = (round(edge / grid) * grid for edge in box)
    return tuple(snapped if abs(edge - snapped) <= EPS else edge + (-margin if axis < 2 else margin)
                 for axis, (edge, snapped) in enumerate(zip(box, aligned)))


def _clearance(first, second):
    dx = max(first[0] - second[2], second[0] - first[2])
    dy = max(first[1] - second[3], second[1] - first[3])
    return max(dx, dy) if dx < 0 and dy < 0 else hypot(max(0, dx), max(0, dy))


def _check_column_shift(chips, before, moved, sources, gap, grid):
    from .geometry import EPS, issue

    if not moved:
        return
    after = {cid: box for cid, chip in chips.items() if (box := _chip_body(chip, sources)) is not None}
    outer = {cid: _grid_envelope(box, grid, grid / 2) for cid, box in after.items()}
    by_left = sorted(outer.items(), key=lambda item: item[1][0])
    for cid in sorted(moved & outer.keys()):
        a = outer[cid]
        for peer, b in by_left:
            if b[0] > a[2] + gap:
                break
            if peer == cid or (peer in moved and peer < cid) or b[2] < a[0] - gap:
                continue
            new = _clearance(a, b)
            if new >= gap - EPS:
                continue
            old_a, old_b = before[cid], before[peer]
            best_old = _clearance(_grid_envelope(old_a, grid, -grid / 2), _grid_envelope(old_b, grid, -grid / 2))
            limit = 0 if new < -EPS else gap
            # A pre-existing violation can stay in place or improve. Compare
            # raw extents for the latter case to avoid treating grid phase
            # changes during a rigid translation as worsening the old issue.
            if best_old < limit - EPS and _clearance(after[cid], after[peer]) >= _clearance(old_a, old_b) - EPS:
                continue
            code = "OVERLAP" if new < -EPS else "GAP"
            message = "Automatic column growth would leave these dies too close."
            hint = "Move the obstructing die or leave more space beside the column and retry."
            raise ValidationError(message, code="COLUMN_GROWTH_CONFLICT", field="col_boxes", hint=hint,
                                  issues=[issue(code, [cid, peer], message, "col_boxes", hint)])


def grow_column(plan, column, box, sources):
    from .geometry import EPS, NOMINAL_DBU

    axes = ("x0", "y0", "x1", "y1")
    ordered = sorted(plan["col_boxes"], key=lambda item: item["x0"])
    old_x = column["x0"], column["x1"]
    grid = float(NOMINAL_DBU)
    for i, (axis, value) in enumerate(zip(axes, box)):
        current = column[axis]
        if i < 2 and value < current - EPS:
            column[axis] = value - grid
        if i >= 2 and value > current + EPS:
            column[axis] = value + grid
    if old_x == (column["x0"], column["x1"]):
        return

    assignments = {}
    bodies = {}
    before = {}
    moved = set()
    gap = plan["wafer"]["gap_um"]
    chips = {chip["id"]: chip for chip in plan["chips"]}
    for cid, chip in chips.items():
        assignments.setdefault(chip["col_id"], []).append(chip)
        body = _chip_body(chip, sources)
        if body is None:
            continue
        before[cid] = body
        if gap > 0 and chip["col_id"] is not None:
            bodies.setdefault(chip["col_id"], []).append(body)

    groups_by_anchor = {group["members"][0]["chip_id"]: group for group in plan["groups"]}
    position = ordered.index(column)
    for direction in (-1, 1):
        rightward = direction > 0
        old_edge = old_x[1] if rightward else -old_x[0]
        new_edge = column["x1"] if rightward else -column["x0"]
        if new_edge <= old_edge:
            continue

        def front(bounds):
            return bounds[2] if rightward else -bounds[0]

        def back(bounds):
            return bounds[0] if rightward else -bounds[2]

        protruding = [bounds for bounds in bodies.get(column["id"], ()) if front(bounds) > old_edge + EPS]
        shifted = []
        previous = column
        stop = len(ordered) if rightward else -1
        for index in range(position + direction, stop, direction):
            adjacent = ordered[index]
            edge = adjacent["x0"] if rightward else -adjacent["x1"]
            distance = 0
            if previous is not None:
                frame = previous["x1"] if rightward else -previous["x0"]
                distance = max(0, frame - edge)

            adjacent_bodies = bodies.get(adjacent["id"], ())
            nearby = [a for a in protruding if front(a) + gap + grid > edge]
            nearby_shifted = [(a, delta) for a, delta in shifted if front(a) + delta + gap + grid > edge]
            for b in adjacent_bodies:
                # Manual overhang remains relative to its column. Report it
                # through the usual layout checks instead of pushing it clear.
                if back(b) < edge - EPS:
                    continue
                for a in nearby:
                    distance = max(distance, _gap_shift(a, b, back(b) - front(a), 0, gap, grid))
                for a, delta in nearby_shifted:
                    distance = max(distance, _gap_shift(a, b, back(b) - front(a), delta, gap, grid, True))

            if distance <= EPS:
                previous = None
                if gap == 0:
                    break
                continue

            dx = direction * distance
            adjacent["x0"] += dx
            adjacent["x1"] += dx
            for chip in assignments.get(adjacent["id"], ()):
                chip["x"] += dx
                moved.add(chip["id"])
            for chip in assignments.get(adjacent["id"], ()):
                group = groups_by_anchor.get(chip["id"])
                if group is not None:
                    group["x_um"] += dx
                    for member in group["members"]:
                        placed = chips[member["chip_id"]]
                        placed["x"], placed["y"], placed["rot"] = world(group, member)
            shifted.extend((bounds, distance) for bounds in adjacent_bodies)
            previous = adjacent
    _check_column_shift(chips, before, moved, sources, gap, grid)


def group_action(plan, payload, catalog):
    from .geometry import intersects
    from .model import validate_plan
    from .platforms import local_geometry, permitted

    plan = validate_plan(plan)
    action = payload.get("action")
    chips = {chip["id"]: chip for chip in plan["chips"]}
    groups = plan.setdefault("groups", [])
    group = next((g for g in groups if g["id"] == payload.get("group_id")), None)
    sources = {(r["raw_source"], r["source_sha256"]): r for r in catalog}
    platform = plan["platform"]
    rules = {(r["raw_source"], r["source_sha256"]): r for r in platform["devices"]}

    def bounds(chip):
        key = chip["raw_source"], chip["source_sha256"]
        device = sources.get(key)
        if not device:
            raise ValidationError(f"{key[0]}: The exact source GDS is unavailable.", code="SOURCE_MISSING",
                                  field="groups.members")
        body, street, _, _ = local_geometry(device["w"], device["h"], platform, rules.get(key, {}), chip["rot"])
        return body, street

    if action == "merge_horizontal":
        ids = payload.get("chip_ids")
        if not isinstance(ids, list) or any(not isinstance(item, str) or item not in chips for item in ids):
            raise ValidationError("Select at least two independent chips.", field="chip_ids")
        if len(set(ids)) != len(ids) or len(ids) < 2 or set(ids).intersection(
            member["chip_id"] for existing in groups for member in existing["members"]
        ):
            raise ValidationError("Select at least two independent chips.", field="chip_ids")
        selected = sorted((chips[id_] for id_ in ids), key=lambda c: (c["x"], c["y"], c["id"]))
        x, y = selected[0]["x"], selected[0]["y"]
        group = dict(id="G-" + uuid4().hex, name=payload.get("name", f"Group {len(groups)+1}"),
                     x_um=x, y_um=y, rot=0, members=[])
        cursor = 0
        gap = plan["wafer"]["gap_um"] + 0.001
        for chip in selected:
            body, street = bounds(chip)
            left, right = min(body[0] - gap/2, street[0]), max(body[2] + gap/2, street[2])
            dx = cursor - left if group["members"] else 0
            cursor = dx + right
            group["members"].append(dict(chip_id=chip["id"], raw_source=chip["raw_source"],
                                         source_sha256=chip["source_sha256"], dx_um=dx, dy_um=0, rot=chip["rot"]))
        groups.append(group)
    elif group is None:
        raise ValidationError("Unknown layout group.", field="group_id")
    elif action == "split":
        groups.remove(group)
        return dict(plan=validate_plan(plan), group_id=None)
    elif action == "edit":
        group["name"] = payload.get("name", group["name"])
        updates = payload.get("members", [])
        if not isinstance(updates, list):
            raise ValidationError("Expected an array of member offsets.", field="groups.members")
        by_member = {m["chip_id"]: m for m in group["members"]}
        seen = set()
        for update in updates:
            item = object_value(update, "member offset")
            chip_id = text(item.get("chip_id"), "chip_id", empty=False)
            if chip_id not in by_member or chip_id in seen:
                raise ValidationError("Unknown or repeated member offset.", field="groups.members")
            seen.add(chip_id)
            for axis in ("dx_um", "dy_um"):
                if axis in item:
                    by_member[chip_id][axis] = number(item[axis], axis)
    elif action in ("move", "rotate", "duplicate"):
        if action == "duplicate":
            group = dict(group, id="G-" + uuid4().hex, members=[dict(m) for m in group["members"]])
            groups.append(group)
            for member in group["members"]:
                chip = dict(chips[member["chip_id"]], id="C-" + uuid4().hex, col_id=None)
                plan["chips"].append(chip)
                chips[chip["id"]] = chip
                member["chip_id"] = chip["id"]
        if action == "rotate":
            group["rot"] = rotation(payload.get("rot", (group["rot"] + 1) % 4))
            for member in group["members"]:
                key = member["raw_source"], member["source_sha256"]
                if world(group, member)[2] not in permitted(platform, rules.get(key, {})):
                    raise ValidationError(f"{key[0]}: This orientation is not permitted.", field="groups.rot")
        else:
            offset_y = 0
            if action == "duplicate" and "y_um" not in payload:
                envelopes = [(chips[m["chip_id"]], bounds(chips[m["chip_id"]])[0]) for m in group["members"]]
                offset_y = (max(chip["y"] + box[3] for chip, box in envelopes)
                            - min(chip["y"] + box[1] for chip, box in envelopes)
                            + plan["wafer"]["gap_um"] + 0.001)
            group["x_um"] = number(payload.get("x_um", group["x_um"]), "group x (µm)")
            group["y_um"] = number(payload.get("y_um", group["y_um"] - offset_y), "group y (µm)")
    elif action != "form_col":
        raise ValidationError("Unknown group action.", field="action")

    members = []
    for member in group["members"]:
        chip = chips[member["chip_id"]]
        chip["x"], chip["y"], chip["rot"] = world(group, member)
        members.append(chip)
    if action == "merge_horizontal" or (action == "move" and "col_id" not in payload):
        for chip in members:
            chip["col_id"] = None

    column_id = payload.get("col_id", members[0]["col_id"])
    adjusts_column = action in ("edit", "rotate", "move", "form_col")
    if adjusts_column and (column_id is not None or action == "form_col"):
        column = next((c for c in plan["col_boxes"] if c["id"] == column_id), None)
        if column_id is not None and column is None:
            raise ValidationError("Unknown column.", field="col_id")
        bodies = []
        for chip in members:
            body, _ = bounds(chip)
            bodies.append(tuple(value + chip["xy"[i % 2]] for i, value in enumerate(body)))
        box = tuple((min if i < 2 else max)(body[i] for body in bodies) for i in range(4))
        if column is None:
            padded = tuple(value + (-0.001 if i < 2 else 0.001) for i, value in enumerate(box))
            column = dict(id="COL-" + uuid4().hex, name=group["name"],
                          **dict(zip(("x0", "y0", "x1", "y1"), padded)))
            if any(intersects(padded, tuple(c[k] for k in ("x0", "y0", "x1", "y1"))) for c in plan["col_boxes"]):
                raise ValidationError("Group column would overlap another column.", field="col_id")
            plan["col_boxes"].append(column)
        for chip in members:
            chip["col_id"] = column["id"]
        if column_id is not None:
            grow_column(plan, column, box, sources)
    elif action == "move":
        for chip in members:
            chip["col_id"] = None
    return dict(plan=validate_plan(plan), group_id=group["id"])
