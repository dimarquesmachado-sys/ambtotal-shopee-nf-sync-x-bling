'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHA A279: "Reinício perde a fila de correção de notas já postadas". O módulo de produção com a Shopee
   e o Bling de mentira, "derrubando o serviço" em cada ponto; e o server.js de verdade, morto (SIGKILL) no meio de um lote e ligado de novo.
   Roda com: node test/troca-de-nf.test.js */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http'), { spawn } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troca-nf-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
const real = global.setTimeout; global.setTimeout = (fn, ms, ...a) => real(fn, ms >= 100 ? 0 : ms, ...a);
const cl = console.log; if (!process.env.FALAR) { console.log = () => {}; console.error = () => {}; }
const MOD = require.resolve('../modules/troca-de-nf'), trava = require('../modules/trava-por-loja');
let T = require(MOD); const reiniciar = () => { delete require.cache[MOD]; T = require(MOD); };   /* a memória some; o disco fica */
const amb = { key: 'amb' }, good = { key: 'good' }, arq = (l) => path.join(dir, l, 'troca-de-nf.json');
const chave = (sn) => String(sn.charCodeAt(1)).padStart(44, '7');
/* a Shopee: `la` = a nota de cada pedido; `jeito[sn]` = o que acontece ao subir */
let la = {}, jeito = {}, subiram = [], logs = [], aoSubir = null, semDizer = false;
const pecas = {
  shopee: { ehPedidoFull: async (l, sn) => (jeito[sn] === 'full' ? { full: true, motivo: 'x' } : jeito[sn] === 'nao_sei' ? { desconhecido: true, motivo: 'x' } : { full: false }),
    notaDoPedido: async (l, sn) => { if (semDizer) return null; if (semDizer === null) throw new Error('fora'); return la[sn] ? { access_key: la[sn] } : null; },
    uploadInvoice: async (l, sn, xml, ch) => { subiram.push(l.key + ':' + sn);
      if (jeito[sn] === 'recusa') throw Object.assign(new Error('Shopee uploadInvoice erro'), { recusa: { error: 'order.x', message: 'The invoice has already been uploaded' } });
      if (jeito[sn] === 'fora') throw new Error('HTTP 502 sem resposta');
      la[sn] = ch; if (aoSubir) await aoSubir(sn); if (jeito[sn] === 'resposta_perdida') throw new Error('socket hang up'); } },
  bling: { buscarPedidoPorNumeroLoja: async (l, sn) => (jeito[sn] === 'sem_pedido' ? null : { id: 1 }), buscarNfPorPedido: async () => 2, baixarXmlAutorizado: async (l, id) => ({ xmlConteudo: '<x/>', chave: chave(pecas.vez), numero: '10', serie: '1' }) },
  log: { logSync: async (x) => { logs.push(x.order_sn); } },
};
const bp = pecas.bling.buscarPedidoPorNumeroLoja; pecas.bling.buscarPedidoPorNumeroLoja = async (l, sn) => { pecas.vez = sn; return bp(l, sn); };
const zerar = () => { la = {}; jeito = {}; subiram = []; logs = []; aoSubir = null; semDizer = false; for (const l of ['amb', 'good']) try { fs.unlinkSync(arq(l)); } catch (e) { /* não tinha */ } reiniciar(); };
const st = (l) => { const e = T.estado(l); return Object.fromEntries(e.resultados.map((x) => [x.order_sn, x.status])); };
const NUNCA = () => new Promise(() => {});

