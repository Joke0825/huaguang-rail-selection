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

代码仓库中的 `data/` 是应用随附的初始线路与地图资源。运行时修改、发布版本和管理员凭据保存在 `.runtime/` 的数据库中，不随本仓库同步；浏览器中的选线和辐射选择也不会自动跨设备同步。备份和腾讯云部署配置参考 [部署说明](deploy/部署说明.md)。

不要提交数据库、初始密码、证书私钥、环境变量文件或备份。原始线路资料和地图数据可能有使用限制；对外公开仓库或上线前，应核实业务数据授权、地图授权及必要署名和审图要求。

## Cloudflare 版本

Cloudflare 版本使用 Workers 和 D1，共享高铁、普铁线路及后台修改。`wrangler.jsonc` 包含该项目的数据库绑定和固定的公开来源；如更换账户或域名，请先检查并更新相关配置。选线和辐射选择仍保存在访客各自浏览器中。高铁 Excel 支持预览与应用；大文件在免费计划中的性能需另行验证。

```sh
npm ci
npm ci --prefix cloudflare
npm run build
npm test
node --test cloudflare/import.test.mjs
```

静态构建仅包含网站必需的白名单文件，请勿把仓库根目录设为 Cloudflare 公开目录。数据库迁移脚本 `scripts/cloudflare-migrate.py` 会生成包含密码哈希的私有 SQL 文件；只应向新建的空数据库导入，在安全位置执行并在验证后删除临时文件。请定期备份 D1，并验证恢复过程。
