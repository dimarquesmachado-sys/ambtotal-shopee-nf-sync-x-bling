'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHAS A276 E A278:
     A276 "O ciclo sem acesso aos pedidos prontos declara zero erros": a lista que falha conta, fica no estado da loja, e vira aviso; o pedido que o
          motor segurou de propósito também;
     A278 "A deduplicação do Supabase ignora a empresa": o envio de uma loja não impede o da outra, e dois eventos do mesmo minuto são dois.
   O motor, o estado e o registro de produção; a Shopee e o Supabase falsos. E a rota, no servidor de verdade.
   Roda com: node test/estado-do-ciclo.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const net = require('net'); const http = require('http'); const { spawn } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'estado-ciclo-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
const ENV = { DATA_DIR: dir, SHOPEE_SYNC_LOG_ARQ: path.join(dir, 'log.json') };
for (const p of ['AMB', 'GIRASSOL']) Object.assign(ENV, { [p + '_SYNC_SHOPEE_PARTNER_ID']: '123', [p + '_SYNC_SHOPEE_PARTNER_KEY']: 'pk-de-teste', [p + '_SYNC_BLING_CLIENT_ID']: 'c', [p + '_SYNC_BLING_CLIENT_SECRET']: 'segredo-de-teste' });
Object.assign(process.env, ENV, { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_KEY: 'k' });

/* o banco falso: guarda as linhas e aplica os filtros que a consulta pedir */
const banco = []; let bancoFalha = false;
const consulta = () => { const f = []; const q = { select: () => q, eq: (c, v) => { f.push((x) => x[c] === v); return q; }, gte: (c, v) => { f.push((x) => x[c] >= v); return q; }, order: () => q, limit: (n) => Promise.resolve({ data: banco.filter((x) => f.every((g) => g(x))).slice(0, n), error: null }) }; return q; };
require.cache[require.resolve('@supabase/supabase-js')] = { id: 'sb', filename: 'sb', loaded: true, exports: { createClient: () => ({ from: () => ({ insert: async (l) => { if (bancoFalha) return { error: { message: 'fora' } }; banco.push(l); return { error: null }; }, select: () => consulta() }) }) } };
const MOD = (n) => require.resolve(path.join(__dirname, '..', 'modules', n));
/* a Shopee e o Bling falsos */
const M = {}; const zerar = (o) => Object.assign(M, { nf: [], prontos: [], erroNf: null, erroProntos: null, status: {}, situacao: {}, metade: null, ship: [], perguntou: null, lote: 50, ordem: [] }, o || {});
const lista = (l, erro) => async (loja) => { const e = M[erro]; if (e && (!M.soEm || M.soEm === loja.key)) throw new Error(e); return Object.assign((M[l][loja.key] || (Array.isArray(M[l]) ? M[l] : [])).map((order_sn) => ({ order_sn })), M.metade === l && loja.key === 'amb' ? { truncado: [{ motivo: 'tem mais sem cursor' }] } : {}); };
require.cache[MOD('shopee-api.js')] = { id: 'sh', filename: MOD('shopee-api.js'), loaded: true, exports: {
  listarPedidosPendentesNf: lista('nf', 'erroNf'), listarPedidosReadyToShip: lista('prontos', 'erroProntos'),
  situacaoDosPedidos: async (l, sns) => { M.perguntou = sns.slice().sort(); M.ordem.push('pergunta'); M.fila = sns.slice(); return new Map(sns.slice(0, M.lote).map((s) => [s, M.situacao[s] || 'fechado'])); },
  logisticaDosPedidos: async () => new Map(), ehPedidoFull: async (l, sn) => (M.status[sn] === 'full' ? { full: true, motivo: 'x' } : { full: false }),
  notaDoPedido: async (l, sn) => (M.status[sn] === 'outra_nota' ? { access_key: '9'.repeat(44), number: '9', series_number: '1' } : null),
  uploadInvoice: async (l, sn) => { if (M.status[sn] === 'outra_nota') throw Object.assign(new Error('x'), { recusa: { error: 'order.invoice_error', message: 'The invoice has already been uploaded' } }); if (M.status[sn] === 'quebra') throw new Error('instável'); },
  checarProntidaoEnvio: async (l, sn) => (/^CANCEL|^IN_CANCEL/.test(M.status[sn]) ? { impedido: true, status: M.status[sn] } : M.status[sn] === 'volumes' ? { multiVolume: true, volumes: 2, organizados: 0 } : { pronto: true }), shipOrder: async (l, sn) => { M.ship.push(l.key + ':' + sn); M.ordem.push(sn); } } };
