const { neon } = require('@neondatabase/serverless');
const { createHash, timingSafeEqual } = require('crypto');
const EDIT_PASS_HASH = process.env.KPI_EDIT_PASSKEY ? createHash('sha256').update(process.env.KPI_EDIT_PASSKEY).digest() : null;
function validEditKey(value) {if (!EDIT_PASS_HASH) return false; const hash=createHash('sha256').update(String(value||'')).digest();return timingSafeEqual(hash,EDIT_PASS_HASH);}

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'POST' && req.body?.action === 'verify') {
      return res.status(validEditKey(req.body?.editKey) ? 200 : 403).json({ok:validEditKey(req.body?.editKey)});
    }
    if (req.method === 'POST' && !validEditKey(req.body?.editKey)) {
      return res.status(403).json({error:'Edit access required. Unlock with the correct passkey.'});
    }
    if (!process.env.SOCKPI_DATABASE_URL) {
      return res.status(500).json({
        error: 'Database is not configured'
      });
    }

    const sql = neon(process.env.SOCKPI_DATABASE_URL);

    // Create shared KPI table automatically
    await sql`
      CREATE TABLE IF NOT EXISTS kpi_dashboard_state (
        id INTEGER PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by TEXT
      )
    `;

    const intake = String(req.method === 'GET' ? (req.query?.intake || 'sep') : (req.body?.intake || 'sep'));
    if (!['sep','jan'].includes(intake)) return res.status(400).json({error:'Invalid intake'});
    const rowId = intake === 'jan' ? 2 : 1;

    // Load the latest shared KPI data
    if (req.method === 'GET') {
      const rows = await sql`
        SELECT data, updated_at, updated_by
        FROM kpi_dashboard_state
        WHERE id = ${rowId}
      `;

      return res.status(200).json(
        rows.length ? rows[0] : { data: null }
      );
    }

    // Save KPI data
    if (req.method === 'POST') {
      const body =
        typeof req.body === 'string'
          ? JSON.parse(req.body)
          : req.body;

      if (!body || !body.data || typeof body.data !== 'object') {
        return res.status(400).json({
          error: 'Invalid KPI data'
        });
      }

      const isJanuaryPatch = intake === 'jan' && body.patch === true;
      const data = JSON.stringify(body.data);

      const updatedBy = String(
        body.updatedBy ||
        body.data.preparedBy ||
        'Admissions Team'
      ).slice(0, 120);

      if (isJanuaryPatch) {
        // Merge only the January fields edited by this browser. The JSONB
        // concatenation is atomic, so simultaneous edits to other fields survive.
        const rows = await sql`
          INSERT INTO kpi_dashboard_state (id, data, updated_at, updated_by)
          VALUES (${rowId}, ${data}::jsonb, NOW(), ${updatedBy})
          ON CONFLICT (id) DO UPDATE SET
            data = kpi_dashboard_state.data || EXCLUDED.data,
            updated_at = NOW(),
            updated_by = EXCLUDED.updated_by
          RETURNING updated_at, updated_by, data
        `;
        return res.status(200).json({ ok: true, ...rows[0] });
      }

      const rows = await sql`
        INSERT INTO kpi_dashboard_state
          (id, data, updated_at, updated_by)
        VALUES
          (${rowId}, ${data}::jsonb, NOW(), ${updatedBy})

        ON CONFLICT (id)
        DO UPDATE SET
          data = EXCLUDED.data,
          updated_at = NOW(),
          updated_by = EXCLUDED.updated_by

        RETURNING updated_at, updated_by
      `;

      return res.status(200).json({
        ok: true,
        ...rows[0]
      });
    }

    res.setHeader('Allow', 'GET, POST');

    return res.status(405).json({
      error: 'Method not allowed'
    });

  } catch (error) {
    console.error('KPI API error:', error);

    return res.status(500).json({
      error: error.message || 'Database error'
    });
  }
};
