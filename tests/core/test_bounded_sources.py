"""Exercise bounded reads from live, content-bound GDS files."""

from contextlib import nullcontext
from hashlib import sha256
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, call, patch

from test_core import fixture
from wafer_studio import sources
from wafer_studio.model import ValidationError


class BoundedSourceTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory(prefix="bounded-sources-", dir=os.environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.path = self.root / "fixture.gds"
        self.data = fixture(self.path)

    def test_exact_limit_reads_length_and_eof_and_oversize_reads_nothing(self):
        size = len(self.data)
        for limit in (size, size - 1):
            with self.subTest(limit=limit), self.path.open("rb") as stream:
                observed = Mock(wraps=stream)
                with patch.object(Path, "open", return_value=nullcontext(observed)), \
                        patch.object(sources, "MAX_GDS_BYTES", limit):
                    if size == limit:
                        self.assertEqual(sources.source_bytes(self.path), self.data)
                        self.assertEqual(observed.read.call_args_list, [call(size), call(1)])
                    else:
                        with self.assertRaisesRegex(ValidationError, "exceeds the 128 MiB input limit"):
                            sources.source_bytes(self.path)
                        observed.read.assert_not_called()

    def test_size_changes_between_fstat_and_read(self):
        size = len(self.data)
        for difference, limit, message in (
            (-8, size + 1, "size changed"),
            (1, size + 1, "size changed"),
            (1, size, "exceeds the 128 MiB input limit"),
        ):
            with self.subTest(difference=difference, limit=limit):
                self.path.write_bytes(self.data)

                def mutate_after_stat(fd):
                    info = os.fstat(fd)
                    self.assertEqual(info.st_size, size)
                    with self.path.open("r+b") as writer:
                        writer.truncate(size + difference)
                    return info

                with patch.object(sources, "fstat", side_effect=mutate_after_stat) as opened, \
                        patch.object(sources, "MAX_GDS_BYTES", limit):
                    with self.assertRaisesRegex(ValidationError, message):
                        sources.source_bytes(self.path)
                opened.assert_called_once()
                self.assertEqual(self.path.stat().st_size, size + difference)

    def test_empty_directory_missing_and_corrupt_gds(self):
        self.path.unlink()
        self.assertEqual(sources.scan(self.root, {}), ([], []))
        with self.assertRaisesRegex(ValidationError, "GDS file is missing"):
            sources.source_bytes(self.path)
        for data in (b"", b"corrupt"):
            with self.subTest(data=data):
                self.path.write_bytes(data)
                catalog, issues = sources.scan(self.root, {})
                self.assertEqual(catalog, [])
                self.assertEqual(issues, [dict(code="invalid_gds", ids=[self.path.name],
                                               message="File does not have a GDSII header.")])

    def test_warm_catalog_rehashes_equal_length_replacements(self):
        cache = {}
        original = sha256(self.data).hexdigest()
        self.assertEqual(sources.scan(self.root, cache)[0][0]["source_sha256"], original)
        self.assertEqual(sources.bound_source(self.root, self.path.name, original).sha256, original)
        replacement = fixture(self.path, width=1000501)
        self.assertEqual(len(replacement), len(self.data))
        updated = sha256(replacement).hexdigest()
        self.assertNotEqual(updated, original)
        self.assertEqual(sources.scan(self.root, cache)[0][0]["source_sha256"], updated)
        with self.assertRaisesRegex(ValidationError, "changed since the plan was bound"):
            sources.bound_source(self.root, self.path.name, original)
