'use strict';
// 23/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHA A267: "Consulta recusada vira pedido inexistente ou retorno ainda em
// trânsito". Roda o shopee-api e o modules/shopee-consulta-devolucao DE PRODUCAO com a Shopee falsa (node-fetch trocado):
//   - o PEDIDO (?pedido=): 403/token/erro no corpo/resposta sem a lista = indisponivel (com a etapa e o codigo); so a
//     lista que veio SEM o pedido (ou o error_not_found) e "nao existe"; o primeiro da lista nao e aceito se for outro;
//   - o INDICE rastreio → pedido: lista, detalhe ou rastreio que a Shopee nao deixou ler deixam o indice INCOMPLETO
//     (antes: indice menor, com cara de inteiro); o erro so daquele pedido fica contado por codigo e nao marca;
//   - a CHEGADA: lista ou detalhe recusados = indisponivel (antes: "ainda nao consta chegada");
//   - as tres rotas do server.js usam o modulo.
// Roda com: node test/consulta-recusada-nao-e-ausencia.test.js
const fs = require('fs'); const os = require('os'); const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a267-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
process.env.AMB_SYNC_SHOPEE_PARTNER_ID = '123';
process.env.AMB_SYNC_SHOPEE_PARTNER_KEY = 'chave-de-teste';
fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));

/* a Shopee falsa: cada caminho responde o que o cenario mandar */
const sh = { rotas: {}, chamadas: [] };
const resp = (status, corpo) => ({ ok: status < 300, status, text: async () => corpo, buffer: async () => Buffer.from(corpo), json: async () => JSON.parse(corpo) });
const J = (o) => JSON.stringify(o);
const fetchFalso = async (url) => {
  const u = new URL(url), p = u.pathname;
  sh.chamadas.push(p);
  const r = sh.rotas[p];
  if (typeof r === 'function') { const x = await r(u); return resp(x[0], x[1]); }
  if (r) return resp(r[0], r[1]);
  return resp(404, J({ error: 'rota falsa', message: p }));
};
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: fetchFalso };
const shopee = require('../modules/shopee-api');
const cons = require('../modules/shopee-consulta-devolucao');
const { getConfigLoja } = require('../modules/lojas');
const loja = getConfigLoja('amb');
const setTimeoutReal = global.setTimeout;
global.setTimeout = (fn, ms) => setTimeoutReal(fn, ms >= 200 ? 0 : ms);   // (as pausas de ritmo e de nova tentativa: aqui, nada)

const LISTA = '/api/v2/order/get_order_list', DET = '/api/v2/order/get_order_detail', TRK = '/api/v2/logistics/get_tracking_number';
const chamarPedido = (osn) => shopee.shopeeApiCall(loja, DET, 'GET', null, 'order_sn_list=' + osn);