const CH = '1'.repeat(44);
require.cache[MOD('bling-api.js')] = { id: 'bl', filename: MOD('bling-api.js'), loaded: true, exports: { criarBuscaPorJanela: () => async () => null, buscarPedidoPorNumeroLoja: async (l, sn) => (M.status[sn] === 'sem_pedido' ? null : { id: 1 }), buscarNfPorPedido: async () => 2, baixarXmlAutorizado: async () => ({ xmlConteudo: '<x/>', chave: CH, numero: '1', serie: '1' }) } };
const esperaReal = global.setTimeout; global.setTimeout = (fn, ms, ...a) => esperaReal(fn, ms >= 100 ? 0 : ms, ...a);
const calado = console.log; if (!process.env.FALAR) { console.log = () => {}; console.error = () => {}; console.warn = () => {}; }
const engine = require('../modules/sync-engine'), E = require('../modules/estado-do-ciclo'), log = require('../modules/supabase-log');
const { getConfigLoja } = require('../modules/lojas');
const amb = getConfigLoja('amb');
const recua = (ms) => { const f = path.join(dir, 'amb', 'estado-ciclo.json'), j = JSON.parse(fs.readFileSync(f, 'utf8')); const v = (x) => (typeof x === 'string' && /^\d{4}-\d\d-\d\dT/.test(x) ? new Date(Date.parse(x) - ms).toISOString() : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, v(y)])) : x); fs.writeFileSync(f, JSON.stringify(v(j))); };
const MIN = 60000, H = 60 * MIN;
const ciclo = async (o) => { zerar(o); banco.length = 0; return (await engine.cicloTodasLojas({})).lojas; };
const avisos = (o) => E.resumo(amb, o).alertas.map((a) => a.tipo);

