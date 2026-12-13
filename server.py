"""Local HTTP server and version store for the rail selector."""

from argparse import ArgumentParser
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
import threading
from time import monotonic
from urllib.parse import unquote, urlsplit
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile

from rail_auth import CredentialError, CredentialStore


ROOT = Path(__file__).resolve().parent
STATIC = {"index.html", "styles.css", "app.js", "admin.js", "map.js", "core.mjs", "modes.mjs", "network-layers.mjs", "favicon.svg"}
STATIC_ASSET_TYPES = {".svg", ".png", ".jpg", ".jpeg", ".webp", ".woff", ".woff2", ".ttf", ".css", ".js", ".mjs"}
SEED_FIELDS = ("routes", "groups", "summary", "issues", "geo")
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
SESSION_SECONDS = 8 * 60 * 60
IMPORT_SECONDS = 15 * 60
MAX_JSON = 50 * 1024 * 1024
MAX_WORKBOOK = 12 * 1024 * 1024
MAX_CREDENTIAL_PAYLOAD = 16 * 1024
APPEARANCE_COLORS = {"background", "land", "landAlternate", "provinceBorder", "cityBorder", "stationText"}
HEX_COLOR = re.compile(r"#[0-9a-fA-F]{6}")


def validate_public_origin(value):
    """Accept a canonical HTTPS origin, never a URL or a forwarded header."""
    try:
        parts = urlsplit(value)
        hostname, port = parts.hostname, parts.port
    except (TypeError, ValueError) as error:
        raise ValueError("PUBLIC_ORIGIN must be a canonical HTTPS origin") from error
    dns_label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    host_valid = isinstance(hostname, str) and len(hostname) <= 253 and re.fullmatch(
        rf"{dns_label}(?:\.{dns_label})*", hostname) is not None
    canonical = f"https://{hostname}" + (f":{port}" if port is not None else "")
    if (not host_valid or parts.scheme != "https" or parts.username is not None or
        parts.password is not None or parts.path or parts.query or parts.fragment or
        port == 443 or port == 0 or value != canonical):
        raise ValueError("PUBLIC_ORIGIN must be a canonical HTTPS origin without a path or default port")
    return canonical

@dataclass(frozen=True)
class Session:
    identifier: str
    generation: str
    expires: float


class ClientError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def require(condition, message, status=422):
    if not condition:
        raise ClientError(status, message)


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def load_file(path):
    return json.loads(path.read_text(encoding="utf-8"))


def number(value, min_value, max_value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and min_value <= value <= max_value and math.isfinite(value))


def coordinate(point):
    return isinstance(point, (list, tuple)) and len(point) >= 2 and number(point[0], -180, 180) and number(point[1], -90, 90)


def polygon(geometry):
    if not isinstance(geometry, dict):
        return False
    shape = geometry.get("type")
    points = geometry.get("coordinates")
    if shape not in {"Polygon", "MultiPolygon"} or not isinstance(points, list) or not points:
        return False
    polygons = [points] if shape == "Polygon" else points
    return all(isinstance(poly, list) and poly and all(
        isinstance(ring, list) and len(ring) >= 4 and all(map(coordinate, ring)) and ring[0] == ring[-1]
        for ring in poly) for poly in polygons)


def validate_appearance(appearance):
    def is_color(value):
        return isinstance(value, str) and HEX_COLOR.fullmatch(value) is not None

    require(isinstance(appearance, dict) and set(appearance).issubset(APPEARANCE_COLORS | {"routeColors"}),
            "地图外观格式不正确。")
    require(all(is_color(appearance[key]) for key in APPEARANCE_COLORS if key in appearance),
            "地图外观颜色须为六位十六进制色值，例如 #174664。")
    route_colors = appearance.get("routeColors", {})
    require(isinstance(route_colors, dict)
            and all(isinstance(key, str) and key.strip() and is_color(value) for key, value in route_colors.items()),
            "线路颜色须以车次 ID 对应六位十六进制色值。")


