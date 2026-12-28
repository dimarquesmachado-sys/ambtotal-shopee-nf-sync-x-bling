'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHAS A270, A271 E A274 (a lista de devoluções da Shopee, que o Devoluções usa no bipe):
     A270 "Consulta curta serve de resposta para pesquisa de 120 dias": a lista guardada sabe de quantos dias ela é;
     A271 "A consulta individual ignora a segunda página e a lista coletiva também pode ser cortada": todas as páginas, e o corte é dito;
     A274 "A devolução seleciona o SKU pai mesmo com variação identificada": a variação na frente, o pai como alternativa.
   O leitor e a guarda de produção; e as rotas, no server.js de verdade com a Shopee falsa.
   Roda com: node test/lista-devolucoes-inteira.test.js */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http'), { spawn } = require('child_process');
const shopee = require('../modules/shopee-api'), L = require('../modules/shopee-lista-devolucoes'), det = require('../modules/shopee-devolucoes-detalhe');
const DIA = 86400, AGORA = Math.floor(Date.now() / 1000), loja = { key: 'amb' };
const dev = (n, dias, extra) => Object.assign({ return_sn: 'R' + n, order_sn: 'V' + n, status: 'PROCESSING', create_time: AGORA - Math.round(dias * DIA), update_time: AGORA }, extra || {});
/* uma conta com estas devoluções: responde por período e página, como a Shopee */
let conta, idas = [];
const conta0 = (devs, o = {}) => (ini, fim, pg, tam) => {
  const no = devs.filter((d) => d.create_time >= ini && d.create_time <= fim), p = pg - (o.base || 0);
  if (p < 0) return o.repete ? conta0(devs)(ini, fim, 0, tam) : { ok: false, data: { error: 'error_param', message: 'page_no must be greater than 0' } };
  const itens = no.slice(p * tam, (p + 1) * tam); return { ok: true, data: { error: '', response: Object.assign({ return: itens }, o.semMore ? {} : { more: no.length > (p + 1) * tam }) } };
};
shopee.shopeeApiCall = async (l, ep, m, b, q) => { const u = new URLSearchParams(q), a = ['create_time_from', 'create_time_to', 'page_no', 'page_size'].map((k) => Number(u.get(k))); idas.push(a); assert.ok(a[1] - a[0] <= 15 * DIA, 'o limite da Shopee é 15 dias'); const r = conta(...a); if (r instanceof Error) throw r; return r; };
const ler = (dias, o) => { idas = []; return L.lerDevolucoes(loja, AGORA - dias * DIA, AGORA, Object.assign({ pausaMs: 0 }, o)); };
const muitas = (n, dias) => Array.from({ length: n }, (_, i) => dev(i, dias));

