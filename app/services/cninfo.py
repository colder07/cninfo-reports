"""CNINFO (巨潮资讯) API client for stock search, annual report listing, and PDF streaming."""

from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any, AsyncIterator
from urllib.parse import quote

import httpx

logger = logging.getLogger(__name__)

CNINFO_BASE = "http://www.cninfo.com.cn"
CNINFO_STATIC_HTTP = "http://static.cninfo.com.cn"
CNINFO_STATIC_HTTPS = "https://static.cninfo.com.cn"

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Referer": f"{CNINFO_BASE}/new/commonUrl/pageOfSearch?url=disclosure/list/search",
    "Origin": CNINFO_BASE,
    "Accept": "application/json, text/plain, */*",
}

_SHANGHAI_TZ = timezone(timedelta(hours=8))
_STOCK_LIST_TTL = 6 * 3600
_stock_list_cache: dict[str, Any] = {"ts": 0.0, "items": [], "by_code": {}}
_stock_list_lock = asyncio.Lock()

_ADJUNCT_PATH_RE = re.compile(r"^finalpage/\d{4}-\d{2}-\d{2}/[A-Za-z0-9_.-]+$")
_SAFE_REL_PATH_RE = re.compile(r"^[A-Za-z0-9_/-]+\.[A-Za-z0-9]{1,8}$")
_YEAR_RE = re.compile(r"(19\d{2}|20\d{2})")
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_INVALID_FILENAME_RE = re.compile(r'[\\/:*?"<>|\r\n\t]+')

_BOARD_LABELS = {
    "SHZB": "上交所主板",
    "SHKCB": "上交所科创板",
    "KCB": "上交所科创板",
    "SZZB": "深交所主板",
    "SZZX": "深交所主板",
    "SZCY": "深交所创业板",
    "CYB": "深交所创业板",
    "BJ": "北交所",
    "SB": "新三板",
    "HK": "港交所",
}


def normalize_stock_query(raw: str) -> str:
    """Normalize user input like '600519.SH', 'SH600519', ' 贵州茅台 '."""
    text = (raw or "").strip()
    if not text:
        return ""
    upper = text.upper()
    suffix_match = re.match(r"^(\d{5,6})\.(SH|SZ|BJ|HK)$", upper)
    if suffix_match:
        return suffix_match.group(1)
    prefix_match = re.match(r"^(SH|SZ|BJ|HK)(\d{5,6})$", upper)
    if prefix_match:
        return prefix_match.group(2)
    return text


def infer_market_board(code: str, org_id: str = "", page_column: str = "", market_type: str = "") -> str:
    """Infer exchange and board display label from CNINFO metadata."""
    col = (page_column or "").upper()
    if col in _BOARD_LABELS:
        return _BOARD_LABELS[col]
    if market_type == "hke" or len(code) == 5:
        return "港交所"
    if org_id.startswith("gfbj") or code.startswith(("8", "4", "92")):
        return "北交所"
    if code.startswith("688"):
        return "上交所科创板"
    if code.startswith("60"):
        return "上交所主板"
    if code.startswith(("300", "301")):
        return "深交所创业板"
    if code.startswith(("000", "001", "002", "003")):
        return "深交所主板"
    return "沪深京"


def validate_adjunct_url(adjunct_url: str) -> str:
    """Validate CNINFO relative PDF/attachment path to prevent SSRF or path traversal."""
    cleaned = (adjunct_url or "").strip().lstrip("/")
    if not cleaned or "://" in cleaned or ".." in cleaned:
        raise ValueError("非法的附件路径")
    if _ADJUNCT_PATH_RE.match(cleaned) or _SAFE_REL_PATH_RE.match(cleaned):
        return cleaned
    raise ValueError("不支持的附件路径格式")


def sanitize_filename(name: str, ext: str = "pdf") -> str:
    """Produce a safe download filename."""
    cleaned = _INVALID_FILENAME_RE.sub("_", (name or "").strip()).strip("._ ")
    if not cleaned:
        cleaned = "annual_report"
    clean_ext = re.sub(r"[^A-Za-z0-9]", "", ext or "pdf").lower() or "pdf"
    if not cleaned.lower().endswith(f".{clean_ext}"):
        cleaned = f"{cleaned}.{clean_ext}"
    return cleaned


