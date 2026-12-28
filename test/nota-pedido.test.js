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
/* o handler, a fila e a funcao que le-altera-grava — os tres DE PRODUCAO */
const pega = (cab) => { const i = s.indexOf(cab); if (i < 0) throw new Error('nao achei: ' + cab); const f = s.indexOf('\n}\n', i); return s.slice(i, f + 2); };
const fila = pega('function _naFilaDaNota('), anotarFn = pega('async function _anotarNoPedido(');
const montar = (shopee, auth, max) => new Function('shopee', '_shopeeAuthOk', 'NOTA_MAX', 'const _notaFila = new Map();\n' + fila + '\n' + anotarFn + '\nreturn (' + s.slice(corpoIni, fim + 2) + ');')(shopee, auth, max);
function mundo(op) {
  op = op || {};
  const idas = [];
  const shopee = { shopeeApiCall: async (loja, caminho, met, corpo, q) => {
    idas.push([met, caminho, corpo, q]);
    if (caminho === '/api/v2/order/get_order_detail') {
      if (op.ler === 'ESTOURA') throw new Error('token abc123');
      if (op.ler === 'ERRO') return { ok: false, data: { error: 'error_auth', message: 'invalid access_token' } };
      const sn = /order_sn_list=([A-Z0-9]+)/.exec(q)[1];
      return { ok: true, data: { response: { order_list: op.sumiu ? [] : [Object.assign({ order_sn: sn }, op.campos ? op.campos(idas.length) : { note: op.nota === undefined ? '' : op.nota, note_update_time: 0 })] } } };
    }
    if (caminho === '/api/v2/order/set_note') {
      if (op.gravar === 'ESTOURA') throw new Error('rede');
      if (op.gravar === 'ERRO') return { ok: false, data: { error: 'error_param', message: 'note too long' } };
      return { ok: true, data: { response: {} } };
    }
    return { ok: false, data: { error: 'x' } };
  } };
  let m0 = null;   /* um handler por mundo (a fila é dele, como no servidor) */
  const chamar = (auth, body) => new Promise((res) => (m0 || (m0 = montar(shopee, () => auth, Number(nm[1]))))({ body, loja: { key: 'girassol' } }, { _s: 200, status(x) { this._s = x; return this; }, json(o) { res({ s: this._s, o }); } }));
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
  /* 28/12/2026 (Codex A263): o campo que nao veio nao e "vazia" */
  m = mundo({ campos: () => ({}) }); r = await m.chamar(true, { sn: SN, nota: TXT });
  ok(!r.o.ok && r.o.etapa === 'leitura' && m.idas.length === 2 && m.idas.every((x) => x[0] === 'GET'), '⚠️ A263: a Shopee nao mandou a observacao (nem na 2a leitura): NAO escreve');
  m = mundo({ campos: (n) => (n === 1 ? {} : { note: 'do vendedor' }) }); r = await m.chamar(true, { sn: SN, nota: TXT });
  ok(r.o.ok && m.idas.length === 3 && m.idas[2][2].note === 'do vendedor | ' + TXT, '  veio na 2a leitura: mantem a do vendedor');
  m = mundo({ campos: () => ({ note_update_time: 0 }) }); r = await m.chamar(true, { sn: SN, nota: TXT }); ok(r.o.ok && m.idas.length === 2, '  sem o texto, mas "nunca anotada" (hora zerada): vazia');
  m = mundo({ campos: () => ({ note_update_time: 1796000000 }) }); r = await m.chamar(true, { sn: SN, nota: TXT }); ok(!r.o.ok && r.o.etapa === 'leitura', '  sem o texto, e ja anotada um dia: nao escreve');
  m = mundo({ campos: () => ({ note: null }) }); r = await m.chamar(true, { sn: SN, nota: TXT }); ok(r.o.ok && r.o.anotada, '  note: null: vazia');
  for (const gravar of ['ERRO', 'ESTOURA']) { m = mundo({ gravar }); r = await m.chamar(true, { sn: SN, nota: TXT }); ok(!r.o.ok && (r.o.etapa === 'gravar' || r.o.etapa === 'erro'), '  a Shopee recusa/cai ao gravar (' + gravar + '): ok:false'); }
  ok((await mundo().chamar(false, { sn: SN, nota: TXT })).s === 401, '  sem a chave interna: 401');
  /* Codex #33: dois OKs diferentes no MESMO pedido ao mesmo tempo — os dois ficam (a fila serializa le-altera-grava) */
  { let guardada = 'do vendedor'; const idas = [];
    const sh = { shopeeApiCall: async (loja, caminho, met, corpo, q) => { idas.push(caminho); await new Promise((r) => setTimeout(r, 15));
      if (caminho === '/api/v2/order/get_order_detail') { const sn = /order_sn_list=([A-Z0-9]+)/.exec(q)[1]; return { ok: true, data: { response: { order_list: [{ order_sn: sn, note: sn === SN ? guardada : '' }] } } }; }
      if (corpo.order_sn === SN) guardada = corpo.note; return { ok: true, data: {} }; } };
    const h = montar(sh, () => true, Number(nm[1]));
    const vai = (body, loja) => new Promise((res) => h({ body, loja: { key: loja || 'girassol' } }, { status() { return this; }, json: res }));
    const [a1, a2, a3] = await Promise.all([vai({ sn: SN, nota: 'OK - A' }), vai({ sn: SN, nota: 'OK - B' }), vai({ sn: '2611285OUTRO1', nota: 'OK - C' })]);
    ok(a1.ok && a2.ok && a3.ok && guardada === 'do vendedor | OK - A | OK - B', '⚠️ dois OKs ao mesmo tempo no mesmo pedido: os dois ficam (' + guardada + ')');
    /* uma chamada que estoura não trava a fila */
    let estoura = true; const sh2 = { shopeeApiCall: async (l, c, m2, corpo, q) => { if (estoura) { estoura = false; throw new Error('x'); } return c.includes('detail') ? { ok: true, data: { response: { order_list: [{ order_sn: SN, note: '' }] } } } : { ok: true, data: {} }; } };
    const h2 = montar(sh2, () => true, Number(nm[1])); const v2 = (body) => new Promise((res) => h2({ body, loja: { key: 'g' } }, { status() { return this; }, json: res }));
    const [b1, b2] = await Promise.all([v2({ sn: SN, nota: 'OK - X' }), v2({ sn: SN, nota: 'OK - Y' })]);
    ok(!b1.ok && b2.ok, '  uma chamada que estoura não trava a seguinte do mesmo pedido'); }
  for (const b of [{}, { sn: SN }, { nota: TXT }, { sn: 'X1', nota: TXT }, { sn: SN + '/../x', nota: TXT }, { sn: SN, nota: 'z'.repeat(201) }, { sn: SN, nota: '   ' }, null]) {
    m = mundo(); r = await m.chamar(true, b); ok(r.s === 400 && m.idas.length === 0, '  entrada torta: 400 sem chamar a Shopee ' + JSON.stringify(b).slice(0, 40)); }
  console.log('');
  console.log(falhas === 0 ? '=== TODOS OS CASOS PASSARAM' : '=== ' + falhas + ' FALHA(S)');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.log('FALHA (excecao):', e && e.stack); process.exit(1); });
