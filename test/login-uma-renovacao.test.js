'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHA A281: "Duas rotinas podem renovar a mesma conta em paralelo e perder continuidade".
   O login da Shopee e o do Bling são de uso único. Os módulos de produção (shopee-api, token-manager, bling-api, login-da-loja), com a Shopee e o
   Bling falsos que GASTAM o login de renovação a cada uso — quem renova duas vezes com o mesmo é recusado, como na vida real.
   Roda com: node test/login-uma-renovacao.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-uma-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir; delete process.env.BLING_RITMO_URL;
for (const p of ['AMB', 'GOOD']) Object.assign(process.env, { [p + '_SYNC_SHOPEE_PARTNER_ID']: '123', [p + '_SYNC_SHOPEE_PARTNER_KEY']: 'pk', [p + '_SYNC_BLING_CLIENT_ID']: 'c', [p + '_SYNC_BLING_CLIENT_SECRET']: 's' });
const esperaReal = global.setTimeout; global.setTimeout = (fn, ms, ...a) => esperaReal(fn, ms >= 100 ? 5 : ms, ...a);

/* quem emite os logins: `vale[conta]` = o de renovação que ainda não foi gasto; `acesso[conta]` = os de acesso que valem */
const vale = {}, acesso = {}; let renovacoes = [], n = 0, resposta = null, noMeio = null;
const J = (status, o) => { const t = typeof o === 'string' ? o : JSON.stringify(o); return { ok: status < 300, status, headers: { get: () => null }, json: async () => JSON.parse(t), text: async () => t }; };
async function emitir(conta, usado, prazo) {
  renovacoes.push(conta);
  await new Promise((r) => esperaReal(r, 15));
  if (noMeio) await noMeio();
  if (resposta) { const r = resposta; if (r.gasta) vale[conta] = r.gasta; if (r.erro) throw r.erro; return J(...r.j); }
  if (vale[conta] !== usado) return J(400, { error: 'invalid_grant', message: 'refresh token já usado' });
  n++; vale[conta] = 'renova-' + conta + '-' + n; acesso[conta] = 'acesso-' + conta + '-' + n;
  return J(200, { access_token: acesso[conta], refresh_token: vale[conta], [prazo]: 14400 });
}
require.cache[require.resolve('node-fetch')] = { id: 'nf', filename: 'nf', loaded: true, exports: async (url, op) => {
  const u = new URL(String(url));
  if (/auth\/access_token\/get$/.test(u.pathname)) { const b = JSON.parse(op.body); return emitir('sh' + b.shop_id, b.refresh_token, 'expire_in'); }
  if (/oauth\/token$/.test(u.pathname)) return emitir(op.conta || 'bl', new URLSearchParams(op.body).get('refresh_token'), 'expires_in');
  const usado = String(op.headers.Authorization || '').replace('Bearer ', '');
  await new Promise((r) => esperaReal(r, /lenta/.test(u.pathname) ? 150 : 2));
  return usado === acesso.bl ? J(200, { data: [] }) : J(401, { error: { type: 'invalid_token' } });
} };
const S = require('../modules/shopee-api'), T = require('../modules/token-manager'), B = require('../modules/bling-api'), L = require('../modules/login-da-loja');
const { getConfigLoja } = require('../modules/lojas');
const amb = getConfigLoja('amb'), good = getConfigLoja('good');
const disco = (l, q) => JSON.parse(fs.readFileSync(l[q].tokenFile, 'utf8'));
const por = (l, conta, q, o) => { vale[conta] = 'R0'; acesso[conta] = 'A0'; const t = Object.assign({ access_token: 'A0', refresh_token: 'R0', expires_at: 1 }, q === 'shopee' ? { shop_id: conta.slice(2) } : {}, o); q === 'shopee' ? S.saveShopeeTokens(l, t) : (T.loadTokens(l), fs.writeFileSync(l.bling.tokenFile, JSON.stringify(t))); renovacoes = []; resposta = null; noMeio = null; };
const calado = console.log; if (!process.env.FALAR) { console.log = () => {}; console.error = () => {}; console.warn = () => {}; }

