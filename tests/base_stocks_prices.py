#!/usr/bin/env python3
"""Query DefiLlama for Coinbase tokenized stock prices on Base.

Client:
    from base_stock_prices import get_stock_price

    get_stock_price(
        address="0xb20000000000000000000078ee7ce2fE4908108C",  # Nvidia NVDAc
        url="https://coins.llama.fi/prices/current/{coins}",
    )

CLI:
    python base_stock_prices.py NVDA AAPL
    python base_stock_prices.py --serve   # GET http://127.0.0.1:8080/price/NVDA
"""

from __future__ import annotations

import argparse
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import unquote

import httpx

LLAMA_URL = "https://coins.llama.fi/prices/current/{coins}"

# Coinbase B20 tokenized stocks on Base (chain id 8453)
# Source: https://docs.base.org/build-on-base/integrate-defi/list-tokenized-stocks
STOCKS: dict[str, str] = {
    "AAPL": "0xb200000000000000000000C2e324d24d7eEcd1fb",
    "AMZN": "0xb200000000000000000000d9192b6B456483C2E8",
    "COIN": "0xb200000000000000000000c85a31389D71F3ecfb",
    "CRCL": "0xB20000000000000000000019f6E7C675b73C2e4D",
    "GOOGL": "0xb2000000000000000000002D0BA3164cc74f58B7",
    "INTC": "0xB2000000000000000000004AFF16039bA04bdFBc",
    "META": "0xb2000000000000000000008bC8786B856E61707C",
    "MSFT": "0xB200000000000000000000Ab99cFa739E253872B",
    "MSTR": "0xb2000000000000000000004884b426556b92883d",
    "NVDA": "0xb20000000000000000000078ee7ce2fE4908108C",
    "SNDK": "0xb200000000000000000000397293Cb8cda9a10c5",
    "SPCX": "0xb2000000000000000000007b9fcbd005511aCBd5",
    "TSLA": "0xb2000000000000000000001e800a7f5189430cD0",
}

ALIASES = {
    "AAPLC": "AAPL",
    "AMZNC": "AMZN",
    "COINC": "COIN",
    "CRCLC": "CRCL",
    "GOOGLC": "GOOGL",
    "INTCC": "INTC",
    "METAC": "META",
    "MSFTC": "MSFT",
    "MSTRC": "MSTR",
    "NVDAC": "NVDA",
    "SNDKC": "SNDK",
    "SPCXC": "SPCX",
    "TSLAC": "TSLA",
    "STRATEGY": "MSTR",
}


def _norm(ticker: str) -> str:
    t = ticker.strip().upper().replace("-", "")
    if t.endswith("C") and t[:-1] in STOCKS:
        return t[:-1]
    return ALIASES.get(t, t)


def resolve(ticker: str) -> tuple[str, str]:
    key = _norm(ticker)
    if key not in STOCKS:
        known = ", ".join(sorted(STOCKS))
        raise KeyError(f"Unknown ticker {ticker!r}. Known: {known}")
    return key, STOCKS[key]


def get_stock_price(
    address: str,
    url: str = "https://coins.llama.fi/prices/current/{coins}",
    chain: str = "base",
    timeout: float = 15.0,
) -> dict[str, Any]:
    """Fetch one tokenized-stock price from DefiLlama.

    address: Base contract, e.g. Nvidia
        0xb20000000000000000000078ee7ce2fE4908108C
    url: template with {coins} or a fully built URL
    """
    coin = f"{chain}:{address}"
    request_url = url.format(coins=coin) if "{coins}" in url else url
    try:
        with httpx.Client(timeout=timeout, headers={"User-Agent": "base-stock-prices/1.0"}) as client:
            resp = client.get(request_url)
            resp.raise_for_status()
            payload = resp.json()
    except httpx.HTTPStatusError as e:
        raise RuntimeError(f"DefiLlama HTTP {e.response.status_code}: {e.response.reason_phrase}") from e
    except httpx.HTTPError as e:
        raise RuntimeError(f"DefiLlama request failed: {e}") from e

    coins_data = payload.get("coins") or {}
    row = coins_data.get(coin) or coins_data.get(f"{chain}:{address.lower()}")
    if not row:
        row = next(
            (v for k, v in coins_data.items() if k.lower() == coin.lower()),
            None,
        )
    if not row:
        return {
            "address": address,
            "url": request_url,
            "price": None,
            "error": "no price from DefiLlama",
        }
    return {
        "address": address,
        "url": request_url,
        "onchain_symbol": row.get("symbol"),
        "price": row.get("price"),
        "decimals": row.get("decimals"),
        "timestamp": row.get("timestamp"),
        "confidence": row.get("confidence"),
        "source": "coins.llama.fi",
    }


def get_prices(tickers: list[str] | None = None) -> dict[str, dict[str, Any]]:
    """Fetch current USD prices. Defaults to all known Base B20 stocks."""
    if tickers is None:
        pairs = list(STOCKS.items())
    else:
        pairs = [resolve(t) for t in tickers]

    out: dict[str, dict[str, Any]] = {}
    for symbol, addr in pairs:
        row = get_stock_price(address=addr, url=LLAMA_URL)
        row["symbol"] = symbol
        out[symbol] = row
    return out


def get_price(ticker: str) -> dict[str, Any]:
    _, address = resolve(ticker)
    row = get_stock_price(address=address, url=LLAMA_URL)
    row["symbol"] = _norm(ticker)
    return row


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: Any) -> None:
        raw = json.dumps(body, indent=2).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def do_GET(self) -> None:  # noqa: N802
        path = unquote(self.path.split("?", 1)[0]).rstrip("/") or "/"
        try:
            if path in ("/", "/health"):
                self._send(200, {"ok": True, "tickers": sorted(STOCKS)})
                return
            if path in ("/prices", "/price"):
                self._send(200, get_prices())
                return
            if path.startswith("/price/"):
                ticker = path.split("/price/", 1)[1]
                if "," in ticker:
                    self._send(200, get_prices([t for t in ticker.split(",") if t]))
                else:
                    self._send(200, get_price(ticker))
                return
            self._send(404, {"error": "not found", "try": ["/prices", "/price/NVDA"]})
        except KeyError as e:
            self._send(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            self._send(502, {"error": str(e)})


def serve(host: str = "127.0.0.1", port: int = 8080) -> None:
    httpd = ThreadingHTTPServer((host, port), Handler)
    print(f"Listening on http://{host}:{port}/prices  and  /price/NVDA")
    httpd.serve_forever()


def main() -> int:
    p = argparse.ArgumentParser(description="Base tokenized stock prices via DefiLlama")
    p.add_argument("tickers", nargs="*", help="Tickers, e.g. NVDA AAPL TSLAc")
    p.add_argument("--serve", action="store_true", help="Run a tiny local HTTP API")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8080)
    args = p.parse_args()

    if args.serve:
        serve(args.host, args.port)
        return 0

    data = get_prices(args.tickers or None)
    print(json.dumps(data, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
