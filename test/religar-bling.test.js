'use strict';
/* 01/01/2027 — religar o Bling por uma tela: o login da Girassol e o da GOOD venceram no mesmo dia. O server.js e os módulos de verdade; o Bling é falso. */
const assert = require('assert'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const CHAVE = 'admin-de-teste+' + 'x'.repeat(20), INTERNA = 'interna-de-teste-' + 'y'.repeat(20), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'religar-')), ANOTA = path.join(tmp, 'chamadas.txt'), CONTA = path.join(tmp, 'conta.txt'), PRE = path.join(tmp, 'falso.js');
const COD = 'c0d1g0-'.padEnd(40, 'a'), ACESSO = 'ACESSO-NOVO-' + 'z'.repeat(30), RENOVA = 'RENOVA-NOVO-' + 'w'.repeat(30);
/* o Bling falso: o código "velho" é recusado; a conta é a que o teste escreveu no arquivo ('403' = sem permissão pra ler o nome) */
fs.writeFileSync(PRE, `const fs=require('fs'),M=require('module');const R=(st,o)=>({ok:st<300,status:st,headers:{get:()=>null},json:async()=>o,text:async()=>JSON.stringify(o)});
const f=async(u,o)=>{u=String(u);fs.appendFileSync(${JSON.stringify(ANOTA)},u+' '+String((o&&o.body)||'')+' '+String((o&&o.headers&&o.headers.Authorization)||'')+'\\n');
if(/oauth\\/token/.test(u))return /refresh_token=caiu/.test(o.body)?R(400,{error:{type:'invalid_grant',message:'invalid_grant',description:'Refresh token has expired'}}):/refresh_token=fora/.test(o.body)?R(503,{}):/code=velho/.test(o.body)?R(400,{error:{type:'invalid_grant',message:'invalid_grant',description:'Invalid authorization code'}}):R(200,{access_token:${JSON.stringify(ACESSO)},refresh_token:${JSON.stringify(RENOVA)},expires_in:21600});
if(/dados-basicos/.test(u)){const c=fs.readFileSync(${JSON.stringify(CONTA)},'utf8');if(c==='cai')throw new Error('rede');return c==='403'?R(403,{}):R(200,{data:{nome:c}})}return R(400,{error:'falso'})};
global.fetch=f;const l=M._load;M._load=function(n,...r){return n==='node-fetch'?Object.assign(f,{default:f}):l.call(this,n,...r)};`);
const R = require('../modules/religar-bling');
assert.deepStrictEqual(R.lerEndereco('http://localhost:3000/callback?code=' + COD + '&state=religar-good'), { code: COD, state: 'religar-good' });
assert.deepStrictEqual([R.lerEndereco('  ' + COD + ' '), R.lerEndereco('').erro, R.lerEndereco(null).erro].map((x) => x.code || x), [COD, 'cole o endereço da página que abriu depois de autorizar', 'cole o endereço da página que abriu depois de autorizar']);
assert.ok(/não é um endereço/.test(R.lerEndereco('oi tudo bem').erro) && /não tem o código/.test(R.lerEndereco('https://www.bling.com.br/login').erro) && /não autorizou \(negado\)/.test(R.lerEndereco('https://x.com/?error=access_denied&error_description=negado').erro));
assert.deepStrictEqual([['good', 'GOOD IMPORT LTDA'], ['good', 'GIMPO'], ['good', 'Magazine Girassol'], ['girassol', 'AMB Total'], ['amb', 'AMBTOTAL'], ['amb', 'Good Import'], ['girassol', 'Nome Que Ninguém Conhece'], ['good', null]].map((x) => R.deOutra(...x)), [false, false, true, true, false, true, false, false], 'só recusa a que é reconhecidamente de outra loja');
let porta;
const pedir = (metodo, caminho, corpo, cab) => new Promise((ok) => { const h = Object.assign({}, cab), b = corpo ? JSON.stringify(corpo) : null; if (b) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(b); }
  const r = http.request({ host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: h, timeout: 20000 }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => ok({ st: res.statusCode, b: t, cab: res.headers })); }); r.on('error', () => ok({ st: 0, b: '' })); r.on('timeout', () => r.destroy()); r.end(b || undefined); });
