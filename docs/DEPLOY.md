# AI小灶 1.0 部署

应用是无构建的原生 ESM，加上一个 Python 标准库服务器。浏览器里的功能在服务器宕机时仍可用；登录、同步、发信、推送、支付和真实机器人需要这台服务在线，并且配好对应密钥。

## 没有密钥时能做什么

| 能力 | 不配密钥 | 配好之后 |
| --- | --- | --- |
| 存粮、菜单、记账、离线 PWA | 可用 | 可用 |
| 云同步 | 服务器在线即可，不需要第三方密钥 | 同左 |
| 邮箱验证码 | 发送接口 503，界面写出缺哪些变量 | SMTP 发出 6 位验证码 |
| Web Push | 设置页说明未启用，本机通知仍可用 | PWA 关闭后也能收到晚饭提醒 |
| 支付宝 | 创建订单 503，不会变成已支付 | 跳转沙箱或正式网关；验签通过才写会员 |
| 微信 / 支付宝 / 通用 OAuth | 开始登录返回 503，不发 token | 跳转授权页，换票成功才建立会话 |
| 炒菜机器人 | 工单预览可用；下发返回未配置 | 确认后经 HTTP 或 MQTT 下发，可中止 |
| 小象 / 盒马 | 只生成清单。两家没有公开下单 API | 配置了搜索地址才打开跳转 |

`js/entitle.js` 里 `FREE_MODE` 默认 `true`。改成 `false` 后，会员门禁才看服务器上的 `planExpiresAt`。

## 环境变量

复制 `.env.example`，不要把填了真值的文件提交进 git。`apikey.txt` 只放模型密钥，格式见 `apikey.txt.example`。

| 变量 | 作用 |
| --- | --- |
| `AI_KITCHEN_HOST` | 监听地址。本机用默认 `127.0.0.1`；容器里用 `0.0.0.0`，只让反向代理访问 |
| `AI_KITCHEN_DB` | SQLite 路径 |
| `AI_KITCHEN_BACKUP_DIR` | 备份目录 |
| `AI_KITCHEN_RATE` | 登录/注册每分钟次数，默认 5 |
| `AI_KITCHEN_EMAIL_RATE` | 验证码每 10 分钟次数，默认 5 |
| `AI_KITCHEN_TRUST_PROXY` | 设为 `1` 时用 `X-Forwarded-For` 做限流。只在会覆盖该头的代理后面打开 |
| `AI_KITCHEN_TZ` | 晚饭推送时区，默认 `Asia/Shanghai` |
| `AI_PROVIDER` / `AI_MODEL` | 服务端模型。密钥在 `apikey.txt`，不下发到浏览器 |
| `SMTP_HOST` `SMTP_PORT` `SMTP_USER` `SMTP_PASSWORD` `SMTP_FROM` | 发信。`SMTP_SSL=1` 走 465；默认 587 STARTTLS |
| `AI_KITCHEN_MAIL_SINK` | 测试收件箱文件。设置后不走 SMTP，响应里 `transport` 为 `sink` |
| `VAPID_PUBLIC_KEY` `VAPID_PRIVATE_KEY` `VAPID_SUBJECT` | Web Push。用 `python3 scripts/gen_vapid.py` 生成 |
| `ALIPAY_APP_ID` `ALIPAY_PRIVATE_KEY` `ALIPAY_PUBLIC_KEY` `ALIPAY_NOTIFY_URL` | 支付宝。私钥是商户密钥，公钥是支付宝公钥 |
| `ALIPAY_GATEWAY` | 默认 `https://openapi.alipaydev.com/gateway.do`（沙箱） |
| `ALIPAY_RETURN_URL` | 可选，支付完成回跳 |
| `WECHAT_OAUTH_APP_ID` `WECHAT_OAUTH_SECRET` `WECHAT_OAUTH_REDIRECT` | 微信网页授权 |
| `ALIPAY_OAUTH_APP_ID` `ALIPAY_OAUTH_PRIVATE_KEY` `ALIPAY_OAUTH_PUBLIC_KEY` `ALIPAY_OAUTH_REDIRECT` | 支付宝登录。换票失败不会创建会话 |
| `OAUTH_CLIENT_ID` `OAUTH_CLIENT_SECRET` `OAUTH_AUTHORIZE_URL` `OAUTH_TOKEN_URL` `OAUTH_REDIRECT_URI` | 通用 OAuth，带 PKCE |
| `OAUTH_USERINFO_URL` `OAUTH_SCOPE` | 可选 |
| `COOKJOB_VENDOR` | `http` 或 `mqtt`。空着则只预览 |
| `COOKJOB_HTTP_URL` `COOKJOB_HTTP_TOKEN` | 设备 HTTP 根地址和可选 Bearer |
| `COOKJOB_MQTT_HOST` `COOKJOB_MQTT_PORT` `COOKJOB_MQTT_TOPIC` `COOKJOB_MQTT_USER` `COOKJOB_MQTT_PASSWORD` | 局域网 MQTT，QoS 0 |
| `MARKET_XIAOXIANG_H5` `MARKET_XIAOXIANG_APPID` `MARKET_XIAOXIANG_PATH` | 小象搜索跳转模板，`{q}` 为搜索词 |
| `MARKET_HEMA_H5` `MARKET_HEMA_APPID` `MARKET_HEMA_PATH` | 盒马搜索跳转模板 |

