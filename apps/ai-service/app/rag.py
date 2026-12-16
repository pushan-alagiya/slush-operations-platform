import hashlib
import math
import os
from dataclasses import dataclass
from typing import Sequence

import psycopg


@dataclass
class RetrievedChunk:
    chunk_id: str
    title: str
    collection: str
    visibility: str
    version_number: int
    section_heading: str | None
    content: str
    rrf_score: float


def deterministic_query_embedding(text: str, dims: int = 1536) -> str:
    """Deterministic normalized 1536-dim vector matching seed.ts for offline/local RRF."""
    digest = hashlib.md5(text.lower().strip().encode("utf-8")).digest()
    a = int.from_bytes(digest[:4], "big", signed=False)
    vec: list[float] = []
    norm_sq = 0.0
    for _ in range(dims):
        a = (a + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((a ^ (a >> 15)) * (1 | a)) & 0xFFFFFFFF
        t = (t + ((t ^ (t >> 7)) * (61 | t))) & 0xFFFFFFFF
        t = (t ^ (t >> 14)) & 0xFFFFFFFF
        v = (t / 4294967296.0) * 2.0 - 1.0
        vec.append(v)
        norm_sq += v * v
    norm = math.sqrt(norm_sq) or 1.0
    return "[" + ",".join(f"{v / norm:.5f}" for v in vec) + "]"


def hybrid_search_with_acl(
    *,
    query: str,
    event_id: str,
    is_volunteer: bool,
    is_lead: bool,
    is_staff: bool,
    user_team_ids: Sequence[str],
    lead_team_ids: Sequence[str],
    limit: int = 5,
) -> list[RetrievedChunk]:
    database_url = os.getenv(
        "DATABASE_URL",
        "postgresql://slush:slush_dev_password@localhost:5434/slush_ops",
    )
    vec_literal = deterministic_query_embedding(query or "slush volunteer guide")
    clean_query = query.strip()

    sql = """
    WITH permitted AS (
        SELECT d.id AS document_id, dv.id AS version_id, d.title, d.collection, d.visibility, dv.version_number
        FROM documents d
        JOIN document_versions dv ON dv.id = d.current_version_id
        WHERE d.event_id = %(event_id)s::uuid
          AND dv.effective_from <= NOW()
          AND (dv.effective_until IS NULL OR dv.effective_until >= NOW())
          AND (
               d.visibility = 'PUBLIC'
            OR (%(is_volunteer)s::boolean = true AND d.visibility = 'VOLUNTEER_GLOBAL')
            OR (d.visibility = 'TEAM_SCOPED' AND d.team_id = ANY(%(user_team_ids)s::uuid[]))
            OR (%(is_lead)s::boolean = true AND d.visibility = 'LEAD_ONLY' AND (d.team_id IS NULL OR d.team_id = ANY(%(lead_team_ids)s::uuid[])))
            OR (%(is_staff)s::boolean = true AND d.visibility = 'STAFF_ONLY')
          )
    ),
    semantic AS (
        SELECT dc.id, ROW_NUMBER() OVER (ORDER BY dc.embedding <=> %(vec)s::vector) AS rank_vec
        FROM document_chunks dc
        JOIN permitted p ON p.version_id = dc.document_version_id
        ORDER BY dc.embedding <=> %(vec)s::vector
        LIMIT 15
    ),
    lexical AS (
        SELECT dc.id, ROW_NUMBER() OVER (ORDER BY ts_rank_cd(dc.content_tsv, websearch_to_tsquery('english', %(q)s)) DESC) AS rank_fts
        FROM document_chunks dc
        JOIN permitted p ON p.version_id = dc.document_version_id
        WHERE %(q)s <> '' AND dc.content_tsv @@ websearch_to_tsquery('english', %(q)s)
        LIMIT 15
    )
    SELECT dc.id::text, p.title, p.collection, p.visibility, p.version_number,
           dc.section_heading, dc.content,
           (COALESCE(1.0 / (60.0 + s.rank_vec), 0.0) + COALESCE(1.0 / (60.0 + l.rank_fts), 0.0))::float AS rrf_score
    FROM document_chunks dc
    JOIN permitted p ON p.version_id = dc.document_version_id
    LEFT JOIN semantic s ON s.id = dc.id
    LEFT JOIN lexical l ON l.id = dc.id
    WHERE s.id IS NOT NULL OR l.id IS NOT NULL
    ORDER BY rrf_score DESC
    LIMIT %(limit)s
    """

    with psycopg.connect(database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                sql,
                {
                    "event_id": event_id,
                    "is_volunteer": is_volunteer,
                    "user_team_ids": list(user_team_ids),
                    "is_lead": is_lead,
                    "lead_team_ids": list(lead_team_ids),
                    "is_staff": is_staff,
                    "vec": vec_literal,
                    "q": clean_query,
                    "limit": limit,
                },
            )
            rows = cur.fetchall()

    return [
        RetrievedChunk(
            chunk_id=r[0],
            title=r[1],
            collection=r[2],
            visibility=r[3],
            version_number=r[4],
            section_heading=r[5],
            content=r[6],
            rrf_score=float(r[7]),
        )
        for r in rows
    ]