def format_size_kb(size_kb: int | float | None) -> str:
    if not size_kb or size_kb <= 0:
        return "未知大小"
    if size_kb >= 1024:
        return f"{size_kb / 1024:.2f} MB"
    return f"{int(size_kb)} KB"


def classify_report(title: str, publish_year: int | None = None) -> tuple[str, str, int | None]:
    """Classify annual report variant and infer fiscal year."""
    clean_title = _HTML_TAG_RE.sub("", title or "").strip()
    lower = clean_title.lower()

    years = [int(y) for y in _YEAR_RE.findall(clean_title)]
    fiscal_year: int | None = years[0] if years else (publish_year - 1 if publish_year else None)

    if "英文版" in clean_title or "english" in lower:
        return "english", "英文版", fiscal_year
    if "摘要" in clean_title:
        return "summary", "年报摘要", fiscal_year
    if any(k in clean_title for k in ("关于", "更正公告", "补充公告", "取消", "延期", "提示性", "说明")):
        return "notice", "更正/相关公告", fiscal_year
    if any(k in clean_title for k in ("修订", "更新", "更正")):
        return "revision", "修订/更新版", fiscal_year
    return "full", "年报正文", fiscal_year


async def get_cninfo_stock_list(client: httpx.AsyncClient) -> list[dict[str, str]]:
    """Fetch and cache CNINFO's stock directory JSON."""
    now = time.monotonic()
    if _stock_list_cache["items"] and (now - _stock_list_cache["ts"]) < _STOCK_LIST_TTL:
        return _stock_list_cache["items"]

    async with _stock_list_lock:
        now = time.monotonic()
        if _stock_list_cache["items"] and (now - _stock_list_cache["ts"]) < _STOCK_LIST_TTL:
            return _stock_list_cache["items"]

        url = f"{CNINFO_BASE}/new/data/szse_stock.json"
        items: list[dict[str, str]] = []
        by_code: dict[str, dict[str, str]] = {}

        try:
            resp = await client.get(url, headers=DEFAULT_HEADERS, timeout=15.0)
            resp.raise_for_status()
            payload = resp.json()
            for raw in payload.get("stockList", []):
                code = str(raw.get("code", "")).strip()
                name = str(raw.get("zwjc", "")).strip()
                org_id = str(raw.get("orgId", "")).strip()
                if not code or not name:
                    continue
                entry = {
                    "code": code,
                    "name": name,
                    "pinyin": str(raw.get("pinyin", "")).strip().lower(),
                    "org_id": org_id,
                    "category": str(raw.get("category", "A股")).strip(),
                    "type": "shj",
                }
                items.append(entry)
                by_code[code] = entry
        except Exception as exc:
            logger.warning("Failed to fetch CNINFO szse_stock.json: %s", exc)

        if items:
            _stock_list_cache["items"] = items
            _stock_list_cache["by_code"] = by_code
            _stock_list_cache["ts"] = now
        return _stock_list_cache["items"]


async def _cninfo_top_search(
    client: httpx.AsyncClient, keyword: str, max_num: int = 12
) -> list[dict[str, str]]:
    """Query CNINFO real-time topSearch API (covers A-shares, delisted, BSE, HK)."""
    try:
        resp = await client.post(
            f"{CNINFO_BASE}/new/information/topSearch/query",
            data={"keyWord": keyword, "maxNum": str(max_num)},
            headers=DEFAULT_HEADERS,
            timeout=10.0,
        )
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, list):
            return []
        results: list[dict[str, str]] = []
        for item in data:
            code = str(item.get("code", "")).strip()
            name = str(item.get("zwjc", "")).strip()
            org_id = str(item.get("orgId", "")).strip()
            category = str(item.get("category", "")).strip()
            market_type = str(item.get("type", "shj")).strip()
            if not code or not name or not org_id:
                continue
            if category not in {"A股", "港股", "B股", "三板"} and market_type not in {"shj", "hke"}:
                continue
            results.append(
                {
                    "code": code,
                    "name": name,
                    "pinyin": str(item.get("pinyin", "")).strip().lower(),
                    "org_id": org_id,
                    "category": category or "A股",
                    "type": market_type or "shj",
                    "delisted": str(item.get("delisted", "false")).lower() == "true",
                }
            )
        return results
    except Exception as exc:
        logger.warning("CNINFO topSearch failed for %r: %s", keyword, exc)
        return []


