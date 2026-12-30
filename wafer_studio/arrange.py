"""Pack columns in circular, flat-edged or rectangular usable zones."""

from collections import Counter
from dataclasses import dataclass, field
from math import ceil, floor, sqrt

from .geometry import EPS, envelope, shift, source_size
from .model import MAX_CHIPS, radius, bottom_distance, field_half_size
from .platforms import local_geometry, permitted


@dataclass(frozen=True)
class Choice:
    raw: str
    key: str
    rot: int
    body: tuple
    protection: tuple

    @property
    def width(self):
        return self.protection[2] - self.protection[0]

    @property
    def height(self):
        return self.protection[3] - self.protection[1]

    @property
    def area(self):
        return (self.body[2] - self.body[0]) * (self.body[3] - self.body[1])


@dataclass
class Band:
    left: float
    right: float
    mid_y: float
    free: list
    rows: list = field(default_factory=list)


def choices_for(plan, sources):
    gap = plan["wafer"]["gap_um"] / 2
    platform = plan["platform"]
    devices = {(row["raw_source"], row["source_sha256"]): row for row in platform["devices"]}
    result = {}
    for (raw, key), source in sorted(sources.items()):
        rule = devices.get((raw, key), {})
        width, height = source_size(source)
        options = []
        seen = set()
        for rot in permitted(platform, rule):
            body, street, access, _ = local_geometry(width, height, platform, rule, rot)
            padding = (body[0] - gap, body[1] - gap, body[2] + gap, body[3] + gap)
            protection = envelope([street, padding, *access])
            shape = body, protection, tuple(access)
            if shape not in seen:
                seen.add(shape)
                options.append(Choice(raw, key, rot, body, protection))
        if options:
            result[raw] = options
    return result


def band_at(left, right, wafer, keepouts, grid):
    safe_radius = radius(wafer)
    edge = max(abs(left), abs(right))
    if edge >= safe_radius:
        return None
    chord = floor(sqrt((safe_radius - edge) * (safe_radius + edge)) / grid) * grid
    field_size = field_half_size(wafer)
    if field_size:
        if edge > field_size[0] + EPS:
            return None
        chord = floor(field_size[1] / grid) * grid
    lower = -chord
    if wafer.get("flat_length_mm"):
        lower = max(lower, -floor(bottom_distance(wafer) / grid) * grid)
    free = [(lower, chord)]
    for x0, y0, x1, y1 in keepouts:
        if x0 > right or x1 < left:
            continue
        segments = []
        for lo, hi in free:
            if y1 < lo or y0 > hi:
                segments.append((lo, hi))
            else:
                if y0 - grid > lo:
                    segments.append((lo, y0 - grid))
                if y1 + grid < hi:
                    segments.append((y1 + grid, hi))
        free = segments
    return Band(left, right, (chord + lower) / 2, free)


def append_best(band, options, grid, *, repeat=False, limit=MAX_CHIPS, counts=None):
    all_choices = [choice for group in options.values() for choice in group
                   if choice.width + 2 * grid <= band.right - band.left + EPS]
    used = set()
    free = []
    for lo, hi in band.free:
        if repeat:
            cursor = lo
        else:
            cursor = hi
        while len(band.rows) < limit:
            remaining = hi - cursor if repeat else cursor - lo
            feasible = [choice for choice in all_choices if (repeat or choice.raw not in used)
                        and choice.height + 2 * grid <= remaining + EPS]
            if not feasible:
                break
            if counts is not None:
                choice = max(feasible, key=lambda c: (-counts[c.raw, c.key], c.area / (c.height + 2 * grid),
                                                       c.area, -c.rot, c.raw, c.key))
                counts[choice.raw, choice.key] += 1
            elif repeat:
                # Area per vertical pitch favors the devices that best occupy the selected width.
                choice = max(feasible, key=lambda c: (c.area / (c.height + 2 * grid), c.area, -c.rot, c.raw))
            else:
                choice = max(feasible, key=lambda c: (c.area, -c.height, -c.rot, c.raw))
            left, bottom, right, top = choice.protection
            x = (band.left + band.right - left - right) / 2
            y = cursor + grid - bottom if repeat else cursor - grid - top
            band.rows.append((choice, x, y))
            cursor += (choice.height + 2 * grid) * (1 if repeat else -1)
            used.add(choice.raw)
        lo, hi = (cursor, hi) if repeat else (lo, cursor)
        if hi - lo > grid:
            free.append((lo, hi))
    band.free = free
    return used


def band_widths(options, grid):
    return sorted({(ceil(choice.width / grid - 1e-7) + 2) * grid
                   for group in options.values() for choice in group})


