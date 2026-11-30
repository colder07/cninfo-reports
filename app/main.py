"""FastAPI entrypoint for the CNINFO Annual Report Query & Download Web App."""

from __future__ import annotations

import asyncio
import logging
import tempfile
import zipfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.services.cninfo import (
    fetch_all_annual_reports,
    fetch_pdf_bytes,
    get_cninfo_stock_list,
    open_pdf_stream,
    resolve_stock,
    sanitize_filename,
    search_stocks,
    validate_adjunct_url,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).resolve().parent / "static"


@asynccontextmanager
async def lifespan(app: FastAPI):
    limits = httpx.Limits(max_connections=30, max_keepalive_connections=15)
    client = httpx.AsyncClient(limits=limits, timeout=20.0, follow_redirects=True)
    app.state.http_client = client
    app.state.warmup_task = asyncio.create_task(_warmup(client))
    try:
        yield
    finally:
        task = getattr(app.state, "warmup_task", None)
        if task and not task.done():
            task.cancel()
        await client.aclose()


async def _warmup(client: httpx.AsyncClient) -> None:
    try:
        await get_cninfo_stock_list(client)
    except Exception as exc:
        logger.debug("Warmup skipped: %s", exc)


app = FastAPI(
    title="年报档案库",
    description="基于 Python + FastAPI + 巨潮资讯（CNINFO）API 的上市公司全量年报检索与下载平台",
    version="1.1.0",
    lifespan=lifespan,
)

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


class BatchItem(BaseModel):
    adjunct_url: str = Field(..., min_length=1)
    filename: str = Field(default="annual_report.pdf")


class BatchDownloadRequest(BaseModel):
    company_name: str = Field(default="annual_reports")
    items: list[BatchItem] = Field(..., min_length=1, max_length=40)


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/stocks/search")
async def api_search_stocks(
    q: str = Query(..., min_length=1, max_length=60, description="股票代码、名称或拼音首字母"),
    limit: int = Query(default=12, ge=1, le=30),
) -> dict[str, Any]:
    client: httpx.AsyncClient = app.state.http_client
    results = await search_stocks(client, q, limit=limit)
    return {"query": q, "items": results}


@app.get("/api/stocks/reports")
async def api_get_annual_reports(
    query: str = Query(default="", max_length=60, description="股票名称或代码"),
    code: str = Query(default="", max_length=16, description="精确股票代码"),
    org_id: str = Query(default="", max_length=40, description="巨潮机构ID"),
    market_type: str = Query(default="", max_length=16, description="市场类型"),
) -> dict[str, Any]:
    client: httpx.AsyncClient = app.state.http_client
    try:
        stock = await resolve_stock(
            client,
            query=query,
            code=code,
            org_id=org_id,
            market_type=market_type,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    try:
        reports, meta = await fetch_all_annual_reports(client, stock)
    except Exception as exc:
        logger.exception("Failed fetching reports for %s", stock["code"])
        raise HTTPException(status_code=502, detail=f"获取巨潮资讯年报数据失败: {exc}") from exc

    if meta.get("canonical_name") and not stock.get("name"):
        stock["name"] = meta["canonical_name"]

    kind_counts: dict[str, int] = {"full": 0, "revision": 0, "summary": 0, "english": 0, "notice": 0}
    years: set[int] = set()
    for item in reports:
        k = item["report_kind"]
        kind_counts[k] = kind_counts.get(k, 0) + 1
        if item.get("fiscal_year"):
            years.add(int(item["fiscal_year"]))

    return {
        "company": stock,
        "meta": meta,
        "source": "cninfo",
        "stats": {
            "total": len(reports),
            "years_count": len(years),
            "earliest_year": min(years) if years else None,
            "latest_year": max(years) if years else None,
            "kind_counts": kind_counts,
        },
        "reports": reports,
    }


@app.get("/api/reports/download")
async def api_download_report(
    adjunct_url: str = Query(..., description="巨潮资讯附件相对路径"),
    filename: str = Query(default="annual_report.pdf", max_length=200),
    inline: bool = Query(default=False, description="是否以预览模式打开"),
) -> StreamingResponse:
    client: httpx.AsyncClient = app.state.http_client
    try:
        clean_path = validate_adjunct_url(adjunct_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    ext = clean_path.rsplit(".", 1)[-1] if "." in clean_path else "pdf"
    safe_name = sanitize_filename(filename, ext=ext)
    disposition = "inline" if inline else "attachment"

    try:
        content_type, iterator = await open_pdf_stream(client, clean_path)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    encoded_name = quote(safe_name)
    headers = {
        "Content-Disposition": f"{disposition}; filename*=UTF-8''{encoded_name}",
        "Cache-Control": "public, max-age=86400",
    }
    return StreamingResponse(iterator, media_type=content_type, headers=headers)


@app.post("/api/reports/batch-download")
async def api_batch_download(req: BatchDownloadRequest) -> StreamingResponse:
    client: httpx.AsyncClient = app.state.http_client
    validated: list[tuple[str, str]] = []
    used_names: set[str] = set()

    for idx, item in enumerate(req.items):
        try:
            clean_path = validate_adjunct_url(item.adjunct_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"第 {idx + 1} 个文件无效: {exc}") from exc

        ext = clean_path.rsplit(".", 1)[-1] if "." in clean_path else "pdf"
        name = sanitize_filename(item.filename, ext=ext)
        if name in used_names:
            stem, dot, suffix = name.rpartition(".")
            name = f"{stem}_{idx + 1}{dot}{suffix}"
        used_names.add(name)
        validated.append((clean_path, name))

    sem = asyncio.Semaphore(3)

    async def _download_one(path: str, name: str) -> tuple[str, bytes]:
        async with sem:
            data = await fetch_pdf_bytes(client, path)
            return name, data

    try:
        downloaded = await asyncio.gather(*[_download_one(p, n) for p, n in validated])
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"批量下载失败: {exc}") from exc

    tmp = tempfile.SpooledTemporaryFile(max_size=32 * 1024 * 1024)
    with zipfile.ZipFile(tmp, mode="w", compression=zipfile.ZIP_STORED) as zf:
        for name, content in downloaded:
            zf.writestr(name, content)
    tmp.seek(0)

    zip_name = sanitize_filename(f"{req.company_name}_年报合集", ext="zip")
    encoded_zip = quote(zip_name)

    def _stream_zip():
        try:
            while True:
                chunk = tmp.read(65536)
                if not chunk:
                    break
                yield chunk
        finally:
            tmp.close()

    return StreamingResponse(
        _stream_zip(),
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_zip}"},
    )