def _score_stock_match(item: dict[str, str], query: str) -> tuple[int, str] | None:
    q = query.lower()
    code = item["code"].lower()
    name = item["name"].lower().replace(" ", "")
    pinyin = item.get("pinyin", "").lower()

    if code == q or name == q:
        return (0, item["code"])
    if code.startswith(q):
        return (1, item["code"])
    if name.startswith(q) or (pinyin and pinyin == q):
        return (2, item["code"])
    if pinyin and pinyin.startswith(q):
        return (3, item["code"])
    if q in name or q in code:
        return (4, item["code"])
    if pinyin and q in pinyin:
        return (5, item["code"])
    return None


async def search_stocks(
    client: httpx.AsyncClient, raw_query: str, limit: int = 12
) -> list[dict[str, Any]]:
    """Search stocks by code, name, or pinyin combining CNINFO directory cache and topSearch."""
    query = normalize_stock_query(raw_query)
    if not query:
        return []

    stock_list_task = asyncio.create_task(get_cninfo_stock_list(client))
    top_search_task = asyncio.create_task(_cninfo_top_search(client, query, max_num=limit))
    stock_list, remote_hits = await asyncio.gather(stock_list_task, top_search_task)

    merged: dict[tuple[str, str], dict[str, Any]] = {}

    for item in remote_hits:
        key = (item["code"], item.get("org_id", ""))
        merged[key] = dict(item)

    scored_local: list[tuple[tuple[int, str], dict[str, str]]] = []
    for item in stock_list:
        score = _score_stock_match(item, query)
        if score is not None:
            scored_local.append((score, item))
    scored_local.sort(key=lambda pair: pair[0])

    for _, item in scored_local[: limit * 2]:
        key = (item["code"], item.get("org_id", ""))
        if any(
            existing["code"] == item["code"] and existing.get("category") == item.get("category")
            for existing in merged.values()
        ):
            continue
        merged[key] = dict(item)

    ranked: list[tuple[tuple[int, int, str], dict[str, Any]]] = []
    for item in merged.values():
        score = _score_stock_match(item, query) or (6, item["code"])
        market_priority = 0 if item.get("category") == "A股" else 1
        ranked.append(((score[0], market_priority, item["code"]), item))

    ranked.sort(key=lambda pair: pair[0])
    return [pair[1] for pair in ranked[:limit]]


async def resolve_stock(
    client: httpx.AsyncClient,
    query: str = "",
    code: str = "",
    org_id: str = "",
    market_type: str = "",
) -> dict[str, Any]:
    """Resolve a user-provided stock name or code into a canonical CNINFO stock descriptor."""
    norm_code = normalize_stock_query(code)
    norm_query = normalize_stock_query(query)

    if norm_code and org_id:
        stock_list = await get_cninfo_stock_list(client)
        matched = next((s for s in stock_list if s["code"] == norm_code), None)
        inferred_is_hke = market_type == "hke" or len(norm_code) == 5
        return {
            "code": norm_code,
            "name": matched["name"] if matched else norm_code,
            "org_id": org_id,
            "category": matched.get("category", "A股")
            if matched
            else ("港股" if inferred_is_hke else "A股"),
            "type": market_type or (matched.get("type", "shj") if matched else ("hke" if inferred_is_hke else "shj")),
        }

    search_term = norm_code or norm_query
    if not search_term:
        raise ValueError("请输入股票名称或股票代码")

    candidates = await search_stocks(client, search_term, limit=10)
    if not candidates:
        raise LookupError(f"未找到与「{search_term}」匹配的上市公司")

    lower_term = search_term.lower().replace(" ", "")
    for item in candidates:
        if (
            item["code"].lower() == lower_term
            or item["name"].lower().replace(" ", "") == lower_term
        ):
            return item

    return candidates[0]


