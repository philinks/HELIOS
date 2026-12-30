"""Readback guards for optional title TEXT and existing rectangular frames."""
import sys,unittest,tempfile
from pathlib import Path
from types import SimpleNamespace
import klayout.db as kdb
ROOT=Path(__file__).resolve().parents[2]; sys.path.insert(0,str(ROOT/"scripts"/"audit"))
from check_export import AuditError,verify_optional_title
from wafer_studio.model import MAX_GDS_COORD,ValidationError,validate_wafer
from wafer_studio.workspace import Workspace
from wafer_studio.readback import frame_status

class TitleReadbackTests(unittest.TestCase):
    def setup_layout(self):
        layout=kdb.Layout(); layout.dbu=.001; top=layout.create_cell("WAFER_STUDIO")
        return layout,top
    def test_default_off_and_unique_world_coordinate_title(self):
        layout,top=self.setup_layout()
        verify_optional_title({"write_title_to_gds":False,"readback":{}},layout,top,{})
        pair=[900,0]; index=layout.layer(*pair); text=kdb.Text("Public Mask",kdb.Trans(0,False,0,45500000))
        text.halign=kdb.Text.HAlignCenter; text.valign=kdb.Text.VAlignCenter; top.shapes(index).insert(text)
        manifest={"write_title_to_gds":True,"auxiliary_layers":{"title":pair},
          "mask_title":"Public Mask","wafer":{"diameter_mm":100},
          "readback":{"title":{"content":"Public Mask","layer":pair,"x_um":0.,"y_um":45500.}}}
        verify_optional_title(manifest,layout,top,{"mask_title":"Public Mask"})
        top.shapes(index).insert(kdb.Text("Public Mask",kdb.Trans(0,False,1,45500000)))
        with self.assertRaises(AuditError): verify_optional_title(manifest,layout,top,{"mask_title":"Public Mask"})
    def test_title_world_coordinate_tampering_rejected(self):
        layout,top=self.setup_layout(); pair=[901,0]; top.shapes(layout.layer(*pair)).insert(
            kdb.Text("Mask A",kdb.Trans(0,False,0,45500000)))
        data={"write_title_to_gds":True,"auxiliary_layers":{"title":pair},"mask_title":"Mask A",
          "wafer":{"diameter_mm":100},"readback":{"title":{"content":"Mask A","layer":pair,"x_um":0.,"y_um":90.}}}
        with self.assertRaises(AuditError): verify_optional_title(data,layout,top,{"mask_title":"Mask A"})

class ExistingFrameClassificationTests(unittest.TestCase):
    def status(self, shapes):
        layout=kdb.Layout(); cell=layout.create_cell("DIE"); layer=layout.layer(20,0)
        for shape in shapes: cell.shapes(layer).insert(shape)
        return frame_status(SimpleNamespace(layout=layout,cell=cell),[20,0])
    def test_closed_path_and_four_rectangles(self):
        path=kdb.Path([kdb.Point(0,0),kdb.Point(10000,0),kdb.Point(10000,8000),kdb.Point(0,8000),kdb.Point(0,0)],100)
        self.assertEqual(self.status([path]),"closed_path")
        bars=[kdb.Box(0,0,10000,500),kdb.Box(0,7500,10000,8000),
              kdb.Box(0,500,500,7500),kdb.Box(9500,500,10000,7500)]
        self.assertEqual(self.status(bars),"four_sides")
    def test_closed_ring_and_residual_edge_are_distinguished(self):
        polygon=kdb.Polygon([kdb.Point(0,0),kdb.Point(10000,0),kdb.Point(10000,8000),kdb.Point(0,8000)])
        polygon.insert_hole([kdb.Point(500,500),kdb.Point(9500,500),kdb.Point(9500,7500),kdb.Point(500,7500)])
        self.assertEqual(self.status([polygon]),"closed_ring")
        self.assertEqual(self.status([kdb.Box(0,0,10000,500),kdb.Box(9500,500,10000,8000)]),"incomplete")

class NumericBoundaryTests(unittest.TestCase):
    def test_signed_32_bit_dbu_boundary(self):
        limit=MAX_GDS_COORD*.001/500
        validate_wafer({"diameter_mm":limit,"edge_exclusion_mm":3,"gap_um":0})
        with self.assertRaises(ValidationError):
            validate_wafer({"diameter_mm":limit+1e-6,"edge_exclusion_mm":3,"gap_um":0})

class DraftRobustnessTests(unittest.TestCase):
    def test_corrupt_saved_draft_fails_closed_without_overwriting_recovery_input(self):
        with tempfile.TemporaryDirectory(prefix="corrupt draft ") as temp:
            root=Path(temp); ws=Workspace(root/"work",root)
            ws.plan_path.write_bytes(b'{"schema_version":')
            before=ws.plan_path.read_bytes()
            with self.assertRaises(ValidationError) as raised: ws.plan()
            self.assertEqual(raised.exception.field,"plan.json")
            self.assertEqual(ws.plan_path.read_bytes(),before)

if __name__=="__main__": unittest.main()

