"""Assemble a clean hierarchical GDS and verify the recorded structure and poses."""

from math import asin, cos, isclose, pi, sin

import klayout.db as db

from .geometry import evaluate, outside_zone
from .model import MAX_GDS_COORD, ValidationError, bottom_distance, digest, field_half_size, radius
from .sources import Source, read_path
from .readback import column_spacing

TOP = "WAFER_STUDIO"
GROUP_WITNESS = 127


def mismatch(message):
    return ValidationError(message, code="READBACK_MISMATCH", field="wafer.gds",
                           hint="Rebuild the export from a fresh preview and verify the delivered files together.")


def layers(layout):
    return sorted({(info.layer, info.datatype) for info in layout.layer_infos()})


def properties(element):
    return sorted((str(key), repr(value)) for key, value in element.properties().items())


def point(value, scale):
    if max(abs(value.x * scale), abs(value.y * scale)) > MAX_GDS_COORD:
        raise ValidationError("The input hierarchy exceeds signed GDS coordinates on the shared grid.",
                              code="GRID_UNREPRESENTABLE", field="chips.raw_source")
    return value.x * scale, value.y * scale


def scalar(value, scale):
    result = value * scale
    if abs(result) > MAX_GDS_COORD:
        raise ValidationError("The input geometry exceeds signed GDS coordinates on the shared grid.",
                              code="GRID_UNREPRESENTABLE", field="chips.raw_source")
    return result


def shape_record(shape, scale):
    attrs = properties(shape)
    if shape.is_text():
        label = shape.text
        return ("text", label.string, point(label.trans.disp, scale), label.trans.rot,
                str(label.halign), str(label.valign), label.font, scalar(label.size, scale), attrs)
    if shape.is_path():
        path = shape.path
        return ("path", [point(p, scale) for p in path.each_point()], scalar(path.width, scale),
                scalar(path.bgn_ext, scale), scalar(path.end_ext, scale), path.round, attrs)
    if shape.is_box() or shape.is_polygon():
        polygon = shape.polygon
        for p in polygon.each_point_hull():
            point(p, scale)
        for index in range(polygon.holes()):
            for p in polygon.each_point_hole(index):
                point(p, scale)
        return ("polygon", polygon.transformed(db.ICplxTrans(scale, 0, False, 0, 0)).to_s(), attrs)
    raise ValidationError("An input shape cannot be represented losslessly as a GDS record.",
                          code="GRID_UNREPRESENTABLE", field="chips.raw_source")


def instances(cell):
    return cell.each_inst()


def fingerprints(cell, scale, memo):
    index = cell.cell_index()
    if index not in memo:
        layout = cell.layout()
        per_layer = []
        for layer in layout.layer_indexes():
            shapes = cell.shapes(layer)
            if not shapes.is_empty():
                info = layout.get_info(layer)
                keys = sorted(digest(shape_record(shape, scale)) for shape in shapes.each())
                per_layer.append((info.layer, info.datatype, keys))
        children = []
        for instance in instances(cell):
            trans = instance.cplx_trans
            array = sorted((count, *point(vector, scale)) for count, vector in
                           ((instance.na, instance.a), (instance.nb, instance.b)) if count > 1)
            child = fingerprints(instance.cell, scale, memo)
            children.append(digest((child, point(trans.disp, scale), round(trans.angle, 12),
                                    round(trans.mag, 12), trans.is_mirror(), array, properties(instance))))
        memo[index] = digest((sorted(per_layer), sorted(children), properties(cell)))
    return memo[index]


def circle(radius_um, dbu):
    n = 2048
    rr = radius_um / dbu
    return db.Polygon([db.Point(round(rr * cos(2 * pi * i / n)), round(rr * sin(2 * pi * i / n)))
                       for i in range(n)])


def outline(wafer, kind, dbu):
    physical = kind == "physical"
    field = field_half_size(wafer)
    if field and not physical:
        x, y = [int(v / dbu) for v in field]
        if not x or not y:
            raise ValidationError("Field is smaller than two output grid units.", field="wafer.field_width_mm")
        return db.Polygon(db.Box(-x, -y, x, y))
    r = wafer["diameter_mm"] * 500 if physical else radius(wafer)
    if not wafer.get("flat_length_mm"):
        return circle(r, dbu)
    # Both endpoints of the flat are explicit. The long arc runs from right to left via +Y.
    a = asin(min(1, bottom_distance(wafer, physical=physical) / r))
    n = 2048
    points = []
    for i in range(n+1):
        theta = -a + (pi + 2*a) * i / n
        points.append(db.Point(round(r / dbu * cos(theta)), round(r / dbu * sin(theta))))
    return db.Polygon(points)


def title_anchor(wafer, dbu):
    return (0, round(wafer["diameter_mm"] * 500 * 0.91 / dbu))


def auxiliary_title(plan, dbu):
    label = db.Text(plan["mask_title"], db.Trans(*title_anchor(plan["wafer"], dbu)))
    label.halign = db.Text.HAlignCenter
    label.valign = db.Text.VAlignCenter
    return label


