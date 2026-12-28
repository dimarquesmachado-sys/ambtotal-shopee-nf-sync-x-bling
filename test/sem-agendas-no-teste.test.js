'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHA A285: "O modo de testes ainda inicia a atualização de rastreios".
   O server.js de verdade, com a Shopee falsa e uma hora de relogio corrida (test/_hora-corrida.js): com PULAR_CRON=1, nenhuma agenda e nenhuma
   chamada pra fora; sem ele, as de sempre. Roda com: node test/sem-agendas-no-teste.test.js */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http'), { spawn } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agendas-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
for (const l of ['amb', 'good', 'girassol']) { fs.mkdirSync(path.join(dir, l)); fs.writeFileSync(path.join(dir, l, 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 })); }
const arq = path.join(dir, 'shopee.json');
async function umaHora(extra) {
  fs.writeFileSync(arq, JSON.stringify({ '/api/v2/order/get_order_list': { error: '', response: { more: false, order_list: [] } } })); fs.writeFileSync(arq + '.log', '');
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PORT: String(porta), NODE_ENV: 'test', DATA_DIR: dir, ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2', SHOPEE_FALSA: arq };
  for (const p of ['AMB', 'GOOD', 'GIRASSOL']) Object.assign(env, { [p + '_SYNC_SHOPEE_PARTNER_ID']: '1001', [p + '_SYNC_SHOPEE_PARTNER_KEY']: 'pk-de-teste' });
  const srv = spawn(process.execPath, ['-r', path.join(__dirname, '_shopee-falsa.js'), '-r', path.join(__dirname, '_hora-corrida.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env: Object.assign(env, extra), stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', caiu = null; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; }); srv.on('exit', (c) => { caiu = c; });
  const vivo = () => new Promise((ok) => { http.get({ host: '127.0.0.1', port: porta, path: '/health', agent: false }, (r) => { r.resume(); ok(r.statusCode === 200); }).on('error', () => ok(false)); });
  try {
    for (let i = 0; !(await vivo()); i++) { if (caiu !== null || i > 150) throw new Error('nao subiu:\n' + log); await new Promise((r) => setTimeout(r, 100)); }
    await new Promise((r) => setTimeout(r, 1500));
    return { log, idas: fs.readFileSync(arq + '.log', 'utf8').split('\n').filter(Boolean).length, cron: (log.match(/AGENDA cron .+/g) || []) };
  } finally { srv.kill('SIGKILL'); }
}
(async () => {
  const teste = await umaHora({ PULAR_CRON: '1' });
  assert.deepStrictEqual([teste.idas, teste.cron], [0, []], 'A285: em uma hora de servidor de teste, nada sai:\n' + teste.log.slice(-800));
  assert.ok(/\[agendas\] DESLIGADAS \(PULAR_CRON=1\)/.test(teste.log) && !/Agendado|agendas\] ativas/.test(teste.log), 'e o log diz:\n' + teste.log);
  const real = await umaHora({ FBS_NF_CRON: '1 2 * * *' });
  assert.deepStrictEqual([real.idas > 0, real.cron], [true, ['*/5 11-12 * * *', '*/10 * * * *', '1 2 * * *'].map((q) => 'AGENDA cron ' + q)], 'no ar de verdade, tudo ligado:\n' + real.log.slice(-800));
  assert.ok(/\[agendas\] ativas: ciclo de envio \(\*\/5 11-12 \* \* \* e \*\/10 \* \* \* \*\), notas do Full \(1 2 \* \* \*\) e indice de rastreio \(good: ao subir e a cada 25 min\)/.test(real.log), real.log);
  console.log('=== TODOS OS CASOS PASSARAM (sem agendas no servidor de teste)');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', (e && e.stack) || e); process.exit(1); });