(async () => {
  porta = await new Promise((ok) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => ok(n)); }); });
  const env = Object.assign({}, process.env, { PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', ADMIN_KEY: CHAVE, INTERNAL_KEY: INTERNA, DATA_DIR: tmp });
  for (const p of ['GIRASSOL_SYNC', 'GOOD_SYNC']) Object.assign(env, { [p + '_BLING_CLIENT_ID']: 'id-' + p, [p + '_BLING_CLIENT_SECRET']: 'segredo-' + p + '-'.padEnd(30, 's'), [p + '_SHOPEE_PARTNER_ID']: '1', [p + '_SHOPEE_PARTNER_KEY']: 'k' });
  const arq = path.join(tmp, 'good', 'tokens-bling.json'), VELHO = { access_token: 'velho-acesso', refresh_token: 'velho-renova', expires_at: Date.now() + 36e5 }, lido = () => JSON.parse(fs.readFileSync(arq, 'utf8')); fs.mkdirSync(path.dirname(arq), { recursive: true }); fs.writeFileSync(arq, JSON.stringify(VELHO)); fs.writeFileSync(CONTA, 'GOOD IMPORT');
  let saiu = ''; const srv = spawn(process.execPath, ['-r', PRE, 'server.js'], { cwd: path.join(__dirname, '..'), env }); srv.stdout.on('data', (c) => { saiu += c; }); srv.stderr.on('data', (c) => { saiu += c; });
  try {
    let de = 0; for (let i = 0; i < 60 && !de; i++) { await new Promise((r) => setTimeout(r, 250)); de = (await pedir('GET', '/')).st; } assert.ok(de, 'o server não subiu: ' + saiu);
    const K = encodeURIComponent(CHAVE), H = { 'x-admin-key': CHAVE }, vai = (endereco, h, loja) => pedir('POST', '/' + (loja || 'good') + '/religar-bling', { endereco }, h || H), volta = (c, s) => 'http://localhost/cb?code=' + c + '&state=' + (s || 'religar-good');
    /* quem pode: só a chave de admin — a interna das rotinas não religa nem vê a tela */
    const pagina = await pedir('GET', '/religar-bling'); assert.ok(pagina.st === 200 && /type="password"/.test(pagina.b) && !/client_id=id-|GOOD_SYNC/.test(pagina.b), 'a página pede a chave e não leva dado');
    const comIp = (ip, h) => Object.assign({ 'cf-connecting-ip': ip }, h);
    for (const h of [{}, { 'x-admin-key': 'x' }, { 'x-admin-key': INTERNA }, { 'x-internal-key': INTERNA }]) { assert.strictEqual((await vai(volta(COD), comIp('1.1.1.1', h))).st, 401); const r = await pedir('GET', '/religar-bling/lojas', null, comIp('1.1.1.2', h)); assert.ok(r.st === 401 && !/good/i.test(r.b), r.b); }
    assert.ok(/não é a chave deste serviço.*Mover-Pedidos/.test((await pedir('GET', '/religar-bling/lojas', null, comIp('1.1.1.3', { 'x-admin-key': 'x' }))).b), 'diz qual é a chave certa');
    assert.strictEqual((await pedir('GET', '/religar-bling/lojas?k=' + K)).st, 401, 'no endereço não vale');
    for (let i = 0; i < 5; i++) await pedir('GET', '/religar-bling/lojas', null, comIp('1.1.1.4', { 'x-admin-key': 'n' + i }));
    assert.deepStrictEqual([(await pedir('GET', '/religar-bling/lojas', null, comIp('1.1.1.4', H))).st, (await vai(volta(COD), comIp('1.1.1.4', H))).st], [429, 429], '5 erradas: espera, nas duas rotas');
    assert.strictEqual((await pedir('POST', '/good/religar-bling?k=' + K, { endereco: volta(COD) })).st, 401, 'a chave vai no cabeçalho');
    assert.ok(!fs.existsSync(ANOTA), 'nada foi ao Bling');
    let r0, t = await pedir('GET', '/religar-bling/lojas', null, H);
    assert.ok(t.st === 200 && t.cab['cache-control'] === 'no-store' && t.b.includes('client_id=id-GOOD_SYNC&state=religar-good') && t.b.includes('client_id=id-GIRASSOL_SYNC&state=religar-girassol') && !t.b.includes('"amb"'), 'só as lojas configuradas');
    assert.ok(t.b.includes('"key":"girassol"') && /"key":"girassol"[^}]*"situacao":"sem_login"/.test(t.b) && /"key":"good"[^}]*"situacao":"ok"/.test(t.b));
    /* a situação é provada na hora: o serviço acabou de subir, sem aviso nenhum na memória, e a loja caída não aparece como ligada */
    const gira = path.join(tmp, 'girassol', 'tokens-bling.json'), ver = async (tk) => { fs.writeFileSync(gira, tk); const j = JSON.parse((await pedir('GET', '/religar-bling/lojas', null, H)).b); return j.lojas.find((l) => l.key === 'girassol'); }; fs.mkdirSync(path.dirname(gira), { recursive: true });
    let g = await ver(JSON.stringify({ access_token: 'a', refresh_token: 'caiu-' + 'q'.repeat(20), expires_at: 1 })); assert.deepStrictEqual([g.situacao, /^\d{4}-/.test(g.desde), /has expired/.test(g.detalhe), JSON.stringify(g).includes('caiu-')], ['caiu', true, true, false]);
    g = await ver(JSON.stringify({ access_token: 'a', refresh_token: 'fora', expires_at: 1 })); assert.deepStrictEqual([g.situacao, /503/.test(g.detalhe)], ['nao_sei', true], 'o Bling fora do ar não é queda do login');
    g = await ver(JSON.stringify({ access_token: 'a', refresh_token: 'caiu-' + 'q'.repeat(20), expires_at: Date.now() + 36e5 })); assert.strictEqual(g.situacao, 'caiu', 'a queda anotada vale mais que o prazo guardado (Codex)');
    g = await ver('{pela metade'); assert.strictEqual(g.situacao, 'sem_login');
    g = await ver(JSON.stringify({ access_token: 'a', refresh_token: 'bom', expires_at: 1 })); assert.deepStrictEqual([g.situacao, g.desde, JSON.parse(fs.readFileSync(gira, 'utf8')).refresh_token], ['ok', null, RENOVA], 'renovou: ligado de verdade');
    const n = fs.readFileSync(ANOTA, 'utf8').length; g = await ver(fs.readFileSync(gira, 'utf8')); assert.ok(g.situacao === 'ok' && fs.readFileSync(ANOTA, 'utf8').length === n, 'ligada e no prazo: não gasta renovação');
    fs.rmSync(ANOTA);
    for (const s of ['velho-acesso', 'velho-renova', 'segredo-', CHAVE]) assert.ok(!t.b.includes(s), 'a tela não leva ' + s.slice(0, 6));
    /* a volta do Bling: a página existe, não troca nada e não repete o código */
    r0 = await pedir('GET', '/oauth/callback?code=' + COD + '&state=religar-good.' + 'a'.repeat(24)); assert.ok(r0.st === 200 && !r0.b.includes(COD) && r0.cab['referrer-policy'] === 'no-referrer' && !fs.existsSync(ANOTA)); assert.deepStrictEqual(lido(), VELHO);
    /* o que não serve não vai ao Bling, e o guardado fica */
    for (const e of ['', 'oi', 'https://www.bling.com.br/', volta(COD, 'religar-girassol'), volta(COD, 'religar-girassol.' + 'a'.repeat(24))]) { const r = await vai(e); assert.strictEqual(r.st, 400, e); } assert.ok(!fs.existsSync(ANOTA)); assert.ok(/outra loja/.test((await vai(volta(COD, 'religar-girassol'))).b));
    let r = await vai(volta('velho-' + 'a'.repeat(30))); assert.ok(r.st === 502 && /vale um minuto/.test(r.b), r.b); assert.deepStrictEqual(lido(), VELHO);
    fs.writeFileSync(CONTA, 'MAGAZINE GIRASSOL'); r = await vai(volta(COD)); assert.ok(r.st === 409 && /MAGAZINE GIRASSOL.*não a da GOOD Import.*Nada mudou/.test(r.b), r.b); assert.deepStrictEqual(lido(), VELHO, 'a conta de outra loja não entra');
    /* religou */
    fs.writeFileSync(CONTA, 'GOOD IMPORT'); r = await vai(volta(COD, 'religar-good.' + 'a'.repeat(24))); assert.deepStrictEqual([r.st, JSON.parse(r.b)], [200, { ok: true, loja: 'good', nome: 'GOOD Import', conta: 'GOOD IMPORT' }]);
    assert.deepStrictEqual([lido().access_token, lido().refresh_token, lido().expires_at > Date.now()], [ACESSO, RENOVA, true]);
    assert.ok(fs.readFileSync(ANOTA, 'utf8').split('\n').some((l) => l.includes('dados-basicos') && l.includes('Bearer ' + ACESSO)), 'a conta é conferida com o login novo');
    for (const c of ['403', 'cai']) { fs.writeFileSync(CONTA, c); r = await vai(volta(COD)); assert.deepStrictEqual([r.st, JSON.parse(r.b).conta], [200, null], 'sem o nome da conta, vale e a tela avisa'); }
    for (const s of [COD, ACESSO, RENOVA]) assert.ok(!r.b.includes(s) && !saiu.includes(s), 'nem a resposta nem o log levam o login');
    assert.strictEqual((await vai(volta(COD), H, 'inventada')).st, 404);
  } finally { srv.kill('SIGKILL'); fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log('ok — o Bling da loja é religado por uma tela: só o admin, só a conta certa, e o login antigo fica se algo não bater');
  process.exit(0);
})().catch((e) => { console.error('FALHA', e); process.exit(1); });