def trials(widths, bands, safe, keepouts, grid, pivot):
    if bands:
        left = min(band.left for band in bands)
        right = max(band.right for band in bands)
        spans = ((left - width, left) for width in widths)
        right_spans = ((right, right + width) for width in widths)
        for lo, hi in spans:
            band = band_at(lo, hi, safe, keepouts, grid)
            if band:
                yield band
        for lo, hi in right_spans:
            band = band_at(lo, hi, safe, keepouts, grid)
            if band:
                yield band
    else:
        for width in widths:
            band = band_at(pivot - width / 2, pivot + width / 2, safe, keepouts, grid)
            if band:
                yield band


def seed_widths(widths, options, strategy, grid):
    if strategy == "wide_center":
        return list(reversed(widths))
    # The most populated narrow width family gets the centre. Wider outliers
    # remain eligible for the neighbouring chords.
    spread = max(widths[0] * 0.15, grid * 2)
    return sorted(widths, key=lambda width: (
        -sum(any(abs(c.width - width) <= spread for c in group) for group in options.values()), width
    ))


def solve_once(options, plan, safe, keepouts, grid, pivot):
    pending = dict(options)
    bands = []
    while pending:
        widths = band_widths(pending, grid)
        if not bands:
            widths = seed_widths(widths, pending, plan["strategy"], grid)
        candidates = []
        for band in trials(widths, bands, safe, keepouts, grid, pivot):
            used = append_best(band, pending, grid)
            if not used:
                continue
            candidates.append((band, used))
            if not bands:
                break
        if not candidates:
            break
        band, used = max(candidates, key=lambda item: (
            len(item[1]), sum(choice.area for choice, _, _ in item[0].rows),
            -abs(item[0].left + item[0].right), -(item[0].right - item[0].left)
        ))
        bands.append(band)
        for raw in used:
            del pending[raw]
    return bands


def fill_bands(bands, options, safe, keepouts, grid):
    count = sum(len(band.rows) for band in bands)
    for band in bands:
        old = len(band.rows)
        append_best(band, options, grid, repeat=True, limit=old + MAX_CHIPS - count)
        count += len(band.rows) - old
    widths = band_widths(options, grid)
    while count < MAX_CHIPS:
        best = None
        best_key = (0, 0, 0)
        for band in trials(widths, bands, safe, keepouts, grid, 0):
            append_best(band, options, grid, repeat=True, limit=MAX_CHIPS - count)
            key = (sum(choice.area for choice, _, _ in band.rows), len(band.rows), -abs(band.left + band.right))
            if key > best_key:
                best, best_key = band, key
        if best is None:
            break
        bands.append(best)
        count += len(best.rows)
    return bands


def balanced_bands(bands, options, safe, keepouts, grid):
    identities = [(group[0].raw, group[0].key) for group in options.values()]
    counts = Counter({identity: 0 for identity in identities})
    counts.update((choice.raw, choice.key) for band in bands for choice, _, _ in band.rows)
    placed = sum(counts.values())
    for band in bands:
        old = len(band.rows)
        # Backfill all existing chords before extending their combined span.
        append_best(band, options, grid, repeat=True, limit=old + MAX_CHIPS - placed, counts=counts)
        placed += len(band.rows) - old
    widths = band_widths(options, grid)
    while placed < MAX_CHIPS:
        best = None
        best_key = None
        for band in trials(widths, bands, safe, keepouts, grid, 0):
            projected = counts.copy()
            append_best(band, options, grid, repeat=True, limit=MAX_CHIPS - placed, counts=projected)
            if not band.rows:
                continue
            # After source coverage, compare the least represented counts before density.
            distribution = tuple(sorted(projected.values()))
            key = (sum(value > 0 for value in distribution), distribution,
                   sum(choice.area for choice, _, _ in band.rows), -abs(band.left + band.right))
            if best_key is None or key > best_key:
                best, best_key, best_counts = band, key, projected
        if best is None:
            break
        bands.append(best)
        counts = best_counts
        placed += len(best.rows)
    return bands


