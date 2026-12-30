"""Independent guards for grouped export metadata and written-GDS spacing."""
import sys, unittest, tempfile, hashlib, os
from pathlib import Path
from copy import deepcopy
import klayout.db as kdb
ROOT=Path(__file__).resolve().parents[2]; sys.path.insert(0,str(ROOT/"scripts"/"audit"))
from check_export import AuditError, canonical_digest, verify_groups, verify_column_spacing, _region_same_x_gap, check_export
from wafer_studio.groups import group_action
from wafer_studio.model import validate_plan
from wafer_studio.workspace import Workspace

class GroupMetadataTests(unittest.TestCase):
    def base(self):
        return {"plan":{"chips":[
            {"id":"a","raw_source":"SiN/a.gds","source_sha256":"a"*64,"x":0.,"y":10.,"rot":0},
            {"id":"b","raw_source":"SOI/b.gds","source_sha256":"b"*64,"x":0.,"y":0.,"rot":1}],
            "groups":[{"id":"g","x_um":0.,"y_um":10.,"rot":0,"members":[
            {"chip_id":"a","raw_source":"SiN/a.gds","source_sha256":"a"*64,"dx_um":0.,"dy_um":0.,"rot":0},
            {"chip_id":"b","raw_source":"SOI/b.gds","source_sha256":"b"*64,"dx_um":0.,"dy_um":-10.,"rot":1}]}]},
            "groups":[{"id":"g","x_um":0.,"y_um":10.,"rot":0,"members":[
            {"chip_id":"a","raw_source":"SiN/a.gds","source_sha256":"a"*64,"dx_um":0.,"dy_um":0.,"rot":0},
            {"chip_id":"b","raw_source":"SOI/b.gds","source_sha256":"b"*64,"dx_um":0.,"dy_um":-10.,"rot":1}]}]}
    def test_valid_group_and_gds_witness(self):
        data=self.base(); layout=kdb.Layout(); top=layout.create_cell("WAFER_STUDIO"); top.set_property(127,canonical_digest(data["groups"]))
        verify_groups(data,data["plan"],top)
    def test_spacing_reads_nested_rotated_member_geometry(self):
        layout=kdb.Layout(); layout.dbu=.001; layer=layout.layer(10,0); top=layout.create_cell("WAFER_STUDIO")
        low=layout.create_cell("PLACED_LOW"); low.shapes(layer).insert(kdb.Box(-1000,-2000,1000,2000))
        core=layout.create_cell("NESTED_CORE"); core.shapes(layer).insert(kdb.Box(-2000,-1000,2000,1000))
        high=layout.create_cell("PLACED_HIGH"); high.insert(kdb.CellInstArray(core.cell_index(),kdb.Trans(1,False,0,8000)))
        top.insert(kdb.CellInstArray(low.cell_index(),kdb.Trans())); top.insert(kdb.CellInstArray(high.cell_index(),kdb.Trans()))
        rows=[{"id":"lo","cell":"PLACED_LOW","col_id":"c"},{"id":"hi","cell":"PLACED_HIGH","col_id":"c"}]
        plan={"column_spacing_layers":[[10,0]],"col_boxes":[{"id":"c","name":"C"}]}
        claim={"schema_version":1,"dbu_um":.001,"layers":[[10,0]],"columns":[{"col_id":"c","name":"C","reason":None,"pairs":[
          {"lower_chip_id":"lo","upper_chip_id":"hi","center_pitch_um":8.,"bbox_gap_um":4.,"same_x_clearance_um":4.,"reason":None}]}]}
        result=verify_column_spacing({"placements":rows,"readback":{"column_spacing":claim}},layout,top,plan)
        self.assertAlmostEqual(result["columns"][0]["pairs"][0]["same_x_clearance_um"],4.)

    def test_empty_single_member_and_no_layer_selection_reasons(self):
        layout=kdb.Layout(); layout.dbu=.001; top=layout.create_cell("WAFER_STUDIO")
        cell=layout.create_cell("PLACED_ONE"); cell.shapes(layout.layer(3,0)).insert(kdb.Box(0,0,100,100))
        top.insert(kdb.CellInstArray(cell.cell_index(),kdb.Trans()))
        plan={"column_spacing_layers":[],"col_boxes":[{"id":"empty","name":"Empty"},{"id":"one","name":"One"}]}
        data={"placements":[{"id":"a","cell":"PLACED_ONE","col_id":"one"}],
              "readback":{"column_spacing":{"schema_version":1,"dbu_um":.001,"layers":[],"columns":[
                {"col_id":"empty","name":"Empty","reason":"empty_column","pairs":[]},
                {"col_id":"one","name":"One","reason":"single_member","pairs":[]}]}}}
        result=verify_column_spacing(data,layout,top,plan)
        self.assertEqual([c["reason"] for c in result["columns"]],["empty_column","single_member"])

    def test_member_path_hash_transform_and_witness_tampering_rejected(self):
        for field,value in (("source_sha256","c"*64),("raw_source","SiN/b.gds"),("dx_um",2.)):
            data=self.base(); data["groups"][0]["members"][1][field]=value
            with self.subTest(field=field),self.assertRaises(AuditError): verify_groups(data,data["plan"])
        data=self.base(); bad_layout=kdb.Layout(); top=bad_layout.create_cell("WAFER_STUDIO")
        with self.assertRaises(AuditError): verify_groups(data,data["plan"],top)
    def test_missing_or_repeated_member_rejected(self):
        data=self.base(); data["groups"][0]["members"][1]["chip_id"]="lost"
        with self.assertRaises(AuditError): verify_groups(data,data["plan"])
        data=self.base(); data["groups"][0]["members"][1]["chip_id"]="a"
        with self.assertRaises(AuditError): verify_groups(data,data["plan"])
    def test_same_x_gap_and_no_common_x_reason(self):
        low=kdb.Region(kdb.Box(0,0,10,2)); high=kdb.Region(kdb.Box(0,6,10,8))
        self.assertEqual(_region_same_x_gap(low,high),(4.0,None))
        no_x=kdb.Region(kdb.Box(20,6,30,8))
        self.assertEqual(_region_same_x_gap(low,no_x),(None,"no_common_x"))
        self.assertEqual(_region_same_x_gap(kdb.Region(),high),(None,"empty_layer_geometry"))
        overlap=kdb.Region(kdb.Box(5,1,12,4))
        self.assertEqual(_region_same_x_gap(low,overlap),(0.0,None))

    def test_column_spacing_is_recomputed_against_serialized_boxes(self):
        layout=kdb.Layout(); layout.dbu=.001; layer=layout.layer(10,0); top=layout.create_cell("WAFER_STUDIO")
        low=layout.create_cell("PLACED_A"); low.shapes(layer).insert(kdb.Box(-1000,-2000,1000,2000))
        high=layout.create_cell("PLACED_B"); high.shapes(layer).insert(kdb.Box(-1000,6000,1000,10000))
        top.insert(kdb.CellInstArray(low.cell_index(),kdb.Trans()))
        top.insert(kdb.CellInstArray(high.cell_index(),kdb.Trans()))
        rows=[{"id":"a","cell":"PLACED_A","col_id":"c"},{"id":"b","cell":"PLACED_B","col_id":"c"}]
        plan={"column_spacing_layers":[[10,0]],"col_boxes":[{"id":"c","name":"C"}]}
        readback={"schema_version":1,"dbu_um":.001,"layers":[[10,0]],"columns":[
          {"col_id":"c","name":"C","reason":None,"pairs":[
           {"lower_chip_id":"a","upper_chip_id":"b","center_pitch_um":8.,
            "bbox_gap_um":4.,"same_x_clearance_um":4.,"reason":None}]}]}
        data={"readback":{"column_spacing":readback},"placements":rows}
        result=verify_column_spacing(data,layout,top,plan)
        self.assertEqual(result["columns"][0]["pairs"][0]["same_x_clearance_um"],4.)
        readback["columns"][0]["pairs"][0]["bbox_gap_um"]=3.
        with self.assertRaises(AuditError): verify_column_spacing(data,layout,top,plan)

    def test_spacing_requires_explicit_null_with_the_correct_reason(self):
        layout = kdb.Layout()
        layout.dbu = .001
        layer = layout.layer(10, 0)
        top = layout.create_cell("WAFER_STUDIO")
        for name, y in (("LOW", 0), ("HIGH", 6000)):
            cell = layout.create_cell(name)
            cell.shapes(layer).insert(kdb.Box(0, y, 2000, y + 2000))
            top.insert(kdb.CellInstArray(cell.cell_index(), kdb.Trans()))
        rows = [{"id": name.lower(), "cell": name, "col_id": "c"} for name in ("LOW", "HIGH")]
        plan = {"col_boxes": [{"id": "c", "name": "C"}]}
        for selected, reason in (([], "no_layers_selected"), ([[11, 2]], "empty_layer_geometry")):
            plan["column_spacing_layers"] = selected
            pair = {"lower_chip_id": "low", "upper_chip_id": "high", "center_pitch_um": 6.,
                    "bbox_gap_um": 4., "same_x_clearance_um": None, "reason": reason}
            report = {"schema_version": 1, "dbu_um": .001, "layers": selected, "columns": [
                {"col_id": "c", "name": "C", "reason": None, "pairs": [pair]}
            ]}
            data = {"placements": rows, "readback": {"column_spacing": report}}
            self.assertEqual(verify_column_spacing(data, layout, top, plan), report)
            for key in ("same_x_clearance_um", "reason"):
                with self.subTest(selected=selected, key=key):
                    value = pair.pop(key)
                    with self.assertRaisesRegex(AuditError, rf"Column spacing {key} is missing"):
                        verify_column_spacing(data, layout, top, plan)
                    pair[key] = value

    def test_duplicate_group_ids_are_rejected_even_with_distinct_members(self):
        data = self.base()
        plan = data["plan"]
        other_chips = [chip | {"id": chip["id"] + "-other", "x": 200} for chip in plan["chips"]]
        other_group = deepcopy(plan["groups"][0])
        other_group["x_um"] = 200
        for member in other_group["members"]:
            member["chip_id"] += "-other"
        plan["chips"].extend(other_chips)
        plan["groups"].append(other_group)
        data["groups"] = plan["groups"]
        with self.assertRaisesRegex(AuditError, "Group ID is missing or repeated"):
            verify_groups(data, plan)


