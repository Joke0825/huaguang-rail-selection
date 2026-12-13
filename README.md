# 高铁与普铁媒体选线

高铁和普铁线路选线工具，支持线路与地图导出、城市辐射方向展示，以及分开维护两类线路。

## 本机运行

macOS 用户可双击“启动高铁选线.command”。也可使用 Python 3 安装 `requirements.txt` 中的依赖，然后运行 `python3 server.py`，通过终端显示的本机地址访问。后台的初始凭据与运行数据存放在 `.runtime/`，请妥善保管。

```sh
python3 -m pip install -r requirements.txt
python3 server.py
```

完整功能和使用方法见 [使用说明](使用说明.md)。自动检查：

```sh
python3 -m unittest discover -s tests
node --test tests/*.test.mjs
python3 deploy/test-backup-sqlite.py
```

## 数据与部署

国内站使用自有域名 `huaguangshiji.online` 和腾讯云轻量服务器。页面、地图、线路、共享管理后台及数据库都在这台服务器上。带 www 的网址跳转到主域名。管理员应在同一个主域名维护线路。部署、验收、备份和回退步骤见 [腾讯云维护说明](deploy/tencent/README.md)。

仓库中的 `data/` 提供本机初始数据。腾讯云生产数据在服务器的 `/var/lib/huaguang-rail/`，本机版数据在 `.runtime/`，旧 Cloudflare 站点使用 D1。这三个环境独立存储，代码推送不会同步数据库。选线组合和辐射偏好按浏览器、网址分别保存。

不要提交数据库、初始密码、证书私钥、环境变量文件或备份。原始线路资料和地图数据可能有使用限制；对外公开仓库或上线前，应核实业务数据授权、地图授权及必要署名和审图要求。

## Cloudflare 版本

Cloudflare 版本使用 Workers 和 D1，共享高铁、普铁线路及后台修改。高铁 Excel 支持预览与应用，大文件在免费计划中的性能需另行验证。

`wrangler.jsonc` 保留了 `PUBLIC_ORIGIN` 和 `WORKERS_ORIGIN` 的请求校验配置。域名解析由腾讯云管理。旧 workers.dev 入口仍使用独立的 D1 库，修改不会自动出现在腾讯云站点。需要迁移历史数据时，仅在新建的私有目录执行一次恢复，避免覆盖已在使用的数据库。

```sh
npm ci
npm ci --prefix cloudflare
npm run build
npm test
node --test cloudflare/import.test.mjs
```

静态构建仅包含网站必需的白名单文件，请勿把仓库根目录设为 Cloudflare 公开目录。数据库迁移脚本 `scripts/cloudflare-migrate.py` 会生成包含密码哈希的私有 SQL 文件；只应向新建的空数据库导入，在安全位置执行并在验证后删除临时文件。请定期备份 D1，并验证恢复过程。