def prepare_snapshot(draft):
    require(isinstance(draft, dict) and all(key in draft for key in SEED_FIELDS), "草稿缺少线路、资源组或地理数据。")
    snapshot = {key: draft[key] for key in SEED_FIELDS}
    routes = snapshot["routes"]
    require(isinstance(routes, list) and 0 < len(routes) <= 10000, "草稿须包含有效车次。")
    route_ids = set()
    for route in routes:
        require(isinstance(route, dict), "车次记录格式不正确。")
        key = route.get("id")
        code = route.get("code")
        stops = route.get("stops")
        require(isinstance(key, str) and key and key not in route_ids, "存在缺少 ID 或重复 ID 的车次。")
        require(isinstance(code, str) and code.strip(), f"车次 {key} 缺少运行编号。")
        require(isinstance(stops, list) and all(isinstance(station, str) and station.strip() for station in stops),
                f"车次 {code} 的站序格式不正确。")
        for field in ("from", "to"):
            require(isinstance(route.get(field), str), f"车次 {code} 的始终点格式不正确。")
        aliases = route.get("aliases", [])
        require(isinstance(aliases, list) and all(isinstance(alias, str) and alias.strip() for alias in aliases),
                f"车次 {code} 的检索别名格式不正确。")
        # The imported endpoint evaluation is recomputed from the editable fields.
        if not stops or not route["from"] or not route["to"]:
            route["endpointConflict"] = True
        else:
            route["endpointConflict"] = route["from"] != stops[0] or route["to"] != stops[-1]
        route_ids.add(key)
    require(isinstance(snapshot["groups"], list) and isinstance(snapshot["issues"], list)
            and isinstance(snapshot["summary"], dict), "资源组或导入报告格式不正确。")

    geo = snapshot["geo"]
    require(isinstance(geo, dict) and isinstance(geo.get("stations"), dict)
            and isinstance(geo.get("regions"), list), "地理数据缺少站点或区域列表。")
    if "appearance" in geo:
        validate_appearance(geo["appearance"])
    for name, station in geo["stations"].items():
        require(isinstance(name, str) and name.strip() and isinstance(station, dict)
                and coordinate((station.get("lon"), station.get("lat"))), f"车站「{name}」的经纬度不正确。")
    region_ids = set()
    for region in geo["regions"]:
        require(isinstance(region, dict), "核心区域格式不正确。")
        key = region.get("id")
        name = region.get("name")
        require(isinstance(key, str) and key and key not in region_ids and isinstance(name, str) and name.strip(),
                "核心区域须填写名称和唯一 ID。")
        require(polygon(region.get("geometry")), f"核心区域「{name}」需要有效闭合的 Polygon 或 MultiPolygon。")
        region_ids.add(key)

    snapshot["summary"] = {
        **snapshot["summary"], "routeCount": len(routes), "groupCount": len(snapshot["groups"]),
        "slashCount": sum("/" in route["code"] or "／" in route["code"] for route in routes),
        "endpointConflictCount": sum(route["endpointConflict"] for route in routes),
    }
    return snapshot


