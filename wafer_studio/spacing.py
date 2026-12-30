"""Exact vertical envelopes for strictly separated written-GDS regions."""

from typing import NamedTuple


class Edge(NamedTuple):
    left: int
    right: int
    y: int
    rise: int
    width: int

    def numerator_at(self, x):
        return self.y * self.width + (x - self.left) * self.rise


def outer_edge(a, b, highest):
    if a is None:
        return b
    if b is None:
        return a
    # The merged boundaries cannot cross in the open span they share.
    # Compare at the left endpoint, using the slope for a right-hand tie.
    x = max(a.left, b.left)
    order = a.numerator_at(x) * b.width - b.numerator_at(x) * a.width
    if order == 0:
        order = a.rise * b.width - b.rise * a.width
    return a if (order >= 0 if highest else order <= 0) else b


def envelope(boundaries, *, highest):
    """Yield (start, end, edge) on every occupied open X interval."""
    edges = [Edge(a.x, b.x, a.y, b.y - a.y, b.x - a.x) for a, b in boundaries]
    xs = sorted({x for edge in edges for x in (edge.left, edge.right)})
    if len(xs) < 2:
        return
    indexes = {x: i for i, x in enumerate(xs)}
    # The leaves are positive-width slabs between consecutive vertex Xs.
    # Assign each full edge interval to the disjoint tree nodes it covers.
    leaves = 1 << (len(xs) - 2).bit_length()
    tree = [None] * (2 * leaves)
    for edge in edges:
        left = leaves + indexes[edge.left]
        right = leaves + indexes[edge.right]
        while left < right:
            if left & 1:
                tree[left] = outer_edge(tree[left], edge, highest)
                left += 1
            if right & 1:
                right -= 1
                tree[right] = outer_edge(tree[right], edge, highest)
            left //= 2
            right //= 2
    # An ancestor's winner covers its entire subtree. It stays a valid
    # contender in every child slab, including slabs with no local edges.
    for slot in range(2, leaves + len(xs) - 1):
        tree[slot] = outer_edge(tree[slot], tree[slot // 2], highest)
    for index, x in enumerate(xs[:-1]):
        edge = tree[leaves + index]
        if edge is not None:
            yield x, xs[index + 1], edge


def separated_clearance(lower, upper):
    """Return the exact-envelope distance in DBU, or None for disjoint X."""
    tops = envelope(lower, highest=True)
    bottoms = envelope(upper, highest=False)
    top = next(tops, None)
    bottom = next(bottoms, None)
    best = None
    best_denominator = 1
    while top is not None and bottom is not None:
        start = max(top[0], bottom[0])
        end = min(top[1], bottom[1])
        if start < end:
            a, b = top[2], bottom[2]
            # An affine difference reaches its minimum at one endpoint.
            # Shared endpoints count only as limits of a positive-width slab.
            numerator = min(
                b.numerator_at(x) * a.width - a.numerator_at(x) * b.width
                for x in (start, end)
            )
            denominator = a.width * b.width
            if best is None or numerator * best_denominator < best * denominator:
                best, best_denominator = numerator, denominator
        if top[1] == end:
            top = next(tops, None)
        if bottom[1] == end:
            bottom = next(bottoms, None)
    return None if best is None else best / best_denominator
