from __future__ import annotations

import asyncio
import base64
import ipaddress
import json
import socket
from contextlib import asynccontextmanager
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.config import ROOT_DIR, Settings
from app.inference import DentalAnalyzer, ImageAnalysis
from app.occlusion import grade_for_score
from app.schemas import BatchAnalyzeRequest, ImagePosition


def _validate_remote_url(url: str, settings: Settings) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("image URL must use HTTP(S)")
    hostname = parsed.hostname.lower()
    if settings.allowed_image_hosts and not any(
        hostname == allowed or hostname.endswith(f".{allowed}")
        for allowed in settings.allowed_image_hosts
    ):
        raise ValueError(f"image host is not allowed: {hostname}")
    if settings.allow_private_image_hosts:
        return
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(hostname, None)}
    except socket.gaierror as exc:
        raise ValueError(f"cannot resolve image host: {hostname}") from exc
    if any(ipaddress.ip_address(address).is_private or ipaddress.ip_address(address).is_loopback for address in addresses):
        raise ValueError("private image hosts are not allowed")


async def download_image(url: str, settings: Settings) -> bytes:
    timeout = httpx.Timeout(settings.download_timeout_seconds)
    async with httpx.AsyncClient(timeout=timeout) as client:
        current_url = url
        for _ in range(4):
            _validate_remote_url(current_url, settings)
            async with client.stream("GET", current_url) as response:
                if response.is_redirect:
                    location = response.headers.get("location")
                    if not location:
                        raise ValueError("image redirect has no location")
                    current_url = urljoin(current_url, location)
                    continue
                response.raise_for_status()
                content_type = response.headers.get("content-type", "").lower()
                if content_type and not content_type.startswith("image/"):
                    raise ValueError(f"URL did not return an image: {content_type}")
                chunks = []
                size = 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > settings.max_image_bytes:
                        raise ValueError("downloaded image exceeds MAX_IMAGE_BYTES")
                    chunks.append(chunk)
                return b"".join(chunks)
        raise ValueError("too many image redirects")


def create_app(settings: Settings | None = None, analyzer: DentalAnalyzer | None = None) -> FastAPI:
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.settings = settings
        app.state.analyzer = analyzer or await asyncio.to_thread(DentalAnalyzer, settings)
        yield

    app = FastAPI(
        title="BloomDent Dental AI Server",
        version="1.0.0",
        description="MobileNetV3 Mask R-CNN tooth segmentation and caries classification",
        lifespan=lifespan,
    )
    app.mount("/static", StaticFiles(directory=ROOT_DIR / "static"), name="static")

    @app.get("/")
    async def root() -> FileResponse:
        return FileResponse(ROOT_DIR / "static" / "index.html")

    @app.get("/api/info")
    async def api_info(request: Request) -> dict:
        service = request.app.state.analyzer
        return {
            "success": True,
            "service": "BloomDent Dental AI Server",
            "device": str(service.device),
            "docs": "/docs",
        }

    @app.get("/healthz")
    async def health(request: Request) -> dict:
        service = request.app.state.analyzer
        return {
            "status": "healthy",
            "device": str(service.device),
            "models_loaded": True,
        }

    @app.post("/api/analyze")
    async def analyze_single(
        request: Request,
        image: UploadFile = File(...),
        image_type: ImagePosition = Form(...),
        include_result_image: bool = False,
    ) -> dict:
        content = await image.read(settings.max_image_bytes + 1)
        if len(content) > settings.max_image_bytes:
            raise HTTPException(status_code=413, detail="image exceeds MAX_IMAGE_BYTES")
        try:
            analysis = await asyncio.to_thread(
                request.app.state.analyzer.analyze, content, image_type
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        response = {"success": True, "result": analysis.result}
        if include_result_image:
            response["result_image_base64"] = base64.b64encode(
                analysis.rendered_jpeg
            ).decode("ascii")
        return response

    @app.post("/api/analyze-batch")
    async def analyze_batch(payload: BatchAnalyzeRequest, request: Request) -> dict:
        try:
            downloaded = await asyncio.gather(
                *(download_image(item.cloudinary_url, settings) for item in payload.images)
            )
            analyses: list[ImageAnalysis] = []
            for item, image_bytes in zip(payload.images, downloaded):
                analyses.append(
                    await asyncio.to_thread(
                        request.app.state.analyzer.analyze, image_bytes, item.image_type
                    )
                )
            callback_response = await send_node_callback(
                payload.history_id, analyses, settings
            )
        except (ValueError, httpx.HTTPError) as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        results = {analysis.position: analysis.result for analysis in analyses}
        return {
            "success": True,
            "history_id": payload.history_id,
            "message": "세 장의 분석과 Node 백엔드 콜백이 완료되었습니다.",
            "results": results,
            "callback": callback_response,
        }

    return app


async def send_node_callback(
    history_id: str, analyses: list[ImageAnalysis], settings: Settings
) -> dict:
    results = {analysis.position: analysis.result for analysis in analyses}
    total_teeth = sum(result["detected_teeth"] for result in results.values())
    total_caries = sum(result["decayed_teeth"] for result in results.values())
    view_complexities = {
        position: result["occlusion_complexity"]["score"]
        for position, result in results.items()
        if result.get("occlusion_complexity")
    }
    average_complexity = (
        round(sum(view_complexities.values()) / len(view_complexities), 1)
        if view_complexities
        else None
    )
    analysis_result = {
        "history_id": history_id,
        "results": results,
        "summary": {
            "total_detected_teeth": total_teeth,
            "total_caries_suspected": total_caries,
            "occlusion_complexity": {
                "average_score": average_complexity,
                "grade": grade_for_score(average_complexity) if average_complexity is not None else None,
                "view_scores": view_complexities,
                "calculated_views": len(view_complexities),
            },
            "disclaimer": "본 AI 분석은 참고용이며 치과의사의 진단을 대체하지 않습니다.",
        },
    }
    files: dict[str, tuple] = {
        "analysis_result": (None, json.dumps(analysis_result, ensure_ascii=False), "application/json")
    }
    for analysis in analyses:
        files[f"{analysis.position}_result_image"] = (
            f"{analysis.position}_result.jpg",
            analysis.rendered_jpeg,
            "image/jpeg",
        )
    async with httpx.AsyncClient(timeout=settings.callback_timeout_seconds) as client:
        response = await client.post(settings.node_callback_url, files=files)
        response.raise_for_status()
        try:
            return response.json()
        except ValueError:
            return {"status_code": response.status_code, "body": response.text[:500]}


app = create_app()
