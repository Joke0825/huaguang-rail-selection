"""Read the interchange workbook without modifying its source worksheets."""

from argparse import ArgumentParser
from collections import Counter
from datetime import datetime, time, timedelta
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from unicodedata import normalize

from openpyxl import load_workbook


FIELDS = {
    "序号": "group",
    "运行车次": "code",
    "始发站": "from",
    "终到站": "to",
    "始发时间": "depart",
    "终到时间": "arrive",
    "运行时间": "duration",
    "途径站点": "stops",
    "途经站点": "stops",
    "运行里程": "km",
    "预估客流量(月/人次)": "passengers",
    "途径省份": "provinces",
    "途经省份": "provinces",
    "覆盖核心城市": "cities",
    "核心线路": "corridors",
    "车型": "trainType",
}
REQUIRED = {"group", "code", "from", "to", "stops"}
GROUP_FIELDS = {"group", "provinces", "cities", "corridors", "trainType"}
CONTROLS = str.maketrans("", "", "\u200b\u200c\u200d\ufeff")
STATION_ALIASES = {"上海虹桥站": "上海虹桥"}
STOP_SEPARATOR = re.compile(r"(?:[-‐‑‒–—―－]+|[、,，;；→>\r\n]+)")
LIST_SEPARATOR = re.compile(r"[、,，;；\r\n]+")


def _source_text(value):
    return "" if value is None else str(value).strip()


def _clean(value):
    return _source_text(value).translate(CONTROLS).strip()


def _canonical_station(value):
    station = _clean(value).lstrip("=＝").strip()
    return STATION_ALIASES.get(station, station)


def _labels(value):
    return list(dict.fromkeys(
        label for part in LIST_SEPARATOR.split(_source_text(value)) if (label := _clean(part))
    ))


def _code_key(value):
    return re.sub(r"\s+", "", normalize("NFKC", _clean(value))).upper()


def _aliases(key):
    aliases = []
    for part in key.split("/"):
        complete = re.fullmatch(r"([A-Z]+)(\d+)", part)
        if complete:
            prefix, digits = complete.groups()
        elif aliases and part.isdigit() and len(part) <= len(digits):
            digits = digits[:len(digits) - len(part)] + part
        else:
            return []
        aliases.append(prefix + digits)
    return list(dict.fromkeys(aliases))


def _minutes(value, *, duration=False):
    if isinstance(value, timedelta):
        return round(value.total_seconds() / 60) if value.total_seconds() >= 0 else None
    if isinstance(value, datetime):
        value = value.time()
    if isinstance(value, time):
        return value.hour * 60 + value.minute
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return round(value * 1440) if math.isfinite(value) and value >= 0 else None
    match = re.search(r"(?<!\d)(\d{1,3})[:：]([0-5]\d)(?!\d)", _clean(value))
    if not match:
        return None
    hour, minute = (int(part) for part in match.groups())
    if hour >= 24 and not duration:
        return None
    return hour * 60 + minute


def _format_minutes(minutes):
    return "" if minutes is None else f"{minutes // 60:02d}:{minutes % 60:02d}"


def _number(value):
    if isinstance(value, bool) or value is None or value == "":
        return None
    try:
        number = float(normalize("NFKC", str(value)).replace(",", ""))
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number) or number < 0:
        return None
    return int(number) if number.is_integer() else number