class Store:
    @staticmethod
    def create_schema(connection):
        connection.execute("""CREATE TABLE IF NOT EXISTS versions (
            id TEXT PRIMARY KEY, created_at TEXT NOT NULL, label TEXT NOT NULL, payload TEXT NOT NULL
        )""")
        connection.execute("""CREATE TABLE IF NOT EXISTS active (
            singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
            current_id TEXT NOT NULL REFERENCES versions(id), draft TEXT, draft_revision TEXT
        )""")

    def __init__(self, path, project, *, conventional=False):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.transaction(write=True) as connection:
            self.create_schema(connection)
            if connection.execute("SELECT 1 FROM active").fetchone() is None:
                catalog = load_file(project / "data" / ("conventional.json" if conventional else "routes.json"))
                geo = load_file(project / "data" / "geo.json")
                if conventional:
                    conventional_geo = load_file(project / "data" / "conventional-geo.json")
                    geo = {**{key: geo[key] for key in ("provinces", "henanCities", "regions") if key in geo},
                           **conventional_geo}
                    geo.setdefault("regions", [])
                initial = prepare_snapshot({**catalog, "geo": geo})
                identifier = self.insert_version(connection, initial, "初始导入")
                connection.execute("INSERT INTO active(singleton, current_id) VALUES (1, ?)", (identifier,))

    @contextmanager
    def transaction(self, write=False):
        connection = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        connection.row_factory = sqlite3.Row
        try:
            connection.execute("PRAGMA foreign_keys=ON")
            connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @staticmethod
    def insert_version(connection, payload, label):
        identifier = secrets.token_hex(12)
        created = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        connection.execute("INSERT INTO versions VALUES (?, ?, ?, ?)", (identifier, created, label, encode(payload)))
        return identifier

    @staticmethod
    def metadata(row):
        return {"id": row["id"], "createdAt": row["created_at"], "label": row["label"]}

    def rows(self, connection):
        active = connection.execute("SELECT * FROM active WHERE singleton = 1").fetchone()
        version = connection.execute("SELECT * FROM versions WHERE id = ?", (active["current_id"],)).fetchone()
        return active, version

    def version(self):
        with self.transaction() as connection:
            active, _ = self.rows(connection)
            return {"id": active["current_id"]}

    def public(self):
        with self.transaction() as connection:
            _, version = self.rows(connection)
            return {**json.loads(version["payload"]), "version": self.metadata(version)}

    def presentation(self, active, version, connection):
        versions = connection.execute("SELECT id, created_at, label FROM versions ORDER BY rowid DESC")
        draft = None if active["draft"] is None else {**json.loads(active["draft"]), "version": self.metadata(version)}
        return {"draft": draft, "history": [self.metadata(row) for row in versions],
                "version": self.metadata(version), "revision": active["draft_revision"]}

    def admin(self):
        with self.transaction() as connection:
            active, version = self.rows(connection)
            return self.presentation(active, version, connection)

    def current_for_preview(self):
        with self.transaction() as connection:
            active, version = self.rows(connection)
            return json.loads(active["draft"] or version["payload"]), version["id"], active["draft_revision"]

    def change(self, action, body, *, imported=None, revision=None):
        with self.transaction(write=True) as connection:
            active, version = self.rows(connection)
            require(body.get("baseVersion") == version["id"], "发布版本已改变，请刷新管理界面后重试。", 409)
            if action == "commit" or "revision" in body or imported is not None:
                expected = body.get("revision") if imported is None else revision
                require(expected == active["draft_revision"], "草稿已改变，请重新加载或重新预览。", 409)

            if action == "commit" or imported is not None:
                require("revision" in body or imported is not None, "草稿已改变，请重新加载或重新预览。", 409)
                snapshot = prepare_snapshot(imported if imported is not None else body.get("draft"))
                label = body.get("label") or ("导入车次数据" if imported is not None else "更新线路数据")
                require(isinstance(label, str) and len(label) <= 120, "版本说明限 120 字。")
                identifier = self.insert_version(connection, snapshot, label.strip() or "更新线路数据")
                connection.execute("UPDATE active SET current_id = ?, draft = NULL, draft_revision = NULL WHERE singleton = 1", (identifier,))
            elif action == "draft":
                snapshot = prepare_snapshot(body.get("draft"))
                connection.execute("UPDATE active SET draft = ?, draft_revision = ? WHERE singleton = 1",
                                   (encode(snapshot), secrets.token_hex(12)))
            elif action == "publish":
                require(active["draft"] is not None, "当前没有可发布的草稿。", 409)
                label = body.get("label") or "更新线路数据"
                require(isinstance(label, str) and len(label) <= 120, "版本说明限 120 字。")
                identifier = self.insert_version(connection, json.loads(active["draft"]), label.strip() or "更新线路数据")
                connection.execute("UPDATE active SET current_id = ?, draft = NULL, draft_revision = NULL WHERE singleton = 1", (identifier,))
            elif action == "rollback":
                target = body.get("versionId")
                require(isinstance(target, str) and target and target != version["id"], "请选择可恢复的旧版本。")
                previous = connection.execute("SELECT * FROM versions WHERE id = ?", (target,)).fetchone()
                require(previous is not None, "未找到此历史版本。", 404)
                identifier = self.insert_version(connection, json.loads(previous["payload"]), f"恢复 · {previous['label']}"[:120])
                connection.execute("UPDATE active SET current_id = ?, draft = NULL, draft_revision = NULL WHERE singleton = 1", (identifier,))

            active, version = self.rows(connection)
            return self.presentation(active, version, connection)


