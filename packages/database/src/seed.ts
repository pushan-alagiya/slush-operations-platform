import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

function loadEnvIfNeeded(): void {
  if (process.env.DATABASE_URL) return;
  const envPath = path.join(repoRoot, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

/** Deterministic UUID derived from a namespace + key so seeds are 100% reproducible. */
function detUuid(key: string): string {
  const hash = crypto.createHash('sha256').update(`slush-2027:${key}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Deterministic Mulberry32 PRNG. */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic normalized 1536-dim vector literal for pgvector HNSW. */
function detEmbeddingLiteral(seedKey: string): string {
  const dims = 1536;
  const rng = createRng(crypto.createHash('md5').update(seedKey).digest().readUInt32BE(0));
  const vec = new Array<number>(dims);
  let normSq = 0;
  for (let i = 0; i < dims; i++) {
    const v = rng() * 2 - 1;
    vec[i] = v;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq) || 1;
  return `[${vec.map((v) => (v / norm).toFixed(5)).join(',')}]`;
}

const TEAMS = [
  { slug: 'production', name: 'Production', desc: 'Venue operations, information desks, badge collection, and stage logistics.' },
  { slug: 'marketing', name: 'Marketing', desc: 'Brand presence, attendee communications, and on-site signage.' },
  { slug: 'startup', name: 'Startup', desc: 'Startup check-in, showcase booths, and founder support.' },
  { slug: 'investor', name: 'Investor', desc: 'Investor lounge, matchmaking support, and GP/LP hospitality.' },
  { slug: 'partnership', name: 'Partnership', desc: 'Partner booths, sponsor coordination, and activations.' },
  { slug: 'finance', name: 'Finance', desc: 'Ticketing reconciliation and vendor operations.' },
  { slug: 'analytics-research', name: 'Analytics & Research', desc: 'Attendee flow surveys and operational feedback.' },
  { slug: 'people', name: 'People', desc: 'Volunteer welfare, crew lounge, and onboarding support.' },
  { slug: 'program', name: 'Program', desc: 'Speaker greenroom, stage management, and session timing.' },
  { slug: 'media-pr', name: 'Media & PR', desc: 'Press accreditation, interview rooms, and media lounge.' },
];

const FIRST_NAMES = ['Aino', 'Mikko', 'Sofia', 'Eetu', 'Emma', 'Leo', 'Venla', 'Onni', 'Linnea', 'Oliver', 'Saga', 'Noah', 'Helmi', 'Matias', 'Iida', 'Lucas'];
const LAST_NAMES = ['Virtanen', 'Korhonen', 'Mäkinen', 'Nieminen', 'Laine', 'Heikkinen', 'Koskinen', 'Järvinen', 'Lehtonen', 'Salonen', 'Lindqvist', 'Nyman'];
const DIET_CATS = ['STANDARD', 'STANDARD', 'STANDARD', 'VEGETARIAN', 'VEGAN', 'GLUTEN_FREE', 'LACTOSE_FREE'];

export async function runSeed(): Promise<void> {
  loadEnvIfNeeded();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');

  const pool = new pg.Pool({ connectionString: databaseUrl });
  const client = await pool.connect();

  try {
    const existing = await client.query('SELECT COUNT(*)::int AS cnt FROM events');
    if (existing.rows[0].cnt > 0) {
      console.log('[seed] Database already seeded; skipping (use `pnpm db:reset` to reseed).');
      return;
    }

    console.log('[seed] Seeding deterministic synthetic Slush 2027 dataset...');
    const rng = createRng(20271118);
    // Fixed salt so bcrypt hash is deterministic across runs
    const demoPasswordHash = bcrypt.hashSync('SlushDemo2027!', '$2a$10$N9qo8uLOickgx2ZMRZoMye');

    await client.query('BEGIN');

    // 1. Event
    const eventId = detUuid('event:slush-2027');
    await client.query(
      `INSERT INTO events (id, slug, name, starts_at, ends_at, timezone, min_shift_rest_minutes, shift_cancel_cutoff_hours, meal_cancel_cutoff_hours, status)
       VALUES ($1, 'slush-2027', 'Slush 2027 (Synthetic Demo)', '2027-11-17T07:00:00Z', '2027-11-20T22:00:00Z', 'Europe/Helsinki', 30, 24, 2, 'ACTIVE')`,
      [eventId]
    );

    // 2. Roles & Permissions
    const roleDefs = [
      ['SUPER_ADMIN', 'Super Admin', 'Overall platform configuration and access'],
      ['SLUSH_STAFF', 'Slush Staff', 'Manage event operations, teams, and catering'],
      ['TEAM_LEAD', 'Team Lead', 'Own operational area and oversee Volunteer Leads'],
      ['VOLUNTEER_LEAD', 'Volunteer Lead', 'Manage assigned volunteers, shifts, and check-ins'],
      ['VOLUNTEER', 'Volunteer', 'View assignments, book shifts, meals, and events'],
      ['ATTENDEE', 'Attendee', 'Access public event info, agenda sandbox, and AI assistant'],
      ['AUDITOR', 'Read-Only Auditor', 'Inspect immutable audit logs and compliance reports'],
    ] as const;

    const roleIds = new Map<string, string>();
    for (const [code, name, desc] of roleDefs) {
      const id = detUuid(`role:${code}`);
      roleIds.set(code, id);
      await client.query(
        'INSERT INTO roles (id, code, name, description) VALUES ($1, $2, $3, $4)',
        [id, code, name, desc]
      );
    }

    // OAuth Client for MCP Inspector / Claude / ChatGPT demo
    await client.query(
      `INSERT INTO oauth_clients (id, client_id, client_name, redirect_uris, grant_types, allowed_scopes, is_public)
       VALUES ($1, 'slush-mcp-public-client', 'Slush MCP Demo Client',
         ARRAY['http://localhost:6274/oauth/callback', 'https://claude.ai/api/mcp/auth_callback', 'https://chatgpt.com/connector_platform_oauth_redirect'],
         ARRAY['authorization_code', 'refresh_token'],
         ARRAY['slush:public', 'slush:attendee:read', 'slush:attendee:write', 'slush:volunteer:read', 'slush:volunteer:write'],
         true)`,
      [detUuid('oauth:slush-mcp-public-client')]
    );

    // 3. Teams
    const teamIds: string[] = [];
    for (const t of TEAMS) {
      const id = detUuid(`team:${t.slug}`);
      teamIds.push(id);
      await client.query(
        'INSERT INTO teams (id, event_id, slug, name, description) VALUES ($1, $2, $3, $4, $5)',
        [id, eventId, t.slug, t.name, t.desc]
      );
    }

    // 4. Demo Named Users + 10 Team Leads + 30 Volunteer Leads + 300 Volunteers
    const insertUser = async (key: string, email: string, fullName: string, country = 'Finland') => {
      const id = detUuid(key);
      await client.query(
        'INSERT INTO users (id, email, password_hash, status) VALUES ($1, $2, $3, $4)',
        [id, email, demoPasswordHash, 'ACTIVE']
      );
      await client.query(
        'INSERT INTO user_profiles (user_id, full_name, country, preferred_language) VALUES ($1, $2, $3, $4)',
        [id, fullName, country, 'en']
      );
      await client.query(
        `INSERT INTO consent_records (id, user_id, purpose, policy_version, granted)
         VALUES ($1, $2, 'VOLUNTEER_OPERATIONS', 'v1.0', true)`,
        [detUuid(`consent:${key}`), id]
      );
      return id;
    };

    const adminId = await insertUser('user:admin', 'admin@demo.slush.internal', 'Sami Admin');
    const staffId = await insertUser('user:staff', 'staff@demo.slush.internal', 'Katri Staff');
    const attendeeId = await insertUser('user:attendee', 'attendee@demo.slush.internal', 'Mikko Attendee');
    const auditorId = await insertUser('user:auditor', 'auditor@demo.slush.internal', 'Olli Auditor');

    await client.query('INSERT INTO user_role_assignments (id, user_id, role_id, event_id) VALUES ($1, $2, $3, $4)', [detUuid('ura:admin'), adminId, roleIds.get('SUPER_ADMIN'), eventId]);
    await client.query('INSERT INTO user_role_assignments (id, user_id, role_id, event_id) VALUES ($1, $2, $3, $4)', [detUuid('ura:staff'), staffId, roleIds.get('SLUSH_STAFF'), eventId]);
    await client.query('INSERT INTO user_role_assignments (id, user_id, role_id, event_id) VALUES ($1, $2, $3, $4)', [detUuid('ura:attendee'), attendeeId, roleIds.get('ATTENDEE'), eventId]);
    await client.query('INSERT INTO user_role_assignments (id, user_id, role_id, event_id) VALUES ($1, $2, $3, $4)', [detUuid('ura:auditor'), auditorId, roleIds.get('AUDITOR'), eventId]);

    // 10 Team Leads (first one is lead.prod@demo.slush.internal)
    const teamLeadIds: string[] = [];
    for (let i = 0; i < 10; i++) {
      const email = i === 0 ? 'lead.prod@demo.slush.internal' : `tlead.${TEAMS[i].slug}@demo.slush.internal`;
      const name = i === 0 ? 'Elena ProductionLead' : `${FIRST_NAMES[i % FIRST_NAMES.length]} ${LAST_NAMES[i % LAST_NAMES.length]}`;
      const uid = await insertUser(`user:tlead:${i}`, email, name);
      teamLeadIds.push(uid);
      await client.query('INSERT INTO team_leads (id, team_id, user_id, is_primary) VALUES ($1, $2, $3, true)', [detUuid(`tl:${i}`), teamIds[i], uid]);
      await client.query(
        'INSERT INTO user_role_assignments (id, user_id, role_id, event_id, team_id) VALUES ($1, $2, $3, $4, $5)',
        [detUuid(`ura:tlead:${i}`), uid, roleIds.get('TEAM_LEAD'), eventId, teamIds[i]]
      );
    }

    // 25 Operational Areas + 30 Volunteer Leads (first vlead is vlead.info@demo.slush.internal)
    const vleadIds: string[] = [];
    for (let i = 0; i < 30; i++) {
      const teamIdx = i % 10;
      const email = i === 0 ? 'vlead.info@demo.slush.internal' : `vlead.${i + 1}@demo.slush.internal`;
      const name = i === 0 ? 'Alex Morgan' : `${FIRST_NAMES[(i + 3) % FIRST_NAMES.length]} ${LAST_NAMES[(i + 5) % LAST_NAMES.length]}`;
      const uid = await insertUser(`user:vlead:${i}`, email, name);
      vleadIds.push(uid);
      await client.query(
        'INSERT INTO team_members (id, team_id, user_id, assigned_by) VALUES ($1, $2, $3, $4)',
        [detUuid(`tm:vlead:${i}`), teamIds[teamIdx], uid, teamLeadIds[teamIdx]]
      );
    }

    const areaDefs = [
      { teamIdx: 0, name: 'Information Desk', loc: 'Main Event, Info Point 2', minCov: 4 },
      { teamIdx: 0, name: 'Badge Collection', loc: 'South Entrance Hall', minCov: 3 },
      { teamIdx: 0, name: 'Floor Assistance', loc: 'Main Hall Central', minCov: 2 },
      { teamIdx: 0, name: 'Cloakroom & Logistics', loc: 'North Hall Lower', minCov: 2 },
      { teamIdx: 1, name: 'Signage & Wayfinding', loc: 'Concourse A-D', minCov: 1 },
      { teamIdx: 1, name: 'Social Media Booth', loc: 'Media Alley', minCov: 1 },
      { teamIdx: 2, name: 'Startup Check-In', loc: 'Hall 6 Startup Zone', minCov: 3 },
      { teamIdx: 2, name: 'Demo Booth Support', loc: 'Hall 6 Booths', minCov: 2 },
      { teamIdx: 2, name: 'Pitching Stage Queue', loc: 'Pitching Arena', minCov: 2 },
      { teamIdx: 3, name: 'Investor Lounge Desk', loc: 'Investor Lounge', minCov: 2 },
      { teamIdx: 3, name: 'Matchmaking Concierge', loc: 'Meeting Area M1', minCov: 2 },
      { teamIdx: 4, name: 'Partner Pavilion', loc: 'Hall 3 Partners', minCov: 2 },
      { teamIdx: 4, name: 'Sponsor Hospitality', loc: 'Partner Mezzanine', minCov: 1 },
      { teamIdx: 5, name: 'Ticket Helpdesk', loc: 'Main Entrance', minCov: 2 },
      { teamIdx: 5, name: 'Vendor Settlement', loc: 'Backoffice B2', minCov: 1 },
      { teamIdx: 6, name: 'Entrance Flow Survey', loc: 'Gate 1 & 2', minCov: 1 },
      { teamIdx: 6, name: 'Session Feedback Desk', loc: 'Founder Stage Exit', minCov: 1 },
      { teamIdx: 7, name: 'Volunteer Crew Lounge', loc: 'Crew Lounge Level 2', minCov: 2 },
      { teamIdx: 7, name: 'Volunteer Check-In', loc: 'Crew Entrance', minCov: 2 },
      { teamIdx: 8, name: 'Founder Stage Ops', loc: 'Founder Stage', minCov: 2 },
      { teamIdx: 8, name: 'Speaker Greenroom', loc: 'Backstage G1', minCov: 2 },
      { teamIdx: 8, name: 'Builder Stage Ops', loc: 'Builder Stage', minCov: 2 },
      { teamIdx: 9, name: 'Press Accreditation', loc: 'Media Entrance', minCov: 2 },
      { teamIdx: 9, name: 'Interview Room Host', loc: 'Press Wing P1', minCov: 1 },
      { teamIdx: 0, name: 'Accessibility Desk', loc: 'Main Entrance West', minCov: 2 },
    ];

    const areaIds: string[] = [];
    for (let i = 0; i < 25; i++) {
      const def = areaDefs[i];
      const aid = detUuid(`area:${i}`);
      areaIds.push(aid);
      const leadUid = vleadIds[i];
      await client.query(
        `INSERT INTO operational_areas (id, event_id, team_id, lead_user_id, name, location_name, min_coverage)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [aid, eventId, teamIds[def.teamIdx], leadUid, def.name, def.loc, def.minCov]
      );
      await client.query(
        `INSERT INTO user_role_assignments (id, user_id, role_id, event_id, team_id, operational_area_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [detUuid(`ura:vlead:${i}`), leadUid, roleIds.get('VOLUNTEER_LEAD'), eventId, teamIds[def.teamIdx], aid]
      );
    }

    // 5. Knowledge Documents (40 docs across visibility levels) + Versions + Chunks
    const docIds: string[] = [];
    const docVersionIds: string[] = [];
    for (let i = 0; i < 40; i++) {
      const docId = detUuid(`doc:${i}`);
      const verId = detUuid(`docver:${i}`);
      docIds.push(docId);
      docVersionIds.push(verId);

      let visibility = 'PUBLIC';
      let collection = 'Public Event Knowledge';
      let teamId: string | null = null;
      let title = `Slush 2027 Public Guide #${i + 1}`;
      let body = `# ${title}\n\nMain entrance opens at 08:00 EET at Messukeskus Helsinki. Accessibility support is available at Main Entrance West.`;

      if (i >= 10 && i < 20) {
        visibility = 'VOLUNTEER_GLOBAL';
        collection = 'Volunteer Handbook';
        title = i === 10 ? 'Slush 2027 Volunteer Handbook & Code of Conduct' : `Volunteer Operations Policy #${i - 9}`;
        body = `# ${title}\n\nVolunteers must check in via QR pass 15 minutes before shift start. Attendee free lunch excludes crew; volunteers use Crew Bistro via shift-safe reservations.`;
      } else if (i >= 20 && i < 32) {
        const tIdx = (i - 20) % 10;
        visibility = 'TEAM_SCOPED';
        collection = 'Team Documentation';
        teamId = teamIds[tIdx];
        title = `${TEAMS[tIdx].name} Team Operational Manual`;
        body = `# ${title}\n\nTeam-specific desk procedures for ${TEAMS[tIdx].name}. Minimum coverage rules must remain satisfied during lunch breaks.`;
      } else if (i >= 32 && i < 37) {
        visibility = 'LEAD_ONLY';
        collection = 'Safety & Escalation';
        teamId = teamIds[(i - 32) % 10];
        title = `Lead Escalation & Emergency Protocol #${i - 31}`;
        body = `# ${title}\n\nVolunteer Leads escalate venue safety incidents to Team Leads and Slush Staff immediately via Operations Hub Issues.`;
      } else if (i >= 37) {
        visibility = 'STAFF_ONLY';
        collection = 'Operational Knowledge';
        title = `Staff Command & Catering Contingency #${i - 36}`;
        body = `# ${title}\n\nInternal staff protocol for re-allocating volunteers across teams during peak entrance queues.`;
      }

      await client.query(
        `INSERT INTO documents (id, event_id, collection, team_id, visibility, title)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [docId, eventId, collection, teamId, visibility, title]
      );
      await client.query(
        `INSERT INTO document_versions (id, document_id, version_number, content_markdown, published_by)
         VALUES ($1, $2, 1, $3, $4)`,
        [verId, docId, body, staffId]
      );
      await client.query('UPDATE documents SET current_version_id = $1 WHERE id = $2', [verId, docId]);
      await client.query(
        `INSERT INTO document_chunks (id, document_id, document_version_id, chunk_index, section_heading, content, embedding)
         VALUES ($1, $2, $3, 0, 'Overview', $4, $5::vector)`,
        [detUuid(`chunk:${i}:0`), docId, verId, body, detEmbeddingLiteral(`doc:${i}:0`)]
      );
    }

    // 6. Onboarding Templates & Tasks (Global + Production Team)
    const globalTplId = detUuid('onb:tpl:global');
    await client.query(
      `INSERT INTO onboarding_templates (id, event_id, team_id, name) VALUES ($1, $2, NULL, 'Core Volunteer Onboarding')`,
      [globalTplId, eventId]
    );
    const prodTplId = detUuid('onb:tpl:production');
    await client.query(
      `INSERT INTO onboarding_templates (id, event_id, team_id, name) VALUES ($1, $2, $3, 'Production Desk Orientation')`,
      [prodTplId, eventId, teamIds[0]]
    );

    const taskDefs = [
      { id: detUuid('onb:task:profile'), tpl: globalTplId, code: 'CONFIRM_DETAILS', title: 'Confirm personal details', type: 'PROFILE_CONFIRM', docIdx: null, order: 1 },
      { id: detUuid('onb:task:handbook'), tpl: globalTplId, code: 'READ_HANDBOOK', title: 'Read volunteer handbook', type: 'DOCUMENT_ACK', docIdx: 10, order: 2 },
      { id: detUuid('onb:task:avail'), tpl: globalTplId, code: 'CONFIRM_AVAIL', title: 'Confirm event availability', type: 'AVAILABILITY_CONFIRM', docIdx: null, order: 3 },
      { id: detUuid('onb:task:prod_safety'), tpl: prodTplId, code: 'PROD_SAFETY', title: 'Complete Production desk & safety orientation', type: 'SAFETY_ACK', docIdx: 20, order: 4 },
    ];
    for (const td of taskDefs) {
      await client.query(
        `INSERT INTO onboarding_tasks (id, template_id, code, title, task_type, document_id, is_required, blocks_shift_booking, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, true, true, $7)`,
        [td.id, td.tpl, td.code, td.title, td.type, td.docIdx !== null ? docIds[td.docIdx] : null, td.order]
      );
    }

    // 7. 300 Volunteers (index 0 = vol.prod, index 1 = vol.mktg)
    const volunteerIds: string[] = [];
    const onboardedVolunteerIds: string[] = [];
    for (let i = 0; i < 300; i++) {
      const teamIdx = i === 0 ? 0 : i === 1 ? 1 : i % 10;
      const email =
        i === 0 ? 'vol.prod@demo.slush.internal' :
        i === 1 ? 'vol.mktg@demo.slush.internal' :
        `volunteer.${i + 1}@demo.slush.internal`;
      const name =
        i === 0 ? 'Laura ProductionVol' :
        i === 1 ? 'Kasper MarketingVol' :
        `${FIRST_NAMES[i % FIRST_NAMES.length]} ${LAST_NAMES[(i * 3) % LAST_NAMES.length]} ${i + 1}`;
      const uid = await insertUser(`user:vol:${i}`, email, name);
      volunteerIds.push(uid);

      let status = 'ONBOARDED';
      if (i >= 240 && i < 265) status = 'ACCEPTED';
      else if (i >= 265 && i < 285) status = 'UNDER_REVIEW';
      else if (i >= 285 && i < 295) status = 'SUBMITTED';
      else if (i >= 295) status = 'WAITLISTED';

      const assignedTeam = ['ONBOARDED', 'ACCEPTED'].includes(status) ? teamIds[teamIdx] : null;
      await client.query(
        `INSERT INTO volunteer_applications (id, event_id, user_id, preferred_team_ids, preferred_roles, skills, status, assigned_team_id, reviewed_by, submitted_at, decided_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW() - interval '14 days', NOW() - interval '10 days')`,
        [detUuid(`app:${i}`), eventId, uid, [teamIds[teamIdx]], ['Event Crew'], ['English', 'Customer Service'], status, assignedTeam, teamLeadIds[teamIdx]]
      );
      await client.query(
        `INSERT INTO volunteer_application_history (id, application_id, from_status, to_status, actor_user_id, reason)
         VALUES ($1, $2, 'SUBMITTED', $3, $4, 'Seeded deterministic status')`,
        [detUuid(`apphist:${i}`), detUuid(`app:${i}`), status, teamLeadIds[teamIdx]]
      );

      if (assignedTeam) {
        await client.query(
          'INSERT INTO team_members (id, team_id, user_id, assigned_by) VALUES ($1, $2, $3, $4)',
          [detUuid(`tm:vol:${i}`), assignedTeam, uid, teamLeadIds[teamIdx]]
        );
        await client.query(
          'INSERT INTO user_role_assignments (id, user_id, role_id, event_id, team_id) VALUES ($1, $2, $3, $4, $5)',
          [detUuid(`ura:vol:${i}`), uid, roleIds.get('VOLUNTEER'), eventId, assignedTeam]
        );
        await client.query(
          `INSERT INTO volunteer_profiles (user_id, event_id, badge_code, onboarding_completed_at, tshirt_size)
           VALUES ($1, $2, $3, $4, $5)`,
          [uid, eventId, `SL27-V${String(i + 1).padStart(4, '0')}`, status === 'ONBOARDED' ? new Date('2027-11-10T12:00:00Z') : null, ['S', 'M', 'L', 'XL'][i % 4]]
        );
        await client.query(
          'INSERT INTO dietary_preferences (user_id, diet_category, allergies) VALUES ($1, $2, $3)',
          [uid, DIET_CATS[i % DIET_CATS.length], i % 11 === 0 ? ['Nuts'] : []]
        );
      }

      if (status === 'ONBOARDED') {
        onboardedVolunteerIds.push(uid);
        for (const td of taskDefs) {
          if (td.tpl === prodTplId && teamIdx !== 0) continue;
          await client.query(
            `INSERT INTO onboarding_completions (id, user_id, task_id, acknowledged_document_version_id, status, completed_at)
             VALUES ($1, $2, $3, $4, 'COMPLETED', NOW() - interval '5 days')`,
            [detUuid(`onbc:${i}:${td.code}`), uid, td.id, td.docIdx !== null ? docVersionIds[td.docIdx] : null]
          );
        }
      }
    }

    // 8. 150 Shifts & 600 Shift Assignments
    const shiftDays = ['2027-11-17', '2027-11-18', '2027-11-19'];
    const shiftWindows = [
      ['09:00:00+02:00', '12:00:00+02:00'],
      ['12:00:00+02:00', '15:00:00+02:00'],
      ['15:00:00+02:00', '18:00:00+02:00'],
    ];

    const shiftMeta: { id: string; areaIdx: number; capacity: number; booked: number; startsAt: string }[] = [];
    for (let i = 0; i < 150; i++) {
      const areaIdx = i % 25;
      const def = areaDefs[areaIdx];
      const day = shiftDays[Math.floor(i / 25) % 3];
      const win = shiftWindows[Math.floor(i / 75) % 3];
      const startsAt = `${day}T${win[0]}`;
      const endsAt = `${day}T${win[1]}`;
      const capacity = areaIdx === 0 || areaIdx === 1 || areaIdx === 2 ? 8 : 6;
      const sid = detUuid(`shift:${i}`);

      await client.query(
        `INSERT INTO shifts (id, event_id, team_id, operational_area_id, lead_user_id, title, location_detail, starts_at, ends_at, capacity, booked_count, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, 'OPEN')`,
        [sid, eventId, teamIds[def.teamIdx], areaIds[areaIdx], vleadIds[areaIdx], `${def.name} Shift`, def.loc, startsAt, endsAt, capacity]
      );
      shiftMeta.push({ id: sid, areaIdx, capacity, booked: 0, startsAt });
    }

    // Assign 600 shift bookings deterministically without exceeding capacity or creating overlaps for same user
    const userShiftSlots = new Set<string>();
    let assignedCount = 0;
    let cursor = 0;
    while (assignedCount < 600 && cursor < 5000) {
      const s = shiftMeta[cursor % shiftMeta.length];
      const volIdx = Math.floor((cursor * 7 + rng() * 13) % onboardedVolunteerIds.length);
      const uid = onboardedVolunteerIds[volIdx];
      const slotKey = `${uid}:${s.startsAt}`;
      if (s.booked < s.capacity && !userShiftSlots.has(slotKey)) {
        // Leave intentional open slots on Floor Assistance (areaIdx 2) for demo visibility
        if (!(s.areaIdx === 2 && s.booked >= 3)) {
          userShiftSlots.add(slotKey);
          s.booked += 1;
          await client.query(
            `INSERT INTO shift_assignments (id, shift_id, user_id, status, confirmed_at)
             VALUES ($1, $2, $3, 'CONFIRMED', NOW())`,
            [detUuid(`assign:${assignedCount}`), s.id, uid]
          );
          assignedCount += 1;
        }
      }
      cursor += 1;
    }
    for (const s of shiftMeta) {
      await client.query(
        `UPDATE shifts SET booked_count = $1, status = CASE WHEN $1 >= capacity THEN 'FULL' ELSE 'OPEN' END WHERE id = $2`,
        [s.booked, s.id]
      );
    }

    // 9. Meal Locations, 30 Meal Periods, Entitlements & 400 Meal Reservations
    const mealLocIds: string[] = [];
    for (const [idx, [name, zone]] of [
      ['Crew Bistro A', 'Hall 1 Mezzanine'],
      ['Crew Bistro B', 'Hall 5 North'],
      ['Central Crew Café', 'Concourse Level 2'],
    ].entries()) {
      const id = detUuid(`mloc:${idx}`);
      mealLocIds.push(id);
      await client.query('INSERT INTO meal_locations (id, event_id, name, venue_zone) VALUES ($1, $2, $3, $4)', [id, eventId, name, zone]);
    }

    for (const d of shiftDays) {
      await client.query(
        `INSERT INTO meal_entitlements (id, event_id, role_code, service_date, max_lunch_per_day, max_dinner_per_day)
         VALUES ($1, $2, 'VOLUNTEER', $3, 1, 1)`,
        [detUuid(`ment:vol:${d}`), eventId, d]
      );
    }

    const mealSlots = [
      ['LUNCH', '11:00:00+02:00', '11:30:00+02:00', 20],
      ['LUNCH', '11:30:00+02:00', '12:00:00+02:00', 25],
      ['LUNCH', '12:00:00+02:00', '12:30:00+02:00', 25],
      ['LUNCH', '12:30:00+02:00', '13:00:00+02:00', 20],
      ['DINNER', '17:00:00+02:00', '17:30:00+02:00', 20],
    ] as const;

    const mealPeriods: { id: string; capacity: number; booked: number; date: string; type: string }[] = [];
    let mpIdx = 0;
    for (const d of shiftDays) {
      for (let locIdx = 0; locIdx < 2; locIdx++) {
        for (const [mType, st, en, cap] of mealSlots) {
          const mpId = detUuid(`mperiod:${mpIdx++}`);
          await client.query(
            `INSERT INTO meal_periods (id, event_id, location_id, meal_type, service_date, starts_at, ends_at, capacity, booked_count, booking_deadline)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9)`,
            [mpId, eventId, mealLocIds[locIdx], mType, d, `${d}T${st}`, `${d}T${en}`, cap, `${d}T10:30:00+02:00`]
          );
          mealPeriods.push({ id: mpId, capacity: cap, booked: 0, date: d, type: mType });
        }
      }
    }

    const userMealKeys = new Set<string>();
    let mealBooked = 0;
    let mCursor = 0;
    while (mealBooked < 400 && mCursor < 4000) {
      const mp = mealPeriods[mCursor % mealPeriods.length];
      const uid = onboardedVolunteerIds[(mCursor * 7 + Math.floor(mCursor / 30)) % onboardedVolunteerIds.length];
      const key = `${uid}:${mp.date}:${mp.type}`;
      if (mp.booked < mp.capacity && !userMealKeys.has(key)) {
        userMealKeys.add(key);
        mp.booked += 1;
        await client.query(
          `INSERT INTO meal_reservations (id, meal_period_id, user_id, status)
           VALUES ($1, $2, $3, 'CONFIRMED')`,
          [detUuid(`mres:${mealBooked}`), mp.id, uid]
        );
        mealBooked += 1;
      }
      mCursor += 1;
    }
    for (const mp of mealPeriods) {
      await client.query('UPDATE meal_periods SET booked_count = $1 WHERE id = $2', [mp.booked, mp.id]);
    }

    // 10. 12 Volunteer Events & 250 Event Registrations
    const veIds: { id: string; cap: number; reg: number; teamRestricted: string | null }[] = [];
    for (let i = 0; i < 12; i++) {
      const veId = detUuid(`vevent:${i}`);
      const teamRestricted = i >= 6 ? teamIds[i - 6] : null;
      const cap = teamRestricted ? 40 : 50;
      const title =
        i === 0 ? 'Volunteer Welcome Evening' :
        teamRestricted ? `${TEAMS[i - 6].name} Team Orientation & Mixer` :
        `Volunteer Community Gathering #${i + 1}`;
      await client.query(
        `INSERT INTO volunteer_events (id, event_id, title, category, location, starts_at, ends_at, capacity, registered_count, registration_deadline, created_by)
         VALUES ($1, $2, $3, $4, 'Messukeskus Helsinki', '2027-11-17T18:00:00+02:00', '2027-11-17T20:00:00+02:00', $5, 0, '2027-11-17T16:00:00+02:00', $6)`,
        [veId, eventId, title, teamRestricted ? 'TRAINING' : 'COMMUNITY', cap, staffId]
      );
      if (teamRestricted) {
        await client.query(
          `INSERT INTO event_eligibility (id, volunteer_event_id, team_id, min_application_status)
           VALUES ($1, $2, $3, 'ACCEPTED')`,
          [detUuid(`veel:${i}`), veId, teamRestricted]
        );
      }
      veIds.push({ id: veId, cap, reg: 0, teamRestricted });
    }

    const evRegSet = new Set<string>();
    let evRegCount = 0;
    let evCursor = 0;
    while (evRegCount < 250 && evCursor < 3000) {
      const ve = veIds[evCursor % 6]; // Open events for broad distribution
      const uid = onboardedVolunteerIds[(evCursor * 7 + Math.floor(evCursor / 6)) % onboardedVolunteerIds.length];
      const key = `${ve.id}:${uid}`;
      if (ve.reg < ve.cap && !evRegSet.has(key)) {
        evRegSet.add(key);
        ve.reg += 1;
        await client.query(
          `INSERT INTO event_registrations (id, volunteer_event_id, user_id, status)
           VALUES ($1, $2, $3, 'REGISTERED')`,
          [detUuid(`evereg:${evRegCount}`), ve.id, uid]
        );
        evRegCount += 1;
      }
      evCursor += 1;
    }
    for (const ve of veIds) {
      await client.query('UPDATE volunteer_events SET registered_count = $1 WHERE id = $2', [ve.reg, ve.id]);
    }

    // 11. 50 Announcements
    const channels = ['GLOBAL', 'TEAM', 'LEAD', 'SHIFT', 'EVENT', 'EMERGENCY'] as const;
    for (let i = 0; i < 50; i++) {
      const ch = channels[i % channels.length];
      const priority = ch === 'EMERGENCY' ? 'URGENT' : i % 4 === 0 ? 'HIGH' : 'NORMAL';
      await client.query(
        `INSERT INTO announcements (id, event_id, channel_type, target_team_id, priority, requires_acknowledgement, title, body, published_by, published_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW() - ($10 || ' hours')::interval)`,
        [
          detUuid(`ann:${i}`),
          eventId,
          ch,
          ch === 'TEAM' ? teamIds[i % 10] : null,
          priority,
          ch === 'EMERGENCY',
          `[${ch}] Operational Update #${i + 1}`,
          `Synthetic operational notice #${i + 1} for ${ch} channel verification.`,
          staffId,
          String(i),
        ]
      );
    }

    // 12. Synthetic Public Catalog (Sessions, Speakers, Companies)
    for (let i = 0; i < 12; i++) {
      await client.query(
        `INSERT INTO public_sessions (id, event_id, title, stage_name, track, description, starts_at, ends_at)
         VALUES ($1, $2, $3, $4, $5, $6, '2027-11-18T10:00:00+02:00', '2027-11-18T10:45:00+02:00')`,
        [
          detUuid(`psess:${i}`),
          eventId,
          `Building AI-Native Infrastructure #${i + 1}`,
          ['Founder Stage', 'Builder Stage', 'Horizon Stage'][i % 3],
          ['AI & Deep Tech', 'Venture & Scaling', 'Climate'][i % 3],
          'Synthetic public conference session for Slush 2027 Attendee & MCP discovery.',
        ]
      );
      await client.query(
        `INSERT INTO speakers (id, event_id, full_name, role_title, company_name, topics)
         VALUES ($1, $2, $3, 'CTO', $4, ARRAY['AI', 'Infrastructure'])`,
        [detUuid(`spk:${i}`), eventId, `${FIRST_NAMES[i % FIRST_NAMES.length]} Speaker ${i + 1}`, `Nordic Tech ${i + 1}`]
      );
      await client.query(
        `INSERT INTO companies (id, event_id, name, category, stage, country, booth_location, description)
         VALUES ($1, $2, $3, 'AI & Developer Tools', 'Seed', 'Finland', $4, 'Synthetic startup showcase entry.')`,
        [detUuid(`comp:${i}`), eventId, `Aurora Systems ${i + 1}`, `Booth 6A-${i + 1}`]
      );
    }

    await client.query('COMMIT');
    console.log('[seed] Completed successfully:');
    console.log('       - 1 event, 10 teams, 25 operational areas');
    console.log('       - 10 Team Leads, 30 Volunteer Leads, 300 Volunteers + 4 demo staff/admin/attendee/auditor accounts');
    console.log(`       - 150 shifts (${assignedCount} assignments), 30 meal periods (${mealBooked} reservations), 12 volunteer events (${evRegCount} registrations)`);
    console.log('       - 40 knowledge docs + pgvector chunks, 50 announcements, 12 public sessions/speakers/companies');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runSeed().catch((err) => {
    console.error('[seed] Failed:', err);
    process.exit(1);
  });
}
