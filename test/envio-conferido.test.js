'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHAS A256, A257 E A259: o que se confere ANTES de escrever na Shopee.
     A256 — pedido do Shopee Full com a NF ligada no Bling: zero nota enviada e zero envio organizado; sem saber de quem é, não escreve;
     A257 — "já tem nota" só segue quando a nota de lá É a desta venda;
     A259 — XML de outra nota, cortado, ou uma página de erro: zero envio.
   Roda o sync-engine, o shopee-api e o bling-api DE PRODUÇÃO com a Shopee e o Bling falsos (node-fetch trocado), sem rede.
   Roda com: node test/envio-conferido.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envio-conf-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
Object.assign(process.env, { DATA_DIR: dir, AMB_SYNC_SHOPEE_PARTNER_ID: '123', AMB_SYNC_SHOPEE_PARTNER_KEY: 'pk', AMB_SYNC_BLING_CLIENT_ID: 'c', AMB_SYNC_BLING_CLIENT_SECRET: 's' });
delete process.env.BLING_RITMO_URL; delete process.env.FBS_CNPJ_AMB;
fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
const fut = Date.now() + 86400000;
fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: fut }));
fs.writeFileSync(path.join(dir, 'amb', 'tokens-bling.json'), JSON.stringify({ access_token: 'tb', refresh_token: 'rb', expires_at: fut }));
const esperaReal = global.setTimeout; global.setTimeout = (fn, ms, ...a) => esperaReal(fn, ms >= 100 ? 0 : ms, ...a);

const CNPJ = '12345678000199', OUTRO = '99888777000166';
const chaveDe = (n, cnpj) => ('35' + '2612' + (cnpj || CNPJ) + '55' + '001' + String(n).padStart(9, '0') + '1' + '12345678').padEnd(44, '0');
const xmlDe = (n, o) => { const x = Object.assign({ chave: chaveDe(n), nNF: n, serie: 1, emit: CNPJ, prot: chaveDe(n), cStat: 100 }, o || {});
  return '<?xml version="1.0" encoding="UTF-8"?>\n<nfeProc versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe versao="4.00" Id="NFe' + x.chave + '"><ide><serie>' + x.serie + '</serie><nNF>' + x.nNF + '</nNF>' + (x.ind == null ? '' : '<indPres>' + x.ind + '</indPres>') + '</ide><emit><CNPJ>' + x.emit + '</CNPJ><xNome>LOJA &amp; CIA</xNome></emit><det nItem="1"><prod><xProd>Copo</xProd></prod></det></infNFe><Signature/></NFe>'
    + (x.prot ? '<protNFe versao="4.00"><infProt><chNFe>' + x.prot + '</chNFe><cStat>' + x.cStat + '</cStat></infProt></protNFe>' : '') + '</nfeProc>'; };

