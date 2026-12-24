// @ts-nocheck -- Supabase Edge Functions run in Deno, outside the app's Bun tsconfig.
//
// 「개발자에게 로그 보내기」 (2026-11-22): a device's redacted recent logs land in portmgr_voc_logs. Same rules as
// submit-voc — installation id hashed and dropped, daily limit and block list in the database — with a larger body.
// The client already redacted what the person previewed; token shapes are removed again here.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
});

const MAX_BODY_BYTES = 1_600_000;
const MAX_CONTENT_CHARS = 400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

const scrub = (value: string) => value
  .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[private key]')
  .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/g, '[jwt]')
  .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '[redacted]')
  .replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat|xox[abprs]|sbp|sb_secret|sb_publishable)_[A-Za-z0-9_-]{10,}/g, '[redacted]')
  .replace(/\b(authorization)\s*[:=]\s*(bearer|basic|token)?\s*[^\s,;"']+/gi, '$1: [redacted]');

const sha256 = async (value: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
};

const sections = (raw: unknown) => Array.isArray(raw)
  ? raw.slice(0, 12).map(item => {
      const source = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return {
        name: text(source.name, 80),
        chars: Math.max(0, Math.min(MAX_CONTENT_CHARS, Math.round(Number(source.chars) || 0))),
        truncated: source.truncated === true,
      };
    }).filter(item => item.name)
  : [];

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return json({ error: 'payload_too_large' }, 413);

  let raw: string;
  try { raw = await req.text(); } catch { return json({ error: 'invalid_body' }, 400); }
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return json({ error: 'payload_too_large' }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return json({ error: 'invalid_json' }, 400); }

  const installationId = text(body.installationId, 64);
  if (!UUID.test(installationId)) return json({ error: 'invalid_installation' }, 400);
  const record = body.record && typeof body.record === 'object' && !Array.isArray(body.record)
    ? body.record as Record<string, unknown> : {};
  const id = text(record.id, 64);
  if (!UUID.test(id)) return json({ error: 'invalid_id' }, 400);
  const platform = ['mac', 'windows', 'ios', 'web'].includes(String(record.platform)) ? String(record.platform) : '';
  if (!platform) return json({ error: 'invalid_platform' }, 400);
  const content = typeof record.content === 'string' ? record.content : '';
  if (!content.trim() || content.length > MAX_CONTENT_CHARS) return json({ error: 'invalid_content' }, 400);
  // The hash the person's device computed over what they previewed: a cut-off body is refused, not stored.
  if (text(record.sha256, 64).toLowerCase() !== await sha256(content)) return json({ error: 'hash_mismatch' }, 400);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('PORTMGR_SERVICE_SECRET_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) return json({ error: 'receiver_not_configured' }, 503);

  const stored = scrub(content);
  const rpc = await fetch(`${supabaseUrl}/rest/v1/rpc/portmgr_submit_voc_log`, {
    method: 'POST',
    headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      p_id: id,
      p_device_hash: await sha256(installationId),
      p_platform: platform,
      p_app_version: text(record.appVersion, 100),
      p_os_version: text(record.osVersion, 100),
      p_note: scrub(text(record.note, 2_000)),
      p_sections: sections(record.sections),
      p_content: stored,
      p_content_sha256: await sha256(stored),
    }),
  });
  const result = await rpc.json().catch(() => null);
  if (!rpc.ok) return json({ error: 'storage_failed' }, 503);
  const row = Array.isArray(result) ? result[0] : result;
  if (!row?.accepted) {
    const rawReason = String(row?.reason ?? 'rate_limited');
    const reason = ['disabled', 'voc_blocked', 'app_blocked'].includes(rawReason) ? rawReason : 'rate_limited';
    return json({ accepted: false, reason, dailyLimit: Number(row?.daily_limit ?? 10), remaining: 0 },
      reason === 'rate_limited' ? 429 : reason === 'disabled' ? 503 : 403);
  }
  return json({
    accepted: true,
    id,
    duplicate: row.reason === 'duplicate',
    dailyLimit: Number(row.daily_limit ?? 10),
    remaining: Number(row.remaining ?? 0),
  }, 201);
});
