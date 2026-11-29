'use strict';
// 29/11 — Rota interna POST /:loja/interno/nota-pedido ("OK" nas observacoes do pedido na Shopee). Roda o handler DE
// PRODUCAO (tirado do server.js) com a Shopee falsa. Prova: le a nota atual antes; mantem a do vendedor e poe o OK no fim;
// nao repete; sem conseguir ler NAO escreve; a Shopee recusando vira { ok:false }; sem chave 401; entradas tortas 400.
const fs = require('fs'); const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };
const s = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const CAB = "app.post('/:loja/interno/nota-pedido', resolverLoja, ";
const ini = s.indexOf(CAB), corpoIni = ini + CAB.length, fim = s.indexOf('\n});', corpoIni);
if (ini < 0) { console.log('FALHA a rota nao esta no server.js'); process.exit(1); }
const nm = /const NOTA_MAX = (\d+);/.exec(s);
const montar = new Function('shopee', '_shopeeAuthOk', 'NOTA_MAX', 'return (' + s.slice(corpoIni, fim + 2) + ');');
function mundo(op) {
  op = op || {};
  const idas = [];
  const shopee = { shopeeApiCall: async (loja, caminho, met, corpo, q) => {
    idas.push([met, caminho, corpo, q]);
    if (caminho === '/api/v2/order/get_order_detail') {
      if (op.ler === 'ESTOURA') throw new Error('token abc123');
      if (op.ler === 'ERRO') return { ok: false, data: { error: 'error_auth', message: 'invalid access_token' } };
      const sn = /order_sn_list=([A-Z0-9]+)/.exec(q)[1];
      return { ok: true, data: { response: { order_list: op.sumiu ? [] : [Object.assign({ order_sn: sn }, op.nota === undefined ? {} : { note: op.nota })] } } };
    }
    if (caminho === '/api/v2/order/set_note') {
      if (op.gravar === 'ESTOURA') throw new Error('rede');
      if (op.gravar === 'ERRO') return { ok: false, data: { error: 'error_param', message: 'note too long' } };
      return { ok: true, data: { response: {} } };
    }
    return { ok: false, data: { error: 'x' } };
  } };
  const chamar = (auth, body) => new Promise((res) => montar(shopee, () => auth, Number(nm[1]))({ body, loja: { key: 'girassol' } }, { _s: 200, status(x) { this._s = x; return this; }, json(o) { res({ s: this._s, o }); } }));
  return { idas, chamar };
}
const SN = '2611285RTV4QKB', TXT = 'OK - NF 131189 cancelada - via Checkout Offline';
(async () => {
  let m = mundo(); let r = await m.chamar(true, { sn: SN.toLowerCase(), nota: '  ' + TXT + '\n' });
  ok(r.o.ok && r.o.anotada === true && r.o.sn === SN, '⚠️ grava o OK (numero normalizado)');
  ok(m.idas.length === 2 && m.idas[0][1] === '/api/v2/order/get_order_detail' && /response_optional_fields=note/.test(m.idas[0][3]), '  LE a nota atual antes de gravar');
  ok(m.idas[1][0] === 'POST' && m.idas[1][1] === '/api/v2/order/set_note' && JSON.stringify(m.idas[1][2]) === JSON.stringify({ order_sn: SN, note: TXT }), '  set_note com { order_sn, note }');
  m = mundo({ nota: 'cliente pediu embrulho' }); r = await m.chamar(true, { sn: SN, nota: TXT });
  ok(r.o.ok && m.idas[1][2].note === 'cliente pediu embrulho | ' + TXT, '⚠️ a nota do vendedor que ja estava la FICA, o OK vai no fim');
  m = mundo({ nota: 'x | ' + TXT }); r = await m.chamar(true, { sn: SN, nota: TXT });
  ok(r.o.ok && r.o.ja_tinha === true && m.idas.length === 1, '⚠️ ja tem o OK: nao repete');
  m = mundo({ nota: 'y'.repeat(480) }); r = await m.chamar(true, { sn: SN, nota: TXT });
  ok(!r.o.ok && r.o.etapa === 'nota_cheia' && m.idas.length === 1, '  observacao cheia: nao grava (nao corta a do vendedor)');
  for (const ler of ['ERRO', 'ESTOURA']) { m = mundo({ ler }); r = await m.chamar(true, { sn: SN, nota: TXT }); ok(!r.o.ok && m.idas.length === 1 && !/abc123/.test(JSON.stringify(r.o)), '⚠️ sem conseguir LER (' + ler + '): nao escreve, e o erro nao vaza'); }
  m = mundo({ sumiu: true }); r = await m.chamar(true, { sn: SN, nota: TXT }); ok(!r.o.ok && r.o.etapa === 'pedido' && m.idas.length === 1, '  pedido que a Shopee nao devolve: nao escreve');
  for (const gravar of ['ERRO', 'ESTOURA']) { m = mundo({ gravar }); r = await m.chamar(true, { sn: SN, nota: TXT }); ok(!r.o.ok && (r.o.etapa === 'gravar' || r.o.etapa === 'erro'), '  a Shopee recusa/cai ao gravar (' + gravar + '): ok:false'); }
  ok((await mundo().chamar(false, { sn: SN, nota: TXT })).s === 401, '  sem a chave interna: 401');
  for (const b of [{}, { sn: SN }, { nota: TXT }, { sn: 'X1', nota: TXT }, { sn: SN + '/../x', nota: TXT }, { sn: SN, nota: 'z'.repeat(201) }, { sn: SN, nota: '   ' }, null]) {
    m = mundo(); r = await m.chamar(true, b); ok(r.s === 400 && m.idas.length === 0, '  entrada torta: 400 sem chamar a Shopee ' + JSON.stringify(b).slice(0, 40)); }
  console.log('');
  console.log(falhas === 0 ? '=== TODOS OS CASOS PASSARAM' : '=== ' + falhas + ' FALHA(S)');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.log('FALHA (excecao):', e && e.stack); process.exit(1); });
