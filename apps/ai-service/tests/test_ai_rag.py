import os
import psycopg
from app.graph import ai_graph
from app.rag import hybrid_search_with_acl

DB_URL = os.getenv("DATABASE_URL", "postgresql://slush:slush_dev_password@localhost:5434/slush_ops")


def _get_event_and_teams():
    with psycopg.connect(DB_URL) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id::text FROM events WHERE status = 'ACTIVE' LIMIT 1")
            event_id = cur.fetchone()[0]
            cur.execute("SELECT id::text, slug FROM teams")
            teams = {slug: tid for tid, slug in cur.fetchall()}
    return event_id, teams


def test_pre_llm_acl_blocks_cross_team_and_internal_docs():
    event_id, teams = _get_event_and_teams()
    prod_id = teams["production"]
    mktg_id = teams["marketing"]

    # 1. Attendee cannot retrieve VOLUNTEER_GLOBAL, TEAM_SCOPED, LEAD_ONLY, or STAFF_ONLY
    attendee_chunks = hybrid_search_with_acl(
        query="Production Team Operational Manual",
        event_id=event_id,
        is_volunteer=False,
        is_lead=False,
        is_staff=False,
        user_team_ids=[],
        lead_team_ids=[],
        limit=6,
    )
    assert all(c.visibility == "PUBLIC" for c in attendee_chunks)

    # 2. Marketing volunteer cannot retrieve Production Team manual even when explicitly asking
    mktg_chunks = hybrid_search_with_acl(
        query="Production Team Operational Manual",
        event_id=event_id,
        is_volunteer=True,
        is_lead=False,
        is_staff=False,
        user_team_ids=[mktg_id],
        lead_team_ids=[],
        limit=6,
    )
    assert not any("Production Team" in c.title for c in mktg_chunks)
    assert all(c.visibility in ("PUBLIC", "VOLUNTEER_GLOBAL", "TEAM_SCOPED") for c in mktg_chunks)

    # 3. Production volunteer CAN retrieve Production Team manual
    prod_chunks = hybrid_search_with_acl(
        query="Production Team Operational Manual",
        event_id=event_id,
        is_volunteer=True,
        is_lead=False,
        is_staff=False,
        user_team_ids=[prod_id],
        lead_team_ids=[],
        limit=6,
    )
    assert any("Production Team" in c.title for c in prod_chunks)


def test_langgraph_attendee_denial_and_grounded_citation():
    event_id, teams = _get_event_and_teams()

    # Attendee asking for volunteer schedule is cleanly denied
    out_deny = ai_graph.invoke(
        {
            "message": "When is my next shift?",
            "auth_header": "",
            "correlation_id": "test-corr",
            "confirmed": False,
            "pending_action": None,
            "acl": {
                "userId": "00000000-0000-0000-0000-000000000000",
                "eventId": event_id,
                "profileType": "ATTENDEE",
                "isVolunteer": False,
                "isLead": False,
                "isStaff": False,
                "userTeamIds": [],
                "leadTeamIds": [],
            },
        }
    )
    assert out_deny["intent"] == "ACCESS_DENIED"
    assert "Attendee scope" in out_deny["answer"]

    # Production volunteer asking policy question gets grounded citation
    out_rag = ai_graph.invoke(
        {
            "message": "What is the Production Team Operational Manual rule for lunch breaks?",
            "auth_header": "",
            "correlation_id": "test-corr",
            "confirmed": False,
            "pending_action": None,
            "acl": {
                "userId": "00000000-0000-0000-0000-000000000000",
                "eventId": event_id,
                "profileType": "VOLUNTEER",
                "isVolunteer": True,
                "isLead": False,
                "isStaff": False,
                "userTeamIds": [teams["production"]],
                "leadTeamIds": [],
            },
        }
    )
    assert out_rag["intent"] == "KNOWLEDGE_QA"
    assert len(out_rag["citations"]) >= 1
    assert "[Source:" in out_rag["answer"]
