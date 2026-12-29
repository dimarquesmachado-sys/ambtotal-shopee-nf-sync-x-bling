'use strict';
/* ⚠️ O LEMBRETE DE 30/10 MORA NO CÓDIGO, NÃO NA MEMÓRIA DE NINGUÉM.

   [stated 16/09] "eu nao vou lembrar. vc consegue lembrar?" — não de forma confiável: nada me cutuca numa data. Então o código avisa sozinho, no log
   do cron e na tela que o dono abre pra trabalhar. A Shopee ia exigir o CNPJ no pedido das notas do Full em 30/10/2026 e adiou pra 11/01/2027. Desde
   29/12/2026 o pedido se vira sozinho com e sem o CNPJ (test/fbs-cnpj.test.js): o aviso ficou só pra loja de quem não se sabe o CNPJ.

   28/12/2026 (auditoria do Codex, ficha A283 "Os testes do aviso de CNPJ exercitam cópias da decisão"): este teste tinha uma cópia da regra escrita aqui
   dentro e procurava frases no fonte. Agora é a função de produção com o relógio na mão, a rotina inteira com a Shopee falsa, as três rotas no
   servidor de verdade e o script do painel. Roda com: node test/lembrete-cnpj-30-out.test.js */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http'), vm = require('vm'), { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cnpj-')), NF = path.join(dir, 'fbs-nf'); fs.mkdirSync(NF);
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
Object.assign(process.env, { DATA_DIR: dir, FBS_NF_DIR: NF, FBS_DOC_TYPES: '4' });
for (const k of ['FBS_CNPJ_AMB', 'FBS_CNPJ_GOOD', 'AMB_SYNC_FBS', 'GOOD_SYNC_FBS']) delete process.env[k];
let zip = null;
require.cache[require.resolve('node-fetch')] = { id: 'nf', filename: 'nf', loaded: true, exports: async () => ({ ok: true, status: 200, arrayBuffer: async () => zip }) };
const esperaReal = global.setTimeout; global.setTimeout = (fn, ms, ...a) => esperaReal(fn, ms >= 100 ? 0 : ms, ...a);
const shopee = require('../modules/shopee-api'), fbs = require('../modules/fbs-nf'), { getConfigLoja } = require('../modules/lojas');
const CNPJ = '12345678000199', chave = '352610' + CNPJ + '55' + '001' + '000000123' + '1' + '12345678' + '1';
const com = (env, iso, fn) => {   /* a env e o relógio, só durante o `fn` */
  const antes = {}, agora = Date.now; for (const k of Object.keys(env)) { antes[k] = process.env[k]; process.env[k] = env[k]; }
  if (iso) Date.now = () => Date.parse(iso);
  const volta = () => { Date.now = agora; for (const k of Object.keys(env)) { if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k]; } };
  let r; try { r = fn(); } catch (e) { volta(); throw e; } return r && r.then ? r.finally(volta) : (volta(), r);
};
const DITO = { FBS_CNPJ_AMB: CNPJ };
const aviso = (iso, env, loja) => com(env || {}, iso, () => fbs.avisoPrazoCnpj(getConfigLoja(loja || 'amb'))) || '';
const avisos = []; const cw = console.warn, cl = console.log; console.warn = (...a) => { avisos.push(a.join(' ')); }; console.log = () => {}; console.error = () => {};

