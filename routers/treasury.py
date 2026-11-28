from __future__ import annotations

import json
import logging
import os
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

router = APIRouter(prefix="/api/treasury", tags=["treasury"])
logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent.parent
CONFIGURED_TREASURY_ADDRESS = "0x6CEAf2639473634c0a70F76122a4E7725c470e77"
CHAIN_ID = 8453


def _load_json_file(relative_paths: list[str]) -> dict:
    for rel_path in relative_paths:
        full_path = BASE_DIR / rel_path
        if full_path.is_file():
            try:
                with open(full_path, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception as e:
                logger.warning("Failed to parse %s: %s", full_path, e)
    return {}


@router.get("/contracts")
async def get_treasury_contracts():
    """
    Returns deployment bytecode and ABIs for browser-side interaction and deployment.
    Never exposes or uses private keys.
    """
    treasury_address = os.getenv(
        "TREASURY_CONTRACT_ADDRESS", CONFIGURED_TREASURY_ADDRESS
    ).strip()

    treasury_artifact = _load_json_file([
        "static/contracts/StockTreasury.json",
        "out/Treasury.sol/StockTreasury.json",
    ])
    processor_artifact = _load_json_file([
        "static/contracts/CommunityPaymentProcessor.json",
        "out/PaymentProcessor.sol/CommunityPaymentProcessor.json",
    ])

    treasury_abi = treasury_artifact.get("abi", [])
    processor_abi = processor_artifact.get("abi", [])

    processor_bytecode = ""
    raw_bytecode = processor_artifact.get("bytecode")
    if isinstance(raw_bytecode, dict):
        processor_bytecode = raw_bytecode.get("object", "")
    elif isinstance(raw_bytecode, str):
        processor_bytecode = raw_bytecode

    if processor_bytecode and not processor_bytecode.startswith("0x"):
        processor_bytecode = f"0x{processor_bytecode}"

    if not treasury_abi or not processor_abi or not processor_bytecode:
        logger.error("Treasury or PaymentProcessor contract artifacts are missing or incomplete.")
        raise HTTPException(
            status_code=500,
            detail="Contract artifacts (ABI/Bytecode) not found on server. Ensure build artifacts are generated.",
        )

    return JSONResponse(
        content={
            "treasuryAddress": treasury_address,
            "chainId": CHAIN_ID,
            "treasuryAbi": treasury_abi,
            "processorAbi": processor_abi,
            "processorBytecode": processor_bytecode,
        }
    )


@router.get("/tokens")
async def get_supported_tokens():
    """
    Returns known official Base tokens and tokenized stocks for convenient UI selection.
    """
    from agent.registry import OFFICIAL_TOKENS

    tokens = [
        {
            "symbol": t.get("symbol"),
            "name": t.get("name"),
            "address": t.get("address"),
            "decimals": t.get("decimals", 18),
            "kind": t.get("kind", "token"),
        }
        for t in OFFICIAL_TOKENS
        if t.get("address")
    ]
    return JSONResponse(content={"tokens": tokens})


@router.get("/price-feed")
async def get_active_stock_price_feed(
    stock: str,
    treasury_id: str | None = None,
):
    """
    AI-powered endpoint to get the Chainlink AggregatorV3 price feed contract address
    for the active stock in a treasury, caching the result until the active stock is changed,
    then resolving the current price feed and caching that too.
    """
    from services.price_feed import resolve_active_stock_price_feed

    if not stock or not stock.strip():
        raise HTTPException(status_code=400, detail="Stock parameter is required.")

    result = await resolve_active_stock_price_feed(stock=stock, treasury_id=treasury_id)
    return JSONResponse(content=result)


@router.post("/price-feed")
async def post_active_stock_price_feed(request: Request):
    """
    POST variant for AI-powered active stock price feed resolution and caching.
    """
    from services.price_feed import resolve_active_stock_price_feed

    try:
        payload = await request.json()
    except Exception:
        payload = {}

    stock = payload.get("stock")
    treasury_id = payload.get("treasury_id")
    if not stock or not str(stock).strip():
        raise HTTPException(status_code=400, detail="Stock field is required.")

    result = await resolve_active_stock_price_feed(stock=str(stock), treasury_id=treasury_id)
    return JSONResponse(content=result)