(async () => {
  assert.deepStrictEqual([avisos({ noArDesde: Date.now() }), avisos()], [[], ['sem_ciclo']], 'acabou de subir: ainda não avisa; no ar faz tempo sem ciclo nenhum: avisa');
  /* ═══ A276 — a lista dos prontos fora do ar ═══ */
  let r = await ciclo({ erroProntos: 'HTTP 502 sem resposta', soEm: 'amb' });
  assert.deepStrictEqual([r.amb.erros, r.amb.listas, /READY_TO_SHIP: HTTP 502/.test(r.amb.erro_geral), r.girassol.erros, r.girassol.erro_geral], [1, { aguardando_nf: null, prontos: 'HTTP 502 sem resposta' }, true, 0, undefined], 'a falha conta: ' + JSON.stringify(r.amb));
  assert.ok(!('na_lista' in JSON.parse(JSON.stringify(r.amb))), 'a lista crua não vai na resposta');
  let s = E.resumo(amb);
  assert.deepStrictEqual([s.ultimo_completo, s.ultimo_ciclo.listas.prontos, avisos()], [null, 'HTTP 502 sem resposta', []], 'uma vez só não é aviso');
  recua(31 * MIN); await ciclo({ erroProntos: 'HTTP 502 sem resposta', soEm: 'amb' });
  s = E.resumo(amb); assert.ok(s.alertas.length === 1 && /^não consigo ler os pedidos prontos pra envio na Shopee desde \d\d\/\d\d \d\d:\d\d \(HTTP 502/.test(s.alertas[0].texto), JSON.stringify(s.alertas));
  /* a outra lista segue: antes, sem a dos que esperam NF nada rodava */
  r = await ciclo({ erroNf: 'timeout', prontos: { amb: ['S1'] }, soEm: 'amb' });
  assert.deepStrictEqual([r.amb.sucessos, M.ship, r.amb.erros], [1, ['amb:S1'], 1], 'o que deu pra ler é feito');
  r = await ciclo({ erroNf: 'timeout', erroProntos: 'timeout', soEm: 'amb' }); recua(31 * MIN);
  assert.ok(/^não consigo ler os pedidos na Shopee/.test(E.resumo(amb).alertas[0].texto));
  r = await ciclo({}); s = E.resumo(amb);
  assert.deepStrictEqual([s.alertas, !!s.ultimo_completo, r.amb.erros], [[], true, 0], 'voltou: o aviso sai, e o último completo é agora');
  recua(41 * MIN); assert.deepStrictEqual(avisos(), ['sem_ciclo']); assert.ok(/não roda desde/.test(E.resumo(amb).alertas[0].texto));

  /* ═══ os pedidos que ficam pra trás ═══ */
  const jeitos = { P1: 'outra_nota', P2: 'volumes', P3: 'full', P4: 'sem_pedido', P5: 'quebra' }, todos = { nf: { amb: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'] }, status: jeitos };
  r = await ciclo(todos); s = E.resumo(amb);
  assert.deepStrictEqual(s.pendentes.lista.map((p) => [p.order_sn, p.status]).sort(), [['P1', 'nf_divergente_na_shopee'], ['P2', 'multi_volume_conferir'], ['P4', 'pedido_bling_nao_encontrado'], ['P5', 'erro']], 'o enviado e o do Full não ficam');
  assert.deepStrictEqual(avisos(), [], 'na primeira vez ainda pode se resolver sozinho');
  recua(16 * MIN); await ciclo(todos); s = E.resumo(amb);
  assert.deepStrictEqual(s.alertas.map((a) => [a.tipo, a.pedidos]), [['pessoa', ['P1']], ['pessoa', ['P2']]], 'o que espera uma pessoa é avisado: ' + JSON.stringify(s.alertas));
  assert.ok(/^o pedido P1 não vai andar sozinho: a nota que está na Shopee não é a desta venda$/.test(s.alertas[0].texto), s.alertas[0].texto);
  recua(2 * H); await ciclo(todos); assert.deepStrictEqual(avisos(), ['pessoa', 'pessoa', 'erro']);
  recua(47 * H); await ciclo(todos); s = E.resumo(amb);
  assert.deepStrictEqual([s.alertas.map((a) => a.tipo), s.alertas[3].pedidos, /não achei o pedido no Bling/.test(s.alertas[3].texto), s.pendentes.mais_antigo.horas > 48], [['pessoa', 'pessoa', 'erro', 'parado'], ['P4'], true, true]);
  /* com uma lista fora do ar, ninguém sai do estado só porque não veio */
  await ciclo({ erroNf: 'timeout', soEm: 'amb', situacao: { P1: 'aberto', P2: 'aberto', P4: 'nao_sei', P5: 'aberto' } }); assert.strictEqual(E.resumo(amb).pendentes.total, 4);
  /* (Codex #61) passou de 7 dias e sumiu das listas sem ninguém resolver: fica, e o aviso também */
  await ciclo({ situacao: { P1: 'aberto', P2: 'nao_sei', P4: 'fechado', P5: 'aberto' } }); s = E.resumo(amb);
  assert.deepStrictEqual([M.perguntou, s.pendentes.lista.map((p) => p.order_sn).sort(), s.alertas.filter((a) => a.tipo === 'pessoa').map((a) => a.pedidos[0])], [['P1', 'P2', 'P4', 'P5'], ['P1', 'P2', 'P5'], ['P1', 'P2']], 'só sai o que a Shopee diz que andou');
  /* (Codex #61) a lista pela metade: o que veio é feito, mas o ciclo não é completo */
  { const completo = E.resumo(amb).ultimo_completo; recua(1000); r = await ciclo({ nf: { amb: ['P1', 'P6'] }, metade: 'nf', status: jeitos, situacao: { P2: 'aberto', P5: 'aberto' } }); s = E.resumo(amb);
    assert.deepStrictEqual([r.amb.sucessos, r.amb.erros, s.ultimo_ciclo.listas.aguardando_nf, s.ultimo_completo < completo, s.pendentes.total], [1, 1, 'a lista veio incompleta (tem mais sem cursor)', true, 3], JSON.stringify(r.amb)); }
  await ciclo({ nf: { amb: ['P1'] }, status: jeitos }); assert.deepStrictEqual(E.resumo(amb).pendentes.lista.map((p) => p.order_sn), ['P1'], 'saiu das listas (enviado à mão, cancelado): sai daqui'); assert.deepStrictEqual(M.perguntou, ['P2', 'P5'], 'e só pergunta pelos que não estão nelas');
  /* (Codex #61) os de fora: depois dos pedidos do dia, um lote por ciclo, e o próximo ciclo pergunta pelos outros */
  await ciclo({ nf: { amb: ['P1'] }, status: jeitos }); E.anotar('amb', { listas: { aguardando_nf: null, prontos: null }, na_lista: ['V1', 'V2', 'V3'], detalhes: [] });
  await ciclo({ nf: { amb: ['P1', 'P6'] }, status: jeitos, lote: 1, situacao: { V1: 'aberto', V2: 'nao_sei', V3: 'aberto' } }); assert.deepStrictEqual([M.ordem, M.fila], [['P6', 'pergunta'], ['V1', 'V2', 'V3']], 'o pedido do dia vai na frente');
  const seg = { nf: { amb: ['P1'] }, status: jeitos, lote: 1, situacao: { V1: 'aberto', V2: 'nao_sei', V3: 'aberto' } };
  recua(1000); await ciclo(seg); assert.strictEqual(M.fila[0], 'V2'); recua(1000); await ciclo(seg); assert.strictEqual(M.fila[0], 'V3'); recua(1000); await ciclo(seg); assert.strictEqual(M.fila[0], 'V1', 'e volta pro primeiro');
  assert.strictEqual(E.resumo(amb).pendentes.total, 4, 'quem não foi perguntado continua'); await ciclo({ nf: { amb: ['P1'] }, status: jeitos }); assert.strictEqual(E.resumo(amb).pendentes.total, 1);
  /* (Codex #61) "em cancelamento" não acabou: pode ser negado. Cancelado, sim */
  await ciclo({ nf: { amb: ['P1', 'X1', 'X2'] }, status: Object.assign({ X1: 'IN_CANCEL', X2: 'CANCELLED' }, jeitos) }); assert.deepStrictEqual(E.resumo(amb).pendentes.lista.map((p) => p.order_sn).sort(), ['P1', 'X1']);
  { const f = path.join(dir, 'amb', 'estado-ciclo.json'), j = JSON.parse(fs.readFileSync(f, 'utf8')); j.pendentes.X1.desde = new Date(Date.now() - 49 * H).toISOString(); fs.writeFileSync(f, JSON.stringify(j)); }
  assert.ok(E.resumo(amb).alertas.some((a) => a.tipo === 'parado' && a.pedidos[0] === 'X1' && /o cancelamento foi pedido e ainda não teve resposta/.test(a.texto)), JSON.stringify(E.resumo(amb).alertas));
  await ciclo({ nf: { amb: ['P1'] }, status: jeitos }); assert.strictEqual(E.resumo(amb).pendentes.total, 1);
  /* mudou de motivo: a conta do aviso recomeça, a idade não */
  await ciclo({ nf: { amb: ['P1'] }, status: { P1: 'volumes' } }); s = E.resumo(amb); assert.deepStrictEqual([s.alertas, s.pendentes.mais_antigo.horas > 48, s.pendentes.mais_antigo.status], [[], true, 'multi_volume_conferir']);
  /* o tempo do ciclo não dá pra todos */
  zerar({ nf: { amb: ['Q1', 'Q2', 'Q3'] } }); E.anotar('amb', Object.assign(await engine.cicloLoja(amb, { orcamentoMs: -1 }), {}));
  s = E.resumo(amb); assert.deepStrictEqual([s.ultimo_ciclo.adiados, s.pendentes.lista.map((p) => p.status), avisos()], [3, ['adiado', 'adiado', 'adiado'], []]);
  recua(61 * MIN); E.anotar('amb', { listas: { aguardando_nf: null, prontos: null }, na_lista: ['Q1'], detalhes: [], adiados: 1, motivo_adiados: 'o Bling pediu pausa' });
  assert.ok(/o ciclo não dá conta de todos: 1 pedido\(s\).*o Bling pediu pausa/.test(E.resumo(amb).alertas[0].texto), JSON.stringify(E.resumo(amb).alertas));
  /* o ciclo que quebra no meio; o estado ilegível; e a consulta sem mexer em nada */
  const sh = require.cache[MOD('shopee-api.js')].exports, cb = sh.logisticaDosPedidos; sh.logisticaDosPedidos = async () => { throw new Error('quebrou aqui'); };
  await ciclo({ nf: { amb: ['P6'] } }); sh.logisticaDosPedidos = cb; recua(31 * MIN);
  assert.ok(/^o ciclo parou no meio: quebrou aqui \(desde/.test(E.resumo(amb).alertas[0].texto), JSON.stringify(E.resumo(amb).alertas));
  fs.writeFileSync(path.join(dir, 'amb', 'estado-ciclo.json'), '{cort'); assert.strictEqual(E.resumo(amb).pendentes.total, 0); await ciclo({}); assert.ok(E.resumo(amb).ultimo_completo);
  recua(5000); const antes = fs.readFileSync(path.join(dir, 'amb', 'estado-ciclo.json'), 'utf8'); await engine.cicloTodasLojas({ dryRun: true }); assert.strictEqual(fs.readFileSync(path.join(dir, 'amb', 'estado-ciclo.json'), 'utf8'), antes);

  /* ═══ A278 — o mesmo número em duas lojas ═══ */
  zerar({ nf: { amb: ['IGUAL'], girassol: ['IGUAL'] } }); banco.length = 0;
  await log.logSync({ order_sn: 'IGUAL', loja: 'amb', status: 'sucesso', etapa: 'ship_order' });
  r = (await engine.cicloTodasLojas({})).lojas;
  assert.deepStrictEqual([M.ship, r.amb.detalhes[0].status, r.girassol.detalhes[0].status], [['girassol:IGUAL'], 'ja_sincronizado_recente', 'sucesso'], 'A278: a AMB já foi; a Girassol vai');
  assert.deepStrictEqual([await log.jaSincronizado('IGUAL', 6, 'good'), await log.jaSincronizado('IGUAL', 6), await log.jaSincronizado('IGUAL', 6, 'amb')], [false, false, true]);
  /* os dois registros: a mesma hora no banco e no disco */
  const doDisco = log.lerLogDoDisco(400), iguais = doDisco.filter((x) => x.order_sn === 'IGUAL' && x.loja === 'amb')[0];
  assert.strictEqual(iguais.criado_em, banco.find((x) => x.order_sn === 'IGUAL' && x.loja === 'amb').criado_em);
  assert.deepStrictEqual(log.unirRegistros(banco, doDisco.filter((x) => x.order_sn === 'IGUAL')), [], 'o que está nos dois aparece uma vez');
  const ev = (loja, seg, status) => ({ loja, order_sn: 'X', etapa: 'sync', status: status || 'erro', criado_em: new Date(Date.parse('2026-12-28T12:00:00Z') + seg * 1000).toISOString() });
  assert.deepStrictEqual(log.unirRegistros([ev('amb', 10)], [ev('good', 10), ev('amb', 10.004), ev('amb', 40), ev('amb', 10, 'sucesso')]).map((x) => [x.loja, x.status, x.criado_em.slice(17, 19)]), [['good', 'erro', '10'], ['amb', 'erro', '40'], ['amb', 'sucesso', '10']], 'duas tentativas no mesmo minuto são duas; a outra loja e o outro resultado também');
  assert.strictEqual(log.unirRegistros([ev('amb', 10)], [ev('amb', 10.1), ev('amb', 10.2)]).length, 1, 'uma linha do banco responde por uma do disco');
  { const iso = Date.prototype.toISOString; let k = 0; Date.prototype.toISOString = function () { return iso.call(new Date(this.getTime() + 5000 * k++)); };   /* cada leitura da hora dá outra */
    try { await log.logSync({ order_sn: 'HORA', loja: 'amb', status: 'erro', etapa: 'sync' }); } finally { Date.prototype.toISOString = iso; } }
  assert.strictEqual(log.lerLogDoDisco(400).find((x) => x.order_sn === 'HORA').criado_em, banco.find((x) => x.order_sn === 'HORA').criado_em, 'uma hora só, nos dois registros');
  bancoFalha = true; await log.logSync({ order_sn: 'SODISCO', loja: 'amb', status: 'erro', etapa: 'sync' }); bancoFalha = false;
  assert.ok(log.unirRegistros(banco, log.lerLogDoDisco(400)).some((x) => x.order_sn === 'SODISCO'), 'o que o banco não gravou aparece');

  /* ═══ a rota ═══ */
  E.anotar('amb', { listas: { aguardando_nf: null, prontos: null }, na_lista: ['Z1'], detalhes: [{ order_sn: 'Z1', status: 'nf_a_conferir', detalhe: 'x' }] }); recua(20 * MIN); fs.unlinkSync(path.join(dir, 'girassol', 'estado-ciclo.json'));   /* a Girassol acabou de ser ligada: ainda sem ciclo */
  const porta = await new Promise((ok) => { const x = net.createServer(); x.listen(0, () => { const p = x.address().port; x.close(() => ok(p)); }); });
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), stdio: 'ignore', env: Object.assign({ PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2' }, ENV) });
  const pedir = (cam, chave) => new Promise((ok, nok) => { http.get({ host: '127.0.0.1', port: porta, path: cam, headers: chave ? { 'x-internal-key': chave } : {}, agent: false }, (x) => { let b = ''; x.on('data', (d) => { b += d; }); x.on('end', () => { try { ok({ st: x.statusCode, j: JSON.parse(b) }); } catch (e) { nok(new Error(b.slice(0, 200))); } }); }).on('error', nok); });
  try {
    for (let i = 0; ; i++) { try { await pedir('/health'); break; } catch (x) { if (i > 150) throw x; await new Promise((ok) => esperaReal(ok, 100)); } }
    assert.strictEqual((await pedir('/estado-ciclo')).st, 401);
    const q = await pedir('/estado-ciclo', 'chave-do-teste-2');
    assert.deepStrictEqual([q.st, q.j.lojas.map((l) => l.loja), q.j.alertas.map((a) => [a.loja, a.nome, a.tipo, a.pedidos])], [200, ['amb', 'girassol'], [['amb', 'AMBTotal', 'pessoa', ['Z1']]]], JSON.stringify(q.j).slice(0, 600));
  } finally { srv.kill('SIGKILL'); }
  calado('=== TODOS OS CASOS PASSARAM (o estado do ciclo e o histórico por loja)');
  process.exit(0);
})().catch((e) => { process.stderr.write('FALHOU: ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