def load_import(workbook):
    try:
        from importer import import_workbook
        from openpyxl.utils.exceptions import InvalidFileException
    except ImportError as error:
        raise ClientError(503, "Excel 导入依赖尚未安装，请按使用说明安装 openpyxl。") from error
    try:
        return import_workbook(workbook)
    except ValueError as error:
        raise ClientError(422, str(error)) from error
    except (BadZipFile, InvalidFileException, KeyError, OSError, ParseError, RuntimeError, TypeError) as error:
        raise ClientError(422, "无法读取这个 Excel 工作簿，请检查文件结构。") from error


def apply_station_keys(imported, geo):
    aliases = geo.get("stationKeyAliases", {})
    if not isinstance(aliases, dict):
        return
    stations = geo["stations"]

    def canonical(name):
        mapped = aliases.get(name)
        return mapped if isinstance(mapped, str) and mapped in stations else name

    for route in imported["routes"]:
        route["from"] = canonical(route["from"])
        route["to"] = canonical(route["to"])
        route["stops"] = [canonical(name) for name in route["stops"]]


def preview_change(before, after):
    old = {route["id"]: route for route in before}
    new = {route["id"]: route for route in after}

    def details(route):
        return {key: value for key, value in route.items() if key not in {"row", "raw", "endpointConflict"}}

    shared = old.keys() & new.keys()
    updated = sum(details(old[key]) != details(new[key]) for key in shared)
    return {"added": len(new.keys() - old.keys()), "updated": updated, "unchanged": len(shared) - updated,
            "missing": len(old.keys() - new.keys())}


def excel_preview(payload, filename):
    workbook = BytesIO(payload)
    if filename:
        workbook.name = unquote(filename).replace("\\", "/").split("/")[-1][:160]
    try:
        with ZipFile(workbook) as archive:
            members = archive.infolist()
            require(len(members) <= 1000 and sum(file.file_size for file in members) <= 72 * 1024 * 1024,
                    "工作簿解压后过大，请精简文件后重试。", 413)
    except BadZipFile as error:
        raise ClientError(422, "请选择有效的 .xlsx 工作簿。") from error
    return load_import(workbook)


