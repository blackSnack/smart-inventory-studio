# Smart Inventory Gateway · Linux Docker 部署指南（amd64）

本目录提供开箱即用的 Linux `amd64` Docker 镜像构建与 NAS 部署配置，镜像随 `main` 分支发布自动推送至 GitHub Container Registry：

- 镜像地址：`ghcr.io/blacksnack/smart-inventory-gateway:latest`（同时附带具体版本标签，如 `:v0.3.42`）
- 持久化目录：`/data`（保存配置 `gateway.config.json`、SQLite 状态库、加密密钥、`setup-token.txt` 与本地 CA 证书）

## 1. 启动网关（NAS / Linux 服务器）

建议使用 `network_mode: host`，让网关直接监听 NAS 局域网 IP（例如 `192.168.1.200`），这样内置 `local-ca` 证书的 IP SAN 会与手机访问地址一致。注意网关安全策略禁止绑定 `0.0.0.0`。

创建目录并编辑 `docker-compose.yml`（将 `GATEWAY_HOST` 改为你的 NAS 局域网 IP）：

```bash
mkdir -p smart-inventory-gateway/data
cd smart-inventory-gateway
# 将仓库中的 gateway/docker-compose.yml 复制到当前目录后修改 GATEWAY_HOST
docker compose up -d
```

或直接用 `docker run` 试跑：

```bash
docker run -d \
  --name smart-inventory-gateway \
  --restart unless-stopped \
  --network host \
  -e GATEWAY_HOST=192.168.1.200 \
  -e GATEWAY_PORT=8443 \
  -v $(pwd)/data:/data \
  ghcr.io/blacksnack/smart-inventory-gateway:latest
```

## 2. 首次初始化与导出手机 CA 证书

查看一次性初始化口令（`setup-token.txt`）：

```bash
docker exec smart-inventory-gateway cat /data/state/setup-token.txt
```

导出局域网根证书与 iOS 描述文件（输出到宿主机 `./data/ca-export/`）：

```bash
docker exec smart-inventory-gateway gateway-cli ca export --out /data/ca-export
```

手机浏览器访问 `https://<NAS_IP>:8443/`，使用口令设置管理员密码，并在系统设置安装并完全信任上述导出的 CA 证书后，即可在设置页配置 InvenTree 与 AI 服务。

## 3. 升级方式（自动 / 手动）

- **手动升级**（随时拉取 GitHub 最新发布的镜像）：
  ```bash
  docker compose pull && docker compose up -d
  ```
- **每日定时自动升级**：取消 `docker-compose.yml` 中 `watchtower` 注释，即可每天凌晨 04:00 自动检查 `ghcr.io` 更新并平滑重建容器；容器内 `/data` 数据、证书与密码完整保留。
- **手机端升级**：网关容器升级后，手机打开同一个 `https://<NAS_IP>:8443/` 地址时会自动检测到新的 `version.json`，点击右上角更新提示即可切换到最新前端界面。
