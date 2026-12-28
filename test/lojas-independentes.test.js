'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHAS A275 E A277:
     A275 "Uma loja lenta segura o cron e as operações manuais das três": as lojas ao mesmo tempo, cada uma com a trava e o tempo dela; a espera
          da validação da NF não para a fila; o reinício no meio retoma da validação sem mandar o XML de novo;
     A277 "A espera local permite rajadas e ignora o prazo do Bling": cinco pedidos juntos saem um de cada vez, e o Retry-After vale.
   Roda o motor, o bling-api e o shopee-api DE PRODUÇÃO num RELÓGIO FALSO (setTimeout e Date.now): dá pra medir quem sai em que instante, e uma
   espera de 5 minutos roda na hora. Sem rede.
   Roda com: node test/lojas-independentes.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lojas-ind-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
for (const p of ['AMB', 'GIRASSOL', 'GOOD']) Object.assign(process.env, { [p + '_SYNC_SHOPEE_PARTNER_ID']: '123', [p + '_SYNC_SHOPEE_PARTNER_KEY']: 'pk-' + p, [p + '_SYNC_BLING_CLIENT_ID']: 'c', [p + '_SYNC_BLING_CLIENT_SECRET']: 's' });
for (const k of ['BLING_RITMO_URL', 'BLING_RITMO_KEY', 'FBS_CNPJ_AMB', 'FBS_CNPJ_GIRASSOL', 'FBS_CNPJ_GOOD']) delete process.env[k];

