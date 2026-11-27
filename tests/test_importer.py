import importlib.util
import io
import os
import unittest
from pathlib import Path

from openpyxl import Workbook


SOURCE = Path(os.environ.get(
    "RAIL_SOURCE_WORKBOOK",
    Path.home() / "Desktop/方案/高铁线路图/（清洁版）高铁线路明细—郑州局10.xlsx",
))
HEADERS = (
    "序号", "运行车次", "始发站", "终到站", "始发时间", "终到时间", "运行时间",
    "途径站点", "运行里程", "预估客流量\n（月/人次）", "途径省份", "覆盖核心城市",
    "核心线路", "车型",
)


def import_workbook(source):
    spec = importlib.util.find_spec("importer")
    if spec is None:
        raise AssertionError("缺少 importer.import_workbook")
    from importer import import_workbook as parse
    return parse(source)


def example_workbook():
    book = Workbook()
    sheet = book.active
    sheet.title = "汇总表"
    sheet.append(["高铁列车线路"])
    sheet.append(HEADERS)
    sheet.append([
        3, " d7851／4 ", "焦作", "郑州东", "23:57", "次日00:15", "=F3-E3",
        "焦作--黄河景区-郑州-郑州东", 92, 29424, "河南", "焦作、郑州",
        "郑焦城际铁路", "CR300BF",
    ])
    sheet.append([
        None, "G353/G356", "郑州东", "上海虹桥站", "12:55", "20:20", "=F4-E4",
        "郑州东-=郑州东-上海虹桥站", 981, None, None, None, None, None,
    ])
    sheet.append([
        4, "D318/5", "呼和浩特东", "郑州东", "14:33", "21:34", "07:01",
        "呼和浩特东-太原南-郑州", 982, 50573, "山西、河南", "呼和浩特、郑州",
        None, "CR300BF",
    ])
    sheet.append([4, "G353/G356", "上海虹桥", "郑州东", "09:30", "11:22", "01:52", "上海虹桥-郑州东"])
    for col in "AKLN":
        sheet.merge_cells(f"{col}3:{col}4")
    file = io.BytesIO()
    book.save(file)
    file.seek(0)
    return file


class ImporterTests(unittest.TestCase):
    def test_sheet_count_labeled_aliases_and_independent_ids(self):
        result = import_workbook(example_workbook())
        self.assertEqual(result["summary"]["routeCount"], 4)
        self.assertEqual(result["summary"]["groupCount"], 2)
        self.assertEqual(result["summary"]["slashCount"], 4)
        one, two, _, four = result["routes"]
        self.assertEqual(one["code"], "d7851／4")
        self.assertEqual(one["aliases"], ["D7851", "D7854"])
        self.assertEqual(two["aliases"], ["G353", "G356"])
        self.assertNotEqual(two["id"], four["id"])
        self.assertEqual([route["id"] for route in result["routes"]], [
            route["id"] for route in import_workbook(example_workbook())["routes"]
        ])

    def test_merges_apply_only_within_their_actual_ranges(self):
        routes = import_workbook(example_workbook())["routes"]
        self.assertEqual(routes[1]["group"], 3)
        self.assertEqual(routes[1]["provinces"], ["河南"])
        self.assertEqual(routes[1]["cities"], ["焦作", "郑州"])
        self.assertEqual(routes[1]["trainType"], "CR300BF")
        self.assertEqual(routes[1]["corridors"], [])
        self.assertEqual(routes[3]["provinces"], [])

    def test_stop_sequence_keeps_conflict_and_raw_names(self):
        routes = import_workbook(example_workbook())["routes"]
        self.assertEqual(routes[0]["stops"], ["焦作", "黄河景区", "郑州", "郑州东"])
        self.assertEqual(routes[1]["to"], "上海虹桥")
        self.assertEqual(routes[1]["stops"], ["郑州东", "郑州东", "上海虹桥"])
        self.assertIn("=郑州东", routes[1]["raw"]["stops"])
        self.assertFalse(routes[1]["endpointConflict"])
        conflict = routes[2]
        self.assertEqual(conflict["to"], "郑州东")
        self.assertEqual(conflict["stops"][-1], "郑州")
        self.assertTrue(conflict["endpointConflict"])
        self.assertTrue(conflict["issues"])

    def test_next_day_durations_work_without_excel_formula_cache(self):
        routes = import_workbook(example_workbook())["routes"]
        self.assertEqual(routes[0]["depart"], "23:57")
        self.assertEqual(routes[0]["arrive"], "00:15")
        self.assertEqual(routes[0]["arrivalDayOffset"], 1)
        self.assertEqual(routes[0]["duration"], "00:18")
        self.assertEqual(routes[1]["duration"], "07:25")

    @unittest.skipUnless(SOURCE.exists(), "原始交路表仅在作者工作区或 RAIL_SOURCE_WORKBOOK 提供")
    def test_source_workbook_complete_and_known_conflicts_retained(self):
        result = import_workbook(SOURCE)
        self.assertEqual(result["summary"]["routeCount"], 345)
        self.assertEqual(result["summary"]["groupCount"], 84)
        self.assertEqual(result["summary"]["slashCount"], 107)
        self.assertEqual(result["summary"]["rawStationCount"], 485)
        by_code = {route["code"]: route for route in result["routes"]}
        self.assertEqual(len(by_code), 345)
        self.assertEqual(by_code["D7851/4"]["aliases"], ["D7851", "D7854"])
        self.assertEqual(by_code["D3365"]["provinces"], ["河南", "山西"])
        self.assertIn("郑焦城际铁路", by_code["D3365"]["corridors"])
        self.assertTrue(by_code["D318/5"]["endpointConflict"])
        self.assertTrue(by_code["G3860/57"]["endpointConflict"])
        self.assertIn("郑州东", by_code["G1824/1"]["stops"])
        self.assertEqual(by_code["G1824/1"]["stops"][-1], "上海虹桥")
        self.assertFalse(by_code["G1824/1"]["endpointConflict"])


if __name__ == "__main__":
    unittest.main()
