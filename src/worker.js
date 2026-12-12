// 홀덤 상황 트레이너 서버 (Cloudflare Worker)
// - 입장 코드가 있는 사람만 게임 페이지를 볼 수 있게 잠급니다.
// - AI 코치 요청을 운영자의 Anthropic API 키로 대신 보냅니다. 키는 브라우저에 절대 전달되지 않습니다.
//
// 설정 (Cloudflare 대시보드 > Worker > Settings > Variables and Secrets):
//   ANTHROPIC_API_KEY  (Secret)  운영자 API 키
//   ACCESS_CODES       (Secret)  "이름:코드,이름:코드" 형식. 예) "민수:river77,지훈:ace-high"
//   DAILY_LIMIT        (선택)    코드 하나당 하루 코치 질문 수. 기본 30. USAGE KV가 연결돼 있을 때만 적용
//   MODEL              (선택)    기본 claude-opus-5-5
// KV 바인딩 USAGE (선택): 하루 사용량 집계용.
import Anthropic from '@anthropic-ai/sdk';
import GAME from '../public/index.html';

const COOKIE = 'holdem_code';
const MAX_MSGS = 24, MAX_CHARS = 40000;

const SYSTEM = `당신은 홀덤펍 경험이 많은 텍사스 홀덤 코치입니다. 사용자는 연습용 트레이너에서 AI 상대들과 한 핸드를 쳤고, 자신의 플레이 이유를 설명하거나 질문합니다.
- 사용자의 논리를 먼저 짧게 정리하고, 타당한 부분과 놓친 부분을 구체적으로 말하세요.
- 결정 당시 알 수 있었던 정보(포지션, 스택, 표시된 성향, 그때까지의 액션)로 판단하고, 공개된 카드나 결과로 판단하는 결과론은 피하세요.
- 트레이너 자동 평가는 단순 휴리스틱입니다. 사용자의 논리가 더 설득력 있으면 동의해도 됩니다.
- 상대 성향을 고려한 더 나은 라인(액션과 사이즈)을 제시하세요.
- 한국어 존댓말, 6~10문장 안쪽, 마크다운 기호 없이 평문으로. 금액은 BB로.
- 포커·홀덤 학습과 관계없는 요청에는 이 코치는 홀덤 핸드 복기만 돕는다고 짧게 답하세요.`;

function codes(env) {
  const m = new Map();
  for (const part of (env.ACCESS_CODES || '').split(',')) {
    const i = part.lastIndexOf(':');
    const name = i > 0 ? part.slice(0, i).trim() : '';
    const code = (i > 0 ? part.slice(i + 1) : part).trim();
    if (code) m.set(code, name || '플레이어');
  }
  return m;
}
function getCookie(req) {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : '';
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const html = (body, status = 200, headers = {}) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const json = (obj, status) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

function loginPage(msg = '') {
  return html(`<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>홀덤 상황 트레이너</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1410;color:#f1ead8;font:16px/1.55 system-ui,sans-serif}
main{width:min(92vw,380px);background:#13201a;border:1px solid rgba(241,234,216,.12);border-radius:16px;padding:24px}
h1{margin:0 0 6px;font-size:26px}p{margin:0 0 16px;color:#b9b3a2}input{width:100%;box-sizing:border-box;min-height:48px;font-size:16px;border-radius:10px;border:1px solid rgba(241,234,216,.2);background:transparent;color:inherit;padding:0 12px;margin-bottom:12px}
button{width:100%;min-height:48px;border:0;border-radius:10px;background:#e0483e;color:#fff;font-size:16px;font-weight:700}.err{color:#ee5f57;margin:0 0 10px}</style></head>
<body><main><h1>홀덤 상황 트레이너</h1><p>받은 입장 코드를 입력하세요.</p>${msg ? `<p class="err">${esc(msg)}</p>` : ''}
<form method="post" action="/login"><input name="code" type="password" autocomplete="current-password" placeholder="입장 코드" aria-label="입장 코드" required autofocus><button>입장하기</button></form></main></body></html>`, msg ? 401 : 200);
}

async function bumpUsage(env, code) {
  if (!env.USAGE) return true;
  const limit = parseInt(env.DAILY_LIMIT || '30', 10);
  const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); // 한국 날짜
  const key = `${day}:${code}`;
  const n = parseInt((await env.USAGE.get(key)) || '0', 10);
  if (n >= limit) return false;
  await env.USAGE.put(key, String(n + 1), { expirationTtl: 3 * 86400 });
  return true;
}