class RailHandler(BaseHTTPRequestHandler):
    server_version = "RailSelector/1.0"
    sys_version = ""

    def send(self, status, payload, kind, *, cookie=None, head=False):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        if not head:
            self.wfile.write(payload)

    def respond(self, status, data, **options):
        self.send(status, encode(data).encode(), "application/json; charset=utf-8", **options)

    def validate_host(self, *, write=False):
        host = self.headers.get("Host", "").lower()
        origin = self.headers.get("Origin")
        if self.server.public_origin:
            allowed = self.server.public_origin.removeprefix("https://")
            require(host == allowed, "请求主机不匹配。", 403)
            if write:
                require(origin == self.server.public_origin and self.headers.get("Sec-Fetch-Site") != "cross-site",
                        "请从当前页面提交管理操作。", 403)
        else:
            allowed = {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}
            require(host in allowed, "此服务仅可通过本机地址访问。", 403)
            if write:
                require(origin in (None, f"http://{host}") and self.headers.get("Sec-Fetch-Site") != "cross-site",
                        "请从当前页面提交管理操作。", 403)

    def session(self):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", "")).get("rail_session")
        except CookieError:
            return None
        if cookie is None:
            return None
        token = cookie.value
        with self.server.lock:
            session = self.server.sessions.get(token)
            if session is None or session.expires <= monotonic():
                self.server.sessions.pop(token, None)
                return None
        role = self.server.credentials.role(session.identifier, session.generation)
        if role is None:
            with self.server.lock:
                self.server.sessions.pop(token, None)
            return None
        return token, session, role

    def read(self, limit):
        size = self.headers.get("Content-Length", "")
        require(size.isdecimal(), "请求缺少数据长度。", 400)
        count = int(size)
        require(0 < count <= limit, "请求数据为空或超出大小限制。", 413)
        payload = self.rfile.read(count)
        require(len(payload) == count, "请求数据不完整。", 400)
        return payload

    def body(self, limit=MAX_JSON):
        require(self.headers.get_content_type() == "application/json", "请求须使用 JSON。", 415)
        try:
            data = json.loads(self.read(limit), parse_constant=lambda _: None)
        except (UnicodeError, json.JSONDecodeError, RecursionError) as error:
            raise ClientError(400, "JSON 请求格式不正确。") from error
        require(isinstance(data, dict), "请求数据须为对象。", 400)
        return data

    def dispatch(self, method):
        try:
            route = unquote(urlsplit(self.path).path)
            self.validate_host(write=method == "POST")
            if method == "POST":
                self.write_route(route)
            elif route == "/api/launcher":
                require(not self.server.public_origin, "未找到页面。", 404)
                self.respond(200, {"service": "rail-selection-v2", "project": str(self.server.root)}, head=method == "HEAD")
            elif route in {"/api/version", "/api/conventional/version"}:
                store = self.server.conventional_store if route.startswith("/api/conventional/") else self.server.store
                self.respond(200, store.version(), head=method == "HEAD")
            elif route in {"/api/data", "/api/conventional/data"}:
                store = self.server.conventional_store if route.startswith("/api/conventional/") else self.server.store
                self.respond(200, store.public(), head=method == "HEAD")
            elif route in {"/api/admin", "/api/admin/credentials", "/api/conventional/admin"}:
                access = self.session()
                require(access, "请先登录管理后台。", 401)
                _, session, role = access
                store = self.server.conventional_store if route.startswith("/api/conventional/") else self.server.store
                data = ({**store.admin(), "role": role} if route != "/api/admin/credentials" else
                        {"credentials": self.server.credentials.list(session.identifier, session.generation)})
                self.respond(200, data, head=method == "HEAD")
            else:
                self.static(route, head=method == "HEAD")
        except (ClientError, CredentialError) as error:
            self.respond(error.status, {"error": str(error)}, head=method == "HEAD")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self.log_error("请求处理失败 (%s)", type(error).__name__)
            self.respond(500, {"error": "本机服务暂时无法处理此请求。"}, head=method == "HEAD")

    def do_GET(self):
        self.dispatch("GET")

    def do_HEAD(self):
        self.dispatch("HEAD")

    def do_POST(self):
        self.dispatch("POST")

    def static(self, route, head=False):
        name = "index.html" if route == "/" else route.lstrip("/")
        path = Path(name)
        allowed = (name in STATIC or name in {"data/routes.json", "data/geo.json", "data/administrative.json",
                                              "data/conventional.json", "data/conventional-geo.json"}
                   or name.startswith("assets/") and path.suffix in STATIC_ASSET_TYPES)
        require(allowed and ".." not in path.parts, "未找到页面。", 404)
        resolved = (self.server.root / path).resolve()
        require(resolved.is_relative_to(self.server.root) and resolved.is_file(), "未找到文件。", 404)
        kind = mimetypes.guess_type(resolved.name)[0] or "application/octet-stream"
        if resolved.suffix in {".js", ".mjs"}:
            kind = "text/javascript"
        if kind.startswith("text/") or kind == "application/json":
            kind += "; charset=utf-8"
        self.send(200, resolved.read_bytes(), kind, head=head)

    def write_route(self, route):
        if route == "/api/login":
            self.login()
            return

        access = self.session()
        require(access, "请先登录管理后台。", 401)
        token, session, role = access
        if route == "/api/logout":
            with self.server.lock:
                self.server.sessions.pop(token, None)
            self.respond(200, {"ok": True}, cookie="rail_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict" + ("; Secure" if self.server.public_origin else ""))
        elif route in {"/api/admin/draft", "/api/admin/commit", "/api/admin/publish", "/api/admin/rollback",
                       "/api/conventional/admin/draft", "/api/conventional/admin/commit", "/api/conventional/admin/publish", "/api/conventional/admin/rollback"}:
            store = self.server.conventional_store if route.startswith("/api/conventional/") else self.server.store
            changed = store.change(route.rsplit("/", 1)[-1], self.body())
            self.respond(200, {**changed, "role": role})
        elif route in {"/api/admin/credentials", "/api/admin/credentials/remove"}:
            require(role == "super", "只有超级管理员可管理后台密码。", 403)
            self.change_credentials(route, session)
        elif route == "/api/admin/import":
            require(self.headers.get_content_type() in {XLSX, "application/octet-stream"}, "请上传 .xlsx 文件。", 415)
            self.import_preview(token)
        elif route == "/api/admin/import/apply":
            self.apply_import(token, role)
        else:
            raise ClientError(404, "请求路径不存在。")

    def login(self):
        password = self.body(MAX_CREDENTIAL_PAYLOAD).get("password")
        with self.server.login_lock:
            if self.server.public_origin:
                # The loopback-only backend receives this header from the site's reverse proxy.
                # The proxy replaces any client value with the address on the incoming socket.
                ip = self.headers.get("X-Real-IP") or self.client_address[0]
                attempts = self.server.login_attempts
                now = monotonic()
                while attempts and next(iter(attempts.values()))[0] <= now - 60:
                    attempts.popitem(last=False)
                start, count = attempts.get(ip, (now, 0))
                require(count < 10 and (ip in attempts or len(attempts) < 4096), "登录尝试过多，请稍后重试。", 429)
                attempts[ip] = (start, count + 1)
            credential = self.server.credentials.authenticate(password)
        require(credential, "管理密码不正确。", 401)
        current = self.session()
        with self.server.lock:
            now = monotonic()
            for token, session in list(self.server.sessions.items()):
                if session.expires <= now or (current and current[0] == token):
                    del self.server.sessions[token]
            token = secrets.token_urlsafe(32)
            self.server.sessions[token] = Session(credential["id"], credential["generation"], now + SESSION_SECONDS)
        self.respond(200, {"ok": True, "role": credential["role"]},
                     cookie=f"rail_session={token}; Path=/; Max-Age={SESSION_SECONDS}; HttpOnly; SameSite=Strict" + ("; Secure" if self.server.public_origin else ""))

    def change_credentials(self, route, session):
        body = self.body(MAX_CREDENTIAL_PAYLOAD)
        store = self.server.credentials
        if route.endswith("/remove"):
            target = body.get("id")
            entries = store.remove(session.identifier, session.generation, target)
            with self.server.lock:
                revoked = {token for token, record in self.server.sessions.items() if record.identifier == target}
                for token in revoked:
                    del self.server.sessions[token]
                for token, preview in list(self.server.previews.items()):
                    if preview["owner"] in revoked:
                        del self.server.previews[token]
        else:
            entries = store.add(session.identifier, session.generation, body)
        self.respond(200, {"credentials": entries})

    def import_preview(self, session):
        imported = excel_preview(self.read(MAX_WORKBOOK), self.headers.get("X-Filename"))
        base, version, revision = self.server.store.current_for_preview()
        apply_station_keys(imported, base["geo"])
        prepared = prepare_snapshot({**imported, "geo": base["geo"]})
        token = secrets.token_urlsafe(24)
        with self.server.lock:
            now = monotonic()
            for key, item in list(self.server.previews.items()):
                if item["expiry"] <= now or item["owner"] == session:
                    del self.server.previews[key]
            require(len(self.server.previews) < 4, "目前预览请求过多，请稍后重试。", 429)
            self.server.previews[token] = {"owner": session, "expiry": now + IMPORT_SECONDS, "snapshot": prepared,
                                           "version": version, "revision": revision}
        self.respond(200, {"token": token, "baseVersion": version, "summary": prepared["summary"],
                           "issues": prepared["issues"], "changes": preview_change(base["routes"], prepared["routes"])})

    def apply_import(self, session, role):
        body = self.body()
        token = body.get("token")
        require(isinstance(token, str), "请先预览上传的工作簿。", 400)
        with self.server.lock:
            item = self.server.previews.get(token)
            require(item is not None and item["owner"] == session and item["expiry"] > monotonic(), "导入预览已失效，请重新上传。", 409)
            require(body.get("baseVersion") == item["version"], "发布版本已改变，请重新预览。", 409)
            state = self.server.store.change("draft", body, imported=item["snapshot"], revision=item["revision"])
            del self.server.previews[token]
        self.respond(200, {**state, "role": role})