(async () => {
  /* ═══ duas rotinas (cinco) com o login vencido ═══ */
  por(amb, 'sh9', 'shopee'); por(good, 'sh8', 'shopee');
  let r = await Promise.all([...Array.from({ length: 5 }, () => S.getValidShopeeToken(amb)), S.getValidShopeeToken(good)]);
  assert.deepStrictEqual([renovacoes.sort(), new Set(r.slice(0, 5).map((t) => t.access_token)).size, r[0].access_token, r[5].access_token], [['sh8', 'sh9'], 1, acesso.sh9, acesso.sh8], 'A281: uma renovação por conta, e todos recebem o mesmo login');
  assert.deepStrictEqual([disco(amb, 'shopee').refresh_token, disco(amb, 'shopee').shop_id, disco(amb, 'shopee').expires_at > Date.now()], [vale.sh9, '9', true]);
  assert.strictEqual((await S.getValidShopeeToken(amb)).access_token, acesso.sh9); assert.strictEqual(renovacoes.length, 2, 'e o que vale não é renovado');
  por(amb, 'bl', 'bling');
  r = await Promise.all(Array.from({ length: 5 }, () => T.getValidBlingToken(amb)));
  assert.deepStrictEqual([renovacoes, new Set(r).size, r[0]], [['bl'], 1, acesso.bl], 'o do Bling também');

  /* ═══ o 401: três chamadas recusadas com o mesmo login ═══ */
  por(amb, 'bl', 'bling', { expires_at: Date.now() + 1e7 }); acesso.bl = 'outro';   /* o Bling derrubou o A0 antes do prazo */
  r = await Promise.all([1, 2, 3].map((i) => B.blingFetch(amb, 'https://api.bling.com.br/Api/v3/x/' + i)));
  assert.deepStrictEqual([r.map((x) => x.status), renovacoes.length], [[200, 200, 200], 1], 'recusadas juntas: uma renovação');
  /* a que foi recusada DEPOIS de outra já ter renovado não gasta mais um */
  renovacoes = []; const t = await T.refreshBlingToken(amb, 'A0');
  assert.deepStrictEqual([t.access_token, renovacoes.length], [acesso.bl, 0], 'quem traz o login velho recebe o novo');
  /* só a 2ª foi recusada com o login velho, depois que a 1ª já renovou */
  por(amb, 'bl', 'bling', { expires_at: Date.now() + 1e7 }); acesso.bl = 'outro';
  { const lenta = B.blingFetch(amb, 'https://api.bling.com.br/Api/v3/x/lenta'); r = [await B.blingFetch(amb, 'https://api.bling.com.br/Api/v3/x/a'), await lenta]; }
  assert.deepStrictEqual([r.map((x) => x.status), renovacoes.length], [[200, 200], 1], 'a recusada depois usa o que já foi renovado');
  /* o velho não vale, e o do disco também já venceu: renova */
  fs.writeFileSync(amb.bling.tokenFile, JSON.stringify({ access_token: 'VENCIDO', refresh_token: vale.bl, expires_at: Date.now() - 1 })); renovacoes = [];
  assert.deepStrictEqual([(await T.refreshBlingToken(amb, 'A0')).access_token, renovacoes.length], [acesso.bl, 1]);
  renovacoes = []; await T.refreshBlingToken(amb, acesso.bl); assert.strictEqual(renovacoes.length, 1, 'o que vale foi recusado: aí renova');
  await T.refreshBlingToken(amb); assert.strictEqual(renovacoes.length, 2, 'pedido sem dizer qual: renova');

  /* ═══ a resposta pela metade ═══ */
  for (const j of [[200, {}], [200, { access_token: '' }], [200, { refresh_token: 'X', expire_in: 10 }], [502, '<html>'], [200, { error: 'error_auth', message: 'Invalid refresh_token.' }], [503, { access_token: 'A9', refresh_token: 'R9', expire_in: 9 }]]) {
    por(amb, 'sh9', 'shopee'); resposta = { j }; const antes = fs.readFileSync(amb.shopee.tokenFile, 'utf8');
    await assert.rejects(S.getValidShopeeToken(amb)); assert.strictEqual(fs.readFileSync(amb.shopee.tokenFile, 'utf8'), antes, 'não serve: o login guardado fica como está — ' + JSON.stringify(j));
    assert.ok(L.alertas('amb').some((a) => a.tipo === 'renovacao' && a.qual === 'Shopee' && /não renovou/.test(a.texto)), 'e vira alerta');
  }
  por(amb, 'sh9', 'shopee'); resposta = { j: [200, { access_token: 'ACESSO-NOVO-SEM-PAR' }] };
  r = await S.getValidShopeeToken(amb);
  assert.deepStrictEqual([r.access_token, r.refresh_token, r.shop_id, r.expires_at - Date.now() > 20 * 60000 && r.expires_at - Date.now() < 31 * 60000], ['ACESSO-NOVO-SEM-PAR', 'R0', '9', true], 'veio só o de acesso: ele vale, o de renovação fica o antigo, por meia hora');
  assert.ok(L.alertas('amb').some((a) => a.tipo === 'incompleta' && /sem o login de renovação .* e sem o prazo/.test(a.texto)));
  por(amb, 'sh9', 'shopee'); await S.getValidShopeeToken(amb); assert.deepStrictEqual(L.alertas('amb'), [], 'renovou inteiro: os alertas saem');
  /* o motivo não leva pedaço do login */
  por(amb, 'bl', 'bling'); resposta = { j: [400, { error: { type: 'invalid_grant', description: 'expired' }, refresh_token: 'SEGREDO-NA-RESPOSTA' }] };
  await assert.rejects(T.getValidBlingToken(amb), (e) => /HTTP 400 invalid_grant — expired/.test(e.message) && !/SEGREDO/.test(e.message));
  assert.ok(!/SEGREDO/.test(JSON.stringify(L.alertas())));
  /* falhou para todos: a próxima tenta de novo (a que falhou não fica presa) */
  resposta = null; assert.strictEqual(await T.getValidBlingToken(amb), acesso.bl);

  /* ═══ o disco cheio ═══ */
  por(amb, 'sh9', 'shopee'); const w = fs.writeFileSync, antes = fs.readFileSync(amb.shopee.tokenFile, 'utf8');
  fs.writeFileSync = () => { throw new Error('ENOSPC: no space left'); };
  try {
    r = await S.getValidShopeeToken(amb);
    assert.deepStrictEqual([r.access_token, fs.readFileSync(amb.shopee.tokenFile, 'utf8')], [acesso.sh9, antes], 'o login novo vale, e o do disco não foi estragado');
    assert.strictEqual((await S.getValidShopeeToken(amb)).access_token, acesso.sh9); assert.strictEqual(renovacoes.length, 1, 'segue com o da memória, sem gastar outro');
    const a = L.alertas('amb').find((x) => x.tipo === 'nao_gravou'); assert.ok(a && /NÃO foi gravado no disco \(ENOSPC.*até o serviço reiniciar/.test(a.texto) && !a.texto.includes(acesso.sh9), JSON.stringify(a));
  } finally { fs.writeFileSync = w; }
  await S.getValidShopeeToken(amb);
  assert.deepStrictEqual([disco(amb, 'shopee').refresh_token, L.alertas('amb')], [vale.sh9, []], 'o disco voltou: grava sozinho, e o alerta sai');

  /* ═══ o dono autorizou no meio da renovação ═══ */
  for (const recusa of [false, true]) {
    por(amb, 'sh9', 'shopee');
    noMeio = async () => { S.saveShopeeTokens(amb, { access_token: 'DO-DONO', refresh_token: 'R-DO-DONO', shop_id: '9', expires_at: Date.now() + 1e7 }); };
    if (recusa) resposta = { j: [200, { error: 'error_auth', message: 'x' }] };
    r = await S.getValidShopeeToken(amb);
    assert.deepStrictEqual([r.access_token, disco(amb, 'shopee').refresh_token], ['DO-DONO', 'R-DO-DONO'], 'vale a autorização, que é mais nova (a renovação ' + (recusa ? 'falhou' : 'voltou') + ')');
  }
  /* (Codex #61) a releitura do disco falha uma vez, logo depois de o login novo chegar: ele não pode ser jogado fora (o anterior já foi gasto) */
  { const le = fs.readFileSync;
    for (const [q, conta, pegar] of [['shopee', 'sh9', async () => (await S.getValidShopeeToken(amb)).access_token], ['bling', 'bl', () => T.getValidBlingToken(amb)]]) for (const recusa of [false, true]) {
      por(amb, conta, q); let falhas = 1;
      if (recusa) resposta = { j: [400, { error: 'error_auth', message: 'recusou-x' }] };
      noMeio = async () => { fs.readFileSync = (f, ...a) => { if (String(f) === String(amb[q].tokenFile) && falhas-- > 0) throw new Error('EIO: i/o error'); return le(f, ...a); }; };
      try {
        if (recusa) { await assert.rejects(pegar(), /error_auth|recusou-x/, 'o motivo que sobe é o da renovação'); assert.ok(L.alertas('amb').some((a) => a.tipo === 'renovacao' && /recusou-x|error_auth/.test(a.texto))); }
        else assert.deepStrictEqual([await pegar(), JSON.parse(le(amb[q].tokenFile, 'utf8')).refresh_token], [acesso[conta], vale[conta]], q + ': o par novo vale e foi gravado');
      } finally { fs.readFileSync = le; }
      assert.ok(falhas < 1, 'a releitura falhou mesmo'); } }
  assert.throws(() => L.conferirResposta({ access_token: 'A', expire_in: 10 }, { prazo: 'expire_in', antigo: null }), /sem o login de renovação/, 'na 1ª autorização o par é obrigatório');
  calado('=== TODOS OS CASOS PASSARAM (uma renovação por conta)');
  process.exit(0);
})().catch((e) => { process.stderr.write('FALHOU: ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
