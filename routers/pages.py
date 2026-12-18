from __future__ import annotations

import os

from fastapi import APIRouter, Request
from fastapi.responses import RedirectResponse
from fastapi.templating import Jinja2Templates

router = APIRouter()
templates = Jinja2Templates(directory=os.path.join(os.path.dirname(__file__), "..", "templates"))


@router.get("/")
async def landing(request: Request):
    request.session["redirect_to_landing"] = True
    return templates.TemplateResponse(
        request=request,
        name="landing.html",
        context={"page_id": "landing"},
    )


@router.get("/chat")
async def chat_page(request: Request):
    if (
        request.session.get("redirect_to_landing")
        and request.query_params.get("from_landing") != "1"
    ):
        return RedirectResponse("/", status_code=302)
    request.session.pop("redirect_to_landing", None)
    demo = os.getenv("DEMO_ALLOW_MOCK", "0").strip().lower() in {
        "1",
        "true",
        "yes",
    }
    privy_app_id = (
        os.getenv("PRIVY_APP_ID")
        or os.getenv("NEXT_PUBLIC_PRIVY_APP_ID")
        or ""
    ).strip()
    return templates.TemplateResponse(
        request=request,
        name="index.html",
        context={
            "page_id": "index",
            "demo_allow_mock": demo,
            "privy_app_id": privy_app_id,
        },
    )


@router.get("/app")
async def app_page(request: Request):
    query = request.url.query
    target = f"/chat?{query}" if query else "/chat"
    return RedirectResponse(target, status_code=302)


@router.get("/treasury")
async def treasury_page(request: Request):
    request.session.pop("redirect_to_landing", None)
    demo = os.getenv("DEMO_ALLOW_MOCK", "0").strip().lower() in {
        "1",
        "true",
        "yes",
    }
    privy_app_id = (
        os.getenv("PRIVY_APP_ID")
        or os.getenv("NEXT_PUBLIC_PRIVY_APP_ID")
        or ""
    ).strip()
    treasury_address = os.getenv(
        "TREASURY_CONTRACT_ADDRESS",
        "0x6CEAf2639473634c0a70F76122a4E7725c470e77",
    ).strip()
    return templates.TemplateResponse(
        request=request,
        name="treasury.html",
        context={
            "page_id": "treasury",
            "demo_allow_mock": demo,
            "privy_app_id": privy_app_id,
            "treasury_address": treasury_address,
            "chain_id": 8453,
        },
    )


@router.get("/checkin")
async def checkin_page(request: Request):
    request.session.pop("redirect_to_landing", None)
    demo = os.getenv("DEMO_ALLOW_MOCK", "0").strip().lower() in {
        "1",
        "true",
        "yes",
    }
    privy_app_id = (
        os.getenv("PRIVY_APP_ID")
        or os.getenv("NEXT_PUBLIC_PRIVY_APP_ID")
        or ""
    ).strip()
    checkin_address = os.getenv(
        "CHECK_IN_CONTRACT_ADDRESS",
        "0x33F77dd293aE85fFf6b245C7AADF908B4EBE8b1e",
    ).strip()
    return templates.TemplateResponse(
        request=request,
        name="checkin.html",
        context={
            "page_id": "checkin",
            "demo_allow_mock": demo,
            "privy_app_id": privy_app_id,
            "checkin_address": checkin_address,
            "chain_id": 8453,
        },
    )
