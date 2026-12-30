"""Static trust root. Review these imports and their callees like core source."""

from .diagnostics import column_balance, snapshot_geometry


def diagnostic(entry, handler, en, zh, *, requires=(), core=False, version="1.0.0", api_version=1):
    return handler, dict(
        version=version, api_version=api_version, kind="diagnostic", requires=list(requires),
        core=core, entry=entry, labels=dict(en=en, zh=zh),
        inputs=["placement_snapshot_v1"], outputs=["diagnostic_rows_v1"],
    )


TRUSTED = {
    "snapshot_geometry": diagnostic(
        "wafer_studio.extensions.diagnostics:snapshot_geometry", snapshot_geometry,
        "Snapshot geometry", "快照几何", core=True,
    ),
    "column_balance": diagnostic(
        "wafer_studio.extensions.diagnostics:column_balance", column_balance,
        "Column balance", "列平衡", requires=("snapshot_geometry",),
    ),
}