/* ═══ o relógio falso ═══ */
let agora = 1798480000000, serie = 0;
const fila = [];
Date.now = () => agora;
global.setTimeout = (fn, ms, ...a) => { const t = { quando: agora + Math.max(0, Number(ms) || 0), n: ++serie, fn: () => fn(...a), unref() { return t; }, ref() { return t; } }; fila.push(t); return t; };
global.clearTimeout = (t) => { const i = fila.indexOf(t); if (i >= 0) fila.splice(i, 1); };
const respira = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
/* anda o relógio até a promessa resolver → { ok, erro, em } (em = ms do começo ao fim) */
async function andar(promessa, teto = 40 * 60000) {
  const t0 = agora; let fim = null;
  promessa.then((v) => { fim = { ok: v, em: agora - t0 }; }, (e) => { fim = { erro: e, em: agora - t0 }; });
  for (;;) {
    await respira();
    if (fim) return fim;
    if (!fila.length || agora - t0 > teto) throw new Error('parou sem resolver, aos ' + (agora - t0) + ' ms (' + fila.length + ' na fila)');
    fila.sort((a, b) => a.quando - b.quando || a.n - b.n);
    const t = fila.shift(); agora = Math.max(agora, t.quando); t.fn();
  }
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

/* ═══ o mundo falso ═══ */
const LOJAS = { 1: 'amb', 2: 'girassol', 3: 'good' };
for (const [n, k] of Object.entries(LOJAS)) {
  fs.mkdirSync(path.join(dir, k), { recursive: true });
  fs.writeFileSync(path.join(dir, k, 'tokens-shopee.json'), JSON.stringify({ access_token: 'ts-' + k, refresh_token: 'r', shop_id: n, expires_at: agora + 1e12 }));
  fs.writeFileSync(path.join(dir, k, 'tokens-bling.json'), JSON.stringify({ access_token: 'tb-' + k, refresh_token: 'r', expires_at: agora + 1e12 }));
}
const chaveDe = (n) => ('35' + '2612' + '12345678000199' + '55' + '001' + String(n).padStart(9, '0') + '1' + '12345678').padEnd(44, '0');
const xmlDe = (n) => '<?xml version="1.0"?>\n<nfeProc versao="4.00"><NFe><infNFe Id="NFe' + chaveDe(n) + '"><ide><serie>1</serie><nNF>' + n + '</nNF></ide><emit><CNPJ>12345678000199</CNPJ></emit></infNFe></NFe><protNFe><infProt><chNFe>' + chaveDe(n) + '</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>';
const J = JSON.stringify;
const resp = (status, corpo, cab) => { const t = typeof corpo === 'string' ? corpo : J(corpo); return { ok: status < 300, status, headers: { get: (h) => (cab || {})[String(h).toLowerCase()] || null }, text: async () => t, json: async () => JSON.parse(t), buffer: async () => Buffer.from(t) }; };
/* M.pendentes[loja] = [[order_sn, nº da NF]] ; M.prontoEm(loja, sn) ; M.trava(u, loja) → true = a resposta nunca vem ; M.bling(u, loja) → resposta que passa na frente */
const M = {}; let saidas = [], semPrazo = [];
const zerar = (o) => { Object.assign(M, { pendentes: {}, latencia: 50, trava: () => false, bling: () => null, validaMs: 25000, subiu: {}, ritmo: null }, o || {}); saidas = []; semPrazo = []; };
async function falso(url, op) {
  const u = new URL(String(url)); op = op || {};
  if (/bling-ritmo/.test(u.pathname)) { saidas.push({ em: agora, loja: u.searchParams.get('conta'), p: 'ritmo:' + u.pathname.split('/').pop(), q: u.search }); return M.ritmo(u); }
  const doBling = /bling/.test(u.hostname);
  const loja = doBling ? String((op.headers && op.headers.Authorization) || u.searchParams.get('l') || '').replace(/^Bearer tb-/, '') : LOJAS[u.searchParams.get('shop_id')];
  const p = u.pathname.replace('/Api/v3', '').split('/').slice(doBling ? 1 : -1).join('/');
  const corpo = typeof op.body === 'string' ? JSON.parse(op.body) : null;
  const sn = u.searchParams.get('order_sn') || u.searchParams.get('order_sn_list') || (corpo && corpo.order_sn) || (op.body && op.body._sn) || null;
  saidas.push({ em: agora, loja, p, sn, bling: doBling });
  if (!(op.timeout > 0)) semPrazo.push(p);
  if (M.trava(u, loja)) { if (!(op.timeout > 0)) return new Promise(() => {}); await espera(op.timeout); throw Object.assign(new Error('network timeout'), { type: 'request-timeout' }); }
  await espera(M.latencia);
  const daLoja = M.pendentes[loja] || [];
  if (doBling) {
    const r = M.bling(u, loja); if (r) return r;
    if (p === 'x.xml') return resp(200, xmlDe(Number(u.searchParams.get('n'))));
    if (p === 'pedidos/vendas') return resp(200, { data: daLoja.map(([s, n]) => ({ id: n, numeroLoja: s })) });
    let m = /^pedidos\/vendas\/(\d+)$/.exec(p); if (m) return resp(200, { data: { id: Number(m[1]), notaFiscal: { id: Number(m[1]) } } });
    m = /^nfe\/(\d+)$/.exec(p); if (m) return resp(200, { data: { id: Number(m[1]), situacao: 5, chaveAcesso: chaveDe(m[1]), numero: String(m[1]), serie: 1, xml: 'https://xml.bling.com.br/x.xml?l=' + loja + '&n=' + m[1] } });
    return resp(200, { data: [] });
  }
  if (p === 'get_order_list') return resp(200, { error: '', response: { more: false, order_list: u.searchParams.get('order_status') === 'INVOICE_PENDING' ? daLoja.map(([s]) => ({ order_sn: s })) : [] } });
  if (p === 'get_order_detail') {
    const campos = u.searchParams.get('response_optional_fields') || '';
    return resp(200, { error: '', response: { order_list: sn.split(',').map((s) => (/shipping_carrier/.test(campos) ? { order_sn: s, fulfillment_flag: 'fulfilled_by_local_seller', shipping_carrier: 'Shopee Xpress' }
      : { order_sn: s, order_status: M.subiu[s] && agora - M.subiu[s] >= M.validaMs ? 'READY_TO_SHIP' : 'INVOICE_PENDING', package_list: [{ package_number: 'P' + s }] })) } });
  }
  if (p === 'upload_invoice_doc') { const s = /name="order_sn"\r\n\r\n([^\r]+)/.exec(op.body.getBuffer ? op.body.getBuffer().toString() : '')[1]; saidas[saidas.length - 1].sn = s; saidas.filter((x) => x.p === p && !x.sn).forEach((x) => { x.sn = s; }); if (!M.subiu[s]) M.subiu[s] = agora; return resp(200, { error: '', response: {} }); }
  if (p === 'get_shipping_parameter') return resp(200, { error: '', response: { info_needed: { dropoff: [] } } });
  if (p === 'ship_order') return resp(200, { error: '', response: {} });
  return resp(404, { error: 'rota falsa', message: p });
}
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: falso };
const MOD = (n) => require.resolve(path.join(__dirname, '..', 'modules', n));
const registro = [];
let bling, engine, trava, loja;
function subirServico() {   /* = o serviço que reiniciou: os módulos de novo, a memória zerada, o disco como estava */
  for (const n of ['bling-api', 'shopee-api', 'sync-engine', 'shopee-nf-conferencia', 'trava-por-loja', 'token-manager']) delete require.cache[MOD(n + '.js')];
  require.cache[MOD('supabase-log.js')] = { id: 'log', filename: MOD('supabase-log.js'), loaded: true, exports: { logSync: async (x) => { registro.push(x); }, jaSincronizado: async () => false, lerLogDoDisco: () => [] } };
  bling = require('../modules/bling-api'); engine = require('../modules/sync-engine'); trava = require('../modules/trava-por-loja');
  loja = require('../modules/lojas').getConfigLoja;
}
subirServico();
const calado = console.log; const aviso = console.warn; const erroC = console.error;
if (!process.env.FALAR) { console.log = () => {}; console.warn = () => {}; console.error = () => {}; }
const semProva = () => { for (const k of Object.values(LOJAS)) { try { fs.unlinkSync(path.join(dir, k, 'nf-enviadas-shopee.json')); } catch (e) { /* não havia */ } } };
const novo = (o) => { subirServico(); semProva(); zerar(o); registro.length = 0; };
const de = (k, re) => saidas.filter((s) => s.loja === k && (!re || re.test(s.p)));
const U = 'https://api.bling.com.br/Api/v3/coisa/';
const vezes = (k, n) => Array.from({ length: n }, (_, i) => bling.blingFetch(loja(k), U + i));
const NFS = (p, n, de0) => Array.from({ length: n }, (_, i) => [p + i, (de0 || 100) + i]);

