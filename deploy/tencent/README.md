# 腾讯云选线站点维护

正式入口为 [huaguangshiji.online](https://huaguangshiji.online/)。访客直接选线。管理员从同一网址进入「数据后台」，在高铁或普铁页面分别维护线路。代码、数据库和域名解析各自独立。GitHub 上的提交不会自动升级这台服务器。

## 服务位置

| 功能 | 配置 |
| --- | --- |
| 网址 | 腾讯云 DNSPod 的 @ 和 www 两条 A 记录指向轻量服务器公网 IPv4 |
| 网站入口 | `huaguang-web.service` 运行 Caddy，使用 TCP 80 和 443，HTTP 和 www 的页面访问统一跳转到 HTTPS 主域名 |
| 页面和接口 | `huaguang-rail.service` 监听 `127.0.0.1:8786`，通过 Caddy 提供同域接口。公网无需开放 8786 |
| 代码 | `/opt/huaguang-rail/app` 和 `/opt/huaguang-rail/lib` |
| 数据 | `/var/lib/huaguang-rail/` 下的 `rail.sqlite3`、`conventional.sqlite3`、`credentials.sqlite3`，由 systemd 管理私有目录 |
| 证书 | Caddy 自动申请、续期，持久数据在 `/var/lib/huaguang-web/`。保留此目录及其权限 |

旧 Cloudflare 站点仍使用 D1。迁移只复制指定时点的历史版本、当前版本、草稿和管理员凭据，不迁移会话或导入预览。迁移后两个站点的编辑互不影响。为防止产生两份不同的线路库，只在腾讯云入口维护正式数据。

## 验收与排查

在服务端检查应用，无需开放任何公网端口。

```sh
systemctl is-active huaguang-rail
curl -fsS -H 'Host: huaguangshiji.online' http://127.0.0.1:8786/api/version
curl -fsS -H 'Host: huaguangshiji.online' http://127.0.0.1:8786/api/conventional/version
/opt/huaguang-rail/bin/caddy validate --adapter caddyfile --config /opt/huaguang-rail/Caddyfile
```

启用公网访问前，核实域名和实际用途与[腾讯云备案信息](https://cloud.tencent.com/document/product/243/19644)一致，核对[地图发布条件](../部署说明.md#上线前核实地图使用条件)。打包脚本在国内站页脚插入备案链接。确认 80、443 空闲，并仅为网站放通公网 IPv4 的这两个 TCP 端口。现有 SSH 和 OpenClaw 配置保持不变。

```sh
sudo systemctl enable --now huaguang-web
sudo systemctl is-active huaguang-rail huaguang-web
sudo journalctl -u huaguang-web -n 30 --no-pager
```

证书签发后，从服务器外的网络在仓库根目录运行 `python3 deploy/tencent/check.py`。脚本使用系统默认的证书校验，只读检查主站、重定向、地图和两类线路数据，并确认未登录的请求无法访问管理接口。再通过国内移动网络打开主域名，分别选择高铁和普铁，检查地图和下载。若出现证书错误，先检查两个域名的解析、端口规则及 Caddy 日志。不要跳过证书校验。

## 更新和备份

- 维护窗口内暂停后台编辑。从私有仓库中运行 `deploy/backup-sqlite.py`。备份目录须在网站目录以外并限管理员读取。每次运行生成独立子目录，脚本会检查三份数据库。备份含管理员密码哈希，请加密保管，并在隔离目录验证恢复。
- 更新页面或服务端时，先在新目录使用 `package.copy_app` 准备包含备案链接的代码，核对依赖，再切换应用目录并重启 `huaguang-rail`。保留旧代码用于回退。不要覆盖生产数据库、Caddy 证书目录，也不要重复执行首次安装脚本。
- 仅撤回网站入口可执行 `sudo systemctl disable --now huaguang-web`。代码回退时恢复旧的应用目录，重启 `huaguang-rail` 并复查。数据恢复另行安排停写和验证，保留原数据库与新版本之间的差异。

```sh
# 在服务器上从包含备份脚本的私有目录执行
sudo install -d -m 0700 /var/backups/huaguang-rail
sudo python3 deploy/backup-sqlite.py --source /var/lib/huaguang-rail --destination /var/backups/huaguang-rail
```

## 仅用于首次迁移到一台空服务器

1. 在可信电脑上建立私有工作目录，权限为 0700。把自有 D1 的可信 SQL 导出保存在其中。`restore_d1.py` 会执行该 SQL，只能使用经过核实的备份。使用 Python 3.12，安装 `requirements.txt` 和打包工具 `pyrage`。
2. 在 Ubuntu 服务器的私有暂存目录中用 `age-keygen -o transfer.agekey` 生成一次性密钥，只把接收方公钥传给打包电脑。在该目录把来自 Ubuntu 软件源的 Caddy 和 age 软件包解包到 `tools/`。系统需要 Python 3 和 systemd。
3. 在打包电脑设置 `PRIVATE_DIR` 为私有目录，`RECIPIENT` 为上一步的 age 公钥，执行以下命令。目标 `state` 必须尚不存在。

```sh
umask 077
python3 deploy/restore_d1.py "$PRIVATE_DIR/rail.sql" "$PRIVATE_DIR/state"
python3 -m pip download --only-binary=:all: -r requirements.txt -d "$PRIVATE_DIR/wheels"
python3 deploy/tencent/package.py "$PRIVATE_DIR" "$RECIPIENT" "$PRIVATE_DIR/rail-prod.age"
```

4. 将加密包传入上述服务器私有目录，在该目录执行以下命令。`prepare.sh` 检查已有目录、服务和端口以防覆盖，只启动本机应用。

```sh
umask 077
set -o pipefail
tools/usr/bin/age -d -i transfer.agekey rail-prod.age | tar -xz
bash release/config/prepare.sh
```

5. 比对上线库与备份，核实两个版本、线路数和管理权限。确认无误后清理私有暂存目录中的数据库副本、一次性传输密钥和传输包，再按上面的步骤验收入口。