/* o mundo falso */
const M = {};
const zerar = (o) => Object.assign(M, { pedido: { fulfillment_flag: 'fulfilled_by_local_seller', shipping_carrier: 'Shopee Xpress' }, nota: null, notaErro: null, detErro: null, upload: { error: '', response: {} }, xml: xmlDe(10), nf: { chaveAcesso: chaveDe(10), numero: '10', serie: '1' }, nfe: 88, prontidao: { fulfillment_status: 'LOGISTICS_READY', is_shipment_arranged: false }, chamadas: [], baixas: 0, porPedido: null, lista: null }, o || {});
const J = (o) => JSON.stringify(o);
const resp = (status, corpo) => ({ ok: status < 300, status, headers: { get: () => null }, text: async () => corpo, json: async () => JSON.parse(corpo), buffer: async () => Buffer.from(corpo) });
const falso = async (url, op) => {
  const u = new URL(url), p = u.pathname, campos = u.searchParams.get('response_optional_fields') || '';
  if (u.hostname === 'baixar.bling') { M.baixas++; return resp(200, typeof M.xml === 'function' ? M.xml(M.baixas) : M.xml); }
  if (u.hostname === 'api.bling.com.br') {
    M.chamadas.push('bling ' + p.replace('/Api/v3', ''));
    if (/pedidos\/vendas\/77$/.test(p)) return resp(200, J({ data: { id: 77, notaFiscal: M.nfe ? { id: M.nfe } : null } }));
    if (/pedidos\/vendas$/.test(p)) return resp(200, J({ data: ['SN1', 'SN2'].map((s) => ({ id: 77, numeroLoja: s })) }));
    if (/nfe\/88$/.test(p)) return resp(200, J({ data: Object.assign({ id: 88, situacao: 5, xml: 'https://baixar.bling/x.xml' }, M.nf) }));
  }
  M.chamadas.push(p.split('/').pop() + (campos ? '?' + campos : ''));
  if (/get_order_list$/.test(p)) return resp(200, J({ error: '', response: { more: false, order_list: u.searchParams.get('order_status') === 'READY_TO_SHIP' ? (M.lista || ['SN1']).map((s) => ({ order_sn: s })) : [] } }));
  if (/get_order_detail$/.test(p)) {
    const sns = u.searchParams.get('order_sn_list').split(',');
    if (campos === 'invoice_data') { if (M.notaErro) return resp(500, J({ error: 'error_server', message: M.notaErro })); return resp(200, J({ error: '', response: { order_list: sns.map((s) => Object.assign({ order_sn: s }, M.nota ? { invoice_data: M.nota } : {})) } })); }
    if (/shipping_carrier/.test(campos)) { if (M.detErro) return M.detErro(campos); return resp(200, J({ error: '', response: { order_list: sns.map((s) => Object.assign({ order_sn: s, order_status: 'READY_TO_SHIP' }, (M.porPedido || {})[s] || M.pedido)) } })); }
    return resp(200, J({ error: '', response: { order_list: sns.map((s) => ({ order_sn: s, order_status: 'READY_TO_SHIP', package_list: [M.prontidao] })) } }));
  }
  if (/upload_invoice_doc$/.test(p)) return resp(200, J(M.upload));
  if (/get_shipping_parameter$/.test(p)) return resp(200, J({ error: '', response: { info_needed: { dropoff: [] } } }));
  if (/ship_order$/.test(p)) return resp(200, J({ error: '', response: {} }));
  return resp(404, J({ error: 'rota falsa', message: p }));
};
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: falso };
const MOD = (n) => require.resolve(path.join(__dirname, '..', 'modules', n));
const logs = []; let doDisco = [];
require.cache[MOD('supabase-log.js')] = { id: 'log', filename: MOD('supabase-log.js'), loaded: true, exports: { logSync: async (x) => { logs.push(x); }, jaSincronizado: async () => false, lerLogDoDisco: () => doDisco } };
const conf = require('../modules/shopee-nf-conferencia');
const engine = require('../modules/sync-engine');
const loja = require('../modules/lojas').getConfigLoja('amb');
const conta = (re) => M.chamadas.filter((c) => re.test(c)).length;
const escritas = () => [conta(/^upload_invoice_doc/), conta(/^ship_order/)];
/* cada caso é um ciclo de OUTRA hora: a nota que subiu há pouco não sobe de novo (28/12, A275 — test/lojas-independentes.test.js) */
const passouUmaHora = () => { const f = path.join(dir, 'amb', 'nf-enviadas-shopee.json'); if (!fs.existsSync(f)) return; const j = JSON.parse(fs.readFileSync(f, 'utf8')); for (const k of Object.keys(j)) j[k].em -= 3600000; fs.writeFileSync(f, JSON.stringify(j)); };
const rodar = async (o) => { zerar(o); logs.length = 0; passouUmaHora(); return engine.processarPedido(loja, 'SN1'); };
const semProva = () => { try { fs.unlinkSync(path.join(dir, 'amb', 'nf-enviadas-shopee.json')); } catch (e) { /* não havia */ } };
const JA = { error: 'order.invoice_error', message: 'The invoice has already been uploaded' };

