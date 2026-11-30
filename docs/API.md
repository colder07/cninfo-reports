# 接口与部署配置说明

本文档说明 **年报档案库** 后端提供的 HTTP API 接口、安全校验机制以及环境变量配置。

---

## 1. HTTP API 接口

### `GET /api/health`
服务健康检查接口（Docker 与 Compose 健康检查默认探测此路径）。

- **响应示例**：
  ```json
  { "status": "ok" }
  ```

---

### `GET /api/stocks/search`
股票模糊检索与自动补全接口，结合巨潮资讯 `szse_stock.json` 本地内存缓存与 `topSearch/query` 实时接口进行匹配与排序。

- **查询参数**：
  - `q`（必填，`1~60` 字符）：股票代码、简称或拼音首字母（支持 `600519.SH`、`SH600519`、`贵州茅台`、`gzmt`）。
  - `limit`（可选，默认 `12`，范围 `1~30`）：返回候选数量上限。
- **响应示例**：
  ```json
  {
    "query": "茅台",
    "items": [
      {
        "code": "600519",
        "name": "贵州茅台",
        "pinyin": "gzmt",
        "org_id": "gssh0600519",
        "category": "A股",
        "type": "shj",
        "delisted": false
      }
    ]
  }
  ```

---

### `GET /api/stocks/reports`
解析目标上市公司并分页拉取其自上市以来的全量年报披露列表。

- **查询参数**：
  - `query`（可选）：股票名称或代码（当未传 `code` 时用于自动解析）。
  - `code`（可选）：精确证券代码。
  - `org_id`（可选）：巨潮机构 ID（如 `gssh0600519`）。
  - `market_type`（可选）：市场标识（`shj` 或 `hke`）。
  - 注：`query` 与 `code` 至少提供一项。
- **响应字段说明**：
  - `company`：解析后的规范公司信息（`code`、`name`、`org_id`、`category`、`type`）。
  - `meta`：市场板块推断结果（如 `上交所主板`、`深交所创业板`、`上交所科创板`、`北交所`、`港交所`）及巨潮公司主页链接 `cninfo_stock_url`。
  - `source`：固定为 `"cninfo"`。
  - `stats`：统计摘要（`total`、`years_count`、`earliest_year`、`latest_year` 及各类别数量 `kind_counts`）。
  - `reports`：年报条目数组，按披露时间倒序排列，包含 `fiscal_year`、`report_kind`（`full` / `revision` / `summary` / `english` / `notice`）、`size_display`、`download_url`、`preview_url`、`detail_url`、`suggested_filename` 等。

---

### `GET /api/reports/download`
单份年报附件流式代理下载与在线预览接口。

- **查询参数**：
  - `adjunct_url`（必填）：巨潮静态资源相对路径（如 `finalpage/2026-04-17/1225114741.PDF`）。
  - `filename`（可选，默认 `annual_report.pdf`）：下载文件名，后端会清洗非法字符并以 RFC 5987 `UTF-8''` 编码写入 `Content-Disposition`。
  - `inline`（可选，默认 `false`）：为 `true` 时返回 `inline` 头以便浏览器 iframe 内嵌预览。
- **安全限制**：
  - `validate_adjunct_url` 会拒绝包含 `://`、`..` 或不符合安全路径正则的 `adjunct_url`（返回 `400`），防止 SSRF 与路径穿越。

---

### `POST /api/reports/batch-download`
多份年报打包下载接口，并发从巨潮静态服务器拉取所选文件并打包为 `.zip` 流式返回。

- **请求体（JSON）**：
  ```json
  {
    "company_name": "600519_贵州茅台",
    "items": [
      {
        "adjunct_url": "finalpage/2026-04-17/1225114741.PDF",
        "filename": "600519_贵州茅台_贵州茅台2025年年度报告.pdf"
      }
    ]
  }
  ```
- **限制**：单次请求 `items` 数量范围为 `1~40` 份；重名文件会自动追加编号后缀避免压缩包内覆盖。

---

## 2. 环境变量

| 变量名 | 默认值 | 适用方式 | 说明 |
| --- | --- | --- | --- |
| `HOST` | `127.0.0.1` | `./start.sh` | 本地 Uvicorn 监听地址 |
| `PORT` | `8000` | `Dockerfile` / `docker-compose.yml` / `./start.sh` | 服务监听或映射端口 |
| `TZ` | `Asia/Shanghai` | `docker-compose.yml` | 容器时区 |
| `USE_DOCKER` | `0` | `./start.sh` | 设为 `1` 时优先调用 `docker compose up -d --build` |
