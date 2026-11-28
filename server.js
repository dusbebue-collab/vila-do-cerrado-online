'use strict';
/*
  Servidor do Vila do Cerrado
  - Entrega o jogo (public/index.html) em http://SEU-IP:3000
  - Sincroniza a posição de todos os jogadores por WebSocket em /ws

  Rodar:  npm install   e depois   npm start
  Variáveis opcionais:
    PORT=3000            porta
    MAX_PLAYERS=16       limite de jogadores ao mesmo tempo
    MAX_PER_IP=4         conexões por IP (evita alguém lotar o servidor)
    TRUST_PROXY=1        use só quando estiver atrás de um proxy confiável (Render, Railway...)
    ALLOWED_ORIGINS=https://meusite.com,https://outro.com   (vazio = aceita qualquer origem)
*/
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');

/* ---------- configuração ---------- */
const clampInt = (v, min, max, def) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const PORT = clampInt(process.env.PORT, 1, 65535, 3000);
const MAX_PLAYERS = clampInt(process.env.MAX_PLAYERS, 2, 64, 16);
const MAX_PER_IP = clampInt(process.env.MAX_PER_IP, 1, 64, 4);
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const TICK_MS = 100;          // 10 atualizações por segundo para todos
const MSG_PER_SEC = 30;       // o jogo manda 10/s; acima de 30/s a conexão é derrubada
const HELLO_TIMEOUT_MS = 10000;
const GAME_FILE = path.join(__dirname, 'public', 'index.html');

/* Mesmos limites do jogo (index.html): paletas de roupa e de cor de veículo */
const LOOK_MAX = [8, 5, 4, 4, 2];
const NETCOL_N = 9;

/* ---------- validação: nada que vem do jogador é confiável ---------- */
const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null);
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
const round = (v, d) => Math.round(v * d) / d;

function cleanName(s) {
  if (typeof s !== 'string') return '';
  return s.slice(0, 64).normalize('NFC')
    .replace(/[^\p{L}\p{N} ._-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
}
const validLook = l => Array.isArray(l) && l.length === 5 && l.every((v, i) => Number.isInteger(v) && v >= 0 && v < LOOK_MAX[i]);

/* estado: [x, y, z, ângulo, velocidade, veículo(0-3), cor, caminhonete(0/1), inclinação, lugar(-1..4), estrelas, pausado] */
function readState(s) {
  if (!Array.isArray(s) || s.length !== 12) return null;
  const r = [
    num(s[0], -300, 300), num(s[1], -5, 40), num(s[2], -300, 300),
    num(s[3], -1e4, 1e4), num(s[4], -60, 60),
    int(s[5], 0, 3), int(s[6], 0, NETCOL_N - 1), int(s[7], 0, 1),
    num(s[8], -1, 1), int(s[9], -1, 4), int(s[10], 0, 5), int(s[11], 0, 1),
  ];
  if (r.some(v => v === null)) return null;
  r[3] = Math.atan2(Math.sin(r[3]), Math.cos(r[3]));
  for (const i of [0, 1, 2, 4]) r[i] = round(r[i], 100);
  r[3] = round(r[3], 1000);
  r[8] = round(r[8], 100);
  return r;
}

/* ---------- HTTP: só entrega o jogo ---------- */
let page;
try {
  page = fs.readFileSync(GAME_FILE);
} catch (e) {
  console.error(`Não achei o jogo em ${GAME_FILE}. Coloque o index.html dentro da pasta public.`);
  process.exit(1);
}
const SEC_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', ...SEC_HEADERS });
    return res.end();
  }
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...SEC_HEADERS });
    return res.end(req.method === 'HEAD' ? undefined : page);
  }
  if (url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', ...SEC_HEADERS });
    return res.end(`ok ${players.size}/${MAX_PLAYERS}`);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SEC_HEADERS });
  res.end('Não encontrado');
});
server.headersTimeout = 15000;
server.requestTimeout = 15000;

/* ---------- WebSocket: jogadores ---------- */
const players = new Map(); // id -> jogador que já mandou "hello"
const perIp = new Map();
let nextId = 1;

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 1024,            // mensagens do jogo têm ~150 bytes
  perMessageDeflate: false,
  verifyClient: ({ origin }, cb) => {
    if (ALLOWED_ORIGINS.length && !ALLOWED_ORIGINS.includes(origin)) return cb(false, 403, 'Origem não permitida');
    cb(true);
  },
});

