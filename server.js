// Amigo secreto da família Nogue: serve a página e a API, com o sorteio guardado no Postgres.
// Variáveis de ambiente:
//   DATABASE_URL    conexão do Postgres (obrigatória)
//   JUDGE_PASSWORD  senha do juiz para criar sorteios e ver o resultado (obrigatória)
//   PORT            porta HTTP (padrão 3000)
//   DATABASE_SSL    "true" para conectar com SSL (padrão: sem SSL, como na rede interna do Coolify)

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');

const PORT = Number(process.env.PORT) || 3000;
const JUDGE_PASSWORD = process.env.JUDGE_PASSWORD || '';
if (!process.env.DATABASE_URL) { console.error('Falta a variável DATABASE_URL'); process.exit(1); }
if (!JUDGE_PASSWORD) { console.error('Falta a variável JUDGE_PASSWORD'); process.exit(1); }

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
});

async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS santa_draws (
      id          text PRIMARY KEY,
      created_at  timestamptz NOT NULL DEFAULT now(),
      archived_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS santa_participants (
      id          serial PRIMARY KEY,
      draw_id     text NOT NULL REFERENCES santa_draws(id) ON DELETE CASCADE,
      position    int  NOT NULL,
      name        text NOT NULL,
      phone       text NOT NULL DEFAULT '',
      code        text NOT NULL UNIQUE,
      target_id   int  REFERENCES santa_participants(id),
      sent_at     timestamptz,
      opened_at   timestamptz,
      revealed_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS santa_participants_draw ON santa_participants(draw_id);
  `);
}

/* ---------- sorteio ---------- */
function derangement(n) { // permutação sem ninguém tirando a si mesmo, uniforme (rejeição)
  for (;;) {
    const p = [...Array(n).keys()];
    for (let i = n - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [p[i], p[j]] = [p[j], p[i]]; }
    if (p.every((v, i) => v !== i)) return p;
  }
}
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789'; // sem letras parecidas (0/o, 1/l/i)
const newCode = (len = 10) => Array.from({ length: len }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join('');
const newDrawId = () => crypto.randomBytes(3).toString('hex').toUpperCase();

/* ---------- http ---------- */
function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function readJson(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 100_000) throw Object.assign(new Error('Corpo grande demais'), { status: 413 }); chunks.push(c); }
  try { return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; }
  catch { throw Object.assign(new Error('JSON inválido'), { status: 400 }); }
}
function isJudge(req) {
  const given = Buffer.from(String(req.headers['x-judge-key'] || ''));
  const want = Buffer.from(JUDGE_PASSWORD);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}
// limite simples contra quem tenta adivinhar senha ou códigos
const hits = new Map();
function limited(req, key, max) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const k = key + ':' + ip, now = Date.now(), h = hits.get(k) || { n: 0, t: now };
  if (now - h.t > 60_000) { h.n = 0; h.t = now; }
  h.n++; hits.set(k, h);
  return h.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (now - h.t > 60_000) hits.delete(k); }, 60_000).unref();

async function currentDraw() {
  const { rows } = await pool.query('SELECT * FROM santa_draws WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 1');
  return rows[0] || null;
}
async function drawPayload(draw, withPairs) {
  const { rows } = await pool.query(
    `SELECT p.*, t.name AS target_name FROM santa_participants p
       LEFT JOIN santa_participants t ON t.id = p.target_id
      WHERE p.draw_id = $1 ORDER BY p.position`, [draw.id]);
  return {
    id: draw.id,
    createdAt: draw.created_at,
    people: rows.map(r => ({
      id: r.id, name: r.name, phone: r.phone, code: r.code,
      sentAt: r.sent_at, openedAt: r.opened_at, revealedAt: r.revealed_at,
      ...(withPairs ? { target: r.target_name } : {}),
    })),
  };
}

async function api(req, res, url) {
  const p = url.pathname, m = req.method;

  // --- link individual: só o código, o resultado fica no servidor ---
  let r = /^\/api\/r\/([a-z0-9]{6,20})(\/reveal)?$/.exec(p);
  if (r) {
    if (limited(req, 'code', 60)) return send(res, 429, { error: 'Muitas tentativas. Espere um minuto.' });
    const reveal = !!r[2];
    if (reveal && m !== 'POST') return send(res, 405, { error: 'Use POST' });
    if (!reveal && m !== 'GET') return send(res, 405, { error: 'Use GET' });
    const { rows } = await pool.query(
      `UPDATE santa_participants SET opened_at = COALESCE(opened_at, now())
                                   ${reveal ? ', revealed_at = COALESCE(revealed_at, now())' : ''}
        WHERE code = $1 AND draw_id IN (SELECT id FROM santa_draws WHERE archived_at IS NULL)
        RETURNING id, name, target_id, draw_id`, [r[1]]);
    if (!rows[0]) return send(res, 404, { error: 'Link não encontrado. Confira com o juiz.' });
    if (!reveal) return send(res, 200, { name: rows[0].name });
    const t = await pool.query('SELECT name FROM santa_participants WHERE id = $1', [rows[0].target_id]);
    return send(res, 200, { name: rows[0].name, friend: t.rows[0].name });
  }

  // --- daqui em diante, só o juiz ---
  if (!p.startsWith('/api/judge/')) return send(res, 404, { error: 'Não encontrado' });
  if (limited(req, 'judge', 120)) return send(res, 429, { error: 'Muitas tentativas. Espere um minuto.' });
  if (!isJudge(req)) return send(res, 401, { error: 'Senha do juiz incorreta' });

  if (p === '/api/judge/login' && m === 'POST') return send(res, 200, { ok: true });

  if (p === '/api/judge/draw' && m === 'GET') { // situação atual, sem revelar os pares
    const d = await currentDraw();
    return send(res, 200, { draw: d ? await drawPayload(d, false) : null });
  }
  if (p === '/api/judge/audit' && m === 'GET') { // resultado completo
    const d = await currentDraw();
    return send(res, 200, { draw: d ? await drawPayload(d, true) : null });
  }
  if (p === '/api/judge/draw' && m === 'POST') { // novo sorteio (arquiva o anterior)
    const body = await readJson(req);
    const people = Array.isArray(body.people) ? body.people : [];
    const list = people.map(x => ({ name: String(x.name || '').trim().replace(/\s+/g, ' ').slice(0, 80), phone: String(x.phone || '').replace(/\D/g, '').slice(0, 20) })).filter(x => x.name);
    if (list.length < 3) return send(res, 400, { error: 'Coloque pelo menos 3 pessoas.' });
    if (list.length > 200) return send(res, 400, { error: 'Pessoas demais.' });
    if (new Set(list.map(x => x.name.toLowerCase())).size !== list.length) return send(res, 400, { error: 'Há nomes repetidos.' });
    // ordem de revelação embaralhada
    for (let i = list.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [list[i], list[j]] = [list[j], list[i]]; }
    const to = derangement(list.length), id = newDrawId();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE santa_draws SET archived_at = now() WHERE archived_at IS NULL');
      await client.query('INSERT INTO santa_draws (id) VALUES ($1)', [id]);
      const ids = [];
      for (let i = 0; i < list.length; i++) {
        const q = await client.query('INSERT INTO santa_participants (draw_id, position, name, phone, code) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [id, i, list[i].name, list[i].phone, newCode()]);
        ids.push(q.rows[0].id);
      }
      for (let i = 0; i < list.length; i++) await client.query('UPDATE santa_participants SET target_id = $1 WHERE id = $2', [ids[to[i]], ids[i]]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    const d = await currentDraw();
    return send(res, 201, { draw: await drawPayload(d, false) });
  }
  if (p === '/api/judge/draw' && m === 'DELETE') { // "novo sorteio": arquiva o atual (continua no banco para auditoria)
    await pool.query('UPDATE santa_draws SET archived_at = now() WHERE archived_at IS NULL');
    return send(res, 200, { ok: true });
  }
  r = /^\/api\/judge\/people\/(\d+)\/sent$/.exec(p);
  if (r && m === 'POST') { // juiz marcou que mandou o link
    await pool.query('UPDATE santa_participants SET sent_at = COALESCE(sent_at, now()) WHERE id = $1', [Number(r[1])]);
    return send(res, 200, { ok: true });
  }
  r = /^\/api\/judge\/people\/(\d+)$/.exec(p);
  if (r && m === 'PATCH') { // corrigir nome ou telefone sem refazer o sorteio
    const body = await readJson(req);
    const name = String(body.name || '').trim().replace(/\s+/g, ' ').slice(0, 80), phone = String(body.phone || '').replace(/\D/g, '').slice(0, 20);
    if (!name) return send(res, 400, { error: 'O nome não pode ficar vazio.' });
    const { rows } = await pool.query(
      `SELECT 1 FROM santa_participants a JOIN santa_participants b ON a.draw_id = b.draw_id
        WHERE a.id = $1 AND b.id <> a.id AND lower(b.name) = lower($2)`, [Number(r[1]), name]);
    if (rows.length) return send(res, 400, { error: `Já existe alguém chamado ${name}.` });
    const u = await pool.query('UPDATE santa_participants SET name = $2, phone = $3 WHERE id = $1', [Number(r[1]), name, phone]);
    return u.rowCount ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Pessoa não encontrada' });
  }
  return send(res, 404, { error: 'Não encontrado' });
}

const INDEX = path.join(__dirname, 'public', 'index.html');
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    // a página é uma só: "/" e "/r/<código>" servem o mesmo index.html
    if (url.pathname === '/' || /^\/r\/[a-z0-9]{6,20}\/?$/.test(url.pathname) || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' });
      return fs.createReadStream(INDEX).pipe(res);
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Não encontrado');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Erro no servidor' });
  }
});

migrate()
  .then(() => server.listen(PORT, () => console.log(`Amigo secreto rodando na porta ${PORT}`)))
  .catch(e => { console.error('Não consegui preparar o banco:', e.message); process.exit(1); });
