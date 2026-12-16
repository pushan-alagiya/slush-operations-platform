import os
import uuid
from typing import Any, Literal, TypedDict

import httpx
from langgraph.graph import END, START, StateGraph

from .rag import RetrievedChunk, hybrid_search_with_acl


class AclContext(TypedDict):
    userId: str
    eventId: str
    profileType: Literal["ATTENDEE", "VOLUNTEER", "LEAD", "STAFF"]
    isVolunteer: bool
    isLead: bool
    isStaff: bool
    userTeamIds: list[str]
    leadTeamIds: list[str]


class OrchestratorState(TypedDict, total=False):
    message: str
    auth_header: str
    correlation_id: str
    confirmed: bool
    pending_action: dict[str, Any] | None
    acl: AclContext
    intent: Literal["KNOWLEDGE_QA", "OPERATIONAL_READ", "WRITE_ACTION", "ACCESS_DENIED"]
    chunks: list[RetrievedChunk]
    api_data: dict[str, Any]
    answer: str
    citations: list[dict[str, Any]]
    requires_confirmation: bool
    out_pending_action: dict[str, Any] | None


def _ops_api_base() -> str:
    return os.getenv("OPERATIONS_API_URL", "http://localhost:4200/api/v1")


def classify_intent(state: OrchestratorState) -> dict[str, Any]:
    msg = state["message"].lower()
    acl = state["acl"]

    if state.get("confirmed") and state.get("pending_action"):
        if not acl["isVolunteer"]:
            return {"intent": "ACCESS_DENIED"}
        return {"intent": "WRITE_ACTION"}

    if any(w in msg for w in ("book lunch", "reserve lunch", "book meal", "reserve meal", "book shift")):
        if not acl["isVolunteer"]:
            return {"intent": "ACCESS_DENIED"}
        return {"intent": "WRITE_ACTION"}

    if any(w in msg for w in ("my shift", "next shift", "my meal", "lunch slot", "my profile", "my onboarding")):
        if not acl["isVolunteer"]:
            return {"intent": "ACCESS_DENIED"}
        return {"intent": "OPERATIONAL_READ"}

    return {"intent": "KNOWLEDGE_QA"}


def route_after_classify(state: OrchestratorState) -> str:
    intent = state["intent"]
    if intent == "ACCESS_DENIED":
        return "deny"
    if intent == "OPERATIONAL_READ":
        return "ops_read"
    if intent == "WRITE_ACTION":
        return "ops_write"
    return "rag"


def node_deny(_state: OrchestratorState) -> dict[str, Any]:
    return {
        "answer": (
            "Your current Attendee scope only includes public event information. "
            "Volunteer schedules, meal reservations, and internal handbooks require an authenticated Volunteer account. "
            "If you need assistance, please visit the Information Desk or contact volunteers@slush.org."
        ),
        "citations": [],
        "requires_confirmation": False,
        "out_pending_action": None,
    }


def node_rag(state: OrchestratorState) -> dict[str, Any]:
    acl = state["acl"]
    chunks = hybrid_search_with_acl(
        query=state["message"],
        event_id=acl["eventId"],
        is_volunteer=acl["isVolunteer"],
        is_lead=acl["isLead"],
        is_staff=acl["isStaff"],
        user_team_ids=acl["userTeamIds"],
        lead_team_ids=acl["leadTeamIds"],
        limit=4,
    )
    if not chunks:
        return {
            "chunks": [],
            "answer": (
                "I could not find an approved document matching your query within your permission scope. "
                "Please escalate to your Volunteer Lead or Slush Staff."
            ),
            "citations": [],
            "requires_confirmation": False,
        }

    top = chunks[0]
    citations = [
        {
            "title": c.title,
            "version": c.version_number,
            "collection": c.collection,
            "visibility": c.visibility,
            "section": c.section_heading,
        }
        for c in chunks[:3]
    ]
    snippet = top.content.strip().splitlines()[-1] if top.content.strip() else top.content
    return {
        "chunks": chunks,
        "answer": f"{snippet}\n\n[Source: {top.title} v{top.version_number}]",
        "citations": citations,
        "requires_confirmation": False,
    }


