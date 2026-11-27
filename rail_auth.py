"""Persistent administrator credentials for the local rail service."""

from contextlib import closing, contextmanager
from datetime import datetime, timezone
from hashlib import scrypt
import os
from pathlib import Path
import secrets
import sqlite3


PRIMARY_ADMIN = "primary-admin"
PRIMARY_SUPER = "primary-super"
LEGACY_ADMIN = "legacy-admin"


class CredentialError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def password_bytes(password):
    if isinstance(password, str) and 0 < len(password) <= 1024:
        try:
            value = password.encode("utf-8")
            if len(value) <= 1024:
                return value
        except UnicodeError:
            pass
    raise CredentialError(422, "密码须为非空文本，长度不能超过 1024 个 UTF-8 字节。")


def validate_label(label):
    if isinstance(label, str) and 0 < len(label.strip()) <= 80:
        result = label.strip()
        if result.isprintable():
            return result
    raise CredentialError(422, "管理员称谓须为 1 至 80 个可打印字符。")


def derive(password, salt):
    return scrypt(password, salt=salt, n=32768, r=8, p=1, maxmem=64 * 1024 * 1024, dklen=32)


class CredentialStore:
    def __init__(self, state_dir):
        directory = Path(state_dir)
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path = directory / "credentials.sqlite3"
        self.bootstrap_warning = None
        os.close(os.open(self.path, os.O_CREAT | os.O_WRONLY, 0o600))
        with self.transaction(write=True) as connection:
            connection.execute("""CREATE TABLE IF NOT EXISTS credentials (
                id TEXT PRIMARY KEY, label TEXT NOT NULL COLLATE NOCASE UNIQUE,
                role TEXT NOT NULL CHECK(role IN ('admin', 'super')),
                created_at TEXT NOT NULL, generation TEXT NOT NULL,
                salt BLOB NOT NULL, digest BLOB NOT NULL
            )""")

    @contextmanager
    def transaction(self, write=False):
        with closing(sqlite3.connect(self.path, timeout=20)) as connection, connection:
            connection.row_factory = sqlite3.Row
            connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield connection

    @staticmethod
    def parameters(key, label, role, password):
        salt = secrets.token_bytes(24)
        return (key, label, role, datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
                secrets.token_hex(16), salt, derive(password, salt))

    def bootstrap(self, password):
        """Initialize credentials only if absent; return the new local password file."""
        with self.transaction(write=True) as connection:
            if connection.execute("SELECT 1 FROM credentials LIMIT 1").fetchone():
                return None
            if password:
                connection.execute("INSERT INTO credentials VALUES (?,?,?,?,?,?,?)",
                                   self.parameters(LEGACY_ADMIN, "普通管理员", "admin", password_bytes(password)))
                return None
            admin, supervisor = secrets.token_urlsafe(18), secrets.token_urlsafe(18)
            credentials = [self.parameters(PRIMARY_ADMIN, "普通管理员", "admin", password_bytes(admin)),
                           self.parameters(PRIMARY_SUPER, "超级管理员", "super", password_bytes(supervisor))]
            file_path = self.path.parent / "后台初始密码.txt"
            try:
                try:
                    fd = os.open(file_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                except FileExistsError:
                    file_path = self.path.parent / f"后台初始密码-{secrets.token_hex(8)}.txt"
                    fd = os.open(file_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as output:
                    output.write(f"普通管理员：{admin}\n超级管理员：{supervisor}\n\n仅本机后台登录使用，请妥善保管此文件。\n")
            except OSError:
                self.bootstrap_warning = "无法保存后台初始密码，前台仍可使用；请检查 .runtime 写入权限后重新启动。"
                return None
            connection.executemany("INSERT INTO credentials VALUES (?,?,?,?,?,?,?)", credentials)
            return str(file_path.resolve())

    @staticmethod
    def find(rows, password):
        # Evaluate every salt so credential order is not leaked by an early return.
        match = None
        for row in rows:
            if secrets.compare_digest(derive(password, row["salt"]), row["digest"]):
                match = row
        return match

    def authenticate(self, password):
        try:
            value = password_bytes(password)
        except CredentialError:
            return None
        with self.transaction() as connection:
            rows = connection.execute("SELECT * FROM credentials").fetchall()
        return self.find(rows, value)

    def role(self, identifier, generation):
        with self.transaction() as connection:
            current = connection.execute("SELECT role FROM credentials WHERE id = ? AND generation = ?",
                                         (identifier, generation)).fetchone()
            return current["role"] if current else None

    def enroll(self, data):
        """Replace the initial credential pair in one transaction and revoke its earlier generations."""
        if not isinstance(data, dict):
            raise CredentialError(422, "请输入包含普通及超级管理员密码的 JSON 对象。")
        admin = password_bytes(data.get("adminPassword"))
        supervisor = password_bytes(data.get("superPassword"))
        if secrets.compare_digest(admin, supervisor):
            raise CredentialError(409, "普通与超级管理员须使用不同密码。")
        admin_label = validate_label(data.get("adminLabel", "普通管理员"))
        super_label = validate_label(data.get("superLabel", "超级管理员"))
        if admin_label.casefold() == super_label.casefold():
            raise CredentialError(409, "普通与超级管理员须使用不同称谓。")
        entries = [self.parameters(PRIMARY_ADMIN, admin_label, "admin", admin),
                   self.parameters(PRIMARY_SUPER, super_label, "super", supervisor)]
        try:
            with self.transaction(write=True) as connection:
                connection.execute("DELETE FROM credentials WHERE id IN (?,?,?)", (PRIMARY_ADMIN, PRIMARY_SUPER, LEGACY_ADMIN))
                remaining = connection.execute("SELECT * FROM credentials").fetchall()
                if self.find(remaining, admin) or self.find(remaining, supervisor):
                    raise CredentialError(409, "初始密码与现有管理员密码重复。")
                connection.executemany("INSERT INTO credentials VALUES (?,?,?,?,?,?,?)", entries)
        except sqlite3.IntegrityError as error:
            raise CredentialError(409, "管理员称谓已存在。") from error

    @staticmethod
    def ensure_super(connection, identifier, generation):
        match = connection.execute("SELECT 1 FROM credentials WHERE id = ? AND generation = ? AND role = 'super'",
                                   (identifier, generation)).fetchone()
        if not match:
            raise CredentialError(403, "只有超级管理员可管理后台密码。")

    @staticmethod
    def entries(connection):
        rows = connection.execute("SELECT id, label, role, created_at FROM credentials ORDER BY role DESC, rowid")
        return [{"id": row["id"], "label": row["label"], "role": row["role"], "createdAt": row["created_at"]} for row in rows]

    def list(self, identifier, generation):
        with self.transaction() as connection:
            self.ensure_super(connection, identifier, generation)
            return self.entries(connection)

    def add(self, identifier, generation, data):
        title = validate_label(data.get("label"))
        value = password_bytes(data.get("password"))
        try:
            with self.transaction(write=True) as connection:
                self.ensure_super(connection, identifier, generation)
                if self.find(connection.execute("SELECT * FROM credentials").fetchall(), value):
                    raise CredentialError(409, "此密码已用于另一个管理员。")
                parameters = self.parameters(secrets.token_hex(12), title, "admin", value)
                connection.execute("INSERT INTO credentials VALUES (?,?,?,?,?,?,?)", parameters)
                return self.entries(connection)
        except sqlite3.IntegrityError as error:
            raise CredentialError(409, "管理员称谓已存在。") from error

    def remove(self, identifier, generation, target):
        if not isinstance(target, str) or not target:
            raise CredentialError(422, "请选择要移除的普通管理员。")
        with self.transaction(write=True) as connection:
            self.ensure_super(connection, identifier, generation)
            record = connection.execute("SELECT role FROM credentials WHERE id = ?", (target,)).fetchone()
            if not record:
                raise CredentialError(404, "未找到此管理员。")
            if record["role"] != "admin":
                raise CredentialError(403, "超级管理员不可在后台移除。")
            connection.execute("DELETE FROM credentials WHERE id = ?", (target,))
            return self.entries(connection)
