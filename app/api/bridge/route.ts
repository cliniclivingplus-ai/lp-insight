import { query, json } from '../../../lib/turso';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const DEFAULT_BRIDGE_SECRET = 'clp-clinical-bridge-2026';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-clp-bridge-secret',
    'Cache-Control': 'no-store',
  };
}

function authorizedBridge(request: Request): boolean {
  const expected = (process.env.CLP_BRIDGE_SECRET || DEFAULT_BRIDGE_SECRET).trim();
  const provided = (request.headers.get('x-clp-bridge-secret') || '').trim();
  return !!(provided && provided === expected);
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function GET(request: Request) {
  if (!authorizedBridge(request)) {
    return Response.json({ error: 'Unauthorized bridge request' }, { status: 401, headers: corsHeaders() });
  }
  return Response.json({ status: 'ok', service: 'LP Insight Clinical Bridge' }, { headers: corsHeaders() });
}

export async function POST(request: Request) {
  if (!authorizedBridge(request)) {
    return Response.json({ error: 'Unauthorized bridge request' }, { status: 401, headers: corsHeaders() });
  }

  try {
    const body = await request.json();
    const rawQuery = String(body?.query || '').trim();
    const collections = Array.isArray(body?.collections) ? body.collections.filter((c: unknown) => typeof c === 'string') : [];
    const limit = Math.min(Math.max(Number(body?.limit) || 12, 3), 24);

    if (!rawQuery) {
      return Response.json({ error: 'query is required' }, { status: 400, headers: corsHeaders() });
    }

    const stop = new Set(
      'what how does do is are the a an of for in to and with from about say says can my library knowledge tell me find passages client patient report'.split(' ')
    );
    const terms = [...new Set((rawQuery.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((t) => t.length > 2 && !stop.has(t)))].slice(0, 18);

    if (!terms.length) {
      return Response.json({ citations: [] }, { headers: corsHeaders() });
    }

    const matchExpr = terms.map((t) => `"${t}"`).join(' OR ');
    let sql =
      'SELECT c.id, c.document_id, c.heading, c.page, c.start_line, c.end_line, c.content, d.title, d.path, d.source_url, d.collection, bm25(lp_search) AS rank ' +
      'FROM lp_search ' +
      'JOIN lp_chunks c ON c.id = lp_search.rowid ' +
      'JOIN lp_documents d ON d.id = c.document_id AND d.version = c.document_version ' +
      'WHERE lp_search MATCH ?';
    const args: unknown[] = [matchExpr];

    if (collections.length > 0) {
      sql += ` AND d.collection IN (${collections.map(() => '?').join(',')})`;
      args.push(...collections);
    }

    sql += ' ORDER BY rank LIMIT 50';
    const rows = await query(sql, args);

    const citations = rows
      .map((c: any) => {
        const text = `${c.title || ''} ${c.heading || ''} ${c.content || ''}`.toLowerCase();
        const hitCount = terms.filter((t) => text.includes(t)).length;
        return { ...c, hitCount };
      })
      .sort((a: any, b: any) => b.hitCount - a.hitCount || a.rank - b.rank)
      .slice(0, limit)
      .map((c: any) => ({
        chunkId: c.id,
        documentId: c.document_id,
        title: c.title,
        collection: c.collection,
        heading: c.heading,
        page: c.page,
        startLine: c.start_line,
        endLine: c.end_line,
        sourceUrl: c.source_url,
        content: String(c.content || '').slice(0, 1400),
        deepLinkChunkPath: `/?chunk=${encodeURIComponent(String(c.id))}`,
        deepLinkDocPath: `/?doc=${encodeURIComponent(String(c.document_id))}&page=1`,
      }));

    return Response.json(
      {
        citations,
        askDeepLinkPath: `/?q=${encodeURIComponent(rawQuery)}`,
      },
      { headers: corsHeaders() }
    );
  } catch (err: any) {
    return Response.json(
      { error: err?.message || 'LP Insight bridge query failed' },
      { status: 503, headers: corsHeaders() }
    );
  }
}
