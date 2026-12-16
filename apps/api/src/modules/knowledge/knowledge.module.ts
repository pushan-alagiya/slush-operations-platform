import { Controller, Get, Inject, Module, Query, Req } from '@nestjs/common';
import { hasCrossTeamStaffAccess } from '@slush/permissions';
import crypto from 'node:crypto';
import { DatabaseService } from '../../common/database/database.module';
import { Public, Roles } from '../identity/decorators';
import type { AuthenticatedRequest } from '../identity/identity.types';

/** Deterministic normalized 1536-dim query vector matching seed.ts for offline/local hybrid search. */
function detQueryVectorLiteral(text: string): string {
  const dims = 1536;
  let a = crypto.createHash('md5').update(text.toLowerCase().trim()).digest().readUInt32BE(0);
  const vec = new Array<number>(dims);
  let normSq = 0;
  for (let i = 0; i < dims; i++) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const v = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
    vec[i] = v;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq) || 1;
  return `[${vec.map((v) => (v / norm).toFixed(5)).join(',')}]`;
}

@Controller('api/v1/knowledge')
export class KnowledgeController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get('public-faq')
  @Public()
  async searchPublicFaq(@Query('q') query = '') {
    const vec = detQueryVectorLiteral(query || 'Slush venue accessibility hours');
    const res = await this.db.query(
      `WITH permitted AS (
         SELECT d.id AS document_id, dv.id AS version_id, d.title, d.collection, dv.version_number
         FROM documents d
         JOIN document_versions dv ON dv.id = d.current_version_id
         WHERE d.visibility = 'PUBLIC'
           AND dv.effective_from <= NOW()
           AND (dv.effective_until IS NULL OR dv.effective_until >= NOW())
       ),
       semantic AS (
         SELECT dc.id, ROW_NUMBER() OVER (ORDER BY dc.embedding <=> $1::vector) AS rank_vec
         FROM document_chunks dc
         JOIN permitted p ON p.version_id = dc.document_version_id
         ORDER BY dc.embedding <=> $1::vector LIMIT 10
       ),
       lexical AS (
         SELECT dc.id, ROW_NUMBER() OVER (ORDER BY ts_rank_cd(dc.content_tsv, websearch_to_tsquery('english', $2)) DESC) AS rank_fts
         FROM document_chunks dc
         JOIN permitted p ON p.version_id = dc.document_version_id
         WHERE $2 <> '' AND dc.content_tsv @@ websearch_to_tsquery('english', $2)
         LIMIT 10
       )
       SELECT dc.id, p.title, p.collection, p.version_number, dc.section_heading, dc.content,
              (COALESCE(1.0 / (60 + s.rank_vec), 0.0) + COALESCE(1.0 / (60 + l.rank_fts), 0.0))::float AS rrf_score
       FROM document_chunks dc
       JOIN permitted p ON p.version_id = dc.document_version_id
       LEFT JOIN semantic s ON s.id = dc.id
       LEFT JOIN lexical l ON l.id = dc.id
       WHERE s.id IS NOT NULL OR l.id IS NOT NULL
       ORDER BY rrf_score DESC
       LIMIT 5`,
      [vec, query.trim()]
    );
    return { results: res.rows };
  }

  @Get('search')
  async searchScoped(@Req() req: AuthenticatedRequest, @Query('q') query = '') {
    const principal = req.user!;
    const isStaff = hasCrossTeamStaffAccess(principal.roles);
    const isLead = principal.roles.some(
      (r) => r.roleCode === 'TEAM_LEAD' || r.roleCode === 'VOLUNTEER_LEAD'
    );
    const isVolunteer =
      isStaff ||
      isLead ||
      principal.roles.some((r) => r.roleCode === 'VOLUNTEER');

    const userTeamIds = principal.roles
      .map((r) => r.teamId)
      .filter((x): x is string => Boolean(x));
    const leadTeamIds = principal.roles
      .filter((r) => r.roleCode === 'TEAM_LEAD' || r.roleCode === 'VOLUNTEER_LEAD')
      .map((r) => r.teamId)
      .filter((x): x is string => Boolean(x));

    const vec = detQueryVectorLiteral(query || 'Slush volunteer handbook');
    const res = await this.db.query(
      `WITH permitted AS (
         SELECT d.id AS document_id, dv.id AS version_id, d.title, d.collection, d.visibility, dv.version_number
         FROM documents d
         JOIN document_versions dv ON dv.id = d.current_version_id
         WHERE d.event_id = $1
           AND dv.effective_from <= NOW()
           AND (dv.effective_until IS NULL OR dv.effective_until >= NOW())
           AND (
                d.visibility = 'PUBLIC'
             OR ($2::boolean = true AND d.visibility = 'VOLUNTEER_GLOBAL')
             OR (d.visibility = 'TEAM_SCOPED' AND d.team_id = ANY($3::uuid[]))
             OR ($4::boolean = true AND d.visibility = 'LEAD_ONLY' AND (d.team_id IS NULL OR d.team_id = ANY($5::uuid[])))
             OR ($6::boolean = true AND d.visibility = 'STAFF_ONLY')
           )
       ),
       semantic AS (
         SELECT dc.id, ROW_NUMBER() OVER (ORDER BY dc.embedding <=> $7::vector) AS rank_vec
         FROM document_chunks dc
         JOIN permitted p ON p.version_id = dc.document_version_id
         ORDER BY dc.embedding <=> $7::vector LIMIT 15
       ),
       lexical AS (
         SELECT dc.id, ROW_NUMBER() OVER (ORDER BY ts_rank_cd(dc.content_tsv, websearch_to_tsquery('english', $8)) DESC) AS rank_fts
         FROM document_chunks dc
         JOIN permitted p ON p.version_id = dc.document_version_id
         WHERE $8 <> '' AND dc.content_tsv @@ websearch_to_tsquery('english', $8)
         LIMIT 15
       )
       SELECT dc.id, p.title, p.collection, p.visibility, p.version_number, dc.section_heading, dc.content,
              (COALESCE(1.0 / (60 + s.rank_vec), 0.0) + COALESCE(1.0 / (60 + l.rank_fts), 0.0))::float AS rrf_score
       FROM document_chunks dc
       JOIN permitted p ON p.version_id = dc.document_version_id
       LEFT JOIN semantic s ON s.id = dc.id
       LEFT JOIN lexical l ON l.id = dc.id
       WHERE s.id IS NOT NULL OR l.id IS NOT NULL
       ORDER BY rrf_score DESC
       LIMIT 6`,
      [
        principal.eventId,
        isVolunteer,
        userTeamIds,
        isLead,
        leadTeamIds,
        isStaff,
        vec,
        query.trim(),
      ]
    );
    return { results: res.rows };
  }

  @Get('documents')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD')
  async listDocuments(@Req() req: AuthenticatedRequest) {
    const res = await this.db.query(
      `SELECT d.id, d.title, d.collection, d.visibility, d.team_id, t.name AS team_name, dv.version_number
       FROM documents d
       LEFT JOIN teams t ON t.id = d.team_id
       LEFT JOIN document_versions dv ON dv.id = d.current_version_id
       WHERE d.event_id = $1
       ORDER BY d.visibility ASC, d.title ASC`,
      [req.user!.eventId]
    );
    return { documents: res.rows };
  }
}

@Module({
  controllers: [KnowledgeController],
})
export class KnowledgeModule {}