def node_ops_read(state: OrchestratorState) -> dict[str, Any]:
    headers = {
        "authorization": state["auth_header"],
        "x-correlation-id": state["correlation_id"],
    }
    base = _ops_api_base()
    with httpx.Client(timeout=5.0) as client:
        shifts_res = client.get(f"{base}/volunteers/me/shifts", headers=headers)
        meals_res = client.get(f"{base}/meals/available", headers=headers)
        shifts = shifts_res.json().get("assignments", []) if shifts_res.is_success else []
        slots = [
            s
            for s in (meals_res.json().get("slots", []) if meals_res.is_success else [])
            if s.get("coverageStatus") == "SAFE"
        ][:3]

    parts: list[str] = []
    if shifts:
        s0 = shifts[0]
        parts.append(
            f"Next shift: {s0.get('title')} at {s0.get('location_detail')} ({s0.get('starts_at')})."
        )
    else:
        parts.append("You have no upcoming shifts booked.")

    if slots:
        slot_txt = ", ".join(
            f"{sl.get('meal_type')} {sl.get('starts_at')} ({sl.get('location_name')})" for sl in slots
        )
        parts.append(f"Shift-safe meal slots available: {slot_txt}.")

    return {
        "api_data": {"shifts": shifts[:3], "safeMealSlots": slots},
        "answer": " ".join(parts),
        "citations": [{"title": "Operations Hub Live Schedule", "version": 1, "collection": "Live API"}],
        "requires_confirmation": False,
    }


def node_ops_write(state: OrchestratorState) -> dict[str, Any]:
    headers = {
        "authorization": state["auth_header"],
        "x-correlation-id": state["correlation_id"],
    }
    base = _ops_api_base()

    if state.get("confirmed") and state.get("pending_action"):
        pa = state["pending_action"]
        with httpx.Client(timeout=5.0) as client:
            res = client.request(
                pa["method"],
                f"{base}{pa['endpoint']}",
                headers={**headers, "idempotency-key": pa["idempotencyKey"]},
                json=pa["body"],
            )
        if res.is_success:
            data = res.json()
            return {
                "api_data": data,
                "answer": f"Confirmed and persisted: {pa.get('summary', 'Reservation completed')}.",
                "citations": [{"title": "Operations Hub Transaction", "version": 1, "collection": "Live API"}],
                "requires_confirmation": False,
                "out_pending_action": None,
            }
        err = res.json() if res.content else {}
        return {
            "answer": f"Could not complete action: {err.get('detail', res.reason_phrase)}",
            "citations": [],
            "requires_confirmation": False,
            "out_pending_action": None,
        }

    # Not yet confirmed -> look up first safe meal slot and pause for explicit confirmation
    with httpx.Client(timeout=5.0) as client:
        meals_res = client.get(f"{base}/meals/available", headers=headers)
        safe_slots = [
            s
            for s in (meals_res.json().get("slots", []) if meals_res.is_success else [])
            if s.get("coverageStatus") == "SAFE"
        ]

    if not safe_slots:
        return {
            "answer": "No shift-safe meal slots are currently available without breaching post coverage.",
            "citations": [],
            "requires_confirmation": False,
            "out_pending_action": None,
        }

    chosen = safe_slots[0]
    pending = {
        "tool": "book_meal_slot",
        "endpoint": "/meals/reservations",
        "method": "POST",
        "body": {"mealPeriodId": chosen["id"]},
        "idempotencyKey": str(uuid.uuid4()),
        "summary": f"{chosen['meal_type']} at {chosen['location_name']} ({chosen['starts_at']})",
    }
    return {
        "answer": f"Please confirm booking {pending['summary']}. No changes have been made yet.",
        "citations": [],
        "requires_confirmation": True,
        "out_pending_action": pending,
    }


def build_graph():
    builder = StateGraph(OrchestratorState)
    builder.add_node("classify", classify_intent)
    builder.add_node("deny", node_deny)
    builder.add_node("rag", node_rag)
    builder.add_node("ops_read", node_ops_read)
    builder.add_node("ops_write", node_ops_write)

    builder.add_edge(START, "classify")
    builder.add_conditional_edges(
        "classify",
        route_after_classify,
        {"deny": "deny", "rag": "rag", "ops_read": "ops_read", "ops_write": "ops_write"},
    )
    builder.add_edge("deny", END)
    builder.add_edge("rag", END)
    builder.add_edge("ops_read", END)
    builder.add_edge("ops_write", END)
    return builder.compile()


ai_graph = build_graph()