def aux_layers(layout, requested_fill, *, write_title=False):
    busy = set(layers(layout))
    if requested_fill is not None:
        busy.add(tuple(requested_fill))
    available = ((number, 0) for number in range(900, 65536) if (number, 0) not in busy)
    try:
        return {kind: list(next(available)) for kind in (("physical", "safe", "title") if write_title
                                                        else ("physical", "safe"))}
    except StopIteration as error:
        raise ValidationError("No unused GDS layers are available for the wafer outlines.",
                              code="LAYER_CONFLICT", field="fill.layer") from error


def save_layout(layout, path):
    options = db.SaveLayoutOptions()
    options.gds2_libname = "WAFER_STUDIO"
    options.gds2_write_timestamps = False
    options.gds2_write_cell_properties = True
    options.gds2_max_vertex_count = 8190
    layout.write(str(path), options)


def assemble(plan, evaluation, path):
    layout = db.Layout()
    layout.dbu = float(evaluation.dbu)
    top = layout.create_cell(TOP)
    placed = []
    cores = {}
    inputs = {}
    protections = [row["box"] for row in plan["platform"]["keepouts"]]
    for placement in evaluation.placements:
        chip = placement.chip
        key = (chip["raw_source"], chip["source_sha256"])
        if key not in inputs:
            source = placement.source
            scale = int(source.grid / evaluation.dbu)
            try:
                structure = fingerprints(source.cell, scale, {})
            except ValidationError as error:
                raise ValidationError(f"{key[0]}: {error}", code=error.code, field=error.field) from error
            inputs[key] = dict(raw_source=key[0], source_sha256=key[1], fingerprint=structure,
                               source_dbu_um=source.layout.dbu, layers=[list(v) for v in layers(source.layout)])
            if key[1] not in cores:
                core = layout.create_cell(layout.unique_cell_name(f"DIE_{len(cores) + 1:05d}"))
                core.copy_tree(source.cell)
                if fingerprints(core, 1, {}) != structure:
                    raise mismatch(f"Copy changed source geometry, text or hierarchy for {key[0]}.")
                cores[key[1]] = core
        core = cores[key[1]]
        x, y = placement.offset
        trans = db.Trans(chip["rot"], False, x, y)
        wrapper = layout.create_cell(layout.unique_cell_name(f"PLACED_{len(placed) + 1:06d}"))
        wrapper.insert(db.CellInstArray(core.cell_index(), trans))
        top.insert(db.CellInstArray(wrapper.cell_index(), db.Trans()))
        placed.append(dict(chip, x=placement.xy[0], y=placement.xy[1], cell=wrapper.name,
                           offset_dbu=[x, y], bbox_um=list(placement.body)))
        protections.extend(placement.protected)
    if plan.get("groups"):
        top.set_property(GROUP_WITNESS, digest(plan["groups"]))
    auxiliary = aux_layers(layout, plan["fill"]["layer"] if plan["fill"]["enabled"] else None,
                           write_title=plan.get("write_title_to_gds", False))
    if "title" in auxiliary:
        top.shapes(layout.layer(*auxiliary["title"])).insert(auxiliary_title(plan, layout.dbu))
    safe_radius = radius(plan["wafer"])
    if safe_radius / layout.dbu < 1:
        raise ValidationError("The safety radius is smaller than one output grid unit.",
                              code="GRID_UNREPRESENTABLE", field="wafer.edge_exclusion_mm")
    for kind in ("physical", "safe"):
        polygon = outline(plan["wafer"], kind, layout.dbu)
        points = list(polygon.each_point_hull())
        # Closed centreline paths mark the two limits on independent layers.
        top.shapes(layout.layer(*auxiliary[kind])).insert(db.Path(points + points[:1], 1))
    save_layout(layout, path)
    context = dict(top_cell=top.name, dbu_um=layout.dbu, safe_radius_um=safe_radius,
                   aux_layers=list(auxiliary.values()), protected_boxes=[list(box) for box in protections])
    return dict(inputs=list(inputs.values()), placements=placed, auxiliary_layers=auxiliary, context=context)