(async () => {
  /* ═══ o lote inteiro, e cada resultado ═══ */
  jeito = { S2: 'recusa', S3: 'full', S4: 'nao_sei', S5: 'sem_pedido', S6: 'recusa', S7: 'fora', S8: 'resposta_perdida' }; la.S2 = '9'.repeat(44); la.S6 = chave('S6');
  let r = T.comecar(amb, ['S1', ' S1 ', 'S2', '', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'], pecas); assert.deepStrictEqual(r, { ok: true, total: 8 }); await T.acabar('amb');
  assert.deepStrictEqual(st('amb'), { S1: 'nf_trocada', S2: 'recusada_shopee', S3: 'full_shopee_ignorado', S4: 'logistica_a_conferir', S5: 'pedido_nao_encontrado_no_bling', S6: 'nf_ja_certa', S7: 'erro_upload', S8: 'nf_trocada' });
  let e = T.estado('amb'); assert.deepStrictEqual([e.rodando, !!e.fim, e.total, e.feitos, e.trocadas, e.ja_certas, e.recusadas, e.falhas, 'interrompido' in e], [false, true, 8, 8, 2, 1, 1, 4, false]);
  assert.deepStrictEqual([logs, T.estado('good').total, trava.quemOcupa('amb')], [['S1', 'S8'], 0, null], 'A279: cada loja com o seu');
  assert.deepStrictEqual([T.comecar(amb, [], pecas).http, T.comecar(amb, Array.from({ length: 101 }, (_, i) => 'X' + i), pecas).http, T.continuar(amb, pecas).http], [400, 400, 404]);

  /* ═══ caiu depois da terceira de cinco ═══ */
  zerar(); aoSubir = async (sn) => { if (sn === 'S4') await NUNCA(); };   /* o processo morre com a S4 subindo: a Shopee já aceitou */
  T.comecar(amb, ['S1', 'S2', 'S3', 'S4', 'S5'], pecas); await new Promise((ok) => real(ok, 40));
  assert.deepStrictEqual([T.estado('amb').rodando, T.comecar(amb, ['S9'], pecas).http, T.comecar(good, ['S9'], pecas).ok], [true, 409, true], 'a mesma loja espera; a outra, não'); await T.acabar('good');
  aoSubir = null; subiram = []; delete require.cache[require.resolve('../modules/trava-por-loja')]; reiniciar(); e = T.estado('amb');
  assert.deepStrictEqual([e.rodando, e.interrompido, e.feitos, e.faltam, e.total], [false, true, 3, ['S4', 'S5'], 5], 'A279: depois do reinício, sabe onde parou');
  assert.strictEqual(T.comecar(amb, ['S9'], pecas).http, 409, 'um lote novo não apaga o que ficou no meio');
  await T.retomar([amb, good], pecas); await T.acabar('amb');
  assert.deepStrictEqual([subiram, st('amb'), T.estado('amb').trocadas], [['amb:S5'], { S1: 'nf_trocada', S2: 'nf_trocada', S3: 'nf_trocada', S4: 'nf_trocada', S5: 'nf_trocada' }, 5], 'só sobe a que faltava; a que estava no ar é conferida na Shopee');
  assert.ok(/reiniciou no meio; conferi/.test(T.estado('amb').resultados.find((x) => x.order_sn === 'S4').detalhe));

  /* ═══ a dúvida: a que estava subindo ═══ */
  const caiu = (extra) => { zerar(); fs.mkdirSync(path.join(dir, 'amb'), { recursive: true }); fs.writeFileSync(arq('amb'), JSON.stringify(Object.assign({ loja: 'amb', inicio: new Date().toISOString(), fim: null, sns: ['S1'], resultados: [], subindo: { order_sn: 'S1', chave: chave('S1') } }, extra))); };
  caiu(); la.S1 = '9'.repeat(44); await T.retomar([amb], pecas); await T.acabar('amb'); assert.deepStrictEqual([subiram, st('amb')], [['amb:S1'], { S1: 'nf_trocada' }], 'lá está outra: sobe');
  for (const mudo of [true, null]) { caiu(); semDizer = mudo; await T.retomar([amb], pecas); await T.acabar('amb'); assert.deepStrictEqual([subiram, st('amb'), T.estado('amb').a_conferir], [[], { S1: 'nf_a_conferir' }, 1], 'a Shopee não diz: não sobe no escuro'); }
  caiu({ subindo: { order_sn: 'S1', chave: '5'.repeat(44) } }); semDizer = true; await T.retomar([amb], pecas); await T.acabar('amb'); assert.deepStrictEqual(st('amb'), { S1: 'nf_trocada' }, 'a nota do pedido mudou no Bling: a de agora sobe');

  /* ═══ o lote velho, a loja ocupada, o descartado, o arquivo ruim, o disco cheio ═══ */
  caiu({ inicio: new Date(Date.now() - 25 * 36e5).toISOString() }); await T.retomar([amb], pecas); await T.acabar('amb'); assert.deepStrictEqual([subiram, T.estado('amb').interrompido], [[], true], 'mais de um dia: espera a pessoa');
  la.S1 = chave('S1'); assert.deepStrictEqual(T.continuar(amb, pecas), { ok: true, continuando: true, faltam: 1, total: 1 }); assert.deepStrictEqual(T.continuar(amb, pecas), { ok: true, ja_rodando: true }); await T.acabar('amb'); assert.deepStrictEqual(st('amb'), { S1: 'nf_trocada' });
  caiu(); la.S1 = chave('S1'); const TV = require('../modules/trava-por-loja'), solta = TV.pegar('amb', 'ciclo automático'); assert.strictEqual(T.continuar(amb, pecas).http, 409);
  real(solta, 30); await T.retomar([amb], pecas, { tentativas: 2000 }); await T.acabar('amb'); assert.deepStrictEqual(st('amb'), { S1: 'nf_trocada' }, 'esperou o ciclo soltar a loja');
  caiu(); assert.deepStrictEqual([T.descartar('amb'), T.estado('amb').interrompido, T.comecar(amb, ['S2'], pecas).ok, T.descartar('good').http], [{ ok: true, descartados: ['S1'] }, undefined, true, 404]); assert.strictEqual(T.descartar('amb').http, 409); await T.acabar('amb');
  caiu(); fs.writeFileSync(arq('amb'), '{cort'); assert.throws(() => T.estado('amb'), /ilegível/); assert.deepStrictEqual([T.comecar(amb, ['S1'], pecas).http, T.continuar(amb, pecas).http, subiram], [500, 500, []], 'ilegível não é "não tem"'); await T.retomar([amb], pecas); assert.ok(T.descartar('amb').ok && !T.estado('amb').interrompido);
  zerar(); const w = fs.writeFileSync; let deixa = 0; fs.writeFileSync = (f, ...a) => { if (deixa-- <= 0) throw new Error('ENOSPC'); return w(f, ...a); };
  try {
    r = T.comecar(amb, ['S1'], pecas); assert.deepStrictEqual([r.http, /nada foi enviado/.test(r.erro), subiram, TV.quemOcupa('amb')], [500, true, [], null], 'sem gravar o lote, não começa');
    deixa = 1; T.comecar(amb, ['S1', 'S2'], pecas); await T.acabar('amb'); assert.deepStrictEqual([subiram, TV.quemOcupa('amb')], [[], null], 'sem gravar qual vai, não sobe');
  } finally { fs.writeFileSync = w; }
  assert.deepStrictEqual([T.estado('amb').interrompido, T.estado('amb').faltam], [true, ['S1', 'S2']]);
  /* só a anotação de antes de subir falhou, e a gravação seguinte passou (Codex, no PR #65): não é resultado do pedido — ele continua faltando */
  const umaFalha = async (qual, faz) => { let n = 0; fs.writeFileSync = (f, ...a) => { if (++n === qual) throw new Error('EIO'); return w(f, ...a); }; try { await faz(); } finally { fs.writeFileSync = w; } };
  zerar(); await umaFalha(2, async () => { T.comecar(amb, ['S1', 'S2'], pecas); await T.acabar('amb'); });
  e = T.estado('amb'); assert.deepStrictEqual([subiram, e.feitos, e.fim, e.interrompido, e.faltam, /a nota do S1 nao subiu, e o lote parou nela/.test(e.erro_fatal), T.ler('amb').subindo], [[], 0, null, true, ['S1', 'S2'], true, null], 'não subiu: não conta como feito');
  assert.strictEqual(T.continuar(amb, pecas).faltam, 2); await T.acabar('amb'); e = T.estado('amb'); assert.deepStrictEqual([subiram, st('amb'), !!e.fim, 'erro_fatal' in e], [['amb:S1', 'amb:S2'], { S1: 'nf_trocada', S2: 'nf_trocada' }, true, false], 'e o continuar termina');
  caiu({ subindo: { order_sn: 'S1', chave: chave('S1'), em: 'antes' } }); la.S1 = '9'.repeat(44); await umaFalha(1, async () => { T.continuar(amb, pecas); await T.acabar('amb'); });
  assert.deepStrictEqual([subiram, T.ler('amb').subindo.em, T.estado('amb').faltam], [[], 'antes', ['S1']], 'a dúvida de antes continua guardada');

  /* ═══ o servidor de verdade, morto no meio ═══ */
  zerar(); console.log = cl;
  for (const l of ['amb', 'girassol']) { fs.mkdirSync(path.join(dir, l), { recursive: true }); fs.writeFileSync(path.join(dir, l, 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 })); }
  const falsa = path.join(dir, 'shopee.json'), full = (demora) => fs.writeFileSync(falsa, JSON.stringify({ '/api/v2/order/get_order_detail': [{ se: { order_sn_list: 'S2' }, demora_ms: demora, corpo: { error: '', response: { order_list: [{ order_sn: 'S2', fulfillment_flag: 'fulfilled_by_shopee' }] } } }, { corpo: { error: '', response: { order_list: ['S1', 'S3'].map((order_sn) => ({ order_sn, fulfillment_flag: 'fulfilled_by_shopee' })) } } }] }));
  full(60000); fs.writeFileSync(falsa + '.log', '');
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const corrida = path.join(__dirname, '_hora-corrida.js');
  const subir = (semAgenda) => spawn(process.execPath, ['-r', path.join(__dirname, '_shopee-falsa.js'), ...(semAgenda ? [] : ['-r', corrida]), 'server.js'], { cwd: path.join(__dirname, '..'), stdio: 'ignore',
    env: Object.assign({ PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PORT: String(porta), NODE_ENV: 'test', DATA_DIR: dir, ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2', SHOPEE_FALSA: falsa, AMB_SYNC_SHOPEE_PARTNER_ID: '1', AMB_SYNC_SHOPEE_PARTNER_KEY: 'p', AMB_SYNC_BLING_CLIENT_ID: 'c', AMB_SYNC_BLING_CLIENT_SECRET: 'segredo-de-teste', GIRASSOL_SYNC_SHOPEE_PARTNER_ID: '1', GIRASSOL_SYNC_SHOPEE_PARTNER_KEY: 'p' }, semAgenda ? { PULAR_CRON: '1' } : {}) });
  const pedir = (cam) => new Promise((ok, nok) => { http.get({ host: '127.0.0.1', port: porta, path: cam + (cam.includes('?') ? '&' : '?') + 'k=chave-do-teste-1', agent: false }, (x) => { let b = ''; x.on('data', (d) => { b += d; }); x.on('end', () => { try { ok({ st: x.statusCode, j: JSON.parse(b) }); } catch (er) { nok(new Error(b.slice(0, 200))); } }); }).on('error', nok); });
  const ate = async (f, oq) => { for (let i = 0; i < 150; i++) { try { const v = await f(); if (v) return v; } catch (er) { /* subindo */ } await new Promise((ok) => real(ok, 100)); } throw new Error('não aconteceu: ' + oq); };
  let srv = subir(true);
  try {
    await ate(() => pedir('/health'), 'subir');
    r = await pedir('/amb/resync-nfs?sns=S1,S2,S3'); assert.deepStrictEqual([r.st, r.j.iniciado, r.j.total], [200, true, 3]);
    await ate(async () => (await pedir('/amb/resync-nfs?status=1')).j.feitos === 1, 'o 1º do lote'); assert.strictEqual(JSON.parse(fs.readFileSync(arq('amb'), 'utf8')).resultados.length, 1, 'cada passo vai pro disco');
    assert.deepStrictEqual([(await pedir('/girassol/resync-nfs?status=1')).j.total, (await pedir('/amb/resync-nfs?sns=S9')).j.ja_rodando], [0, true], 'a outra loja não vê o lote desta');
    await new Promise((ok) => { srv.on('exit', ok); srv.kill('SIGKILL'); });
    full(0); srv = subir(false);
    const fim = await ate(async () => { const x = (await pedir('/amb/resync-nfs?status=1')).j; return x.fim && x; }, 'o lote continuar sozinho');
    assert.deepStrictEqual(fim.resultados.map((x) => [x.order_sn, x.status]), [['S1', 'full_shopee_ignorado'], ['S2', 'full_shopee_ignorado'], ['S3', 'full_shopee_ignorado']], 'A279: o deploy não perde a fila');
    assert.deepStrictEqual([(await pedir('/amb/resync-nfs?continuar=1')).st, (await pedir('/amb/resync-nfs?sns=')).st, (await pedir('/amb/resync-nfs?descartar=1')).st], [404, 400, 200]);
  } finally { srv.kill('SIGKILL'); }
  cl('=== TODOS OS CASOS PASSARAM (a troca de NF em lote sobrevive ao reinício)');
  process.exit(0);
})().catch((er) => { process.stderr.write('FALHOU: ' + ((er && er.stack) || er) + '\n'); process.exit(1); });