def _raw_value(value):
    if isinstance(value, (datetime, time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return str(value)
    return value


def _column_map(sheet):
    for row in sheet.iter_rows(max_row=min(sheet.max_row, 30)):
        fields = {}
        for cell in row:
            header = re.sub(r"\s+", "", normalize("NFKC", _clean(cell.value)))
            if header in FIELDS:
                fields[FIELDS[header]] = cell.column
        if REQUIRED.issubset(fields):
            return row[0].row, fields
    raise ValueError("在「汇总表」中找不到完整列名：序号、运行车次、始发站、终到站、途径站点。")


def _merged_anchors(sheet, header, columns):
    anchors = {}
    relevant_columns = {column for field, column in columns.items() if field in GROUP_FIELDS}
    for region in sheet.merged_cells.ranges:
        if region.min_col != region.max_col or region.min_col not in relevant_columns:
            continue
        for row in range(max(header + 1, region.min_row), region.max_row + 1):
            anchors[row, region.min_col] = region.min_row
    return anchors


def _route_ids(routes, code_keys):
    totals = Counter(code_keys)
    assigned = Counter()
    for route, key in zip(routes, code_keys):
        base = key.replace("/", "-")
        if totals[key] == 1:
            route["id"] = base
            continue
        identity = [route[field] for field in ("group", "from", "to", "depart", "arrive")]
        digest = sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()[:12]
        suffix = f"{base}-{digest}"
        assigned[suffix] += 1
        route["id"] = suffix if assigned[suffix] == 1 else f"{suffix}-{assigned[suffix]}"


def _read_sheets(source):
    if hasattr(source, "seek"):
        source.seek(0)
    workbook = load_workbook(source, data_only=False)
    if hasattr(source, "seek"):
        source.seek(0)
    cached_workbook = load_workbook(source, data_only=True)
    try:
        if "汇总表" not in workbook.sheetnames:
            raise ValueError("工作簿缺少「汇总表」工作表。")
        return workbook["汇总表"], cached_workbook["汇总表"]
    finally:
        workbook.close()
        cached_workbook.close()


def _build_route(row, raw, effective):
    messages = []
    code = _source_text(effective["code"])
    key = _code_key(code)
    aliases = _aliases(key)
    if not aliases:
        messages.append("车次编号格式待核。")
    if not effective["group"]:
        messages.append("序号为空或无法识别，暂列未归组。")

    start = _canonical_station(effective["from"])
    finish = _canonical_station(effective["to"])
    raw_stops = [part.strip() for part in STOP_SEPARATOR.split(_source_text(effective["stops"])) if part.strip()]
    stops = [_canonical_station(part) for part in raw_stops]
    if stops != raw_stops:
        messages.append("经停列含需规范化的站名或字符，原文保留。")
    stops = [station for station in stops if station]
    if len(stops) < 2:
        messages.append("途经站序少于两个站点。")

    endpoint_conflict = False
    for label, station, observed in (
        ("始发", start, stops[0] if stops else ""),
        ("终到", finish, stops[-1] if stops else ""),
    ):
        if not station:
            messages.append(f"{label}站缺失。")
        elif observed and station != observed:
            endpoint_conflict = True
            messages.append(f"{label}站列为「{station}」，经停站序为「{observed}」。")

    depart = _minutes(effective["depart"])
    arrive = _minutes(effective["arrive"])
    arrival_day = 0
    if depart is not None and arrive is not None:
        arrive_raw = _clean(effective["arrive"])
        arrival_day = int(arrive < depart or "次日" in arrive_raw or "+1" in arrive_raw)
    expected_duration = None if depart is None or arrive is None else arrive - depart + 1440 * arrival_day
    duration = _minutes(effective["duration"], duration=True)
    if duration is None:
        duration = expected_duration
    elif expected_duration is not None and duration != expected_duration:
        messages.append("表中运行时间与始终发时刻之差不一致。")
    km = _number(effective["km"])
    passengers = _number(effective["passengers"])
    for label, field, parsed in (
        ("始发时间", "depart", depart), ("终到时间", "arrive", arrive),
        ("运行里程", "km", km), ("预估客流量", "passengers", passengers),
    ):
        if _clean(effective[field]) and parsed is None:
            messages.append(f"{label}无法识别。")

    route = {
        "id": "",
        "code": code,
        "aliases": aliases,
        "group": effective["group"],
        "from": start,
        "to": finish,
        "depart": _format_minutes(depart),
        "arrive": _format_minutes(arrive),
        "duration": _format_minutes(duration),
        "arrivalDayOffset": arrival_day,
        "stops": stops,
        "km": km,
        "passengers": passengers,
        "provinces": _labels(effective["provinces"]),
        "cities": _labels(effective["cities"]),
        "corridors": _labels(effective["corridors"]),
        "trainType": re.sub(r"[\r\n]+", " ", _clean(effective["trainType"])),
        "row": row,
        "issues": messages,
        "endpointConflict": endpoint_conflict,
        "raw": raw,
    }
    return route, key, raw_stops


def import_workbook(source):
    """Return the route catalog and import diagnostics from an .xlsx path or binary stream."""
    filename = Path(source).name if isinstance(source, (str, Path)) else Path(
        str(getattr(source, "name", "上传的 Excel 工作簿"))
    ).name
    sheet, cached_sheet = _read_sheets(source)
    header, columns = _column_map(sheet)
    anchors = _merged_anchors(sheet, header, columns)
    group_by_anchor = {}
    routes, code_keys = [], []
    raw_station_names = set()
    unique_groups = {}

    for row in range(header + 1, sheet.max_row + 1):
        code_cell = sheet.cell(row, columns["code"])
        if not _clean(code_cell.value):
            continue
        raw = {}
        effective = dict.fromkeys(FIELDS.values())
        for field, column in columns.items():
            raw[field] = _raw_value(sheet.cell(row, column).value)
            anchor = anchors.get((row, column), row)
            original = sheet.cell(anchor, column)
            value = cached_sheet.cell(anchor, column).value if original.data_type == "f" else original.value
            if field == "group":
                if anchor not in group_by_anchor:
                    number = _number(value)
                    if number is None and original.data_type == "f" and re.fullmatch(
                        r"=MAX\(\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+\)\+1", _clean(original.value), re.I,
                    ):
                        number = max(group_by_anchor.values(), default=0) + 1
                    group_by_anchor[anchor] = number if isinstance(number, int) else 0
                value = group_by_anchor[anchor]
            effective[field] = value

        route, key, raw_stops = _build_route(row, raw, effective)
        raw_station_names.update(raw_stops)
        routes.append(route)
        code_keys.append(key)
        group_id = route["group"]
        if group_id not in unique_groups:
            unique_groups[group_id] = {
                "id": group_id,
                "name": f"资源组 {group_id:02d}" if group_id else "待归组",
                "routeCount": 0,
                "routeIds": [],
                **{field: route[field] for field in ("provinces", "cities", "corridors", "trainType")},
            }

    _route_ids(routes, code_keys)
    for route in routes:
        group = unique_groups[route["group"]]
        group["routeIds"].append(route["id"])
        group["routeCount"] += 1
    issues = [
        {"routeId": route["id"], "code": route["code"], "row": route["row"], "messages": route["issues"]}
        for route in routes if route["issues"]
    ]
    return {
        "routes": routes,
        "groups": list(unique_groups.values()),
        "summary": {
            "sourceName": filename,
            "worksheet": sheet.title,
            "routeCount": len(routes),
            "groupCount": len(unique_groups),
            "slashCount": sum("/" in key for key in code_keys),
            "rawStationCount": len(raw_station_names),
            "stationCount": len({station for route in routes for station in route["stops"]}),
            "issueCount": len(issues),
            "issueMessageCount": sum(len(item["messages"]) for item in issues),
            "endpointConflictCount": sum(route["endpointConflict"] for route in routes),
        },
        "issues": issues,
    }


if __name__ == "__main__":
    parser = ArgumentParser(description="将高铁资源汇总表转换为应用可用的 JSON。")
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    result = import_workbook(args.source)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result["summary"], ensure_ascii=False))