def _format_cninfo_item(raw: dict[str, Any], stock_info: dict[str, Any]) -> dict[str, Any]:
    raw_title = str(raw.get("announcementTitle", "")).strip()
    title = _HTML_TAG_RE.sub("", raw_title).strip()
    sec_code = str(raw.get("secCode") or stock_info["code"]).strip()
    sec_name = str(raw.get("secName") or stock_info["name"]).strip()
    org_id = str(raw.get("orgId") or stock_info.get("org_id", "")).strip()
    ann_id = str(raw.get("announcementId", "")).strip()

    ts_ms = raw.get("announcementTime")
    publish_date = ""
    publish_dt_str = ""
    publish_year: int | None = None
    if isinstance(ts_ms, (int, float)):
        dt = datetime.fromtimestamp(ts_ms / 1000.0, tz=_SHANGHAI_TZ)
        publish_date = dt.strftime("%Y-%m-%d")
        publish_dt_str = dt.strftime("%Y-%m-%d %H:%M:%S")
        publish_year = dt.year

    kind, kind_label, fiscal_year = classify_report(title, publish_year)
    adjunct_url = str(raw.get("adjunctUrl", "")).strip().lstrip("/")
    adjunct_type = str(raw.get("adjunctType") or "PDF").strip().upper()
    size_kb = raw.get("adjunctSize") or 0

    ext = "pdf"
    if "." in adjunct_url:
        ext = adjunct_url.rsplit(".", 1)[-1].lower()
    elif adjunct_type:
        ext = adjunct_type.lower()

    suggested_filename = sanitize_filename(f"{sec_code}_{sec_name}_{title}", ext=ext)

    detail_url = (
        f"{CNINFO_BASE}/new/disclosure/detail?"
        f"stockCode={quote(sec_code)}&announcementId={quote(ann_id)}"
        f"&orgId={quote(org_id)}&announcementTime={quote(publish_dt_str or publish_date)}"
    )
    direct_url = f"{CNINFO_STATIC_HTTP}/{adjunct_url}" if adjunct_url else ""

    download_url = ""
    preview_url = ""
    if adjunct_url:
        q_url = quote(adjunct_url, safe="")
        q_name = quote(suggested_filename, safe="")
        download_url = f"/api/reports/download?adjunct_url={q_url}&filename={q_name}"
        preview_url = f"/api/reports/download?adjunct_url={q_url}&filename={q_name}&inline=1"

    return {
        "announcement_id": ann_id,
        "code": sec_code,
        "name": sec_name,
        "org_id": org_id,
        "title": title,
        "publish_date": publish_date,
        "publish_timestamp": ts_ms or 0,
        "fiscal_year": fiscal_year,
        "report_kind": kind,
        "report_kind_label": kind_label,
        "adjunct_url": adjunct_url,
        "adjunct_type": adjunct_type,
        "size_kb": size_kb,
        "size_display": format_size_kb(size_kb),
        "detail_url": detail_url,
        "direct_url": direct_url,
        "download_url": download_url,
        "preview_url": preview_url,
        "suggested_filename": suggested_filename,
        "page_column": str(raw.get("pageColumn") or "").strip(),
    }