(async () => {
  assert.strictEqual(fbs.cnpjDaChave(chave), CNPJ);
  /* ═══ a virada: meia-noite de São Paulo (e não 21h do dia 10, que é a meia-noite de Londres) ═══ */
  for (const h of ['23:59:59', '21:30:00']) assert.ok(/^⚠️ FALTAM 1 DIA\(S\) .*11\/01\/2027/.test(aviso('2027-01-10T' + h + '-03:00')), 'às ' + h + ' do dia 10 ainda falta: ' + aviso('2027-01-10T' + h + '-03:00'));
  assert.ok(/JA EXIGE O CNPJ/.test(aviso('2027-01-11T00:00:00-03:00')), 'à meia-noite do dia 11, passou');
  /* ═══ sem o CNPJ da loja, por fase: diz o que falta, e nunca manda ligar nem desligar ═══ */
  for (const d of ['2026-10-31', '2026-12-29', '2027-01-05']) assert.strictEqual(aviso(d + 'T12:00:00-03:00'), '', d + ': silêncio (a data de outubro foi adiada)');
  for (const [d, re] of [['2027-01-08', /FALTAM 3 DIA/], ['2027-01-15', /JA EXIGE O CNPJ/], ['2027-06-01', /JA EXIGE O CNPJ/]]) { const a = aviso(d + 'T12:00:00-03:00'); assert.ok(re.test(a) && /esta loja NAO TEM CNPJ/.test(a) && /FBS_CNPJ_AMB/.test(a) && /AMB_SYNC_FBS=0/.test(a) && !/LIGUE|FBS_ENVIAR/i.test(a), d + ': ' + a); }
  /* ═══ com o CNPJ, dito ou descoberto, não há o que fazer em data nenhuma ═══ */
  for (const d of ['2026-12-29', '2027-01-08', '2027-01-15']) assert.strictEqual(aviso(d + 'T12:00:00-03:00', DITO), '', d);
  /* o CNPJ descoberto nas notas já importadas também resolve */
  fs.writeFileSync(path.join(NF, '_importado-amb.json'), JSON.stringify({ saida: [chave], entrada: [] }));
  assert.strictEqual(aviso('2027-01-15T12:00:00-03:00'), '', 'o CNPJ do histórico vale'); fs.unlinkSync(path.join(NF, '_importado-amb.json'));
  /* loja que declarou não usar o Full não recebe alerta que não é dela */
  for (const d of ['2026-12-29', '2027-01-08', '2027-01-15']) assert.strictEqual(aviso(d + 'T12:00:00-03:00', { GOOD_SYNC_FBS: '0' }, 'good'), '', d);
  assert.ok(aviso('2027-01-15T12:00:00-03:00', {}, 'good'), 'sem declarar, recebe');

  /* ═══ a rotina leva o aviso em TODA saída, e grita no log (é o que o cron tem) ═══ */
  let gerar = () => ({ ok: true, data: { result_list: [{ request_id: 1 }] } }), estado = 'AVAILABLE';
  shopee.shopeeApiCall = async (l, api) => (/generate_fbs/.test(api) ? gerar() : /get_fbs/.test(api) ? { ok: true, data: { result_list: [{ request_id: 1, status: estado, error_msg: estado === 'AVAILABLE' ? undefined : 'x' }] } } : { ok: true, data: { response: [{ request_id: 1, file_link: 'http://cdn/1' }] } });
  const z = new AdmZip(); z.addFile('NFe' + chave + '.xml', Buffer.from('<NFe><infNFe Id="NFe' + chave + '"><ide><tpNF>1</tpNF></ide><emit><CNPJ>' + CNPJ + '</CNPJ></emit></infNFe></NFe>')); zip = z.toBuffer();
  const rodar = (env, iso) => { avisos.length = 0; return com(env || {}, iso || '2027-01-15T12:00:00-03:00', () => fbs.rotina(getConfigLoja('amb'), {})); };
  const leva = (r, qual) => { assert.ok(/JA EXIGE O CNPJ/.test(r.aviso_prazo || ''), qual + ': o aviso vai na resposta — ' + JSON.stringify(r).slice(0, 300)); assert.ok(avisos.some((x) => /^\[amb FBS\] .*JA EXIGE O CNPJ/.test(x)), qual + ': e no log'); };
  let r = await rodar(); assert.strictEqual(r.novas.saida, 1); leva(r, 'com o ZIP baixado (o caso mais comum, onde ele sumia)');
  r = await rodar(DITO); assert.deepStrictEqual([r.ok, r.aviso_prazo, avisos.filter((x) => /CNPJ/.test(x))], [true, null, []], 'resolvido: silêncio');
  zip = new AdmZip().toBuffer(); estado = 'FAILED'; r = await rodar(); assert.ok(r.sem_documento); leva(r, 'sem documento pronto'); estado = 'AVAILABLE';
  gerar = () => ({ ok: true, data: { result_list: [] } }); r = await rodar(); assert.ok(r.sem_documento); leva(r, 'nenhuma nota no período');
  gerar = () => ({ ok: false, data: { error: 'system_busy' } }); r = await rodar(); assert.ok(/system_busy/.test(r.erro_api)); leva(r, 'recusa temporária');
  r = await rodar({ AMB_SYNC_FBS: '0' }); assert.deepStrictEqual([r.sem_full, r.aviso_prazo], [true, null], 'empresa sem Full: sai limpa (a 1ª versão quebrava aqui, com o aviso usado antes de existir)');

  /* ═══ as rotas remontam a resposta: o aviso tem que chegar na extensão e no painel ═══ */
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const arq = path.join(dir, 'shopee.json'); fs.writeFileSync(arq, JSON.stringify({ '/api/v2/order/generate_fbs_invoices': { result_list: [] } }));
  fs.mkdirSync(path.join(dir, 'amb'), { recursive: true }); fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.parse('2027-03-01') }));
  /* o servidor de verdade, com o relógio dele em 15/01/2027: depois da data */
  const relogio = path.join(dir, 'relogio.js'); fs.writeFileSync(relogio, 'const d = ' + (Date.parse('2027-01-15T12:00:00-03:00') - Date.now()) + ', n = Date.now; Date.now = () => n() + d;');
  const subir = async (extra) => {
    const env = Object.assign({ PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, FBS_NF_DIR: NF, FBS_DOC_TYPES: '4', ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2', AMB_SYNC_SHOPEE_PARTNER_ID: '1001', AMB_SYNC_SHOPEE_PARTNER_KEY: 'pk-de-teste', SHOPEE_FALSA: arq }, extra);
    const srv = spawn(process.execPath, ['-r', relogio, '-r', path.join(__dirname, '_shopee-falsa.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
    const pedir = (cam) => new Promise((ok, nok) => { http.get({ host: '127.0.0.1', port: porta, path: cam, headers: { 'x-internal-key': 'chave-do-teste-2' }, agent: false }, (x) => { let b = ''; x.on('data', (d) => { b += d; }); x.on('end', () => ok(b)); }).on('error', nok); });
    for (let i = 0; ; i++) { try { await pedir('/health'); break; } catch (e) { if (i > 150) { srv.kill('SIGKILL'); throw new Error('nao subiu'); } await new Promise((ok) => esperaReal(ok, 100)); } }
    return { pedir, json: async (c) => JSON.parse(await pedir(c)), fechar: () => new Promise((ok) => { srv.on('exit', ok); srv.kill('SIGKILL'); }) };
  };
  const ROTAS = ['/amb/fbs/pendentes', '/amb/fbs/ext/estado', '/amb/fbs/ext/buscar'];   /* o painel; a extensão ao abrir o Bling; o Ctrl+Alt+S */
  let s = await subir({}), html, comAviso;
  try {
    for (const c of ROTAS) { const j = await s.json(c); assert.ok(j.ok && /JA EXIGE O CNPJ/.test(j.aviso_prazo || ''), c + ' leva o aviso: ' + JSON.stringify(j).slice(0, 300)); }
    comAviso = await s.json(ROTAS[0]); html = await s.pedir('/amb/fbs/painel?k=chave-do-teste-1');
  } finally { await s.fechar(); }
  s = await subir(DITO); let semAviso;
  try { for (const c of ROTAS) assert.strictEqual((await s.json(c)).aviso_prazo, null, c + ': resolvido, sem aviso'); semAviso = await s.json(ROTAS[0]); } finally { await s.fechar(); }

  /* ═══ o painel: a faixa aparece ao abrir, sem clicar em Buscar, e some quando resolve ═══ */
  const script = (/<script>([\s\S]*?)<\/script>/.exec(html) || [])[1]; assert.ok(script && /function listar/.test(script), 'achei o script do painel: ' + html.slice(0, 200));
  const nos = {}; const no = (id) => { const n = { id, style: {}, innerHTML: '', textContent: '', parentNode: null }; return n; };
  const corpo = { insertBefore: (n) => { n.parentNode = corpo; nos[n.id] = n; }, removeChild: (n) => { n.parentNode = null; delete nos[n.id]; } };
  for (const id of ['lista', 'msg']) { nos[id] = no(id); nos[id].parentNode = corpo; }
  let resposta = comAviso;
  const tela = vm.createContext({ document: { getElementById: (id) => nos[id] || null, createElement: () => no('') }, location: { search: '?k=x' }, URLSearchParams, encodeURIComponent, console, fetch: async () => ({ ok: true, json: async () => resposta }) });
  vm.runInContext(script, tela); await vm.runInContext('listar()', tela);
  assert.ok(nos.avisoPrazo && nos.avisoPrazo.textContent === comAviso.aviso_prazo, 'a faixa está na tela');
  await vm.runInContext('listar()', tela); assert.ok(nos.avisoPrazo, 'e uma só, na segunda leitura');
  resposta = semAviso; await vm.runInContext('listar()', tela); assert.strictEqual(nos.avisoPrazo, undefined, 'resolveu: a faixa sai (senão ele acha que não adiantou)');
  console.warn = cw; cl('=== TODOS OS CASOS PASSARAM (o aviso do CNPJ do Full)');
  process.exit(0);
})().catch((e) => { process.stderr.write('FALHOU: ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
