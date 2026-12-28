'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHA A275, nas ROTAS: com a AMBTotal esperando resposta da Shopee, o pedido único, o ciclo manual
   e a troca de NF das outras lojas rodam; na própria AMBTotal, a segunda ação é recusada dizendo quem a está usando. O server.js no ar, com a
   Shopee falsa (test/_shopee-falsa.js).
   Roda com: node test/trava-por-loja-rotas.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const net = require('net'); const http = require('http');
const { spawn } = require('child_process');
const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a275-')), arq = path.join(dir, 'shopee.json');
  for (const [k, shop] of [['amb', '9'], ['girassol', '8']]) {
    fs.mkdirSync(path.join(dir, k), { recursive: true });
    fs.writeFileSync(path.join(dir, k, 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: shop, expires_at: Date.now() + 86400000 }));
  }
  const DET = '/api/v2/order/get_order_detail', LISTA = '/api/v2/order/get_order_list';
  const ok200 = (response) => ({ error: '', response });
  const full = ok200({ order_list: ['S1', 'S2', 'S3'].map((order_sn) => ({ order_sn, fulfillment_flag: 'fulfilled_by_shopee' })) });
  const cenario = (demoraDaAmb) => fs.writeFileSync(arq, JSON.stringify({ [DET]: [{ se: { shop_id: '9' }, corpo: full, demora_ms: demoraDaAmb }, { corpo: full }], [LISTA]: ok200({ more: false, order_list: [] }) }));
  cenario(0); fs.writeFileSync(arq + '.log', '');
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const loja = (p) => ({ [p + '_SYNC_SHOPEE_PARTNER_ID']: '1001', [p + '_SYNC_SHOPEE_PARTNER_KEY']: 'pk-de-teste', [p + '_SYNC_BLING_CLIENT_ID']: 'c', [p + '_SYNC_BLING_CLIENT_SECRET']: 'segredo-de-teste' });
  const env = Object.assign({ PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TZ: 'America/Sao_Paulo', PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2', SHOPEE_FALSA: arq }, loja('AMB'), loja('GIRASSOL'));
  let log = '', morreu = null, fim = false;
  const srv = spawn(process.execPath, ['-r', path.join(__dirname, '_shopee-falsa.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; }); srv.on('exit', (x) => { morreu = x; });
  const pedir = (cam, metodo) => new Promise((ok, nok) => {
    const rq = http.request({ host: '127.0.0.1', port: porta, path: cam + (cam.includes('?') ? '&' : '?') + 'k=chave-do-teste-1', method: metodo || 'GET', headers: { 'content-type': 'application/json' }, agent: false }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => { try { ok({ st: r.statusCode, j: JSON.parse(b) }); } catch (e) { nok(new Error(cam + ' → ' + r.statusCode + ' ' + b.slice(0, 200))); } }); });
    rq.on('error', nok); rq.end(metodo === 'POST' ? '{}' : undefined);
  });
  process.on('exit', (cod) => { if (!fim && cod === 0) { console.error('FALHOU: parou no meio'); process.exitCode = 1; } });
  try {
    for (let i = 0; ; i++) { if (morreu !== null) throw new Error('o servidor caiu:\n' + log); try { await pedir('/health'); break; } catch (x) { if (i > 150) throw new Error('nao subiu:\n' + log); await dorme(100); } }
    /* a AMBTotal esperando a Shopee */
    cenario(5000);
    let lentaAcabou = false;
    const lenta = pedir('/amb/sincronizar/S1').then((x) => { lentaAcabou = true; return x; });
    await dorme(400);
    for (const [cam, metodo] of [['/amb/sincronizar/S2'], ['/amb/sincronizar/S2', 'POST'], ['/amb/resync-nfs?sns=S2']]) {
      const r = await pedir(cam, metodo);
      assert.deepStrictEqual([r.st, /esta loja está ocupada agora \(pedido único, há \d+ s\)/.test(r.j.erro)], [409, true], (metodo || 'GET') + ' ' + cam + ' → ' + JSON.stringify(r));
    }
    let r = await pedir('/girassol/sincronizar/S3');
    assert.deepStrictEqual([r.st, r.j.status], [200, 'full_shopee_ignorado'], 'a outra loja atende: ' + JSON.stringify(r));
    r = await pedir('/girassol/sincronizar/S3', 'POST');
    assert.notStrictEqual(r.st, 409, 'e pelo POST também');
    r = await pedir('/sincronizar-ciclo', 'POST');
    assert.deepStrictEqual([r.st, r.j.lojas.amb.ocupada.quem, r.j.lojas.girassol.detectados], [200, 'pedido único', 0], 'o ciclo manual roda nas livres: ' + JSON.stringify(r));
    assert.strictEqual(lentaAcabou, false, 'tudo isso com a AMBTotal ainda esperando');
    assert.strictEqual((await lenta).j.status, 'full_shopee_ignorado');
    cenario(0);
    /* soltou — e o lote de troca de NF segura só a loja dele */
    for (const metodo of ['GET', 'POST', 'GET']) assert.notStrictEqual((await pedir('/amb/sincronizar/S2', metodo)).st, 409, 'acabou: a trava soltou (' + metodo + ')');
    r = await pedir('/girassol/resync-nfs?sns=S1');
    assert.deepStrictEqual([r.st, r.j.iniciado], [200, true]);
    r = await pedir('/girassol/sincronizar/S3');
    assert.deepStrictEqual([r.st, /troca de NF em lote/.test(r.j.erro)], [409, true]);
    assert.strictEqual((await pedir('/amb/sincronizar/S2')).st, 200, 'a AMBTotal segue');
    for (let i = 0; i < 60 && (await pedir('/girassol/resync-nfs?status=1')).j.rodando; i++) await dorme(100);
    assert.strictEqual((await pedir('/girassol/sincronizar/S3')).st, 200, 'o lote acabou: solta');
    fim = true;
    console.log('=== TODOS OS CASOS PASSARAM (a trava por loja nas rotas)');
  } catch (e) { fim = true; console.error('FALHOU:', (e && e.stack) || e); process.exitCode = 1; }
  finally { srv.kill('SIGKILL'); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } }
})();
