'use strict';
/* 26/12/2026 — A AUTORIZAÇÃO SÓ VALE CONFIRMADA PELO ADMIN (o dono: "se alguém consegue atacar de fora e invadir"). A volta da autorização
   (Shopee) é pública: quem chega é o navegador vindo do marketplace. Ela não conferia QUEM autorizou, e o código que chegasse virava o login da
   empresa. Agora a volta com código mostra uma página, e o login só troca quando o admin confirma:
     · com a chave de admin, na 1ª vez naquele navegador; daí o navegador fica lembrado 90 dias (cookie assinado) e é só tocar em Confirmar;
     · o tocar é sempre preciso: um link mandado pra ele não troca nada sozinho.
   Fica no servidor, na frente das rotas. O link de autorização segue o mesmo. */
const crypto = require('crypto');

const COOKIE = 'conf_autorizacao', DIAS = 90, PASSE_MS = 2 * 60 * 1000, MAX_CORPO = 16 * 1024;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* o aparelho de quem pede: o que o Cloudflare na frente do Render põe (quem pede não forja) */
const ipDe = (req) => String(req.headers['cf-connecting-ip'] || req.headers['true-client-ip'] || (req.socket && req.socket.remoteAddress) || '?').split(',')[0].trim();
/* 5 chaves erradas do mesmo aparelho em 15 min → 15 min sem tentar */
function criarFreio(agora) {
  const reg = new Map(), JANELA = 15 * 60000;
  const vivos = (ip) => { const v = (reg.get(ip) || []).filter((t) => agora() - t < JANELA); if (v.length) reg.set(ip, v); else reg.delete(ip); return v; };
  return { espera: (ip) => { const v = vivos(ip); return v.length >= 5 ? Math.max(1, Math.ceil((JANELA - (agora() - v[v.length - 1])) / 60000)) : 0; },
    errou: (ip) => { const v = vivos(ip); v.push(agora()); reg.delete(ip); reg.set(ip, v); while (reg.size > 5000) reg.delete(reg.keys().next().value); }, acertou: (ip) => reg.delete(ip) };
}
/* tempo constante, qualquer tamanho */
const igual = (a, b) => { const h = (x) => crypto.createHash('sha256').update(String(x)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };

function lerFormulario(req) {
  return new Promise((ok) => {
    const p = []; let n = 0, fim = false; const acabou = (v) => { if (!fim) { fim = true; ok(v); } };
    req.on('data', (c) => { n += c.length; if (n > MAX_CORPO) { acabou(null); req.destroy(); } else p.push(Buffer.from(c)); });
    req.on('end', () => acabou(new URLSearchParams(Buffer.concat(p).toString('utf8')))); req.on('error', () => acabou(null)); req.on('close', () => acabou(null));
  });
}

/* (a mesma peça do Mover-Pedidos, lib/http/autorizacao-confirmada) — o = { chave: () => a chave de admin, agora? } */
function criar(o) {
  const agora = (o && o.agora) || (() => Date.now());
  const freio = criarFreio(agora);
  const passes = new Map();   /* passe → { alvo, ate }: vale uma vez, pro mesmo endereço */
  const assinar = (ate) => crypto.createHmac('sha256', String(o.chave())).update('autorizacao|' + ate).digest('hex');
  function lembrado(req) {
    const m = new RegExp('(?:^|;\\s*)' + COOKIE + '=(\\d+)\\.([0-9a-f]{64})(?:;|$)').exec(String((req.headers && req.headers.cookie) || ''));
    return !!m && Number(m[1]) > agora() && igual(m[2], assinar(m[1]));
  }
  function pagina(req, res, st, caminho, consulta, aviso) {
    const sabe = lembrado(req);
    res.writeHead(st, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
    res.end('<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Confirmar autorização</title>'
      + '<style>body{font-family:system-ui,sans-serif;max-width:460px;margin:32px auto;padding:0 16px;color:#111;background:#fff;line-height:1.4}h1{font-size:19px;margin:0 0 8px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box;margin:4px 0 10px}button{font-size:16px;padding:9px 16px;background:#15803d;color:#fff;border:0;border-radius:6px}.a{color:#b91c1c;font-weight:600}small{color:#555}</style></head><body>'
      + '<h1>Confirmar a troca do login</h1><p>Uma conta acabou de ser autorizada em <b>' + esc(caminho) + '</b>. Confirme só se foi <b>você</b> que clicou em autorizar agora. Se não foi, feche esta página.</p>'
      + (aviso ? '<p class="a">' + esc(aviso) + '</p>' : '')
      + '<form method="post" action="' + esc(caminho) + '"><input type="hidden" name="q" value="' + esc(consulta) + '">'
      + (sabe ? '' : '<label>Chave de admin<input type="password" name="k" autocomplete="current-password" autofocus required></label>')
      + '<button>Confirmar</button></form><p><small>Se o código vencer, abra de novo o link de autorização'
      + (sabe ? '' : ': este navegador fica lembrado, e da próxima vez é só tocar em Confirmar') + '.</small></p></body></html>');
    return true;
  }
  /* → true quando já respondeu; false = pode seguir pra rota */
  return async function guardar(req, res, urlObj) {
    const caminho = urlObj.pathname;
    /* qualquer jeito de escrever o código (code, auth_code, code[], code[0]…): o express lê todos */
    const temCodigo = (sp) => [...sp.keys()].some((k) => /code/i.test(k));
    if (req.method === 'POST') {
      const f = await lerFormulario(req); if (!f) { if (!res.writableEnded && !res.destroyed) { res.writeHead(400); res.end('pedido inválido'); } return true; }
      const consulta = String(f.get('q') || ''), sp = new URLSearchParams(consulta); sp.delete('confirmado');
      if (!temCodigo(sp)) { res.writeHead(400); res.end('pedido inválido'); return true; }
      const chave = String(o.chave() || ''), cab = { 'Cache-Control': 'no-store' };
      if (!chave) return pagina(req, res, 503, caminho, consulta, 'A chave de admin não está configurada no servidor: nenhuma autorização é aceita.');
      if (!lembrado(req)) {
        const ip = ipDe(req), espera = freio.espera(ip);
        if (espera) return pagina(req, res, 429, caminho, consulta, 'Muitas chaves erradas: ' + 'espere ' + espera + ' min.');
        if (!igual(String(f.get('k') || '').trim(), chave)) { freio.errou(ip); return pagina(req, res, 403, caminho, consulta, 'Chave de admin errada. Nada foi trocado.'); }
        freio.acertou(ip);
        const ate = agora() + DIAS * 86400000, https = !!(req.socket && req.socket.encrypted) || /https/i.test(String(req.headers['x-forwarded-proto'] || ''));
        cab['Set-Cookie'] = COOKIE + '=' + ate + '.' + assinar(ate) + '; Path=/; HttpOnly; SameSite=Lax' + (https ? '; Secure' : '') + '; Max-Age=' + DIAS * 86400;
      }
      for (const [k, v] of passes) if (v.ate <= agora()) passes.delete(k);
      const passe = crypto.randomBytes(24).toString('hex'), alvo = caminho + '?' + sp.toString();
      passes.set(passe, { alvo, ate: agora() + PASSE_MS });
      cab.Location = alvo + '&confirmado=' + passe; res.writeHead(303, cab); res.end(); return true;
    }
    if (!temCodigo(urlObj.searchParams)) return false;   /* (a página de "feito", o erro que o marketplace devolveu: não trocam nada) */
    const sp = new URLSearchParams(urlObj.search), passe = sp.get('confirmado') || ''; sp.delete('confirmado');
    const reg = passes.get(passe); passes.delete(passe);
    if (reg && reg.ate > agora() && reg.alvo === caminho + '?' + sp.toString()) return false;
    return pagina(req, res, 200, caminho, sp.toString(), '');
  };
}

module.exports = { criar, criarFreio, ipDe };   /* (o freio das chaves erradas também serve a modules/religar-bling.js) */

/* no express: app.all(<a rota da volta>, naFrente({ chave })) — quem diz que o endereço é o da volta é o próprio express (a barra no fim, maiúscula…), então não
   sobra jeito de chegar na rota sem passar aqui. ANTES do express.json/urlencoded (a peça lê o próprio formulário) */
module.exports.naFrente = (o) => { const g = criar(o); return (req, res, next) => g(req, res, { pathname: req.path, search: (/\?.*$/.exec(req.url) || [''])[0], searchParams: new URLSearchParams((/\?.*$/.exec(req.url) || [''])[0]) }).then((r) => { if (!r) next(); }).catch(next); };
