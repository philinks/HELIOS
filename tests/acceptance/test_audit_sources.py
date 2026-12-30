"""Verify the independent auditor's bounded catalog reads."""

from contextlib import nullcontext
from hashlib import sha256
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, call, patch

import klayout.db as kdb

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "audit"))
import check_export as audit


class AuditSourceTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory(prefix="audit-sources-", dir=os.environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.path = self.root / "source.gds"
        self.data = self.write_gds(1000)
        self.identity = (self.path.name, sha256(self.data).hexdigest())

    def write_gds(self, width):
        layout = kdb.Layout()
        layout.dbu = 0.001
        top = layout.create_cell("DIE")
        top.shapes(layout.layer(1, 0)).insert(kdb.Box(0, 0, width, 2000))
        options = kdb.SaveLayoutOptions()
        options.gds2_write_timestamps = False
        layout.write(str(self.path), options)
        return self.path.read_bytes()

    def test_exact_limit_reads_length_and_eof_and_oversize_reads_nothing(self):
        size = len(self.data)
        for limit in (size, size - 1):
            with self.subTest(limit=limit), self.path.open("rb") as stream:
                observed = Mock(wraps=stream)
                with patch.object(Path, "open", return_value=nullcontext(observed)), \
                        patch.object(audit, "MAX_SOURCE_BYTES", limit):
                    catalog = audit.catalog_sources(self.root)
                if limit == size:
                    self.assertEqual(catalog, {self.identity: (1.0, 2.0)})
                    self.assertEqual(observed.read.call_args_list, [call(size), call(1)])
                else:
                    self.assertEqual(catalog, {})
                    observed.read.assert_not_called()

    def test_truncated_and_growing_files_are_excluded(self):
        size = len(self.data)
        for difference in (-8, 1):
            with self.subTest(difference=difference):
                self.path.write_bytes(self.data)

                def mutate_after_stat(fd):
                    info = os.fstat(fd)
                    self.assertEqual(info.st_size, size)
                    with self.path.open("r+b") as writer:
                        writer.truncate(size + difference)
                    return info

                with patch.object(audit, "fstat", side_effect=mutate_after_stat) as opened, \
                        patch.object(audit, "MAX_SOURCE_BYTES", size + 1):
                    self.assertEqual(audit.catalog_sources(self.root), {})
                opened.assert_called_once()
                self.assertEqual(self.path.stat().st_size, size + difference)

    def test_empty_and_invalid_inputs_do_not_count(self):
        self.path.unlink()
        self.assertEqual(audit.catalog_sources(self.root), {})
        for data in (b"", b"corrupt"):
            with self.subTest(data=data):
                self.path.write_bytes(data)
                self.assertEqual(audit.catalog_sources(self.root), {})

    def test_coverage_refuses_a_same_size_source_replacement(self):
        raw, bound_sha = self.identity
        source = dict(raw_source=raw, source_sha256=bound_sha)
        plan = {"platform": {"devices": [source]}}
        manifest = dict(placements=[source], inputs=[source], stats={"unplaced": 0})
        self.assertEqual(audit.verify_source_coverage(plan, manifest, self.root), [])
        replacement = self.write_gds(1500)
        self.assertEqual(len(replacement), len(self.data))
        self.assertEqual(audit.catalog_sources(self.root), {(raw, sha256(replacement).hexdigest()): (1.5, 2.0)})
        with self.assertRaisesRegex(audit.AuditError, "different SHA-256"):
            audit.verify_source_coverage(plan, manifest, self.root)
