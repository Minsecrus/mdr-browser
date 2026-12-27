# MDR 本机 Matrix 网桥

这套可选服务给 MDR 提供独立的本机 Matrix 账号。浏览器中直接登录已有 Matrix 服务器时，可使用那台服务器已部署的机器人。这里新建的本机账号和已有 Matrix 账号有各自的会话列表。

**信任边界**　这套服务将聊天、媒体和第三方登录会话存入本机 Docker 数据卷。桥接机器人管理对话和桥接房间均未启用 Matrix 端到端加密，能访问宿主机及数据卷的人可以读取内容。只在可信的私人电脑上运行。不要向机器人发送密码、Cookie、恢复密钥或其他长期凭据。若某平台没有你能接受的授权方式，请保持未连接。

## 首次启动

需要能运行 Linux 容器的 Docker Engine、Compose v2 和 Python 3。Windows 可用 Docker Desktop。进入 `deploy/matrix-bridges` 后用 PowerShell 运行以下命令。

```powershell
if (-not (Test-Path -LiteralPath .env)) { Copy-Item -LiteralPath .env.example -Destination .env }
python check.py
docker compose up -d
docker compose ps -a
python check.py --live
```

默认选择 WhatsApp 和 Signal。可在运行前编辑 `.env` 的 `CHAT_BRIDGES`，使用下表的英文标识并用英文逗号分开。保留 `COMPOSE_PROFILES=${CHAT_BRIDGES}`。选 `none` 只启动 Matrix。端口属于账号标识的一部分，若 18080 已占用，首次启动前改 `MATRIX_PORT`。配置校验不会打印 Telegram 密钥。

首次下载镜像和初始化数据库需要一点时间。`chat-init` 和 `matrix-admin` 正常完成后处于 `Exited (0)`，`matrix` 和选中的桥持续运行。若实时检查过早，请稍后重试。`--live` 检查容器、服务版本和密码登录接口，外部账户状态仍需在对应网络内核对。

在私密终端中单独执行以下命令，查看随机生成的普通账户初始密码。请勿分享输出。

```powershell
docker compose run --rm --no-deps chat-init cat /chat-config/secrets/initial_password
```

打开 `mdr://matrix/`，服务器填 `http://127.0.0.1:18080`，用户名填 `mdr`。登录后打开**聊天网络**，选取已部署的网络，核对机器人账号，例如 `@signalbot:127.0.0.1:18080`。进入管理对话，手动发送 `help`，按机器人当前提供的方式完成授权。先核对账号、再测试自己的会话。机器人可查询、管理对话可打开、平台授权成功和实际收发成功是四项不同的检查。

## 网络选择

| 平台 | CHAT_BRIDGES 标识 | 默认机器人用户名 | 接入说明 |
| --- | --- | --- | --- |
| WhatsApp | whatsapp | whatsappbot | 手机关联设备，可同步的历史由手机决定 |
| Signal | signal | signalbot | 手机关联设备，旧消息同步受限 |
| Telegram | telegram | telegrambot | 部署前在 `.env` 填入自己的 [应用 ID 和哈希](https://my.telegram.org/apps)，缺失时校验会失败 |
| Google Messages | gmessages | gmessagesbot | 测试版，需要 Android 手机，可能需要重新配对 |
| Slack | slack | slackbot | 受工作区策略和桥提供的登录方式限制 |
| Messenger | facebook | facebookbot | 测试版，使用 mautrix-meta 的 Messenger 镜像 |
| Instagram | instagram | instagrambot | 测试版，使用 mautrix-meta 的 Instagram 镜像 |
| LinkedIn | linkedin | linkedinbot | 受账号策略和桥提供的登录方式限制 |
| Bluesky | bluesky | blueskybot | 取决于桥提供的私信授权方式 |
| X | twitter | twitterbot | 受平台策略和桥提供的登录方式限制 |

上述标识均有独立的 Compose 服务、注册和存储。仅选择实际使用的网络。社交平台可能调整登录验证或限制第三方客户端，尤其是要求导入登录会话的平台，部署桥并不保证可以完成授权。本套件只提供 Matrix 的管理机器人入口，不包含 Rave 邮件服务器或网页登录代理。

## 运维

- 只有 `127.0.0.1` 上的客户端端口对宿主机开放。已关闭联邦、公开注册、自动代发和桥的管理 API。每个桥只允许普通账号 `@mdr:127.0.0.1:18080` 使用，采用独立的机器人和远端用户命名空间。远端设备发出的消息可能显示为不同的发送人。
- 停用某网络前，先按机器人说明登出，并在原平台撤销设备授权。仅退出浏览器或停容器不会撤销授权。执行 `docker compose --profile "*" down`，修改 `.env` 后再次运行 `python check.py`、`docker compose up -d`、`python check.py --live`。下次启动会注销已移除的桥注册，保留相应数据卷。
- 备份前停止服务，整体保存本项目的全部命名卷与 `.env`，加密保管。恢复时一并还原并沿用原端口。避免使用 `down -v`，该命令会清空卷。
- 要检查部署脚本本身，可在 Python 3.11+、PyYAML、POSIX sh、[yq v4](https://github.com/mikefarah/yq)、Compose v2 可用的环境运行 `python test_stack.py -v`。测试使用临时目录和虚构的 Telegram 配置，无需 Docker 守护进程，不向外部平台登录。

## 上游

启动脚本和容器配置改编自 [Rave a9253418](https://github.com/henrikekblad/rave/tree/a9253418bf4c324229fde2dc8e82096c2b13141b/deploy/stack)，使用 [MIT 许可](LICENSE.rave)。参见其[聊天功能和已知限制](https://github.com/henrikekblad/rave/blob/a9253418bf4c324229fde2dc8e82096c2b13141b/docs/chat.md)。本套件沿用该提交的 Continuwuity v26.11.1、mautrix v0.2612.0 系列、LinkedIn v0.2611.0 和 Bluesky v0.2510.0。镜像由各上游仓库分发，遵循各自的许可。
