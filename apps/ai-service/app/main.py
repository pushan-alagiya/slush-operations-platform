import os
from typing import Any

from fastapi import FastAPI, Header
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from .graph import ai_graph

app = FastAPI(title="Slush AI Orchestrator", version="0.1.0")


class ChatRequest(BaseModel):
    message: str
    conversationId: str | None = None
    confirmed: bool = False
    pendingAction: dict[str, Any] | None = None
    aclContext: dict[str, Any]


@app.get("/health")
def health() -> dict[str, str]:
    return {
        "status": "ok",
        "service": "slush-ai-service",
        "operations_api_url": os.getenv("OPERATIONS_API_URL", "http://localhost:4200/api/v1"),
    }


@app.get("/metrics", response_class=PlainTextResponse)
def metrics() -> str:
    return "# HELP slush_ai_up Service up indicator\n# TYPE slush_ai_up gauge\nslush_ai_up 1\n"


@app.post("/v1/chat")
def chat(
    req: ChatRequest,
    authorization: str = Header(default=""),
    x_correlation_id: str = Header(default=""),
) -> dict[str, Any]:
    out = ai_graph.invoke(
        {
            "message": req.message,
            "auth_header": authorization,
            "correlation_id": x_correlation_id,
            "confirmed": req.confirmed,
            "pending_action": req.pendingAction,
            "acl": req.aclContext,  # type: ignore[typeddict-item]
        }
    )
    return {
        "status": "ok",
        "intent": out.get("intent"),
        "profileType": req.aclContext.get("profileType"),
        "answer": out.get("answer", ""),
        "citations": out.get("citations", []),
        "requiresConfirmation": out.get("requires_confirmation", False),
        "pendingAction": out.get("out_pending_action"),
    }
