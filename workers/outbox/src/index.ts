import pg from 'pg';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
});

async function pollOutboxBatch(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<{ id: string; event_type: string }>(
      `SELECT id, event_type
       FROM outbox_events
       WHERE status = 'PENDING' AND next_attempt_at <= NOW()
       ORDER BY created_at ASC
       LIMIT 25
       FOR UPDATE SKIP LOCKED`
    );

    for (const row of res.rows) {
      await client.query(
        `UPDATE outbox_events
         SET status = 'DELIVERED', processed_at = NOW()
         WHERE id = $1`,
        [row.id]
      );
      console.log(`[outbox] Delivered event ${row.id} (${row.event_type})`);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[outbox] Poll error:', err);
  } finally {
    client.release();
  }
}

console.log('[outbox] Worker started; polling every 5s...');
setInterval(() => {
  void pollOutboxBatch();
}, 5000);