def inspect_gds(path, metadata, plan, stats, *, report_spacing=True):
    wafer = read_path(path)
    context = metadata["context"]
    layout = wafer.layout
    top = wafer.cell
    if top.name != context["top_cell"] or not isclose(layout.dbu, context["dbu_um"], rel_tol=1e-12, abs_tol=0):
        raise mismatch("Wafer top cell or DBU differs from the manifest.")
    group_witness = digest(plan["groups"]) if plan.get("groups") else None
    if top.property(GROUP_WITNESS) != group_witness:
        raise mismatch("Layout group source bindings or transforms differ from the written GDS.")
    source_index = {(row["raw_source"], row["source_sha256"]): row for row in metadata["inputs"]}
    rows = metadata["placements"]
    wrappers = list(instances(top))
    if len(rows) != len(wrappers):
        raise mismatch("Wafer placement count differs from the manifest.")
    by_cell = {inst.cell.name: inst for inst in wrappers}
    if len(by_cell) != len(wrappers) or by_cell.keys() != {row["cell"] for row in rows}:
        raise mismatch("Manifest placements must correspond one-to-one with wafer wrappers.")
    memo = {}
    sources = {}
    physical_chips = []
    for row in rows:
        wrapper = by_cell.get(row["cell"])
        if wrapper is None or wrapper.trans != db.Trans() or wrapper.is_regular_array() or wrapper.is_complex():
            raise mismatch(f"Unexpected wafer wrapper placement for {row['id']}.")
        cell = wrapper.cell
        content = list(instances(cell))
        if len(content) != 1 or any(not cell.shapes(layer).is_empty() for layer in layout.layer_indexes()):
            raise mismatch(f"Wrapper structure changed for {row['id']}.")
        instance = content[0]
        expected = db.Trans(row["rot"], False, *row["offset_dbu"])
        if instance.trans != expected or instance.is_regular_array() or instance.is_complex():
            raise mismatch(f"Device transform changed for {row['id']}.")
        key = row["raw_source"], row["source_sha256"]
        source = source_index[key]
        sources[key] = Source(layout, instance.cell, key[1])
        physical_chips.append({field: row[field] for field in ("id", "raw_source", "source_sha256",
                                                                "x", "y", "rot", "col_id")})
        if fingerprints(instance.cell, 1, memo) != source["fingerprint"]:
            raise mismatch(f"Source geometry, text or hierarchy differs for {row['id']}.")
        rect = cell.bbox()
        box = [value * layout.dbu for value in (rect.left, rect.bottom, rect.right, rect.top)]
        if (len(row["bbox_um"]) != len(box) or outside_zone(box, plan["wafer"])
                or any(abs(a - b) > max(1e-8, layout.dbu * 1e-5) for a, b in zip(box, row["bbox_um"]))):
            raise mismatch(f"Readback bounds differ for {row['id']}.")
        x, y = [(box[axis] + box[axis + 2]) / 2 for axis in range(2)]
        if max(abs(x - row["x"]), abs(y - row["y"])) > max(1e-8, layout.dbu * 1e-5):
            raise mismatch(f"Readback centre differs for {row['id']}.")
    title_report = None
    expected_aux = {"physical", "safe"} | ({"title"} if plan.get("write_title_to_gds") else set())
    if set(metadata["auxiliary_layers"]) != expected_aux:
        raise mismatch("Expected physical and usable outlines.")
    auxiliary = [tuple(layer) for layer in metadata["auxiliary_layers"].values()]
    originals = {tuple(layer) for row in metadata["inputs"] for layer in row["layers"]}
    fill = metadata.get("fill_layer")
    if fill is not None:
        auxiliary.append(tuple(fill))
    if originals.intersection(auxiliary) or len(set(auxiliary)) != len(auxiliary):
        raise mismatch("An engine layer conflicts with an input layer.")
    if set(layers(layout)) - originals - set(auxiliary):
        raise mismatch("Unexpected GDS layer in the output.")
    for kind, pair in metadata["auxiliary_layers"].items():
        layer = layout.find_layer(*pair)
        if layer is None or top.shapes(layer).size() != 1:
            raise mismatch(f"Auxiliary layer {kind} is missing or has unexpected geometry.")
        shape = next(iter(top.shapes(layer).each()))
        if kind == "title":
            label = auxiliary_title(plan, layout.dbu)
            if (not shape.is_text() or shape.text != label
                    or any(not cell.shapes(layer).is_empty() for cell in layout.each_cell()
                           if cell.cell_index() != top.cell_index())):
                raise mismatch("The auxiliary GDS title content, anchor or alignment changed.")
            title_report = dict(content=shape.text.string, layer=pair, x_um=shape.text.trans.disp.x * layout.dbu,
                                y_um=shape.text.trans.disp.y * layout.dbu)
            continue
        polygon = outline(plan["wafer"], kind, layout.dbu)
        points = list(polygon.each_point_hull())
        if not shape.is_path() or shape.path != db.Path(points + points[:1], 1):
            raise mismatch(f"Auxiliary outline changed on layer {kind}.")
    engine_layers = set(auxiliary)
    if any(tuple((layout.get_info(layer).layer, layout.get_info(layer).datatype)) not in engine_layers
           and not top.shapes(layer).is_empty() for layer in layout.layer_indexes()):
        raise mismatch("Wafer top cell contains shapes outside engine layers.")
    physical_plan = dict(plan, chips=physical_chips)
    checked = evaluate(physical_plan, sources, output_dbu=wafer.grid)
    if checked.issues:
        raise mismatch("Readback placements violate the plan geometry or platform constraints.")
    for name, value in checked.stats.items():
        if name != "unplaced" and (not isinstance(stats.get(name), (int, float))
                                   or not isclose(value, stats[name], rel_tol=1e-11, abs_tol=1e-7)):
            raise mismatch(f"Readback statistics differ for {name}.")
    result = dict(ok=True, top_cell=top.name, dbu_um=context["dbu_um"], instances=len(rows),
                layers=[list(pair) for pair in layers(layout)], hierarchy_checked=True,
                poses_checked=True, source_records_checked=True)
    if report_spacing:
        result["column_spacing"] = column_spacing(plan, layout, by_cell, rows)
    if title_report is not None:
        result["title"] = title_report
    return result