def build_server(root, state_dir, password=None, port=8786, *, public_origin=None):
    if public_origin is not None:
        public_origin = validate_public_origin(public_origin)
    project = Path(root).resolve()
    store = Store(Path(state_dir) / "rail.sqlite3", project)
    credentials = CredentialStore(state_dir)
    bootstrap_password = credentials.bootstrap(password)
    server = ThreadingHTTPServer(("127.0.0.1", port), RailHandler)
    server.root = project
    server.public_origin = public_origin
    server.store = store
    server.conventional_store = Store(Path(state_dir) / "conventional.sqlite3", project, conventional=True)
    server.credentials = credentials
    server.bootstrap_password = bootstrap_password
    server.lock = threading.RLock()
    server.login_lock = threading.Lock()
    server.login_attempts = OrderedDict()
    server.sessions = {}
    server.previews = {}
    return server


def main():
    parser = ArgumentParser(description="为高铁选线系统启动本机服务。")
    parser.add_argument("--port", type=int, default=8786)
    parser.add_argument("--state-dir", type=Path, default=ROOT / ".runtime")
    parser.add_argument("--enroll-credentials", action="store_true", help="从标准输入接收普通及超级管理员的初始凭据。")
    args = parser.parse_args()
    if args.enroll_credentials:
        try:
            payload = sys.stdin.buffer.read(MAX_CREDENTIAL_PAYLOAD + 1)
            require(len(payload) <= MAX_CREDENTIAL_PAYLOAD, "凭据输入过长。")
            CredentialStore(args.state_dir).enroll(json.loads(payload))
        except (ClientError, CredentialError) as error:
            parser.exit(2, f"{error}\n")
        except (ValueError, TypeError):
            parser.exit(2, "无法读取凭据 JSON。\n")
        print("普通及超级管理员凭据已更新。", flush=True)
        return
    with build_server(ROOT, args.state_dir, os.environ.get("RAIL_ADMIN_PASSWORD"), port=args.port,
                      public_origin=os.environ.get("PUBLIC_ORIGIN")) as server:
        if server.bootstrap_password:
            print(f"首次生成的后台密码已保存到：{server.bootstrap_password}；请妥善保管。", flush=True)
        if server.credentials.bootstrap_warning:
            print(server.credentials.bootstrap_warning, flush=True)
        print(f"高铁媒体选线系统 http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