(async () => {
  /* ═══ A271 — o leitor ═══ */
  conta = conta0(muitas(950, 3).concat(dev('A', 30), dev('B', 59)));
  let r = await ler(60);
  assert.deepStrictEqual([r.lista.length, r.cortes, r.falhou, r.fatias, idas.length], [952, [], null, 5, 14], 'dez páginas num trecho (antes: 1 na chegada, 7 na lista)');
  conta = conta0(muitas(100, 3)); r = await ler(10); assert.deepStrictEqual([r.lista.length, r.cortes, idas.length], [100, [], 1], '100 exatas com more: false é trecho inteiro');
  conta = conta0(muitas(150, 3), { semMore: true }); r = await ler(10); assert.deepStrictEqual([r.lista.length, idas.length], [150, 2], 'sem o `more`, a página cheia pode ter mais');
  conta = conta0(muitas(150, 3), { base: 1 }); r = await ler(20); assert.deepStrictEqual([r.lista.length, r.cortes, r.base, idas.map((a) => a[2])], [150, [], 1, [0, 1, 2, 1]], 'a conta que conta do 1');
  conta = conta0(muitas(150, 3), { base: 1, repete: true }); r = await ler(10); assert.deepStrictEqual([r.lista.length, r.cortes], [150, []], 'a que aceita o 0 e repete a 1ª');
  /* o que não deu pra ler é dito */
  conta = conta0(muitas(450, 3)); r = await ler(10, { maxPaginas: 3 }); assert.deepStrictEqual([r.lista.length, r.cortes], [300, ['mais de 300 devolucoes num trecho de 14 dias']]);
  conta = () => ({ ok: true, data: { response: { more: true, return: [dev(1, 3)] } } }); r = await ler(10); assert.deepStrictEqual([r.lista.length, r.cortes, idas.length], [1, ['a Shopee disse que tem mais e nao mandou'], 3], 'a mesma página pra sempre não prende o leitor');
  conta = () => ({ ok: true, data: { response: { more: true, return: [] } } }); r = await ler(10); assert.deepStrictEqual([r.cortes.length, idas.length], [1, 1]);
  conta = () => ({ ok: true, data: { response: { more: false } } }); r = await ler(10); assert.deepStrictEqual([r.lista, r.cortes], [[], []], 'vazia sem o campo');
  conta = () => ({ ok: true, data: { response: {} } }); r = await ler(10); assert.deepStrictEqual(r.cortes, ['resposta sem a lista'], 'sem nada não é "nenhuma"');
  const base = conta0([dev(1, 3), dev(2, 20)]);
  conta = (ini, ...a) => (ini < AGORA - 15 * DIA ? { ok: false, data: { error: 'error_auth', message: 'x' } } : base(ini, ...a));
  r = await ler(28); assert.deepStrictEqual([r.lista.map((d) => d.return_sn), r.cortes, r.falhou], [['R1'], ['error_auth / x'], null], 'um trecho recusado: segue nos outros');
  r = await ler(60, { parar: true }); assert.deepStrictEqual([r.falhou, idas.length], ['error_auth / x', 2], 'com `parar`, a primeira recusa encerra');
  conta = () => new Error('socket hang up'); r = await ler(10); assert.deepStrictEqual(r.cortes, ['rede / socket hang up']);

  /* ═══ A270 — a guarda ═══ */
  const T = 1e12, seg = (dias) => T / 1000 - dias * DIA, d = (n, dias, x) => Object.assign({ return_sn: n, create_time: seg(dias) }, x || {}), sns = (g) => g && g.dados.map((x) => x.return_sn).sort();
  L.guardar('a', { de: seg(1), dados: [d('N', 0.5)], incompleto: [] }, T);
  assert.deepStrictEqual([sns(L.guardada('a', seg(1), T)), L.guardada('a', seg(120), T), L.guardada('b', seg(1), T)], [['N'], null, null], 'A270: a de 1 dia não responde por 120, nem por outra loja');
  L.guardar('a', { de: seg(120), dados: [d('N', 0.5), d('V', 100)], incompleto: [] }, T);
  assert.deepStrictEqual([sns(L.guardada('a', seg(120), T)), sns(L.guardada('a', seg(1), T)), L.guardada('a', seg(121), T)], [['N', 'V'], ['N'], null], 'e a de 120 responde pela de 1, recortada');
  assert.deepStrictEqual([!!L.guardada('a', seg(120), T + 9 * 60000), L.guardada('a', seg(120), T + 10 * 60000)], [true, null], '10 minutos');
  /* a consulta curta forçada atualiza os dias dela e não encolhe a guarda */
  const curta = L.guardar('a', { de: seg(1), dados: [d('N', 0.5, { status: 'novo' }), d('M', 0.1)], incompleto: [] }, T + 60000);
  assert.deepStrictEqual([sns(curta), sns(L.guardada('a', seg(120), T + 60000)), L.guardada('a', seg(1), T).dados.find((x) => x.return_sn === 'N').status, L.guardada('a', seg(120), T + 10 * 60000)], [['M', 'N'], ['M', 'N', 'V'], 'novo', null], 'e a idade é a da parte mais velha');
  /* a leitura cortada não apaga o que já se sabia, vale pouco e vai marcada */
  const c = L.guardar('a', { de: seg(120), dados: [d('N', 0.5)], incompleto: ['x'] }, T + 60 * 60000);
  assert.deepStrictEqual([sns(c), c.incompleto, !!L.guardada('a', seg(120), T + 61 * 60000), L.guardada('a', seg(120), T + 62 * 60000)], [['M', 'N', 'V'], ['x'], true, null], 'A271: a cortada soma');
  L.guardar('a', { de: seg(120), dados: [d('N', 0.5)], incompleto: [] }, T + 70 * 60000); assert.deepStrictEqual(sns(L.guardada('a', seg(120), T + 70 * 60000)), ['N'], 'só a inteira troca');
  assert.deepStrictEqual([L.cobre('a', seg(1)), L.cobre('a', seg(120)), L.cobre('z', seg(1))], [true, false, false]);
  /* o detalhe guardado das outras devoluções */
  const cache = new Map([['V', { upd: 1 }], ['N', { upd: 1 }]]);
  await det.hidratar([{ return_sn: 'N', tracking_number: 'T', status: 'CLOSED' }], { cache, podar: false }); assert.strictEqual(cache.size, 2);
  await det.hidratar([{ return_sn: 'N', tracking_number: 'T', status: 'CLOSED' }], { cache }); assert.deepStrictEqual([...cache.keys()], ['N']);

  /* ═══ A274 — a variação ═══ */
  const it = (item) => det.normalizarDaLista({ return_sn: 'R', item: [item] }).itens[0];
  assert.deepStrictEqual([it({ item_sku: 'LIXA-PAI', variation_sku: 'LIXA-80' }), it({ item_sku: 'LIXA-PAI', variation_sku: '' })].map((x) => [x.sku, x.sku_pai]), [['LIXA-80', 'LIXA-PAI'], ['LIXA-PAI', 'LIXA-PAI']], 'A274: a variação; sem ela, o pai');

  /* ═══ as rotas ═══ */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a271-')), arq = path.join(dir, 'shopee.json');
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
  for (const l of ['amb', 'good']) { fs.mkdirSync(path.join(dir, l)); fs.writeFileSync(path.join(dir, l, 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 })); }
  const LISTA = '/api/v2/returns/get_return_list', DET = '/api/v2/returns/get_return_detail', PED = '/api/v2/order/get_order_detail', ok200 = (response) => ({ error: '', response });
  const pg = (n, itens, more) => ({ se: { page_no: String(n) }, corpo: ok200({ more, return: itens }) });
  const cenario = (o) => { fs.writeFileSync(arq, JSON.stringify(o)); fs.writeFileSync(arq + '.log', ''); };
  const chamadas = (p) => fs.readFileSync(arq + '.log', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.p === p);
  cenario({});
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2', SHOPEE_FALSA: arq };
  for (const p of ['AMB', 'GOOD']) Object.assign(env, { [p + '_SYNC_SHOPEE_PARTNER_ID']: '1001', [p + '_SYNC_SHOPEE_PARTNER_KEY']: 'pk-de-teste' });
  const srv = spawn(process.execPath, ['-r', path.join(__dirname, '_shopee-falsa.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
  const pedir = (cam) => new Promise((ok, nok) => { http.get({ host: '127.0.0.1', port: porta, path: cam, headers: { 'x-internal-key': 'chave-do-teste-2' }, agent: false }, (x) => { let b = ''; x.on('data', (z) => { b += z; }); x.on('end', () => { try { ok({ st: x.statusCode, j: JSON.parse(b) }); } catch (e) { nok(new Error(b.slice(0, 200))); } }); }).on('error', nok); });
  try {
    for (let i = 0; ; i++) { try { await pedir('/health'); break; } catch (e) { if (i > 150) throw new Error('nao subiu'); await new Promise((ok) => setTimeout(ok, 100)); } }
    /* a chegada: o pedido na segunda página */
    const alvo = dev('ALVO', 3), detalhe = [{ corpo: ok200({ return_sn: 'RALVO', order_sn: 'VALVO', status: 'ACCEPTED', reverse_logistics_status: 'LOGISTICS_PICKUP_DONE' }) }];
    cenario({ [LISTA]: [pg(0, [dev(1, 3)], true), pg(1, [alvo], false)], [DET]: detalhe });
    r = await pedir('/amb/devolucao?order_sn=VALVO&dias=10');
    assert.deepStrictEqual([r.st, r.j.ok, r.j.return_sn], [200, true, 'RALVO'], 'A271: achou na 2ª página (antes: "a lista veio cortada", 502) — ' + JSON.stringify(r.j).slice(0, 200));
    cenario({ [LISTA]: [pg(0, [dev(1, 3)], true), { corpo: { error: 'error_server', message: 'x' } }], [DET]: detalhe });
    r = await pedir('/amb/devolucao?order_sn=VALVO&dias=10'); assert.deepStrictEqual([r.st, r.j.indisponivel, r.j.etapa], [502, true, 'get_return_list'], 'a 2ª página recusada: não afirma que não tem');
    /* a lista do Devoluções: a 8ª página, um dia e depois 120, e a outra loja */
    cenario({ [LISTA]: Array.from({ length: 9 }, (_, i) => pg(i, [dev('G' + i, 0.5, { status: 'CLOSED', tracking_number: 'T', item: [{ name: 'Lixa', item_sku: 'PAI', variation_sku: 'V' + i }] })], i < 8)) });
    r = await pedir('/amb/interno/devolucoes?dias=1');
    assert.deepStrictEqual([r.j.qtd, r.j.devolucoes[8].itens[0].sku, r.j.devolucoes[8].itens[0].sku_pai, 'incompleto' in r.j], [9, 'V8', 'PAI', false], 'nove páginas (antes parava na sétima, calada)');
    cenario({ [LISTA]: [{ corpo: ok200({ more: false, return: [dev('G0', 0.5, { status: 'CLOSED', tracking_number: 'T' }), dev('VELHA', 25, { status: 'CLOSED', tracking_number: 'T' })] }) }] });
    r = await pedir('/amb/interno/devolucoes?dias=28');
    assert.deepStrictEqual([r.j.cache, r.j.devolucoes.map((x) => x.return_sn).sort(), chamadas(LISTA).length], [false, ['RG0', 'RVELHA'], 2], 'A270: 28 dias não é respondido com a lista de 1 dia');
    r = await pedir('/amb/interno/devolucoes?dias=2'); assert.deepStrictEqual([r.j.cache, r.j.devolucoes.map((x) => x.return_sn), chamadas(LISTA).length], [true, ['RG0'], 2], 'e 2 dias vem da guardada, recortada');
    r = await pedir('/good/interno/devolucoes?dias=2'); assert.deepStrictEqual([r.j.cache, chamadas(LISTA).length], [false, 3], 'a outra loja lê a dela');
    /* cortada: o que veio vai, com o aviso, e o que já se sabia continua */
    cenario({ [LISTA]: [{ corpo: ok200({ more: true, return: [dev('NOVA', 1, { status: 'CLOSED', tracking_number: 'T' })] }) }] });
    r = await pedir('/amb/interno/devolucoes?dias=28&refresh=1');
    assert.deepStrictEqual([r.st, r.j.ok, r.j.devolucoes.map((x) => x.return_sn).sort(), r.j.incompleto, /nao foi lida inteira/.test(r.j.aviso)], [200, true, ['RG0', 'RNOVA', 'RVELHA'], ['a Shopee disse que tem mais e nao mandou'], true]);
    r = await pedir('/amb/interno/devolucoes?dias=28'); assert.ok(r.j.cache && r.j.incompleto, 'a guardada também diz');
    r = await pedir('/amb/interno/devolucoes?procurar=NAOTEM&dias=14'); assert.deepStrictEqual([r.st, r.j.indisponivel], [502, true], '?procurar= com a lista cortada não conclui que não tem');
    r = await pedir('/amb/interno/devolucoes?procurar=VNOVA&dias=14'); assert.deepStrictEqual([r.st, r.j.encontrado], [200, true]);
    /* recusada: continua sendo erro, e a guardada continua */
    cenario({ [LISTA]: [{ corpo: { error: 'error_auth', message: 'x' } }] });
    r = await pedir('/amb/interno/devolucoes?dias=28&refresh=1'); assert.deepStrictEqual([r.st, r.j.ok], [502, false]);
    r = await pedir('/amb/interno/devolucoes?dias=28'); assert.ok(r.j.ok && r.j.cache);
    /* o pedido cancelado, com a variação */
    cenario({ [PED]: ok200({ order_list: [{ order_sn: 'VCANC', order_status: 'CANCELLED', item_list: [{ item_name: 'Lixa', item_sku: 'PAI', model_sku: 'LIXA-120', model_quantity_purchased: 1 }] }] }) });
    r = await pedir('/amb/interno/devolucoes?pedido=VCANC'); assert.deepStrictEqual(r.j.devolucao.itens[0], { nome: 'Lixa', sku: 'LIXA-120', sku_pai: 'PAI', qtd: 1 }, 'A274: no insucesso também');
  } finally { srv.kill('SIGKILL'); }
  console.log('=== TODOS OS CASOS PASSARAM (a lista de devoluções inteira)');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', (e && e.stack) || e); process.exit(1); });
