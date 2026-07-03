/* Tatami SQL — reveal-answer Worker (Phase 4)
 *
 * A small Cloudflare Worker that generates a personalized, AI-written
 * explanation of what went wrong in a learner's SQL attempt on a
 * Black-belt-and-above exercise. The Anthropic API key is held server-side
 * as the `ANTHROPIC_API_KEY` secret and is never sent to the browser.
 *
 * Bindings (see wrangler.toml):
 *   - ANTHROPIC_API_KEY : secret  (wrangler secret put ANTHROPIC_API_KEY)
 *   - RATE_LIMIT        : KV namespace (per-IP daily counter)
 *   - ALLOWED_ORIGIN    : var  (CORS origin; "*" or your Pages URL)
 */
'use strict';

const MODEL = 'claude-sonnet-5';
const DAILY_CAP = 25;            // reveals per IP per UTC day (server-enforced)
const MAX_SQL = 4000;            // reject absurdly large payloads early
const RL_TTL = 60 * 60 * 48;     // KV counter lives 48h then self-expires

const SYSTEM_PROMPT =
  'You are a warm, concise SQL coach inside "Tatami SQL", a game that teaches SQL ' +
  'using a Brazilian jiu-jitsu dojo dataset. A learner is stuck on an advanced ' +
  'exercise and has asked to reveal the answer. You are given the task, the correct ' +
  'query, the learner\'s own submitted query, the table schema, and sample result ' +
  'rows from both queries.\n\n' +
  'Explain what likely went wrong in THEIR specific query and how to think about the ' +
  'fix. Reference their actual query — the exact clause, join, or function that caused ' +
  'the mismatch — rather than giving a generic lesson. The app already shows the correct ' +
  'SQL separately, so do not just restate it; focus on the reasoning gap. Be encouraging ' +
  'and direct. 2-4 short sentences, plain prose (no markdown headers or code fences; ' +
  'you may name SQL keywords inline). If their query failed to run, explain the error plainly.';

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}
function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status: status,
    headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
  });
}

function rowsToText(rs, cap) {
  if (!rs || !Array.isArray(rs.rows)) return '(query did not run)';
  if (!rs.rows.length) return '(0 rows)';
  const cols = (rs.columns || []).join(' | ');
  const body = rs.rows.slice(0, cap || 8).map(function (r) {
    return r.map(function (v) { return v === null ? 'NULL' : String(v); }).join(' | ');
  }).join('\n');
  const more = rs.rows.length > (cap || 8) ? '\n… (' + (rs.rows.length - (cap || 8)) + ' more rows)' : '';
  return cols + '\n' + body + more;
}

export default {
  async fetch(request, env, ctx) {
    const origin = (env && env.ALLOWED_ORIGIN) || '*';
    const H = cors(origin);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: H });
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, H);

    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, H); }

    const question = String((body && body.question) || '').slice(0, 2000);
    const correctSql = String((body && body.correctSql) || '').slice(0, MAX_SQL);
    const userSql = String((body && body.userSql) || '').slice(0, MAX_SQL);
    const schema = String((body && body.schema) || '').slice(0, 2000);
    const correct = (body && body.correct) || null;
    const user = (body && body.user) || null;

    if (!question || !correctSql || !userSql) {
      return json({ error: 'missing_fields', message: 'question, correctSql and userSql are required.' }, 400, H);
    }

    // ---- Server-side daily rate limit (per IP, bypass-resistant) ----
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const day = new Date().toISOString().slice(0, 10); // UTC day
    const rlKey = 'rl:' + ip + ':' + day;
    let used = 0;
    if (env && env.RATE_LIMIT) {
      const cur = await env.RATE_LIMIT.get(rlKey);
      used = cur ? (parseInt(cur, 10) || 0) : 0;
      if (used >= DAILY_CAP) {
        return json({ error: 'rate_limited', message: 'Daily reveal limit reached — try again tomorrow.', remaining: 0 }, 429, H);
      }
    }

    // ---- Build the Claude request ----
    const userContent =
      'TASK:\n' + question + '\n\n' +
      'SCHEMA:\n' + (schema || '(not provided)') + '\n\n' +
      'CORRECT QUERY:\n' + correctSql + '\n\n' +
      'CORRECT RESULT (sample):\n' + rowsToText(correct, 8) + '\n\n' +
      "LEARNER'S QUERY:\n" + userSql + '\n\n' +
      "LEARNER'S RESULT (sample):\n" + rowsToText(user, 8);

    let apiResp;
    try {
      apiResp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 1024,
          thinking: { type: 'disabled' },
          output_config: { effort: 'low' },
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content: userContent }],
        }),
      });
    } catch (e) {
      return json({ error: 'upstream_unreachable' }, 502, H);
    }

    if (!apiResp.ok) {
      // Don't leak upstream error bodies to the client.
      return json({ error: 'upstream_error', status: apiResp.status }, 502, H);
    }

    let data;
    try { data = await apiResp.json(); } catch (e) { return json({ error: 'upstream_parse' }, 502, H); }

    const text = (data && Array.isArray(data.content) ? data.content : [])
      .filter(function (b) { return b && b.type === 'text'; })
      .map(function (b) { return b.text; })
      .join('\n')
      .trim();

    if (!text) return json({ error: 'empty_response' }, 502, H);

    // Count only successful reveals; write is fire-and-forget.
    if (env && env.RATE_LIMIT) {
      ctx.waitUntil(env.RATE_LIMIT.put(rlKey, String(used + 1), { expirationTtl: RL_TTL }));
    }

    return json({ explanation: text, remaining: Math.max(0, DAILY_CAP - (used + 1)) }, 200, H);
  },
};