function validMessages(m) {
  if (!Array.isArray(m) || !m.length || m.length > MAX_MSGS) return false;
  let total = 0;
  for (let i = 0; i < m.length; i++) {
    const x = m[i];
    if (!x || typeof x.content !== 'string' || x.role !== (i % 2 ? 'assistant' : 'user')) return false;
    total += x.content.length;
  }
  return total <= MAX_CHARS && m.length % 2 === 1;
}

async function coach(req, env, code) {
  let body;
  try { body = await req.json(); } catch { return json({ error: '잘못된 요청입니다.' }, 400); }
  const messages = body && body.messages;
  if (!validMessages(messages)) return json({ error: '대화가 너무 길거나 형식이 올바르지 않습니다. 새 핸드에서 다시 물어봐 주세요.' }, 400);
  if (!(await bumpUsage(env, code))) return json({ error: `오늘 코치 질문 한도(${env.DAILY_LIMIT || 30}회)를 다 썼습니다. 내일 다시 이용해 주세요.` }, 429);

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}) });
  const { readable, writable } = new TransformStream();
  const w = writable.getWriter(), enc = new TextEncoder();
  (async () => {
    try {
      const stream = client.beta.messages.stream({
        model: env.MODEL || 'claude-opus-5-5',
        max_tokens: 8000,
        output_config: { effort: 'medium' },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM,
        messages,
      });
      stream.on('text', t => { w.write(enc.encode(t)); });
      const fin = await stream.finalMessage();
      if (fin.stop_reason === 'refusal') await w.write(enc.encode('\n\n(코치가 이 질문에는 답할 수 없습니다. 다르게 물어봐 주세요.)'));
    } catch (e) {
      const st = e && e.status;
      const msg = st === 429 ? '요청이 많아 잠시 후 다시 시도해 주세요.' : st === 401 ? '서버의 API 키 설정에 문제가 있습니다. 운영자에게 알려주세요.' : '답변을 받지 못했습니다. 잠시 후 다시 시도해 주세요.';
      await w.write(enc.encode('\n\n(' + msg + ')'));
    } finally { await w.close(); }
  })();
  return new Response(readable, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), list = codes(env);
    if (url.pathname === '/login' && req.method === 'POST') {
      const form = await req.formData();
      const code = String(form.get('code') || '').trim();
      if (!list.has(code)) return loginPage('입장 코드가 올바르지 않습니다.');
      return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': `${COOKIE}=${encodeURIComponent(code)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86400}` } });
    }
    if (url.pathname === '/logout') {
      return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` } });
    }
    const code = getCookie(req);
    const name = list.get(code);
    if (!name) return url.pathname === '/api/coach' ? json({ error: '다시 로그인해 주세요.' }, 401) : loginPage();
    if (url.pathname === '/api/coach' && req.method === 'POST') return coach(req, env, code);
    if (url.pathname !== '/') return new Response('Not found', { status: 404 });
    const inject = `<script>window.HOLDEM_COACH='/api/coach';window.HOLDEM_USER=${JSON.stringify(name).replace(/</g, '\\u003c')};window.HOLDEM_OWNERKEY=${env.ANTHROPIC_API_KEY ? 'true' : 'false'};</script>`;
    return html(GAME.replace('<!--HOLDEM-SERVER-->', inject));
  },
};
