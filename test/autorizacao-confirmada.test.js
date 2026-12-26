'use strict';
/* 26/12/2026 — a volta da autorização só troca o login depois que o admin confirma (o server.js de verdade; o provedor é falso: um fetch que anota). */
const assert = require('assert'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const CHAVE = 'admin-de-teste+' + 'x'.repeat(20), VOLTA = '/good/oauth/callback-shopee', PERGUNTA = /Confirmar a troca do login/;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autoriza-')), ANOTA = path.join(tmp, 'chamadas.txt'), PRE = path.join(tmp, 'falso.js');
/* quem busca fora (node-fetch ou o fetch do Node) só anota */
fs.writeFileSync(PRE, "const fs=require('fs'),M=require('module');const f=async(u,o)=>{fs.appendFileSync(" + JSON.stringify(ANOTA) + ",String(u).split('?')[0]+' '+String((o&&o.body)||'')+'\\n');return{ok:false,status:400,headers:{get:()=>null},json:async()=>({error:'falso'}),text:async()=>'{\"error\":\"falso\"}'}};global.fetch=f;const l=M._load;M._load=function(n,...r){return n==='node-fetch'?Object.assign(f,{default:f}):l.call(this,n,...r)};");
const trocas = () => { try { return fs.readFileSync(ANOTA, 'utf8').split('\n').filter((l) => /token\/get/.test(l)); } catch (e) { return []; } };
let porta;
const pedir = (metodo, caminho, corpo, cab) => new Promise((ok) => {
  const h = Object.assign({}, cab); if (corpo != null) { h['Content-Type'] = 'application/x-www-form-urlencoded'; h['Content-Length'] = Buffer.byteLength(corpo); }
  const r = http.request({ host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: h, timeout: 20000 }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => ok({ code: res.statusCode, body: b, cab: res.headers })); });
  r.on('error', () => ok({ code: 0, body: '', cab: {} })); r.on('timeout', () => r.destroy()); r.end(corpo || undefined);
});
const form = (q, k) => new URLSearchParams(k == null ? { q } : { q, k }).toString();
(async () => {
  porta = await new Promise((ok) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => ok(n)); }); });
  const env = Object.assign({}, process.env, { PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', ADMIN_KEY: CHAVE, DATA_DIR: tmp, USERS: 'A:s', SESSION_SECRET: 's'.repeat(40), SHOPEE_PARTNER_ID: '1', SHOPEE_PARTNER_KEY: 'k' });
  const srv = spawn(process.execPath, ['-r', PRE, 'server.js'], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
  try {
    let de = 0; for (let i = 0; i < 60 && !de; i++) { await new Promise((r) => setTimeout(r, 250)); de = (await pedir('GET', '/')).code; } assert.ok(de, 'o server não subiu');
    let r = await pedir('GET', VOLTA + '?code=DE-FORA&shop_id=9');
    assert.ok(r.code === 200 && PERGUNTA.test(r.body) && /name="k"/.test(r.body)); assert.deepStrictEqual(trocas(), [], 'sem confirmar, o código não vai pro provedor');
    /* os outros jeitos de escrever o mesmo endereço que o express aceita */
    for (const j of [VOLTA + '/?code=X&shop_id=9', VOLTA.toUpperCase().replace('/GOOD', '/good') + '?code=X&shop_id=9', VOLTA + '?code%5B%5D=X&shop_id=9', VOLTA + '?code[0]=X&shop_id=9', VOLTA + '/?code[a]=X&shop_id=9', 'http://x' + VOLTA + '?code=X&shop_id=9', VOLTA + '?&&code=X&shop_id=9']) { r = await pedir('GET', j); assert.ok(PERGUNTA.test(r.body) || r.code === 404, j + ' ' + r.code); }
    assert.deepStrictEqual(trocas(), [], 'nenhum outro jeito de escrever passa sem confirmar');
    for (const k of [undefined, '', 'errada']) { r = await pedir('POST', VOLTA, form('code=DE-FORA&shop_id=9', k)); assert.ok(r.code === 403 && !r.cab['set-cookie'] && !r.cab.location, String(k)); }
    assert.ok(PERGUNTA.test((await pedir('GET', VOLTA + '?code=DE-FORA&shop_id=9&confirmado=inventado')).body)); assert.deepStrictEqual(trocas(), []);
    r = await pedir('POST', VOLTA, form('code=MEU&shop_id=9', CHAVE)); assert.strictEqual(r.code, 303); const volta = r.cab.location, ck = r.cab['set-cookie'][0].split(';')[0];
    assert.ok(!volta.includes(encodeURIComponent(CHAVE)) && !ck.includes(CHAVE));
    assert.ok(PERGUNTA.test((await pedir('GET', volta.replace('code=MEU', 'code=OUTRO'))).body), 'o passe é só daquele código');
    r = await pedir('POST', VOLTA, form('code=MEU&shop_id=9', CHAVE)); await pedir('GET', r.cab.location);
    assert.ok(trocas().length === 1 && /MEU/.test(trocas()[0]), 'confirmado, o código vai ao provedor: ' + trocas());
    assert.ok(PERGUNTA.test((await pedir('GET', r.cab.location)).body) && trocas().length === 1, 'o passe vale uma vez');
    /* o navegador lembrado: sem a chave, mas com o toque */
    r = await pedir('GET', VOLTA + '?code=Z&shop_id=9', null, { cookie: ck }); assert.ok(PERGUNTA.test(r.body) && !/name="k"/.test(r.body) && trocas().length === 1);
    r = await pedir('POST', VOLTA, form('code=Z&shop_id=9'), { cookie: ck }); assert.strictEqual(r.code, 303);
    assert.strictEqual((await pedir('POST', VOLTA, form('code=Z'), { cookie: ck.replace(/.$/, (c) => (c === '0' ? '1' : '0')) })).code, 403, 'cookie mexido');
    for (let i = 0; i < 5; i++) await pedir('POST', VOLTA, form('code=Z', 'n' + i), { 'cf-connecting-ip': '9.9.9.9' });
    assert.strictEqual((await pedir('POST', VOLTA, form('code=Z', CHAVE), { 'cf-connecting-ip': '9.9.9.9' })).code, 429, 'o limite de chave errada');
    assert.ok(!PERGUNTA.test((await pedir('GET', VOLTA)).body), 'sem código, a rota responde como antes');
  } finally { srv.kill('SIGKILL'); fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log('ok — a autorização só troca o login com a confirmação do admin');
  process.exit(0);
})().catch((e) => { console.error('FALHA', e); process.exit(1); });
