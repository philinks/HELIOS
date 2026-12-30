"""Read-only diagnostics for validated placement snapshots."""

from .protocol import MAX_ROWS


def row(key, en, zh, value, unit=None):
    return dict(key=key, labels=dict(en=en, zh=zh), value=value, unit=unit)


def snapshot_geometry(snapshot):
    return {"rows": [row("placed_chips", "Placed chips", "已放芯片", len(snapshot["chips"]))]}


def column_balance(snapshot):
    columns = {column["id"]: [0, None, None] for column in snapshot["col_boxes"]}
    loose = 0
    for chip in snapshot["chips"]:
        col_id = chip["col_id"]
        if col_id not in columns:
            loose += 1
            continue
        count, bottom, top = columns[col_id]
        y0 = chip["y"] - chip["h"] / 2
        y1 = chip["y"] + chip["h"] / 2
        columns[col_id] = [count + 1, y0 if bottom is None else min(bottom, y0),
                           y1 if top is None else max(top, y1)]

    heights = [top - bottom for count, bottom, top in columns.values() if count]
    empty = len(columns) - len(heights)
    rows = [
        row("column_count", "Columns", "列数", len(columns)),
        row("loose_chips", "Chips outside columns", "列外芯片数", loose),
        row("occupied_height_spread", "Occupied height spread", "占用高度差",
            round(max(heights) - min(heights), 6) if heights else None, "µm"),
        row("empty_columns", "Empty columns", "空列", empty),
    ]
    if empty:
        rows.append(row("suggestion", "Consider using or removing empty columns", "可使用或移除空列", empty))

    limit = (MAX_ROWS - len(rows) - 1) // 2
    for index, (count, bottom, top) in enumerate(columns.values(), 1):
        if index > limit:
            rows.append(row("omitted_columns", "Additional columns", "其余列数", len(columns) - limit))
            break
        rows.extend((
            row(f"column_{index}_count", f"Column {index} chips", f"第 {index} 列芯片数", count),
            row(f"column_{index}_height", f"Column {index} occupied height", f"第 {index} 列占用高度",
                round(top - bottom, 6) if count else 0, "µm"),
        ))
    return {"rows": rows}