(async () => {
  /* ═══ o PEDIDO ═══ */
  const RECUSAS = {
    'token vencido (403 com o erro no corpo)': [403, J({ error: 'error_auth', message: 'Invalid access_token' })],
    'sem permissao (200 com o erro no corpo)': [200, J({ error: 'error_permission', message: 'no permission' })],
    'erro generico no corpo': [200, J({ error: 'error_param', message: 'wrong parameters' })],
    'resposta sem a lista': [200, J({ error: '', response: {} })],
    'resposta sem o response': [200, J({ error: '' })],
  };
  for (const nome of Object.keys(RECUSAS)) {
    sh.rotas = { [DET]: RECUSAS[nome] };
    const r = cons.lerPedido(await chamarPedido('260623TX31XFMT'), '260623TX31XFMT');
    ok(r.tipo === 'indisponivel' && r.etapa === 'get_order_detail' && /get_order_detail/.test(r.erro), '⚠️ A267 pedido, ' + nome + ': INDISPONIVEL com a etapa (antes: "pedido nao existe nesta loja") — ' + JSON.stringify(r).slice(0, 140));
  }
  sh.rotas = { [DET]: [403, J({ error: 'error_auth', message: 'Invalid access_token' })] };
  let r = cons.lerPedido(await chamarPedido('X'), 'X');
  ok(r.shopee_erro === 'error_auth' && /Invalid access_token/.test(r.erro), '  o codigo e a mensagem da Shopee vao junto (pro Devolucoes mostrar)');
  sh.rotas = { [DET]: [200, J({ error: '', response: { order_list: [] } })] };
  r = cons.lerPedido(await chamarPedido('260623TX31XFMT'), '260623TX31XFMT');
  ok(r.tipo === 'ausente' && r.motivo === 'pedido nao existe nesta loja', '⚠️ A267 pedido: a lista que veio VAZIA e a ausencia conferida');
  sh.rotas = { [DET]: [200, J({ error: 'error_not_found', message: 'order not found' })] };
  r = cons.lerPedido(await chamarPedido('260623TX31XFMT'), '260623TX31XFMT');
  ok(r.tipo === 'ausente', '  o error_not_found da Shopee tambem e ausencia conferida');
  sh.rotas = { [DET]: [200, J({ error: '', response: { order_list: [{ order_sn: 'OUTROPEDIDO1', order_status: 'CANCELLED' }] } })] };
  r = cons.lerPedido(await chamarPedido('260623TX31XFMT'), '260623TX31XFMT');
  ok(r.tipo === 'ausente', '⚠️ A267 pedido: o primeiro da lista NAO e aceito se for outro pedido');
  sh.rotas = { [DET]: [200, J({ error: '', response: { order_list: [{ order_sn: 'OUTRO' }, { order_sn: '260623tx31xfmt', order_status: 'CANCELLED' }] } })] };
  r = cons.lerPedido(await chamarPedido('260623TX31XFMT'), ' 260623TX31XFMT ');
  ok(r.tipo === 'pedido' && r.ped.order_status === 'CANCELLED', '  o pedido certo e achado onde estiver na lista');
  ok(cons.lerPedido(null, 'X').tipo === 'indisponivel', '  sem resposta nenhuma: indisponivel');

  /* ═══ o INDICE rastreio → pedido ═══ */
  const lista = (sns, mais) => [200, J({ error: '', response: Object.assign({ order_list: sns.map((s) => ({ order_sn: s })), more: !!mais }, mais && mais !== true ? { next_cursor: mais } : {}) })];
  const detalhe = (u) => [200, J({ error: '', response: { order_list: u.searchParams.get('order_sn_list').split(',').map((s) => ({ order_sn: s, order_status: 'CANCELLED', item_list: [{ item_sku: 'SKU' }], package_list: [{ logistics_status: 'LOGISTICS_DELIVERY_FAILED' }] })) } })];
  const rastreio = (u) => [200, J({ error: '', response: { tracking_number: 'BR' + u.searchParams.get('order_sn') } })];
  let primeira = true;
  const soUmaVez = (sns) => () => { const v = primeira ? lista(sns) : lista([]); primeira = false; return v; };
  const montar = async (rotas) => { primeira = true; sh.rotas = rotas; sh.chamadas = []; return cons.construirIndiceTracking(loja, 20); };

  let idx = await montar({ [LISTA]: soUmaVez(['P1', 'P2']), [DET]: detalhe, [TRK]: rastreio });
  ok(idx.incompleto.length === 0 && idx.total === 2 && idx.comTracking === 2 && idx.mapa.BRP1 && idx.mapa.BRP1.order_sn === 'P1', 'o indice inteiro: 2 cancelados, 2 rastreios, nada incompleto');
  ok(global._idxTrackingCancelados.amb === idx, '  e fica guardado por loja, como antes');

  idx = await montar({ [LISTA]: [403, J({ error: 'error_auth', message: 'Invalid access_token' })], [DET]: detalhe, [TRK]: rastreio });
  ok(idx.incompleto.length >= 1 && /lista dos cancelados: error_auth/.test(idx.incompleto.join('|')) && idx.total === 0, '⚠️ A267 indice: a LISTA recusada deixa o indice INCOMPLETO (antes: indice vazio com cara de inteiro) — ' + idx.incompleto.join(' | ').slice(0, 120));
  idx = await montar({ [LISTA]: [200, J({ error: '', response: {} })], [DET]: detalhe, [TRK]: rastreio });
  ok(/resposta sem a lista/.test(idx.incompleto.join('|')), '⚠️ A267 indice: a lista sem o campo da lista = incompleto');
  idx = await montar({ [LISTA]: () => lista(['P1'], true), [DET]: detalhe, [TRK]: rastreio });
  ok(/nao mandou o cursor/.test(idx.incompleto.join('|')), '⚠️ A267 indice: "tem mais" sem cursor = incompleto');
  idx = await montar({ [LISTA]: () => lista(['P1'], 'c'), [DET]: detalhe, [TRK]: rastreio });
  ok(/mais de 600/.test(idx.incompleto.join('|')), '⚠️ A267 indice: o teto de paginas com "tem mais" = incompleto');

  idx = await montar({ [LISTA]: soUmaVez(['P1', 'P2']), [DET]: [200, J({ error: 'error_server', message: 'inner error' })], [TRK]: rastreio });
  ok(/o detalhe de 2 pedido\(s\): error_server/.test(idx.incompleto.join('|')) && idx.semDetalhe === 2 && idx.nuncaPostaram === 0 && idx.comTracking === 2, '⚠️ A267 indice: o DETALHE recusado = incompleto — e os sem detalhe vao pro rastreio mesmo assim, sem contar como "nunca postou" (28/12, A268)');
  idx = await montar({ [LISTA]: soUmaVez(['P1']), [DET]: [200, J({ error: '', response: {} })], [TRK]: rastreio });
  ok(/o detalhe de 1 pedido\(s\): resposta sem a lista/.test(idx.incompleto.join('|')), '  o detalhe sem a lista = incompleto');

  idx = await montar({ [LISTA]: soUmaVez(['P1', 'P2']), [DET]: detalhe, [TRK]: (u) => (u.searchParams.get('order_sn') === 'P1' ? rastreio(u) : [403, J({ error: 'error_auth', message: 'Invalid access_token' })]) });
  ok(idx.comTracking === 1 && /o rastreio de pedido\(s\) cancelado\(s\): error_auth/.test(idx.incompleto.join('|')) && idx.sem_rastreio_por_erro.error_auth === 1,
    '⚠️ A267 indice: o RASTREIO recusado por acesso = incompleto, e contado por codigo — ' + JSON.stringify(idx.sem_rastreio_por_erro));
  idx = await montar({ [LISTA]: soUmaVez(['P1', 'P2']), [DET]: detalhe, [TRK]: (u) => (u.searchParams.get('order_sn') === 'P1' ? rastreio(u) : [200, J({ error: 'logistics.tracking_number_invalid', message: 'the order has no tracking number' })]) });
  ok(idx.comTracking === 1 && idx.incompleto.length === 0 && idx.sem_rastreio_por_erro['logistics.tracking_number_invalid'] === 1,
    '⚠️ A267 indice: o erro so DAQUELE pedido (sem rastreio) NAO marca incompleto — fica contado por codigo');
  idx = await montar({ [LISTA]: soUmaVez(['P1']), [DET]: detalhe, [TRK]: [200, J({ error: '', response: {} })] });
  ok(idx.comTracking === 0 && idx.incompleto.length === 0 && Object.keys(idx.sem_rastreio_por_erro).length === 0, '  a Shopee respondeu sem rastreio (ok): resposta, nada incompleto');
  idx = await montar({ [LISTA]: soUmaVez(['P1']), [DET]: detalhe, [TRK]: () => { throw new Error('socket hang up'); } });
  ok(idx.incompleto.length === 1 && /o rastreio de pedido/.test(idx.incompleto[0]), '⚠️ A267 indice: a rede caindo no rastreio (depois da nova tentativa) = incompleto');
  idx = await montar({ [LISTA]: soUmaVez(Array.from({ length: 30 }, (_, i) => 'Q' + i)), [DET]: detalhe, [TRK]: [403, J({ error: 'error_auth', message: 'x' })] });
  ok(idx.incompleto.length === 1 && idx.sem_rastreio_por_erro.error_auth === 30, '  30 recusas iguais: um motivo so na lista de incompletos, 30 na conta');

  /* ═══ a CHEGADA ═══ */
  const F = cons.falhaDaChegada;
  ok(F({ listErro: 'error_auth / x', achado: null, returnSn: null }).etapa === 'get_return_list', '⚠️ A267 chegada: a lista recusada e o pedido nao achado = indisponivel na etapa da lista (antes: "ainda nao consta chegada")');
  ok(F({ listErro: null, achado: null, returnSn: null }) === null, '  a lista lida inteira sem o pedido: pode responder (ausencia conferida)');
  ok(F({ listErro: 'error_auth / x', achado: { return_sn: 'R1' }, returnSn: 'R1', detErro: null, detalhe: { status: 'ACCEPTED' } }) === null, '  uma fatia falhou mas a devolucao foi achada e o detalhe veio: pode responder');
  ok(F({ listErro: null, achado: { return_sn: 'R1' }, returnSn: 'R1', detErro: 'error_permission / x', detalhe: null }).etapa === 'get_return_detail', '⚠️ A267 chegada: o detalhe recusado = indisponivel na etapa do detalhe');
  ok(F({ listErro: null, achado: { return_sn: 'R1' }, returnSn: 'R1', detErro: null, detalhe: null }).etapa === 'get_return_detail', '  o detalhe que veio sem o response = indisponivel');
  ok(F({ listErro: null, achado: { return_sn: 'R1' }, returnSn: 'R1', detErro: 'error_server / x', detalhe: { status: 'ACCEPTED' } }).etapa === 'get_return_detail', '  detalhe com erro no corpo, mesmo com response: indisponivel');

  /* a fatia cortada (Codex #49): quem manda e o `more` da Shopee */
  const cem = Array.from({ length: 100 }, (_, i) => ({ return_sn: 'R' + i }));
  ok(cons.listaCortada({ response: { more: true, return: cem.slice(0, 3) } }, cem.slice(0, 3)) === true, '⚠️ A267 chegada: `more: true` = fatia cortada (so a 1a pagina e lida)');
  ok(cons.listaCortada({ response: { more: false, return: cem } }, cem) === false, '⚠️ Codex #49: 100 exatas com `more: false` = fatia INTEIRA (nao vira 502)');
  ok(cons.listaCortada({ response: { return: cem } }, cem) === true && cons.listaCortada({ response: { return: cem.slice(0, 99) } }, cem.slice(0, 99)) === false, '  sem o `more` na resposta: a pagina cheia conta como "pode ter mais"; 99 nao');
  ok(cons.listaCortada(null, []) === false && cons.listaCortada({ error: 'x' }, null) === false, '  resposta sem nada: nao e "cortada" (o erro dela e tratado a parte)');

  /* ═══ as rotas usam o modulo ═══ */
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  ok(/const lido = _consDev\.lerPedido\(ro, osn\);\s+if \(lido\.tipo === 'indisponivel'\) return res\.status\(502\)\.json\(\{ ok: false, indisponivel: true, etapa: lido\.etapa/.test(src), '⚠️ a rota ?pedido= responde 502 indisponivel pelo modulo');
  ok(!/motivo: 'pedido nao existe nesta loja'/.test(src) && !/order_list \|\| \[\]\)\[0\] : null;\s+if \(!ped\)/.test(src), '  e a rota nao decide mais sozinha que "o pedido nao existe" (nem pega o primeiro da lista)');
  ok(/if \(\(idx\.incompleto \|\| \[\]\)\.length\) \{\s+return res\.status\(502\)\.json\(\{ ok: false, indisponivel: true, etapa: 'indice-tracking'/.test(src), '⚠️ a rota ?tracking= responde 502 indisponivel com o indice incompleto');
  ok(/const construirIndiceTracking = _consDev\.construirIndiceTracking;/.test(src) && !/async function construirIndiceTracking/.test(src), '  o indice da rota e o do modulo (nao ha copia no server.js)');
  ok(/const falhaCh = _consDev\.falhaDaChegada\(\{ listErro, achado, returnSn, detErro, detalhe \}\);\s+if \(falhaCh\) return res\.status\(502\)\.json\(\{ ok: false, indisponivel: true, etapa: falhaCh\.etapa/.test(src), '⚠️ a rota da chegada responde 502 indisponivel pelo modulo');
  ok(/if \(!listErro && _consDev\.listaCortada\(rl\.data, parte\)\) listErro = 'a lista veio cortada/.test(src), '  e a fatia cortada (pelo modulo) conta como lista nao lida');

  console.log(falhas === 0 ? '=== TODOS OS CASOS PASSARAM' : '=== ' + falhas + ' FALHA(S)');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.log('FALHA (excecao):', e && e.stack); process.exit(1); });