def grouped_field_bands(options, plan, grid):
    """Compare a width-sorted packing for fixed-orientation rectangular exposures.

    Search equal source quotas. Within a quota, stack wide pieces first so a
    narrow die can use the remainder of a wider column, never the reverse.
    Keep the ordinary solver as a candidate with exactly the same score.
    """
    field = field_half_size(plan["wafer"])
    if not field or any(len(group) != 1 for group in options.values()):
        return []
    choices = sorted((group[0] for group in options.values()), key=lambda c: (-c.width, -c.height, c.raw))
    width = floor(field[0] / grid) * 2
    height = floor(field[1] / grid) * 2
    pitches = [(c, ceil(c.width/grid) + 2, ceil(c.height/grid) + 2) for c in choices]

    def pack(quota):
        columns = []
        span = remaining = 0
        for choice, dx, dy in pitches:
            count = quota
            if dy > height:
                return []
            while count:
                if remaining < dy:
                    span += dx
                    if span > width:
                        return []
                    columns.append((dx, []))
                    remaining = height
                take = min(count, remaining // dy)
                columns[-1][1].append((choice, take, dy))
                remaining -= take * dy
                count -= take
        return columns

    lo, hi = 0, min(MAX_CHIPS // len(choices), width * height // sum(x*y for _, x, y in pitches))
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if pack(mid):
            lo = mid
        else:
            hi = mid - 1
    columns = pack(lo)
    if not columns:
        return []
    if plan["strategy"] == "wide_center":
        columns = columns[1::2][::-1] + columns[::2]
    cursor = -sum(dx for dx, _ in columns) / 2
    bands = []
    for dx, runs in columns:
        left, right = cursor*grid, (cursor+dx)*grid
        band = band_at(left, right, plan["wafer"], [], grid)
        if not band:
            return []
        low, top = band.free[0]
        for c, count, pitch in runs:
            x0, y0, x1, y1 = c.protection
            for _ in range(count):
                band.rows.append((c, (left + right - x0 - x1)/2, top-grid-y1))
                top -= pitch*grid
        band.free = [(low, top)] if top-low > grid else []
        bands.append(band)
        cursor += dx
    return bands


def balanced_score(bands):
    rows = [choice for band in bands for choice, _, _ in band.rows]
    counts = Counter((choice.raw, choice.key) for choice in rows)
    return len(counts), tuple(sorted(counts.values())), sum(choice.area for choice in rows)


def arrange(plan, sources, dbu, mode):
    options = choices_for(plan, sources)
    result = dict(plan, chips=[], col_boxes=[])
    if not options:
        return result
    grid = float(dbu)
    safe = plan["wafer"]
    keepouts = [row["box"] for row in plan["platform"]["keepouts"]]
    minimum_width = min(band_widths(options, grid))
    # Try the centre and several shifted origins when keepouts split the usable chord.
    pivots = [0.0]
    if field_half_size(safe):
        # A centred first column alone can waste an entire column in even-width fields.
        half_width = field_half_size(safe)[0]
        aligned = [w for w in band_widths(options, grid) if w <= 2*half_width]
        # Bound the number of full packing trials even with many unique die widths.
        pivots.extend(-half_width + width / 2 for width in aligned[:6] + aligned[-6:])
    for keepout in keepouts[:8]:
        pivots.extend((keepout[0] - minimum_width / 2 - grid, keepout[2] + minimum_width / 2 + grid))
    layouts = [solve_once(options, plan, safe, keepouts, grid, pivot) for pivot in dict.fromkeys(pivots)]

    def score(bands, covered=None):
        rows = [row for band in bands for row in band.rows]
        unique = len({choice.raw for choice, _, _ in rows})
        return (unique if covered is None else covered, len(rows), sum(choice.area for choice, _, _ in rows))

    covered = max(score(bands)[0] for bands in layouts)
    candidates = [bands for bands in layouts if score(bands)[0] == covered]
    if mode == "fill":
        candidates = [fill_bands(bands, options, safe, keepouts, grid) for bands in candidates]
    elif mode == "balanced":
        if not keepouts:
            grouped = grouped_field_bands(options, plan, grid)
            if grouped:
                candidates.append(grouped)
        candidates = [balanced_bands(bands, options, safe, keepouts, grid) for bands in candidates]
    bands = max(candidates, key=balanced_score if mode == "balanced" else score)
    for index, band in enumerate(sorted(bands, key=lambda value: value.left), 1):
        if not band.rows:
            continue
        col_id = f"column-{index}"
        if mode == "once" and not keepouts:
            footprint = envelope([shift(choice.protection, x, y) for choice, x, y in band.rows])
            middle = (footprint[1] + footprint[3]) / 2
            band.rows = [(choice, x, y - middle + band.mid_y) for choice, x, y in band.rows]
        bounds = envelope([shift(choice.body, x, y) for choice, x, y in band.rows])
        # A centred box is the actual chip envelope plus one output DBU when
        # that margin fits. This accounts for nearest-grid instance snapping.
        x0, y0, x1, y1 = bounds
        result["col_boxes"].append(dict(id=col_id, name=str(index),
                                        x0=round(x0 - grid, 9), y0=round(y0 - grid, 9),
                                        x1=round(x1 + grid, 9), y1=round(y1 + grid, 9)))
        for choice, x, y in sorted(band.rows, key=lambda row: row[2], reverse=True):
            result["chips"].append(dict(id=f"chip-{len(result['chips']) + 1}", raw_source=choice.raw,
                                        source_sha256=choice.key, x=round(x, 9), y=round(y, 9),
                                        rot=choice.rot, col_id=col_id))
    return result
