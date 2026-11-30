"""Unit and API tests for the CNINFO Annual Report Web App."""

from __future__ import annotations

import io
import zipfile
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services.cninfo import (
    classify_report,
    format_size_kb,
    infer_market_board,
    normalize_stock_query,
    sanitize_filename,
    validate_adjunct_url,
)


def test_normalize_stock_query():
    assert normalize_stock_query("600519.SH") == "600519"
    assert normalize_stock_query("sz000001") == "000001"
    assert normalize_stock_query("  贵州茅台  ") == "贵州茅台"
    assert normalize_stock_query("00700.hk") == "00700"


def test_infer_market_board():
    assert infer_market_board("600519", "gssh0600519", "SHZB") == "上交所主板"
    assert infer_market_board("688981", "gshk0000981") == "上交所科创板"
    assert infer_market_board("002594", "gshk0001211") == "深交所主板"
    assert infer_market_board("300750", "GD165627") == "深交所创业板"
    assert infer_market_board("835185", "gfbj0835185") == "北交所"
    assert infer_market_board("00700", "gshk0000700", market_type="hke") == "港交所"


def test_validate_adjunct_url():
    assert (
        validate_adjunct_url("finalpage/2026-04-17/1225114741.PDF")
        == "finalpage/2026-04-17/1225114741.PDF"
    )
    assert (
        validate_adjunct_url("/finalpage/2025-04-03/1222993920.PDF")
        == "finalpage/2025-04-03/1222993920.PDF"
    )
    with pytest.raises(ValueError):
        validate_adjunct_url("http://evil.com/test.pdf")
    with pytest.raises(ValueError):
        validate_adjunct_url("../etc/passwd")
    with pytest.raises(ValueError):
        validate_adjunct_url("")


def test_classify_report():
    assert classify_report("贵州茅台2025年年度报告", 2026) == ("full", "年报正文", 2025)
    assert classify_report("贵州茅台2025年年度报告摘要", 2026) == ("summary", "年报摘要", 2025)
    assert classify_report("贵州茅台2025年年度报告（英文版）", 2026) == ("english", "英文版", 2025)
    assert classify_report("贵州茅台2024年年度报告（修订版）", 2025) == ("revision", "修订/更新版", 2024)
    assert classify_report("关于2023年年度报告的更正公告", 2024) == ("notice", "更正/相关公告", 2023)


def test_sanitize_and_size():
    assert sanitize_filename('600519_贵州茅台/2025:年报', "PDF") == "600519_贵州茅台_2025_年报.pdf"
    assert format_size_kb(535) == "535 KB"
    assert format_size_kb(1058) == "1.03 MB"
    assert format_size_kb(0) == "未知大小"


def test_api_routes_with_mocks():
    fake_stock = {
        "code": "600519",
        "name": "贵州茅台",
        "org_id": "gssh0600519",
        "category": "A股",
        "type": "shj",
    }
    fake_meta = {
        "board": "上交所主板",
        "cninfo_stock_url": "http://www.cninfo.com.cn/new/disclosure/stock?stockCode=600519&orgId=gssh0600519",
        "canonical_name": "贵州茅台",
    }
    fake_reports = [
        {
            "announcement_id": "1225114741",
            "code": "600519",
            "name": "贵州茅台",
            "org_id": "gssh0600519",
            "title": "贵州茅台2025年年度报告",
            "publish_date": "2026-04-17",
            "publish_timestamp": 1776355200000,
            "fiscal_year": 2025,
            "report_kind": "full",
            "report_kind_label": "年报正文",
            "adjunct_url": "finalpage/2026-04-17/1225114741.PDF",
            "adjunct_type": "PDF",
            "size_kb": 1058,
            "size_display": "1.03 MB",
            "detail_url": "http://www.cninfo.com.cn/new/disclosure/detail?stockCode=600519",
            "direct_url": "http://static.cninfo.com.cn/finalpage/2026-04-17/1225114741.PDF",
            "download_url": "/api/reports/download?adjunct_url=finalpage%2F2026-04-17%2F1225114741.PDF",
            "preview_url": "/api/reports/download?adjunct_url=finalpage%2F2026-04-17%2F1225114741.PDF&inline=1",
            "suggested_filename": "600519_贵州茅台_贵州茅台2025年年度报告.pdf",
        }
    ]

    with (
        patch("app.main.search_stocks", new=AsyncMock(return_value=[fake_stock])),
        patch("app.main.resolve_stock", new=AsyncMock(return_value=fake_stock)),
        patch(
            "app.main.fetch_all_annual_reports",
            new=AsyncMock(return_value=(fake_reports, fake_meta)),
        ),
        patch(
            "app.main.fetch_pdf_bytes",
            new=AsyncMock(return_value=b"%PDF-1.4\n%mock"),
        ),
        patch("app.main.get_cninfo_stock_list", new=AsyncMock(return_value=[fake_stock])),
    ):
        with TestClient(app) as client:
            assert client.get("/").status_code == 200
            assert client.get("/api/health").json() == {"status": "ok"}

            search_resp = client.get("/api/stocks/search?q=茅台")
            assert search_resp.status_code == 200
            assert search_resp.json()["items"][0]["code"] == "600519"

            rep_resp = client.get("/api/stocks/reports?query=贵州茅台")
            assert rep_resp.status_code == 200
            body = rep_resp.json()
            assert body["company"]["code"] == "600519"
            assert body["meta"]["board"] == "上交所主板"
            assert body["stats"]["total"] == 1
            assert body["reports"][0]["fiscal_year"] == 2025

            zip_resp = client.post(
                "/api/reports/batch-download",
                json={
                    "company_name": "600519_贵州茅台",
                    "items": [
                        {
                            "adjunct_url": "finalpage/2026-04-17/1225114741.PDF",
                            "filename": "600519_2025年报.pdf",
                        }
                    ],
                },
            )
            assert zip_resp.status_code == 200
            assert zip_resp.headers["content-type"] == "application/zip"
            with zipfile.ZipFile(io.BytesIO(zip_resp.content)) as zf:
                assert zf.namelist() == ["600519_2025年报.pdf"]
                assert zf.read("600519_2025年报.pdf") == b"%PDF-1.4\n%mock"
