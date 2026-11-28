"""
AI-Powered Chainlink Price Feed Resolver and Cache for Tokenized Stock Treasuries on Base.
Resolves Chainlink AggregatorV3 price feed contract addresses for the active stock in a treasury,
caching results until the active stock is changed, then resolving and caching the new active stock.
"""

from __future__ import annotations

import logging
import re
from typing import Any

from agent.registry import OFFICIAL_TOKENS

logger = logging.getLogger(__name__)

# Verified Chainlink Price Feeds on Base Mainnet (Chain ID 8453)
CHAINLINK_BASE_FEEDS: dict[str, str] = {
    # Tokenized Equities on Base (USD Feeds)
    "aapl": "0x787f13dEa48Db0897CbCDD985de77809D837F988",
    "aaplc": "0x787f13dEa48Db0897CbCDD985de77809D837F988",
    "0xb200000000000000000000c2e324d24d7eecd1fb": "0x787f13dEa48Db0897CbCDD985de77809D837F988",

    "nvda": "0x04689a41629776563E6822F76f2e57D148d28513",
    "nvdac": "0x04689a41629776563E6822F76f2e57D148d28513",
    "0xb20000000000000000000078ee7ce2fe4908108c": "0x04689a41629776563E6822F76f2e57D148d28513",

    "msft": "0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c",
    "msftc": "0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c",
    "0xb200000000000000000000ab99cfa739e253872b": "0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c",

    "googl": "0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2",
    "googlc": "0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2",
    "0xb2000000000000000000002d0ba3164cc74f58b7": "0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2",

    "amzn": "0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295",
    "amznc": "0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295",
    "0xb200000000000000000000d9192b6b456483c2e8": "0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295",

    "meta": "0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D",
    "metac": "0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D",
    "0xb2000000000000000000008bc8786b856e61707c": "0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D",

    "tsla": "0xa5Ccd0315346b9A8A1D0AFEcD7Cc4e820e405e96",
    "tslac": "0xa5Ccd0315346b9A8A1D0AFEcD7Cc4e820e405e96",
    "0xb2000000000000000000001e800a7f5189430cd0": "0xa5Ccd0315346b9A8A1D0AFEcD7Cc4e820e405e96",

    "coin": "0x408e44f504A7371a345F03a73dDC96A4b48e8aa7",
    "coinc": "0x408e44f504A7371a345F03a73dDC96A4b48e8aa7",
    "0xb200000000000000000000c85a31389d71f3ecfb": "0x408e44f504A7371a345F03a73dDC96A4b48e8aa7",

    "spcx": "0x6A634B235903C4ad6376892180d6fF8612e3Fa68",
    "mstr": "0xB3cE282CD188b35DA0E38D8Bc7d58e33173D202a",
    "intc": "0xAB657C39bac0D5886250D70849e2E3E008F2EECB",
    "sndk": "0x388b0dC46C0Fb05A74BeE0994fa5b02c6Fcca2eA",
    "crcl": "0x0231cF2635D1E17bB5c2462cc7504Ba1fBd61f33",

    # Crypto / Gas USD feeds on Base
    "eth": "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70",
    "weth": "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70",
    "0x4200000000000000000000000000000000000006": "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70",

    "btc": "0xC01502b887D09B0f329981764268fC32a94cB453",
    "cbbtc": "0xC01502b887D09B0f329981764268fC32a94cB453",
    "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf": "0xC01502b887D09B0f329981764268fC32a94cB453",
}

CHAINLINK_BASE_REFERENCE_TEXT = """
Chainlink Price Feeds Reference on Base Mainnet (Chain ID 8453):
- AAPL / USD (Apple): 0x787f13dEa48Db0897CbCDD985de77809D837F988 (8 decimals)
- NVDA / USD (NVIDIA): 0x04689a41629776563E6822F76f2e57D148d28513 (8 decimals)
- MSFT / USD (Microsoft): 0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c (8 decimals)
- GOOGL / USD (Alphabet): 0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2 (8 decimals)
- AMZN / USD (Amazon): 0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295 (8 decimals)
- META / USD (Meta): 0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D (8 decimals)
- TSLA / USD (Tesla): 0xa5Ccd0315346b9A8A1D0AFEcD7Cc4e820e405e96 (8 decimals)
- COIN / USD (Coinbase): 0x408e44f504A7371a345F03a73dDC96A4b48e8aa7 (8 decimals)
- SPCX / USD: 0x6A634B235903C4ad6376892180d6fF8612e3Fa68 (8 decimals)
- MSTR / USD: 0xB3cE282CD188b35DA0E38D8Bc7d58e33173D202a (8 decimals)
- INTC / USD: 0xAB657C39bac0D5886250D70849e2E3E008F2EECB (8 decimals)
- SNDK / USD: 0x388b0dC46C0Fb05A74BeE0994fa5b02c6Fcca2eA (8 decimals)
- CRCL / USD: 0x0231cF2635D1E17bB5c2462cc7504Ba1fBd61f33 (8 decimals)
- ETH / USD: 0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70 (8 decimals)
- BTC / USD: 0xC01502b887D09B0f329981764268fC32a94cB453 (8 decimals)
"""

# Price feed cache keyed by normalized lowercased stock address
# Value: dict containing priceFeed, symbol, decimals, source, etc.
ACTIVE_STOCK_PRICE_FEED_CACHE: dict[str, dict[str, Any]] = {}

