#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8000}"

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1 && [ "${USE_DOCKER:-0}" = "1" ]; then
  echo "使用 Docker Compose 一键构建并启动..."
  PORT="$PORT" docker compose up -d --build
  echo "服务已启动：http://127.0.0.1:${PORT}"
  exit 0
fi

if [ ! -d ".venv" ]; then
  echo "正在创建 Python 虚拟环境 (.venv)..."
  if command -v uv >/dev/null 2>&1; then
    uv venv .venv --python 3.12 || uv venv .venv
  else
    python3 -m venv .venv
  fi
fi

if ! .venv/bin/python -c "import fastapi, uvicorn, httpx" >/dev/null 2>&1; then
  echo "正在安装运行依赖 (requirements.txt)..."
  if command -v uv >/dev/null 2>&1; then
    uv pip install --python .venv/bin/python -r requirements.txt
  else
    .venv/bin/pip install -r requirements.txt
  fi
fi

echo "正在启动 年报档案库 -> http://${HOST}:${PORT}"
exec .venv/bin/python -m uvicorn app.main:app --host "$HOST" --port "$PORT"