const ipOf = req => {
  if (TRUST_PROXY) {
    // o último endereço é o que o proxy confiável adicionou; os primeiros podem ser inventados pelo cliente
    const f = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    if (f) return f;
  }
  return req.socket.remoteAddress || '?';
};
const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
const info = p => ({ id: p.id, name: p.name, look: p.look, s: p.s });
function broadcast(obj, except) {
  const msg = JSON.stringify(obj);
  for (const p of players.values()) if (p !== except && p.ws.readyState === 1) p.ws.send(msg);
}
const log = m => console.log(`[${new Date().toLocaleTimeString('pt-BR')}] ${m}`);

wss.on('connection', (ws, req) => {
  const ip = ipOf(req);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => {});

  if (players.size >= MAX_PLAYERS || wss.clients.size > MAX_PLAYERS * 2) {
    send(ws, { t: 'err', msg: 'A vila está cheia. Tente de novo mais tarde.' });
    return ws.close(1013, 'cheio');
  }
  if ((perIp.get(ip) || 0) >= MAX_PER_IP) {
    send(ws, { t: 'err', msg: 'Conexões demais vindas desta rede.' });
    return ws.close(1008, 'limite por IP');
  }
  perIp.set(ip, (perIp.get(ip) || 0) + 1);

  const p = { id: nextId++, ws, name: null, look: null, s: null, tokens: MSG_PER_SEC, refill: Date.now() };
  const helloTimer = setTimeout(() => { if (!p.name) ws.close(1008, 'sem identificação'); }, HELLO_TIMEOUT_MS);

  ws.on('message', (data, isBinary) => {
    if (isBinary) return ws.close(1003, 'só texto');
    // limite de mensagens por segundo (balde de fichas)
    const now = Date.now();
    p.tokens = Math.min(MSG_PER_SEC, p.tokens + (now - p.refill) / 1000 * MSG_PER_SEC);
    p.refill = now;
    if (p.tokens < 1) return ws.close(1008, 'mensagens demais');
    p.tokens--;

    let m;
    try { m = JSON.parse(data.toString('utf8')); } catch { return; }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return;

    if (m.t === 'hello' && !p.name) {
      if (players.size >= MAX_PLAYERS) { send(ws, { t: 'err', msg: 'A vila está cheia.' }); return ws.close(1013, 'cheio'); }
      clearTimeout(helloTimer);
      p.name = cleanName(m.name) || `Jogador ${p.id}`;
      p.look = validLook(m.look) ? m.look.slice() : [1, 1, 1, 1, 0];
      players.set(p.id, p);
      send(ws, { t: 'welcome', id: p.id, players: [...players.values()].filter(o => o !== p).map(info) });
      broadcast({ t: 'join', ...info(p) }, p);
      log(`${p.name} entrou (${players.size}/${MAX_PLAYERS})`);
    } else if (m.t === 'st' && p.name) {
      const s = readState(m.s);
      if (s) p.s = s;
    }
  });

  ws.on('close', () => {
    clearTimeout(helloTimer);
    const n = (perIp.get(ip) || 1) - 1;
    if (n > 0) perIp.set(ip, n); else perIp.delete(ip);
    if (players.delete(p.id)) {
      broadcast({ t: 'leave', id: p.id });
      log(`${p.name} saiu (${players.size}/${MAX_PLAYERS})`);
    }
  });
});

/* posições de todo mundo, 10 vezes por segundo */
const tick = setInterval(() => {
  if (!players.size) return;
  const msg = JSON.stringify({ t: 'snap', p: [...players.values()].filter(p => p.s).map(p => [p.id, p.s]) });
  for (const p of players.values()) {
    // conexão lenta acumulando dados: pula este envio em vez de estourar a memória
    if (p.ws.readyState === 1 && p.ws.bufferedAmount < 256 * 1024) p.ws.send(msg);
  }
}, TICK_MS);

/* derruba conexões mortas (celular que perdeu o sinal, aba fechada à força) */
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000);

server.listen(PORT, () => {
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
  console.log('\n  Vila do Cerrado online!\n');
  console.log(`  Neste computador:   http://localhost:${PORT}`);
  for (const ip of ips) console.log(`  Amigos no mesmo Wi-Fi:  http://${ip}:${PORT}`);
  console.log(`\n  Até ${MAX_PLAYERS} jogadores. Ctrl+C para desligar.\n`);
});

function shutdown() {
  clearInterval(tick);
  clearInterval(heartbeat);
  for (const ws of wss.clients) ws.close(1001, 'servidor desligando');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