密钥可以是 PEM 正文（行内用 `\n`），或 `file:/path/to/key.pem`。

## 数据库

启动时会把 `schema_migrations` 升到当前版本，重复执行没有副作用。

```bash
python3 scripts/migrate.py --status
python3 scripts/migrate.py
python3 scripts/backup.py --retain 14
```

备份用 SQLite 的 backup API，避免拷到写到一半的文件。建议每天 cron：

```cron
15 3 * * * cd /opt/ai-kitchen && AI_KITCHEN_DB=/var/lib/ai-kitchen/ai_kitchen.db python3 scripts/backup.py --retain 14
```

把备份目录放到数据库所在磁盘之外。恢复时停服务，用备份文件替换 `AI_KITCHEN_DB`，再启动。

## Docker 与 HTTPS

`docker-compose.yml` 里应用只在内部网络监听 `8767`，nginx 对外提供 TLS。证书放到 `deploy/certs/`，不要提交。

```bash
docker compose up -d --build
```

nginx 示例把 `https://kitchen.example.com` 反代到 `http://app:8767`，并带上 `X-Forwarded-For`。这时设置 `AI_KITCHEN_TRUST_PROXY=1`。支付宝 `ALIPAY_NOTIFY_URL` 必须是公网 HTTPS，例如 `https://kitchen.example.com/api/pay/alipay/notify`。

静态服务对 `.py`、`.db`、`.pem`、`.env`、`apikey.txt`、`scripts/`、`deploy/`、`docs/` 返回 403。Service Worker 不缓存 `/api/` 和这些文件。

## 支付与会员

创建订单只得到 `pending` 和跳转 URL。支付宝服务器通知必须 RSA2 验签，且 `app_id`、金额、订单号一致，才会把用户的 `plan` / `planExpiresAt` 写上。重复通知不会把期限再加一次。客户端在 `FREE_MODE === false` 时轮询订单；未支付就保持未开通。

## 机器人

预览在浏览器里完成，不访问设备。下发时如果工单要求人工确认，服务器先保存为待确认，不发加热指令。用户确认后才 POST 到设备或向 MQTT 主题发布。中止在未下发时只改本地状态；已经下发则会再发一条 abort。设备没配或网络失败时 `delivered` 为 false。

## 备份与密钥

- 数据库备份见上。
- `apikey.txt`、`.env`、PEM、VAPID 私钥只放在服务器上。
- 前端打包内容里没有这些值；`/api/config/public` 只返回是否已配置和原因。
