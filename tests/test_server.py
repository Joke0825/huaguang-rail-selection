from dataclasses import replace
import http.client
from http.cookies import SimpleCookie
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch
from zipfile import ZipFile
from io import BytesIO

from rail_auth import CredentialError
from server import apply_station_keys, build_server


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.data = self.root / "data"
        self.data.mkdir()
        self.seed = {
            "routes": [{
                "id": "G1", "code": "G1", "aliases": ["G1"], "group": 1,
                "from": "北京南", "to": "上海虹桥", "stops": ["北京南", "上海虹桥"],
            }],
            "groups": [{"id": 1}], "summary": {}, "issues": [],
        }
        (self.data / "routes.json").write_text(json.dumps(self.seed))
        (self.data / "geo.json").write_text('{"stations": {}, "regions": []}')
        (self.data / "administrative.json").write_text('{}')
        conventional = {**self.seed, "routes": [{**self.seed["routes"][0], "id":"K1", "code":"K1"}]}
        (self.data / "conventional.json").write_text(json.dumps(conventional))
        (self.data / "conventional-geo.json").write_text('{"stations": {"北京南":{"lon":116.0,"lat":40.0}}, "corridors":{"type":"FeatureCollection","features":[]}}')
        (self.root / "index.html").write_text("<title>地图</title>", encoding="utf-8")
        (self.root / "server.py").write_text("private")
        self.session = ""
        self.start()

    def start(self):
        self.server = build_server(self.root, self.root / "private", "admin-password", port=0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def tearDown(self):
        self.stop()
        self.directory.cleanup()

    def call(self, method, url, body=None, *, raw=False, headers=None):
        all_headers = {"Cookie": self.session}
        if body is not None:
            all_headers["Content-Type"] = ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                                           if raw else "application/json")
        all_headers.update(headers or {})
        with_connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            with_connection.request(method, url, body if body is None or raw else json.dumps(body), all_headers)
            response = with_connection.getresponse()
            data = response.read()
            self.last_cookie_header = response.getheader("Set-Cookie") or ""
            if self.last_cookie_header:
                cookie = SimpleCookie(response.getheader("Set-Cookie"))["rail_session"]
                self.session = f"rail_session={cookie.value}" if cookie.value else ""
            return response.status, json.loads(data) if response.getheader("Content-Type", "").startswith("application/json") else data
        finally:
            with_connection.close()

    def login(self):
        self.assertEqual(self.call("POST", "/api/login", {"password": "admin-password"})[0], 200)

    def test_conventional_versions_are_isolated_from_high_speed_and_survive_restart(self):
        self.login()
        high = self.call("GET", "/api/data")[1]
        conventional = self.call("GET", "/api/conventional/data")[1]
        original = conventional["version"]["id"]
        self.assertEqual(conventional["routes"][0]["code"], "K1")
        self.assertEqual(self.call("GET", "/api/conventional/admin")[0], 200)
        self.assertEqual(self.call("POST", "/api/conventional/admin/import", b"", raw=True)[0], 404)
        conventional["routes"][0]["code"] = "K22"
        conventional["geo"]["stations"]["北京南"]["lon"] = 117.0
        status, draft = self.call("POST", "/api/conventional/admin/draft", {"baseVersion":original,"revision":None,"draft":conventional})
        self.assertEqual(status, 200)
        self.assertEqual(self.call("GET", "/api/data")[1]["routes"][0]["code"], "G1")
        self.assertEqual(self.call("GET", "/api/conventional/data")[1]["routes"][0]["code"], "K1")
        status, published = self.call("POST", "/api/conventional/admin/publish", {"baseVersion":original,"revision":draft["revision"]})
        self.assertEqual(status, 200)
        self.assertEqual(self.call("GET", "/api/conventional/data")[1]["routes"][0]["code"], "K22")
        self.assertEqual(self.call("GET", "/api/data")[1]["version"]["id"], high["version"]["id"])
        self.assertEqual(self.call("POST", "/api/admin/rollback", {"baseVersion":high["version"]["id"],"versionId":original})[0], 404)
        self.stop(); self.start(); self.login()
        self.assertEqual(self.call("GET", "/api/conventional/data")[1]["geo"]["stations"]["北京南"]["lon"], 117.0)
        self.assertEqual(self.call("POST", "/api/conventional/admin/rollback", {"baseVersion":published["version"]["id"],"versionId":original})[0], 200)
        self.assertEqual(self.call("GET", "/api/conventional/data")[1]["routes"][0]["code"], "K1")

    def test_modes_manage_routes_and_colors_independently(self):
        self.login()
        high = self.call("GET", "/api/data")[1]
        conv = self.call("GET", "/api/conventional/data")[1]
        conv["routes"].append({**conv["routes"][0], "id":"K2", "code":"K2", "aliases":["K2"]})
        conv["geo"]["appearance"] = {"routeColors":{"K1":"#123456", "K2":"#654321"}}
        status, draft = self.call("POST", "/api/conventional/admin/draft", {"baseVersion":conv["version"]["id"],"revision":None,"draft":conv})
        self.assertEqual(status, 200)
        self.assertEqual(self.call("POST", "/api/conventional/admin/publish", {"baseVersion":conv["version"]["id"],"revision":draft["revision"]})[0], 200)
        self.assertEqual(self.call("GET", "/api/data")[1], high)
        current = self.call("GET", "/api/conventional/data")[1]
        self.assertEqual([x["id"] for x in current["routes"]], ["K1", "K2"])
        self.assertEqual(current["geo"]["appearance"]["routeColors"]["K2"], "#654321")
        current["routes"] = [x for x in current["routes"] if x["id"] != "K1"]
        del current["geo"]["appearance"]["routeColors"]["K1"]
        current["routes"][0]["code"] = "K22"
        status, draft = self.call("POST", "/api/conventional/admin/draft", {"baseVersion":current["version"]["id"],"revision":None,"draft":current})
        self.assertEqual(status, 200)
        self.assertEqual(self.call("POST", "/api/conventional/admin/publish", {"baseVersion":current["version"]["id"],"revision":draft["revision"]})[0], 200)
        self.stop(); self.start(); self.login()
        self.assertEqual(self.call("GET", "/api/data")[1], high)
        current = self.call("GET", "/api/conventional/data")[1]
        self.assertEqual([x["code"] for x in current["routes"]], ["K22"])
        self.assertEqual(current["geo"]["appearance"]["routeColors"], {"K2":"#654321"})

    def test_commit_publishes_immediately_and_rejects_stale_edits(self):
        self.login()
        before = self.call('GET', '/api/data')[1]
        update = {**before, 'routes': [{**before['routes'][0], 'code': 'G-NEW'}]}
        body = {'baseVersion': before['version']['id'], 'revision': None, 'draft': update}
        status, result = self.call('POST', '/api/admin/commit', body)
        self.assertEqual(status, 200)
        self.assertEqual(self.call('GET', '/api/data')[1]['routes'][0]['code'], 'G-NEW')
        self.assertEqual(self.call('GET', '/api/version')[1], {'id': result['version']['id']})
        self.assertEqual(self.call('POST', '/api/admin/commit', body)[0], 409)
        self.assertEqual(self.call('POST', '/api/admin/rollback', {'baseVersion': result['version']['id'], 'revision': None, 'versionId': before['version']['id']})[0], 200)
        self.assertEqual(self.call('GET', '/api/data')[1]['routes'][0]['code'], 'G1')

    def test_launcher_identifies_project_and_version(self):
        status, value = self.call("GET", "/api/launcher")
        self.assertEqual(status, 200)
        self.assertEqual(value, {"service":"rail-selection-v2", "project":str(self.root.resolve())})

    def test_public_origin_restricts_hosts_writes_and_hides_launcher(self):
        self.stop()
        self.server = build_server(self.root, self.root / "private", "admin-password", port=0,
                                   public_origin="https://rail.example.com")
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        public = {"Host":"rail.example.com", "Origin":"https://rail.example.com"}
        self.assertEqual(self.call("GET", "/", headers={"Host":"rail.example.com"})[0], 200)
        self.assertEqual(self.call("GET", "/api/launcher", headers={"Host":"rail.example.com"})[0], 404)
        self.assertEqual(self.call("GET", "/", headers={"Host":"evil.example.com"})[0], 403)
        self.assertEqual(self.call("GET", "/", headers={"Host":"rail.example.com.evil.test"})[0], 403)
        self.assertEqual(self.call("POST", "/api/login", {"password":"admin-password"}, headers={"Host":"rail.example.com"})[0], 403)
        for origin in ("http://rail.example.com", "https://evil.example.com", "https://rail.example.com.evil.test", "null"):
            self.assertEqual(self.call("POST", "/api/login", {"password":"admin-password"},
                                       headers={"Host":"rail.example.com", "Origin":origin})[0], 403)
        self.assertEqual(self.call("POST", "/api/login", {"password":"admin-password"},
                                   headers={**public,"Sec-Fetch-Site":"cross-site"})[0], 403)
        self.assertEqual(self.call("POST", "/api/login", {"password":"admin-password"}, headers=public)[0], 200)
        self.assertIn("Secure",self.last_cookie_header)
        self.assertIn("HttpOnly",self.last_cookie_header)
        self.assertIn("SameSite=Strict",self.last_cookie_header)
        self.assertEqual(self.call("POST", "/api/logout", {}, headers=public)[0], 200)
        self.assertIn("Secure",self.last_cookie_header)

    def test_public_origin_configuration_is_https_origin_only(self):
        for invalid in ("", "http://rail.example.com", "https://rail.example.com/path", "https://user:pass@rail.example.com",
                        "https://rail.example.com?x=1", "https://rail.example.com#fragment", "https://bad host", "https://rail.example.com:443"):
            with self.subTest(origin=invalid), self.assertRaises(ValueError):
                build_server(self.root, self.root / "private", port=0, public_origin=invalid)

    def test_public_login_limit_is_per_client_and_expires(self):
        self.server.public_origin = 'https://rail.example.com'
        headers = {'Host':'rail.example.com', 'Origin':self.server.public_origin, 'X-Real-IP':'192.0.2.1'}
        with patch('server.monotonic', return_value=300):
            for _ in range(10):
                self.assertEqual(self.call('POST', '/api/login', {}, headers=headers)[0], 401)
            self.assertEqual(self.call('POST', '/api/login', {}, headers=headers)[0], 429)
            self.assertEqual(self.call('POST', '/api/login', {}, headers={**headers, 'X-Real-IP':'192.0.2.2'})[0], 401)
        with patch('server.monotonic', return_value=360):
            self.assertEqual(self.call('POST', '/api/login', {}, headers=headers)[0], 401)

    def test_read_only_access_and_safe_static_paths(self):
        self.assertEqual(self.call("GET", "/")[0], 200)
        self.assertEqual(self.call("GET", "/server.py")[0], 404)
        self.assertEqual(self.call("GET", "/data/%2e%2e/server.py")[0], 404)
        self.assertEqual(self.call("GET", "/private/rail.sqlite3")[0], 404)
        self.assertEqual(self.call("GET", "/api/data")[1]["routes"][0]["code"], "G1")
        self.assertEqual(self.call("GET", "/api/admin")[0], 401)
        self.assertEqual(self.call("POST", "/api/admin/draft", {})[0], 401)
        self.assertEqual(self.call("POST", "/api/login", {"password": "wrong"})[0], 401)
        self.login()
        self.assertEqual(self.call("GET", "/api/admin")[0], 200)
        self.assertEqual(self.call("POST", "/api/admin/publish", {}, headers={"Origin": "http://example.com"})[0], 403)
        self.assertEqual(self.call("POST", "/api/logout", {})[0], 200)
        self.assertEqual(self.call("GET", "/api/admin")[0], 401)

    def test_publish_restart_rollback_and_version_conflict(self):
        self.login()
        active = self.call("GET", "/api/data")[1]
        initial = active["version"]["id"]
        active["routes"][0]["code"] = "G11"
        action = {"baseVersion": initial, "draft": active}
        status, draft = self.call("POST", "/api/admin/draft", action)
        self.assertEqual(status, 200)
        self.assertEqual(draft["draft"]["routes"][0]["code"], "G11")
        self.assertEqual(self.call("GET", "/api/data")[1]["routes"][0]["code"], "G1")
        active["geo"]["stations"]["北京南"] = {"lon": 500, "lat": 30}
        self.assertEqual(self.call("POST", "/api/admin/draft", action)[0], 422)
        status, published = self.call("POST", "/api/admin/publish", {"baseVersion": initial, "label": "更新站序"})
        self.assertEqual(status, 200)
        self.assertIsNone(published["draft"])
        self.assertEqual(self.call("POST", "/api/admin/draft", action)[0], 409)
        self.stop()
        self.start()
        self.assertEqual(self.call("GET", "/api/data")[1]["routes"][0]["code"], "G11")
        self.login()
        status, restored = self.call("POST", "/api/admin/rollback", {
            "versionId": initial, "baseVersion": published["version"]["id"],
        })
        self.assertEqual(status, 200)
        self.assertEqual(len(restored["history"]), 3)
        self.assertEqual(self.call("GET", "/api/data")[1]["routes"][0]["code"], "G1")

    def test_excel_preview_is_read_only_and_import_replaces_without_duplicates(self):
        self.login()
        initial = self.call("GET", "/api/data")[1]["version"]["id"]
        imported = {**self.seed, "summary": {"sourceName": "线路.xlsx"}}
        with BytesIO() as stream:
            with ZipFile(stream, "w") as book:
                book.writestr("xl/workbook.xml", "<workbook/>")
            payload = stream.getvalue()
        with patch("server.load_import", return_value=imported):
            for _ in range(2):
                status, preview = self.call("POST", "/api/admin/import", payload, raw=True)
                self.assertEqual(status, 200)
                self.assertEqual(preview["changes"], {"added": 0, "updated": 0, "unchanged": 1, "missing": 0})
                self.assertEqual(self.call("GET", "/api/version")[1]["id"], initial)
                status, result = self.call("POST", "/api/admin/import/apply", {"token": preview["token"], "baseVersion": initial})
                self.assertEqual(status, 200)
                self.assertIsNone(result["draft"])
                initial = result["version"]["id"]
                self.assertEqual(len(self.call("GET", "/api/data")[1]["routes"]), 1)
        self.assertEqual(self.call("POST", "/api/admin/import", b"not an Excel file", raw=True)[0], 422)
        self.assertEqual(len(self.call("GET", "/api/data")[1]["routes"]), 1)

    def test_stale_draft_revision_cannot_overwrite_or_publish(self):
        self.login()
        draft = self.call("GET", "/api/data")[1]
        version = draft["version"]["id"]
        stale = {"baseVersion": version, "revision": None}
        status, first = self.call("POST", "/api/admin/draft", {**stale, "draft": draft})
        self.assertEqual(status, 200)
        self.assertTrue(first["revision"])
        self.assertEqual(self.call("POST", "/api/admin/draft", {**stale, "draft": draft})[0], 409)
        self.assertEqual(self.call("POST", "/api/admin/publish", stale)[0], 409)
        self.assertEqual(self.call("POST", "/api/admin/publish", {**stale, "revision": first["revision"]})[0], 200)

    def test_enrollment_roles_and_credential_revocation(self):
        self.login()
        legacy_session = self.session
        self.server.credentials.enroll({"adminPassword": "test-new-normal", "superPassword": "test-new-super"})
        self.assertEqual(self.call("GET", "/api/admin", headers={"Cookie": legacy_session})[0], 401)
        self.assertEqual(self.call("POST", "/api/login", {"password": "admin-password"})[0], 401)
        self.assertEqual(self.call("POST", "/api/login", {"password": "test-new-normal"})[1]["role"], "admin")
        normal_session = self.session
        self.assertEqual(self.call("GET", "/api/admin")[1]["role"], "admin")
        self.assertEqual(self.call("GET", "/api/admin/credentials")[0], 403)
        self.assertEqual(self.call("POST", "/api/admin/credentials", {"label": "分组业务", "password": "test-other-business"})[0], 403)
        self.session = ""
        self.assertEqual(self.call("POST", "/api/login", {"password": "test-new-super"})[1]["role"], "super")
        super_session = self.session
        status, identities = self.call("POST", "/api/admin/credentials", {"label": "分组业务", "password": "test-other-business"})
        self.assertEqual(status, 200)
        self.assertTrue(all(set(record) == {"id", "label", "role", "createdAt"} for record in identities["credentials"]))
        self.assertEqual(self.call("POST", "/api/admin/credentials", {"label": "另一个", "password": "test-other-business"})[0], 409)
        identity = next(record for record in identities["credentials"] if record["label"] == "分组业务")
        super_id = next(record["id"] for record in identities["credentials"] if record["role"] == "super")
        self.assertEqual(self.call("POST", "/api/admin/credentials/remove", {"id": super_id})[0], 403)
        self.session = ""
        self.assertEqual(self.call("POST", "/api/login", {"password": "test-other-business"})[1]["role"], "admin")
        business_session = self.session
        self.assertEqual(self.call("POST", "/api/admin/credentials/remove", {"id": identity["id"]})[0], 403)
        self.assertEqual(self.call("POST", "/api/admin/credentials/remove", {"id": identity["id"]}, headers={"Cookie": super_session})[0], 200)
        self.assertEqual(self.call("GET", "/api/admin", headers={"Cookie": business_session})[0], 401)
        self.assertEqual(self.call("GET", "/api/admin", headers={"Cookie": normal_session})[0], 200)
        self.assertEqual(self.call("POST", "/api/login", {"password": "test-other-business"})[0], 401)

    def test_pair_rotation_is_persistent_and_session_checks_current_credential(self):
        self.server.credentials.enroll({"adminPassword": "test-normal-first", "superPassword": "test-super-first"})
        self.assertEqual(self.call("POST", "/api/login", {"password": "test-super-first"})[0], 200)
        self.assertEqual(self.call("POST", "/api/admin/credentials", {"label": "外部业务", "password": "test-external"})[0], 200)
        prior_session = self.session
        with self.assertRaises(CredentialError):
            self.server.credentials.enroll({"adminPassword": "test-external", "superPassword": "test-super-second"})
        self.assertEqual(self.call("GET", "/api/admin")[0], 200)
        self.server.credentials.enroll({"adminPassword": "test-normal-second", "superPassword": "test-super-second"})
        self.assertEqual(self.call("GET", "/api/admin", headers={"Cookie": prior_session})[0], 401)
        storage = self.root / "private" / "credentials.sqlite3"
        with sqlite3.connect(storage) as connection:
            values = connection.execute("SELECT salt, digest FROM credentials").fetchall()
            self.assertEqual(len({salt for salt, _ in values}), 3)
            self.assertTrue(all(len(salt) >= 16 and len(digest) == 32 for salt, digest in values))
        self.assertNotIn(b"test-normal-second", storage.read_bytes())
        self.stop()
        self.start()
        self.assertEqual(self.call("POST", "/api/login", {"password": "admin-password"})[0], 401)
        self.assertEqual(self.call("POST", "/api/login", {"password": "test-super-first"})[0], 401)
        self.assertEqual(self.call("POST", "/api/login", {"password": "test-external"})[1]["role"], "admin")
        self.assertEqual(self.call("POST", "/api/login", {"password": "test-normal-second"})[1]["role"], "admin")
        self.assertEqual(self.call("POST", "/api/login", {"password": "test-super-second"})[1]["role"], "super")

    def test_expired_session_is_rejected_and_discarded(self):
        self.login()
        token = self.session.split("=", 1)[1]
        self.server.sessions[token] = replace(self.server.sessions[token], expires=0)
        self.assertEqual(self.call("GET", "/api/admin")[0], 401)
        self.assertNotIn(token, self.server.sessions)

    def test_appearance_validated_and_administrative_layer_served(self):
        self.assertEqual(self.call("GET", "/data/administrative.json")[0], 200)
        self.login()
        data = self.call("GET", "/api/data")[1]
        update = {"baseVersion": data["version"]["id"], "draft": data}
        data["geo"]["appearance"] = {"background": "#4d723f", "routeColors": {"G1": "#222222"}}
        self.assertEqual(self.call("POST", "/api/admin/draft", update)[0], 200)
        data["geo"]["appearance"]["routeColors"]["G1"] = "red"
        self.assertEqual(self.call("POST", "/api/admin/draft", update)[0], 422)

    def test_conventional_catalogs_are_available_without_exposing_other_files(self):
        (self.root / "modes.mjs").write_text('export {}')
        self.assertEqual(self.call("GET", "/modes.mjs")[0], 200)
        for name in ("conventional.json", "conventional-geo.json"):
            (self.data / name).write_text('{}')
            self.assertEqual(self.call("GET", "/data/" + name)[0], 200)
        (self.data / "private.json").write_text('{}')
        self.assertEqual(self.call("GET", "/data/private.json")[0], 404)


class StationAliasTest(unittest.TestCase):
    def test_import_resolves_renamed_keys_without_changing_raw_provenance(self):
        row = {"from": "郑州旧键", "to": "开封", "stops": ["郑州旧键", "开封"], "raw": {"from": "郑州旧键"}}
        keys = {"stations": {"郑州": {}}, "stationKeyAliases": {"郑州旧键": "郑州"}}
        apply_station_keys({"routes": [row]}, keys)
        self.assertEqual((row["from"], row["to"], row["stops"]), ("郑州", "开封", ["郑州", "开封"]))
        self.assertEqual(row["raw"]["from"], "郑州旧键")


if __name__ == "__main__":
    unittest.main()