async def fetch_all_annual_reports(
    client: httpx.AsyncClient,
    stock: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Fetch ALL annual reports and summary metadata for the given stock via CNINFO API."""
    code = stock["code"]
    org_id = stock.get("org_id", "")
    market_type = stock.get("type", "shj")
    category_name = stock.get("category", "")

    # Dual-listed A+H shares (e.g. 002594 比亚迪, 688981 中芯国际) use gshk* orgIds on CNINFO
    # even for their A-share announcements, so never infer HK purely from org_id.
    is_hke = market_type == "hke" or category_name == "港股" or len(code) == 5
    column = "hke" if is_hke else "szse"
    category = "" if is_hke else "category_ndbg_szsh"
    searchkey = "年报" if is_hke else ""
    today_str = datetime.now(tz=_SHANGHAI_TZ).strftime("%Y-%m-%d")

    base_payload = {
        "pageNum": 1,
        "pageSize": 30,
        "column": column,
        "tabName": "fulltext",
        "plate": "",
        "stock": f"{code},{org_id}" if org_id else code,
        "searchkey": searchkey,
        "secid": "",
        "category": category,
        "trade": "",
        "seDate": f"1990-01-01~{today_str}",
        "sortName": "",
        "sortType": "",
        "isHLtitle": "false",
    }

    first_resp = await client.post(
        f"{CNINFO_BASE}/new/hisAnnouncement/query",
        data=base_payload,
        headers=DEFAULT_HEADERS,
        timeout=15.0,
    )
    first_resp.raise_for_status()
    first_json = first_resp.json()

    total = int(first_json.get("totalAnnouncement") or 0)
    raw_items: list[dict[str, Any]] = list(first_json.get("announcements") or [])

    total_pages = max(1, math.ceil(total / 30)) if total else 1
    if total_pages > 1:
        sem = asyncio.Semaphore(4)

        async def _fetch_page(page_num: int) -> list[dict[str, Any]]:
            async with sem:
                payload = dict(base_payload, pageNum=page_num)
                resp = await client.post(
                    f"{CNINFO_BASE}/new/hisAnnouncement/query",
                    data=payload,
                    headers=DEFAULT_HEADERS,
                    timeout=15.0,
                )
                resp.raise_for_status()
                return list(resp.json().get("announcements") or [])

        pages_data = await asyncio.gather(*[_fetch_page(p) for p in range(2, total_pages + 1)])
        for page_items in pages_data:
            raw_items.extend(page_items)

    seen: set[str] = set()
    formatted: list[dict[str, Any]] = []
    page_column = ""
    canonical_name = stock.get("name", code)

    for raw in raw_items:
        ann_id = str(raw.get("announcementId", "")).strip()
        if ann_id and ann_id in seen:
            continue
        if ann_id:
            seen.add(ann_id)
        item = _format_cninfo_item(raw, stock)
        if not page_column and item["page_column"]:
            page_column = item["page_column"]
        if item["name"]:
            canonical_name = item["name"]
        if is_hke and (
            ("年报" not in item["title"] and "年度报告" not in item["title"])
            or any(x in item["title"] for x in ("半年报", "半年度报告", "季度报告", "季报"))
        ):
            continue
        formatted.append(item)

    formatted.sort(key=lambda r: (r["publish_timestamp"], r["announcement_id"]), reverse=True)

    meta = {
        "board": infer_market_board(
            code=code, org_id=org_id, page_column=page_column, market_type=market_type
        ),
        "cninfo_stock_url": (
            f"{CNINFO_BASE}/new/disclosure/stock?stockCode={quote(code)}&orgId={quote(org_id)}"
            if org_id
            else ""
        ),
        "canonical_name": canonical_name,
    }
    return formatted, meta


async def fetch_pdf_bytes(client: httpx.AsyncClient, adjunct_url: str) -> bytes:
    """Download complete file bytes for batch ZIP packaging."""
    clean_path = validate_adjunct_url(adjunct_url)
    last_exc: Exception | None = None
    for base in (CNINFO_STATIC_HTTP, CNINFO_STATIC_HTTPS):
        try:
            resp = await client.get(
                f"{base}/{clean_path}",
                headers={"User-Agent": DEFAULT_HEADERS["User-Agent"], "Referer": CNINFO_BASE},
                timeout=60.0,
                follow_redirects=True,
            )
            resp.raise_for_status()
            return resp.content
        except Exception as exc:
            last_exc = exc
    raise RuntimeError(f"下载附件失败: {last_exc}")


async def open_pdf_stream(
    client: httpx.AsyncClient, adjunct_url: str
) -> tuple[str, AsyncIterator[bytes]]:
    """Open an upstream streaming response for a CNINFO attachment."""
    clean_path = validate_adjunct_url(adjunct_url)
    last_exc: Exception | None = None

    for base in (CNINFO_STATIC_HTTP, CNINFO_STATIC_HTTPS):
        url = f"{base}/{clean_path}"
        req = client.build_request(
            "GET",
            url,
            headers={"User-Agent": DEFAULT_HEADERS["User-Agent"], "Referer": CNINFO_BASE},
        )
        try:
            resp = await client.send(req, stream=True)
            if resp.status_code >= 400:
                await resp.aclose()
                last_exc = RuntimeError(f"HTTP {resp.status_code}")
                continue

            content_type = resp.headers.get("content-type", "application/pdf")

            async def _iter() -> AsyncIterator[bytes]:
                try:
                    async for chunk in resp.aiter_bytes(chunk_size=65536):
                        yield chunk
                finally:
                    await resp.aclose()

            return content_type, _iter()
        except Exception as exc:
            last_exc = exc

    raise RuntimeError(f"无法读取巨潮资讯文件: {last_exc}")