(async () => {
  /* ═══ o caminho de sempre ═══ */
  let r = await rodar();
  assert.deepStrictEqual([r.status, escritas(), r.chave, conf.notaQueEnviamos('amb', 'SN1')], ['sucesso', [1, 1], chaveDe(10), chaveDe(10)], 'pedido nosso, XML certo: sobe, organiza, e guarda qual nota subiu — ' + JSON.stringify(r));

  /* ═══ 29/12/2026 — o indicador de presença (a Shopee recusa a partir de 18/01/2027) ═══ */
  assert.deepStrictEqual([null, undefined, '', ' ', '2', '9', 2, '0', '1', '3', '4', '5'].map(conf.presencaErrada), [false, false, false, false, false, false, false, true, true, true, true, true]);
  { const E = require('../modules/estado-do-ciclo'), INDPRES = { error: 'error_param', message: 'Wrong parameters, detail: Invalid Buyer Presence (indPres). Shopee sales are online, non-presential transactions — please correct the NF-e in your own issuer/ERP/fiscal provider and upload it again.', warning: null };
    const ciclo = async (o) => { zerar(o); logs.length = 0; passouUmaHora(); const x = (await engine.cicloTodasLojas({})).lojas.amb; return [x.detalhes.map((d) => d.status).join(), escritas().join(), E.resumo(loja).alertas.filter((a) => a.tipo !== 'login').map((a) => a.texto).join(' | ')]; };
    const passa = (h) => { const f = path.join(dir, 'amb', 'estado-ciclo.json'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (d) => new Date(Date.parse(d) - h * 36e5).toISOString())); };
    for (const ind of [null, 2, 9, '']) assert.deepStrictEqual(await ciclo({ xml: xmlDe(10, { ind }) }), ['sucesso', '1,1', ''], 'a nota certa, ou sem o campo: ' + ind);
    const aviso = 'a nota 10 (pedido SN1) saiu do Bling como venda presencial (indicador de presença 1). A Shopee vai recusar nota assim a partir de 18/01/2027: no Bling, ele tem que ser 2 (internet)';
    assert.deepStrictEqual(await ciclo({ xml: xmlDe(10, { ind: 1 }) }), ['sucesso', '1,1', aviso], 'antes da data: a nota sobe como sempre, e o dono fica sabendo');
    assert.strictEqual((await ciclo({ xml: xmlDe(10, { ind: 2 }) }))[2], aviso, 'uma certa depois não apaga o aviso do dia'); passa(25); assert.strictEqual((await ciclo({ xml: xmlDe(10, { ind: 2 }) }))[2], '', 'um dia sem outra assim: sai');
    /* depois da data: quem recusa é a Shopee */
    assert.deepStrictEqual(await ciclo({ xml: xmlDe(10, { ind: 1 }), upload: INDPRES }), ['nf_presenca_recusada', '1,0', ''], 'recusada: o envio não é organizado'); assert.ok(!logs.some((l) => l.status === 'sucesso'));
    passa(1); assert.strictEqual((await ciclo({ xml: xmlDe(10, { ind: 1 }), upload: INDPRES }))[2], 'o pedido SN1 não vai andar sozinho: a Shopee recusou a nota porque ela diz que a venda foi presencial. No Bling, o indicador de presença tem que ser 2 (internet): corrigir e emitir outra nota');
    assert.deepStrictEqual(await ciclo({ xml: xmlDe(10, { ind: 2 }) }), ['sucesso', '1,1', ''], 'nota trocada: anda, e o aviso sai');
    /* o endereço do comprador não é pedido: ninguém aqui usa */
    zerar(); await require('../modules/shopee-api').buscarDetalhesPedidos(loja, ['SN1']); assert.deepStrictEqual(M.chamadas, ['get_order_detail?invoice_data,item_list,shipping_carrier']); semProva(); }

  /* ═══ A256 — quem envia vem antes ═══ */
  for (const ped of [{ fulfillment_flag: 'fulfilled_by_shopee' }, { shipping_carrier: 'Full Shopee' }, { fulfillment_flag: 'fulfilled_by_local_seller', package_list: [{}, { fulfillment_flag: 'fulfilled_by_shopee' }] }]) {
    r = await rodar({ pedido: ped });
    assert.deepStrictEqual([r.status, escritas(), conta(/^bling/)], ['full_shopee_ignorado', [0, 0], 0], 'A256: Full com a NF ligada no Bling: nada é enviado — ' + JSON.stringify(ped));
  }
  assert.ok(M.chamadas.some((c) => /fulfillment_flag/.test(c) && /package_list/.test(c)), 'e a consulta pede os campos que o classificador lê: ' + M.chamadas.join());
  r = await rodar({ detErro: () => resp(503, '{}') });
  assert.deepStrictEqual([r.status, escritas()], ['logistica_a_conferir', [0, 0]], 'a consulta falhou: não escreve, confere no próximo ciclo');
  r = await rodar({ detErro: (campos) => (/fulfillment_flag/.test(campos) ? resp(200, J({ error: 'error_param', message: 'campo' })) : resp(200, J({ error: '', response: { order_list: [{ order_sn: 'SN1', shipping_carrier: 'Correios' }] } }))) });
  assert.deepStrictEqual([r.status, escritas()], ['sucesso', [1, 1]], 'a API que não aceita o campo do marcador: a transportadora decide');
  r = await rodar({ pedido: {} });
  assert.deepStrictEqual([r.status, escritas(), /sem marcador/.test(r.detalhe)], ['logistica_a_conferir', [0, 0], true], 'sem marcador nenhum: não adivinha');
  /* o ciclo: em lote, uma leitura pros dois; o Full não gasta chamada ao Bling */
  zerar({ lista: ['SN1', 'SN2'], porPedido: { SN1: { fulfillment_flag: 'fulfilled_by_shopee' }, SN2: { fulfillment_flag: 'fulfilled_by_local_seller' } } });
  const ciclo = await engine.cicloLoja(loja);
  assert.deepStrictEqual([ciclo.detalhes.map((d) => [d.order_sn, d.status]), conta(/fulfillment_flag/), escritas()], [[['SN1', 'full_shopee_ignorado'], ['SN2', 'sucesso']], 1, [1, 1]], 'o ciclo pergunta em lote, uma vez');
  let n = 0;
  zerar({ lista: ['SN1'], detErro: () => resp(200, J({ error: '', response: { order_list: [Object.assign({ order_sn: 'SN1' }, n++ ? { fulfillment_flag: 'fulfilled_by_shopee' } : {})] } })) });
  assert.deepStrictEqual([(await engine.cicloLoja(loja)).detalhes.map((d) => d.status), n], [['full_shopee_ignorado'], 2], 'o que veio sem marcador no lote é perguntado de novo, sozinho');
  zerar({ lista: ['SN1'], detErro: () => resp(503, '{}') });
  assert.deepStrictEqual([(await engine.cicloLoja(loja)).detalhes.map((d) => d.status), escritas()], [['logistica_a_conferir'], [0, 0]], 'o lote que falhou: pergunta de novo por pedido, e sem resposta não escreve');

  /* ═══ A257 — "já tem nota": qual? ═══ */
  semProva();
  r = await rodar({ upload: JA, nota: { number: '10', series_number: '1', access_key: chaveDe(10) } });
  assert.deepStrictEqual([r.status, escritas()], ['sucesso', [1, 1]], 'a nota de lá é a desta venda: segue');
  r = await rodar({ upload: JA, nota: { number: '9', series_number: '1', access_key: chaveDe(9) } });
  assert.deepStrictEqual([r.status, escritas(), /a Shopee tem OUTRA nota neste pedido \(NF 9, chave final/.test(r.detalhe) && /NF 10/.test(r.detalhe)], ['nf_divergente_na_shopee', [1, 0], true], 'A257: a de lá é outra: o envio não é organizado — ' + r.detalhe);
  r = await rodar({ upload: JA, nota: { number: '10', series_number: '2' } });
  assert.deepStrictEqual([r.status, escritas()], ['nf_divergente_na_shopee', [1, 0]], 'sem a chave, o número e a série decidem');
  r = await rodar({ upload: JA });
  assert.deepStrictEqual([r.status, escritas(), /mostra qual e/.test(r.detalhe)], ['nf_a_conferir', [1, 0], true], 'a Shopee não diz qual é, e não fomos nós: não organiza sozinho');
  r = await rodar({ upload: JA, notaErro: 'inner' });
  assert.deepStrictEqual([r.status, escritas(), /consegui ler qual e/.test(r.detalhe)], ['nf_a_conferir', [1, 0], true]);
  r = await rodar({ upload: JA, prontidao: { fulfillment_status: 'LOGISTICS_REQUEST_CREATED', is_shipment_arranged: true } });
  assert.deepStrictEqual([r.status, r.detalhe, escritas()], ['sucesso', 'ja_arranjado', [1, 0]], 'já organizado: não há o que segurar');
  conf.anotarNotaEnviada('amb', 'SN1', chaveDe(10));
  r = await rodar({ upload: JA });
  assert.deepStrictEqual([r.status, escritas()], ['sucesso', [1, 1]], 'a Shopee não diz, mas fomos nós que subimos essa nota: segue (o pedido que ficou esperando a validação)');
  conf.anotarNotaEnviada('amb', 'SN1', chaveDe(8));
  r = await rodar({ upload: JA });
  assert.deepStrictEqual([r.status, escritas()], ['nf_divergente_na_shopee', [1, 0]], 'subimos outra antes (a nota foi refeita no Bling)');
  semProva();
  doDisco = [{ order_sn: 'SN1', etapa: 'ship_order', status: 'sucesso', chave_acesso: chaveDe(9) }, { order_sn: 'SN1', etapa: 'upload_invoice', status: 'sucesso', chave_acesso: chaveDe(10) }];
  r = await rodar({ upload: JA });
  assert.strictEqual(r.status, 'sucesso', 'o que subiu antes deste conserto está no registro dos eventos');
  doDisco = [];
  await assert.rejects(rodar({ upload: { error: 'order.invoice_error', message: 'invalid file', request_id: 'x-already-x' } }), /invalid file/, 'outra recusa é falha: "already" fora da mensagem não conta');

  /* ═══ A259 — o XML é o desta nota, inteiro ═══ */
  const ruins = {
    'o XML de outra nota': [{ xml: xmlDe(11) }, /de outra nota/],
    'o número do cadastro é outro': [{ nf: { chaveAcesso: null, numero: '12', serie: '1' } }, /é da NF 10, e o cadastro no Bling diz NF 12/],
    'a série é outra': [{ nf: { chaveAcesso: chaveDe(10), numero: '10', serie: '3' } }, /série/],
    'o emitente não é o da chave': [{ xml: xmlDe(10, { emit: OUTRO }) }, /emitente do XML/],
    'o protocolo é de outra nota': [{ xml: xmlDe(10, { prot: chaveDe(9) }) }, /protocolo da SEFAZ é de outra/],
    'a SEFAZ não autorizou': [{ xml: xmlDe(10, { cStat: 110 }) }, /não autorizou/],
    'outro documento fiscal': [{ xml: '<cteProc><CTe><infCte Id="CTe' + chaveDe(10) + '">' + 'x'.repeat(100) + '</infCte></CTe></cteProc>' }, /não é uma NF-e/],
  };
  for (const nome of Object.keys(ruins)) {
    r = await rodar(ruins[nome][0]);
    assert.deepStrictEqual([r.status, escritas(), ruins[nome][1].test(r.detalhe)], ['xml_nf_invalido', [0, 0], true], 'A259: ' + nome + ': zero envio — ' + JSON.stringify(r));
  }
  for (const [nome, xml] of [['a página de erro', '<!DOCTYPE html><html><body>' + 'x'.repeat(200) + '</body></html>'], ['cortado no meio', xmlDe(10).slice(0, -40)], ['marca trocada', xmlDe(10).replace('</emit>', '</dest>')]]) {
    zerar({ xml });
    await assert.rejects(engine.processarPedido(loja, 'SN1'), /Falha ao baixar XML do Bling apos 4 tentativas/, nome);
    assert.deepStrictEqual([escritas(), M.baixas], [[0, 0], 4], 'A259: ' + nome + ': baixa de novo, e não sobe');
  }
  r = await rodar({ xml: (n) => (n === 1 ? xmlDe(10).slice(0, 300) : xmlDe(10)) });
  assert.deepStrictEqual([r.status, M.baixas], ['sucesso', 2], 'cortou uma vez: a segunda vem inteira');
  r = await rodar({ xml: xmlDe(10, { prot: null }) });
  assert.strictEqual(r.status, 'sucesso', 'sem o protocolo no arquivo (o Bling diz autorizada): segue, com o registro no log');
  process.env.FBS_CNPJ_AMB = OUTRO;
  r = await rodar();
  assert.deepStrictEqual([r.status, /outra empresa/.test(r.detalhe)], ['xml_nf_invalido', true], 'o CNPJ da loja, quando se sabe');
  delete process.env.FBS_CNPJ_AMB;
  assert.strictEqual(conf.conferirXmlDaNf('\uFEFF' + xmlDe(10).replace(/<(\/?)(\w)/g, '<$1nfe:$2'), { chave: chaveDe(10), numero: 10 }).ok, true, 'com prefixo nas marcas e BOM');

  /* a trava contra parar tudo: a Shopee que NUNCA manda o marcador (um processo novo) */
  const { execFileSync } = require('child_process');
  const s = execFileSync(process.execPath, ['-e', "require.cache[require.resolve('node-fetch')]={id:'f',filename:'f',loaded:true,exports:async()=>({ok:true,status:200,json:async()=>({error:'',response:{order_list:['A','B','C','D','E','F'].map(s=>({order_sn:s}))}})})};console.warn=()=>{};const s=require('./modules/shopee-api');const l=require('./modules/lojas').getConfigLoja('amb');(async()=>{const m=await s.logisticaDosPedidos(l,['A','B','C','D','E','F']);console.log(JSON.stringify([...m].map(x=>[x[0],!!x[1].desconhecido])))})()"], { cwd: path.join(__dirname, '..'), env: process.env }).toString().trim().split('\n').pop();
  assert.deepStrictEqual(JSON.parse(s), [['A', true], ['B', true], ['C', true], ['D', true], ['E', false], ['F', false]], 'do 5º em diante o problema é o campo, não o pedido');
  console.log('=== TODOS OS CASOS PASSARAM (o envio conferido)');
})().catch((e) => { console.error('FALHOU:', (e && e.stack) || e); process.exit(1); });