class GroupLifecycleTests(unittest.TestCase):
    def test_three_member_merge_keeps_all_path_hash_bindings(self):
        from tempfile import TemporaryDirectory
        import hashlib
        from wafer_studio.groups import group_action
        from wafer_studio.model import validate_plan
        from wafer_studio.workspace import Workspace
        with TemporaryDirectory(prefix="group three ") as temp:
            root=Path(temp); ws=Workspace(root/"work",root)
            layout=kdb.Layout(); layout.dbu=.001; top=layout.create_cell("DIE")
            top.shapes(layout.layer(1,0)).insert(kdb.Box(-100000,-50000,100000,50000))
            src=root/"d.gds"; layout.write(str(src)); blob=src.read_bytes()
            names=["SiN/test-die.gds","SOI/test-die.gds","Hybrid/test-die.gds"]
            ws.import_files([(name,blob) for name in names]); state=ws.init(); plan=state["plan"]
            plan["chips"]=[{"id":str(i),"raw_source":name,"source_sha256":hashlib.sha256(blob).hexdigest(),
                            "x":(i-1)*1000.,"y":0.,"rot":0,"col_id":None} for i,name in enumerate(names)]
            result=group_action(validate_plan(plan),{"action":"merge_horizontal","chip_ids":["0","1","2"]},state["catalog"])
            self.assertEqual(len(result["plan"]["groups"][0]["members"]),3)
            self.assertEqual({m["raw_source"] for m in result["plan"]["groups"][0]["members"]},set(names))
            self.assertEqual({m["source_sha256"] for m in result["plan"]["groups"][0]["members"]},{hashlib.sha256(blob).hexdigest()})

    def test_merge_rotate_copy_split_save_reopen_and_export_readback(self):
        from tempfile import TemporaryDirectory
        with TemporaryDirectory(prefix="group regression ") as temp:
            root=Path(temp); ws=Workspace(root/"work",root)
            layout=kdb.Layout(); layout.dbu=.001; top=layout.create_cell("DIE")
            top.shapes(layout.layer(1,3)).insert(kdb.Box(-500000,-250000,500000,250000))
            options=kdb.SaveLayoutOptions(); options.gds2_write_timestamps=False
            source=root/"one.gds"; layout.write(str(source),options); blob=source.read_bytes()
            ws.import_files([("SiN/test-die.gds",blob),("SOI/test-die.gds",blob)])
            state=ws.init(); plan=state["plan"]
            plan["chips"]=[{"id":"a","raw_source":"SiN/test-die.gds","source_sha256":hashlib.sha256(blob).hexdigest(),"x":-1500.,"y":0.,"rot":0,"col_id":None},
                           {"id":"b","raw_source":"SOI/test-die.gds","source_sha256":hashlib.sha256(blob).hexdigest(),"x":1500.,"y":0.,"rot":0,"col_id":None}]
            result=group_action(validate_plan(plan),{"action":"merge_horizontal","chip_ids":["a","b"]},state["catalog"])
            grouped=result["plan"]; gid=result["group_id"]; origin=next(g for g in grouped["groups"] if g["id"]==gid)
            original=[(c["id"],c["x"],c["y"],c["rot"]) for c in grouped["chips"]]
            moved=group_action(validate_plan(grouped),{"action":"move","group_id":gid,"x_um":origin["x_um"]+200.,"y_um":origin["y_um"]+100.},state["catalog"])["plan"]
            grouped=group_action(validate_plan(moved),{"action":"move","group_id":gid,"x_um":origin["x_um"],"y_um":origin["y_um"]},state["catalog"])["plan"]
            for _ in range(4): grouped=group_action(validate_plan(grouped),{"action":"rotate","group_id":gid,"x_um":origin["x_um"],"y_um":origin["y_um"]},state["catalog"])["plan"]
            self.assertEqual(original,[(c["id"],c["x"],c["y"],c["rot"]) for c in grouped["chips"]])
            duplicate=group_action(validate_plan(grouped),{"action":"duplicate","group_id":gid},state["catalog"])["plan"]
            self.assertEqual(len({c["id"] for c in duplicate["chips"]}),4)
            self.assertEqual(len({m["chip_id"] for g in duplicate["groups"] for m in g["members"]}),4)
            copied=next(g for g in duplicate["groups"] if g["id"]!=gid)
            split=group_action(validate_plan(duplicate),{"action":"split","group_id":copied["id"]},state["catalog"])["plan"]
            self.assertEqual(len(split["groups"]),1)
            split=group_action(validate_plan(split),{"action":"form_col","group_id":gid},state["catalog"])["plan"]
            split["column_spacing_layers"]=[[1,3]]
            saved=ws.action("save",{"plan":split,"base_sha256":ws.init()["base_sha256"]})["plan"]
            reopened=Workspace(root/"work",root).init()["plan"]
            self.assertEqual(saved,reopened)
            preview=ws.action("preview",{"plan":saved,"base_sha256":ws.init()["base_sha256"]})
            delivery=ws.action("export",{"plan":preview["plan"],"base_sha256":ws.init()["base_sha256"],"preview_sha256":preview["preview_sha256"]})
            export=ws.exports/delivery["artifacts"][-1]["url"].split("/")[-2]
            audit=check_export(ws.exports/export/"manifest.json",ws.inputs)
            self.assertTrue(audit["ok"])
            first_gds=(ws.exports/export/"wafer.gds").read_bytes()
            toggled=deepcopy(saved); toggled["column_spacing_layers"]=[]
            pv2=ws.action("preview",{"plan":toggled,"base_sha256":ws.init()["base_sha256"]})
            second=ws.action("export",{"plan":pv2["plan"],"base_sha256":ws.init()["base_sha256"],"preview_sha256":pv2["preview_sha256"]})
            export2=ws.exports/second["artifacts"][-1]["url"].split("/")[-2]
            self.assertEqual(first_gds,(ws.exports/export2/"wafer.gds").read_bytes())
            self.assertNotEqual(audit["column_spacing"]["layers"],[])

if __name__=="__main__": unittest.main()

