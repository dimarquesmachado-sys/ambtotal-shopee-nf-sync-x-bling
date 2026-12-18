'use strict';
// LISTA DE VENDAS INCOMPLETA NÃO CHEGA COMO COMPLETA (17/12/2026, auditoria do Codex A265). A rota /interno/pedidos-do-dia
// (o Mover cria a venda provisória com ela): "tem mais" sem cursor encerrava calado, pedido listado sem detalhe sumia, total
// ausente virava 0 e item sem quantidade virava 1 unidade a R$ 0 — tudo com parcial=false.
// Sobe o server.js DE VERDADE (PULAR_CRON=1) apontado pra uma Shopee falsa local (SHOPEE_SYNC_BASE_URL) e chama a rota.
const { spawn } = require('child_process');
const https = require('https'); const net = require('net'); const { execSync } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };
const IK = 'interna-de-teste-123456789';

/* a Shopee falsa: `sh.paginas` = respostas do get_order_list em ordem; `sh.detalhe(sns)` = order_list do detalhe */
const sh = { paginas: [], pg: 0, detalhe: () => [] };
/* o serviço só fala HTTPS com a Shopee (agente https): a falsa é HTTPS com certificado de teste gerado na hora */
const dirCert = fs.mkdtempSync(path.join(os.tmpdir(), 'cert-'));
execSync('openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -days 1 -subj /CN=127.0.0.1', { cwd: dirCert, stdio: 'ignore' });
const fake = https.createServer({ key: fs.readFileSync(path.join(dirCert, 'k.pem')), cert: fs.readFileSync(path.join(dirCert, 'c.pem')) }, (req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('Content-Type', 'application/json');
  if (u.pathname === '/api/v2/order/get_order_list') { const r = sh.paginas[sh.pg++] || { more: false, order_list: [] }; return res.end(JSON.stringify({ error: '', response: r })); }
  if (u.pathname === '/api/v2/order/get_order_detail') return res.end(JSON.stringify({ error: '', response: { order_list: sh.detalhe(String(u.searchParams.get('order_sn_list') || '').split(',')) } }));
  res.statusCode = 404; res.end(JSON.stringify({ error: 'rota falsa' }));
});
const portaLivre = () => new Promise((res) => { const sv = net.createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => res(p)); }); });

(async () => {
  const pf = await portaLivre(); await new Promise((r) => fake.listen(pf, r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ped-dia-'));
  fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));
  const porta = await portaLivre();
  const env = Object.assign({}, process.env, { PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', INTERNAL_KEY: IK, DATA_DIR: dir,
    SHOPEE_SYNC_BASE_URL: 'https://127.0.0.1:' + pf, NODE_TLS_REJECT_UNAUTHORIZED: '0', AMB_SYNC_SHOPEE_PARTNER_ID: '123', AMB_SYNC_SHOPEE_PARTNER_KEY: 'k' });
  const filho = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
  const rota = async () => (await fetch('http://localhost:' + porta + '/amb/interno/pedidos-do-dia?horas=24&k=' + encodeURIComponent(IK))).json();
  const zera = (paginas, detalhe) => { sh.paginas = paginas; sh.pg = 0; sh.detalhe = detalhe; };
  const PED = (sn, extra) => Object.assign({ order_sn: sn, create_time: 1, order_status: 'READY_TO_SHIP', total_amount: 50, buyer_username: 'b',
    item_list: [{ model_sku: 'S1', model_quantity_purchased: 2, model_discounted_price: 25 }] }, extra || {});
  try {
    let subiu = false;
    for (let i = 0; i < 40 && !subiu; i++) { await new Promise((r) => setTimeout(r, 250)); try { subiu = (await fetch('http://localhost:' + porta + '/')).ok; } catch (e) { /* subindo */ } }
    ok(subiu, 'o server subiu');

    // o caso do Codex: 2 listados com "tem mais" sem cursor; detalhe de 1, sem total e com um item vazio
    zera([{ more: true, next_cursor: '', order_list: [{ order_sn: 'A' }, { order_sn: 'B' }] }],
      () => [PED('A', { total_amount: undefined, item_list: [{ model_sku: 'S1', model_quantity_purchased: 1, model_discounted_price: 10 }, {}] })]);
    let r = await rota();
    const a = (r.pedidos || [])[0] || {};
    ok(r.ok === true && r.parcial === true && r.truncado === true, '⚠️ "tem mais" sem cursor: truncado e parcial (' + JSON.stringify({ parcial: r.parcial, truncado: r.truncado }) + ')');
    ok(JSON.stringify(r.faltando) === '["B"]' && r.listados === 2 && r.devolvidos === 1, '⚠️ o listado sem detalhe vai em "faltando" (' + JSON.stringify(r.faltando) + ')');
    ok(a.total === null && a.itens[1].qtd === null && a.itens[1].valor === null && JSON.stringify(a.incompleto) === '["total","item2.qtd","item2.valor"]' && r.incompletos === 1,
      '⚠️ total ausente fica null (não 0) e o item vazio fica sem quantidade/valor (não 1 a R$ 0) — ' + JSON.stringify({ total: a.total, it2: a.itens && a.itens[1], incompleto: a.incompleto }));

    // o mesmo cursor de novo: não fica rodando, é truncado
    zera([{ more: true, next_cursor: 'C1', order_list: [{ order_sn: 'A' }] }, { more: true, next_cursor: 'C1', order_list: [{ order_sn: 'B' }] }], (sns) => sns.map((sn) => PED(sn)));
    r = await rota();
    ok(r.truncado === true && r.parcial === true && r.listados === 2, '  o mesmo cursor de novo: truncado (' + JSON.stringify({ t: r.truncado, l: r.listados }) + ')');

    // brinde: valor ZERO explícito continua zero e não é incompleto
    zera([{ more: false, order_list: [{ order_sn: 'G' }] }], () => [PED('G', { item_list: [{ model_sku: 'S1', model_quantity_purchased: 1, model_discounted_price: 50 }, { model_sku: 'BRINDE', model_quantity_purchased: 1, model_discounted_price: 0 }] })]);
    r = await rota();
    const g = (r.pedidos || [])[0] || {};
    ok(r.parcial === false && !g.incompleto && g.itens[1].valor === 0 && g.itens[1].qtd === 1, '  o brinde com valor zero explícito continua R$ 0 e a lista é completa');

    // lista completa, normal: como sempre
    zera([{ more: true, next_cursor: 'C1', order_list: [{ order_sn: 'A' }] }, { more: false, order_list: [{ order_sn: 'B' }] }], (sns) => sns.map((sn) => PED(sn)));
    r = await rota();
    ok(r.parcial === false && r.listados === 2 && r.devolvidos === 2 && !r.faltando && r.pedidos[0].total === 50 && r.pedidos[0].itens[0].qtd === 2,
      '  lista completa com cursor: parcial=false, valores como sempre');
  } catch (e) {
    falhas++; console.log('FALHA ' + (e && e.stack || e));
  } finally {
    filho.kill(); fake.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dirCert, { recursive: true, force: true }); } catch (e) { /* segue */ }
  }
  console.log(falhas ? '=== ' + falhas + ' FALHA(S)' : '=== todos passaram');
  process.exit(falhas ? 1 : 0);
})();