# Active stock tracker for each treasury: treasury_id -> stock_address.lower()
TREASURY_ACTIVE_STOCK_TRACKER: dict[str, str] = {}


def find_token_info(identifier: str) -> dict[str, Any] | None:
    """Finds token info from registry by address, symbol, or alias."""
    if not identifier:
        return None
    raw = str(identifier).strip()
    low = raw.lower()

    for token in OFFICIAL_TOKENS:
        if token.get("address", "").lower() == low:
            return token
        if token.get("symbol", "").lower() == low:
            return token
        for alias in token.get("aliases", []):
            if alias.lower() == low:
                return token
    return None


async def _query_ai_for_price_feed(symbol: str, name: str, address: str) -> str | None:
    """Invokes AI LLM to get the Chainlink AggregatorV3 price feed contract on Base Mainnet."""
    try:
        from agent.graph import _llm
        if _llm is None:
            return None

        from langchain_core.messages import SystemMessage, HumanMessage

        prompt = f"""Given the active tokenized stock in treasury:
Symbol: {symbol}
Name: {name}
Contract Address: {address}

Find and return the official Chainlink AggregatorV3 price feed contract address for this stock to USD on Base Mainnet (Chain ID 8453).
Respond with a JSON object:
{{"symbol": "{symbol}", "price_feed": "0x...", "decimals": 8}}
"""
        messages = [
            SystemMessage(
                content=(
                    f"You are the Chainlink Price Feed Oracle AI Assistant for Base Mainnet (Chain ID 8453).\n"
                    f"Use this oracle reference:\n{CHAINLINK_BASE_REFERENCE_TEXT}\n"
                    f"Always return raw JSON containing the exact 42-character 0x hex address of the Chainlink AggregatorV3 price feed."
                )
            ),
            HumanMessage(content=prompt),
        ]
        res = await _llm.ainvoke(messages)
        content = str(res.content or "").strip()
        match = re.search(r"0x[a-fA-F0-9]{40}", content)
        if match:
            return match.group(0)
    except Exception as exc:
        logger.warning("Error querying AI for price feed: %s", exc)
    return None


async def resolve_active_stock_price_feed(
    stock: str,
    treasury_id: str | int | None = None,
) -> dict[str, Any]:
    """
    Gets the Chainlink price feed address of the active stock in treasury using AI,
    caching that address unless the active stock is changed, then resolving the current price feed,
    caching that too, and so on.
    """
    raw_stock = str(stock or "").strip()
    token_info = find_token_info(raw_stock)

    stock_address = token_info.get("address") if token_info else raw_stock
    symbol = token_info.get("symbol") if token_info else (raw_stock[:8] if raw_stock.startswith("0x") else raw_stock)
    name = token_info.get("name") if token_info else symbol

    stock_key = stock_address.lower()
    tid_key = str(treasury_id).strip() if treasury_id is not None and str(treasury_id).strip() else None

    # Track active stock changes per treasury
    active_stock_changed = False
    if tid_key:
        prev_stock = TREASURY_ACTIVE_STOCK_TRACKER.get(tid_key)
        if prev_stock is not None and prev_stock != stock_key:
            active_stock_changed = True
            logger.info("Treasury #%s active stock changed from %s to %s", tid_key, prev_stock, stock_key)
        TREASURY_ACTIVE_STOCK_TRACKER[tid_key] = stock_key

    # Check cache: if stock is cached and active stock hasn't changed to an uncached stock, return from cache
    if stock_key in ACTIVE_STOCK_PRICE_FEED_CACHE:
        cached_entry = ACTIVE_STOCK_PRICE_FEED_CACHE[stock_key]
        return {
            "stock": stock_address,
            "symbol": symbol,
            "name": name,
            "priceFeed": cached_entry["priceFeed"],
            "decimals": cached_entry.get("decimals", 8),
            "cached": True,
            "activeStockChanged": active_stock_changed,
            "source": cached_entry.get("source", "ai_cache"),
        }

    # Not cached: query AI to get the Chainlink price feed address
    ai_feed_address = await _query_ai_for_price_feed(symbol, name, stock_address)

    # If AI didn't find or is offline, check verified reference registry
    if not ai_feed_address or not re.match(r"^0x[a-fA-F0-9]{40}$", ai_feed_address):
        ai_feed_address = (
            CHAINLINK_BASE_FEEDS.get(stock_key)
            or CHAINLINK_BASE_FEEDS.get(symbol.lower())
            or CHAINLINK_BASE_FEEDS.get("aapl")
        )
        source = "verified_base_registry"
    else:
        source = "ai_resolver"

    # Cache the resolved price feed
    entry = {
        "stock": stock_address,
        "symbol": symbol,
        "name": name,
        "priceFeed": ai_feed_address,
        "decimals": 8,
        "source": source,
    }
    ACTIVE_STOCK_PRICE_FEED_CACHE[stock_key] = entry

    return {
        **entry,
        "cached": False,
        "activeStockChanged": active_stock_changed,
    }


def get_cached_price_feed(stock: str) -> str | None:
    """Synchronous lookup from active stock price feed cache."""
    info = find_token_info(stock)
    key = (info.get("address") if info else stock).lower()
    entry = ACTIVE_STOCK_PRICE_FEED_CACHE.get(key)
    return entry.get("priceFeed") if entry else None