(async () => {
  /* ═══ A277 — a fila ═══ */
  novo();
  let r = await andar(Promise.all([...vezes('amb', 5), ...vezes('good', 2)]));
  assert.ok(!r.erro, String(r.erro && r.erro.stack));
  const intervalos = (k) => de(k).map((s) => s.em).sort((a, b) => a - b).map((t, i, l) => (i ? t - l[i - 1] : 0)).slice(1);
  assert.deepStrictEqual([intervalos('amb').every((x) => x >= 400), intervalos('amb').length], [true, 4], 'cinco juntas saem uma de cada vez: ' + intervalos('amb').join());
  assert.strictEqual(de('good')[0].em, de('amb')[0].em, 'o limite é da conta: a outra loja sai na hora');

  /* o prazo do Bling */
  let recusas = 1;
  novo({ bling: (u, k) => (k === 'amb' && recusas-- > 0 ? resp(429, '{}', { 'retry-after': '30' }) : null) });
  r = await andar(Promise.all([bling.blingFetch(loja('amb'), U + 'a'), bling.blingFetch(loja('amb'), U + 'b'), espera(1000).then(() => bling.blingFetch(loja('good'), U + 'c'))]));
  assert.ok(!r.erro && r.ok.every((x) => x.status === 200));
  let t = de('amb').map((s) => s.em - de('amb')[0].em);
  assert.deepStrictEqual([t.length, t[1] >= 30000 && t[1] < 31000, t[2] - t[1] >= 400], [3, true, true], 'o 429 com 30 s: a CONTA inteira espera os 30 s (também a que estava na fila), e volta sem rajada — ' + t.join());
  assert.ok(de('good')[0].em - de('amb')[0].em < 1100, 'a outra conta não para');
  recusas = 1;
  novo({ bling: () => (recusas-- > 0 ? resp(429, '{}', { 'retry-after': new Date(agora + 20000).toUTCString() }) : null) });
  r = await andar(bling.blingFetch(loja('amb'), U + 'a'));
  assert.ok(r.ok.status === 200 && r.em >= 19000 && r.em < 22000, 'o prazo em data: ' + r.em);
  recusas = 1;
  novo({ bling: () => (recusas-- > 0 ? resp(429, '{}') : null) });
  r = await andar(bling.blingFetch(loja('amb'), U + 'a'));
  assert.ok(r.ok.status === 200 && r.em >= 1200 && r.em < 2500, 'sem prazo: os 1,2 s de sempre — ' + r.em);
  assert.deepStrictEqual([bling.prazoDoBling('7'), bling.prazoDoBling('0'), bling.prazoDoBling(''), bling.prazoDoBling(null), bling.prazoDoBling('logo')], [7000, 0, null, null, null]);
  /* prazo maior que o que dá pra esperar: não fica preso, e ninguém mais chama enquanto dura */
  novo({ bling: (u, k) => (k === 'amb' ? resp(429, '{}', { 'retry-after': '300' }) : null) });
  r = await andar(bling.blingFetch(loja('amb'), U + 'a'));
  assert.deepStrictEqual([r.erro && r.erro.codigo, r.em < 1000, r.erro.ate - agora > 290000, de('amb').length], ['bling_em_pausa', true, true, 1], 'pausa de 5 min: sobe na hora, sem repetir');
  r = await andar(Promise.all([bling.blingFetch(loja('amb'), U + 'b').catch((e) => e.codigo), bling.blingFetch(loja('good'), U + 'c').then((x) => x.status)]));
  assert.deepStrictEqual([r.ok, de('amb').length], [['bling_em_pausa', 200], 1], 'e as próximas dessa conta nem chamam o Bling');
  /* a fila comprida não vira erro por causa de uma pausa curta */
  recusas = 1;
  novo({ latencia: 5, bling: (u) => (/\/170$/.test(u.pathname) && recusas-- > 0 ? resp(429, '{}', { 'retry-after': '2' }) : null) });
  r = await andar(Promise.all(vezes('amb', 200)));
  assert.ok(!r.erro && r.ok.every((x) => x.status === 200), 'duzentas juntas, com uma pausa de 2 s depois de um minuto de fila: todas passam — ' + (r.erro && r.erro.message));

  /* o porteiro do Mover */
  process.env.BLING_RITMO_URL = 'https://mover.exemplo'; process.env.BLING_RITMO_KEY = 'k';
  novo({ ritmo: () => resp(200, { ok: false, pausa_s: 120, motivo: 'pausa global da conta (429 recente ou resfriamento de boot; degrau 2)' }) });
  r = await andar(bling.blingFetch(loja('amb'), U + 'a'));
  assert.deepStrictEqual([r.erro && r.erro.codigo, de('amb').filter((s) => !/ritmo/.test(s.p)).length], ['bling_em_pausa', 0], 'o porteiro diz que a conta está em pausa de 2 min: não chama o Bling assim mesmo');
  let pedidos = 0;
  novo({ ritmo: (u) => resp(200, /permissao/.test(u.pathname) ? (pedidos++ ? { ok: true, ficha: 'F1' } : { ok: false, pausa_s: 15, motivo: 'pausa global da conta (…)' }) : { ok: true }) });
  r = await andar(bling.blingFetch(loja('amb'), U + 'a'));
  assert.deepStrictEqual([r.ok && r.ok.status, r.em >= 15000 && r.em < 17000, saidas.some((s) => /aviso-ok/.test(s.p) && /ficha=F1/.test(s.q))], [200, true, true], 'pausa que cabe: espera, pede a vez de novo e avisa o sucesso');
  novo({ ritmo: () => resp(200, { ok: false, pausa_s: 30000, motivo: 'cota diária da conta (100000) esgotada pra prioridade operacao' }) });
  r = await andar(bling.blingFetch(loja('amb'), U + 'a'));
  assert.ok(r.ok && r.ok.status === 200 && r.em >= 60000 && r.em < 75000, 'a cota diária do porteiro segue como era: 1 min e passa (a NF do dia não para)');
  novo({ ritmo: () => { throw new Error('fora do ar'); } });
  r = await andar(Promise.all(vezes('amb', 5)));
  assert.deepStrictEqual([!r.erro, intervalos('amb').filter((x) => x > 0).every((x) => x >= 400)], [true, true], 'o porteiro fora do ar: a fila de casa segura a rajada');
  delete process.env.BLING_RITMO_URL; delete process.env.BLING_RITMO_KEY;

  /* ═══ A275 — a loja lenta ═══ */
  novo({ pendentes: { amb: NFS('A', 1), girassol: NFS('G', 2, 200), good: NFS('O', 1, 300) }, trava: (u, k) => k === 'amb' });
  r = await andar(engine.cicloTodasLojas({}));
  assert.ok(!r.erro, String(r.erro && r.erro.stack));
  const L = r.ok.lojas;
  assert.deepStrictEqual([L.girassol.sucessos, L.good.sucessos, /timeout/.test(L.amb.erro_geral)], [2, 1, true], 'a loja sem resposta desiste no prazo; as outras duas organizam os envios: ' + J(L));
  assert.ok(de('good', /ship_order/)[0].em - saidas[0].em < 40000, 'e não esperam por ela');
  assert.deepStrictEqual(semPrazo, [], 'nenhuma chamada sem prazo');

  /* dez notas: a espera da validação é uma só */
  novo({ pendentes: { girassol: NFS('G', 10, 200), amb: NFS('A', 1) } });
  r = await andar(engine.cicloTodasLojas({}));
  assert.deepStrictEqual([r.ok.lojas.girassol.sucessos, r.ok.lojas.girassol.processados, r.ok.lojas.girassol.erros, r.ok.lojas.amb.sucessos], [10, 10, 0, 1]);
  assert.ok(r.em < 120000, 'dez NFs novas em menos de 2 min (eram mais de 5): ' + r.em);
  for (const [sn] of M.pendentes.girassol) {
    const sobe = saidas.filter((s) => s.p === 'upload_invoice_doc' && s.sn === sn), vai = saidas.filter((s) => s.p === 'ship_order' && s.sn === sn);
    assert.deepStrictEqual([sobe.length, vai.length, vai[0].em - sobe[0].em >= 30000], [1, 1, true], sn + ': uma nota, um envio, e os 30 s da validação respeitados');
  }

  /* reiniciou entre a nota e o envio: retoma da validação */
  novo({ pendentes: { amb: NFS('A', 1) }, validaMs: 100000 });
  r = await andar(engine.cicloLoja(loja('amb')));
  assert.deepStrictEqual([r.ok.detalhes.map((d) => d.status), de('amb', /upload/).length], [['aguardando_prontidao'], 1]);
  subirServico();
  r = await andar(espera(300000).then(() => engine.cicloLoja(loja('amb'))));
  assert.deepStrictEqual([r.ok.sucessos, de('amb', /upload/).length, de('amb', /ship_order/).length], [1, 1, 1], 'o serviço que reiniciou organiza o envio sem mandar o XML de novo');
  novo({ pendentes: { amb: NFS('A', 1) } });
  const prova = require('../modules/shopee-nf-conferencia');
  prova.anotarNotaEnviada('amb', 'A0', chaveDe(100)); M.subiu.A0 = agora;   /* subiu, e o serviço caiu 10 s depois */
  const subiuEm = agora;
  r = await andar(espera(10000).then(() => engine.processarPedido(loja('amb'), 'A0')));
  assert.deepStrictEqual([r.ok.status, de('amb', /upload/).length, de('amb', /ship_order/)[0].em - subiuEm >= 30000, r.em < 35000], ['sucesso', 0, true, true], 'caiu durante a espera: espera só o que falta');
  novo({ pendentes: { amb: NFS('A', 1) } });
  prova.anotarNotaEnviada('amb', 'A0', chaveDe(999));
  r = await andar(engine.processarPedido(loja('amb'), 'A0'));
  assert.deepStrictEqual([r.ok.status, de('amb', /upload/).length], ['sucesso', 1], 'a que subiu há pouco era OUTRA nota: a desta venda sobe');
  /* não ficou pronta em 20 min: manda outra vez, como sempre */
  novo({ pendentes: { amb: NFS('A', 1) }, validaMs: 1e12 });
  await andar(engine.cicloLoja(loja('amb')));
  await andar(espera(10 * 60000).then(() => engine.cicloLoja(loja('amb'))));
  assert.strictEqual(de('amb', /upload/).length, 1);
  await andar(espera(11 * 60000).then(() => engine.cicloLoja(loja('amb'))));
  assert.strictEqual(de('amb', /upload/).length, 2, 'passados 20 min sem ficar pronta, sobe de novo');

  /* o tempo do ciclo acaba: o resto fica pro próximo, e quem não foi atendido vai na frente */
  novo({ pendentes: { amb: NFS('A', 12) }, validaMs: 1e12 });
  r = await andar(engine.cicloLoja(loja('amb'), { orcamentoMs: 15000 }));
  const n1 = r.ok.processados;
  assert.ok(n1 >= 2 && n1 < 12 && r.ok.adiados === 12 - n1 && /tempo do ciclo/.test(r.ok.motivo_adiados) && r.em < 60000, J(r.ok));
  saidas = [];
  r = await andar(engine.cicloLoja(loja('amb'), { orcamentoMs: 15000 }));
  assert.strictEqual(de('amb', /upload/)[0].sn, 'A' + n1, 'o próximo ciclo começa pelo primeiro que não foi atendido');

  /* a pausa do Bling no meio do ciclo */
  let k429 = 0;
  const pausaNoTerceiro = (s) => (u, k) => (k === 'amb' && /vendas\/102$/.test(u.pathname) && !k429++ ? resp(429, '{}', { 'retry-after': String(s) }) : null);
  novo({ pendentes: { amb: NFS('A', 4) }, bling: pausaNoTerceiro(180) });
  r = await andar(engine.cicloLoja(loja('amb')));
  assert.deepStrictEqual([r.ok.sucessos, r.ok.processados, r.ok.erros, r.ok.adiados, r.em >= 180000], [4, 4, 0, undefined, true], '3 min cabem no ciclo: espera e termina — ' + J(r.ok));
  const p102 = saidas.filter((s) => s.p === 'pedidos/vendas/102').map((s) => s.em);
  assert.ok(p102[1] - p102[0] >= 180000, 'sem chamar antes do prazo');
  assert.ok(saidas.filter((s) => s.p === 'ship_order' && ['A0', 'A1'].includes(s.sn)).every((s) => s.em < p102[1] - 100000), 'e os que já tinham a nota saem durante a pausa');
  k429 = 0;
  novo({ pendentes: { amb: NFS('A', 4) }, bling: pausaNoTerceiro(1800) });
  r = await andar(engine.cicloLoja(loja('amb')));
  assert.deepStrictEqual([r.ok.sucessos, r.ok.erros, r.ok.adiados, /pediu pausa/.test(r.ok.motivo_adiados), r.em < 60000, registro.some((x) => x.status === 'erro')], [2, 0, 2, true, true, false], '30 min não cabem: os dois com nota saem, o resto fica pro próximo, sem virar falha — ' + J(r.ok));

  /* a trava é da loja */
  novo({ pendentes: { amb: NFS('A', 1), good: NFS('O', 1, 300) } });
  const soltar = trava.pegar('amb', 'pedido único');
  assert.strictEqual(trava.pegar('amb', 'ciclo'), null);
  r = await andar(engine.cicloTodasLojas({}));
  assert.deepStrictEqual([r.ok.lojas.amb.ocupada.quem, r.ok.lojas.good.sucessos, de('amb').length], ['pedido único', 1, 0], 'a ocupada é pulada, a outra roda');
  assert.ok(/ocupada agora \(pedido único, há \d+ s\)/.test(trava.recado('amb')));
  soltar(); const outra = trava.pegar('amb', 'x'); soltar();
  assert.strictEqual(trava.pegar('amb', 'y'), null, 'soltar duas vezes não abre a trava de quem veio depois');
  outra(); assert.strictEqual(trava.recado('amb'), null);
  r = await andar(engine.cicloTodasLojas({}));
  assert.deepStrictEqual([r.ok.lojas.amb.sucessos, trava.quemOcupa('amb'), trava.quemOcupa('good')], [1, null, null], 'e o ciclo solta a trava no fim');
  calado('=== TODOS OS CASOS PASSARAM (lojas independentes)');
  process.exit(0);
})().catch((e) => { console.log = calado; console.warn = aviso; console.error = erroC; console.error('FALHOU:', (e && e.stack) || e); process.exit(1); });
