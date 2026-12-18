'use strict';
/* test/_conferir-chaves-rota.js — a rota /interno/conferir-chaves no server.js DE VERDADE (PULAR_CRON=1, porta livre): só abre com
   a ADMIN_KEY (404 sem ela, como as outras rotas de chave), responde pelo nome da variável e não leva o valor de chave nenhuma.
   (Não é *.test.js: quem chama é o test/conferir-chaves.test.js, que já tem o porteiro de mentira de pé.) */
const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const AK = 'admin-de-teste-000000000001', IK = 'interna-de-teste-00000000002';

module.exports = async function ({ porteiro, CERTA, VELHA }) {
  for (const [chave, espera] of [[CERTA, 'ok'], [VELHA, 'recusada'], ['', 'nao_configurada']]) {
    const porta = await new Promise((res) => { const sv = net.createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => res(p)); }); });
    const env = Object.assign({}, process.env, { PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', ADMIN_KEY: AK, INTERNAL_KEY: IK,
      DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'conferir-chaves-')), BLING_RITMO_URL: chave ? porteiro : '', BLING_RITMO_KEY: chave });
    const filho = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
    const cru = async (caminho) => { const r = await fetch('http://localhost:' + porta + caminho); return { st: r.status, texto: await r.text() }; };
    try {
      let subiu = false;
      for (let i = 0; i < 60 && !subiu; i++) { await new Promise((r) => setTimeout(r, 250)); try { subiu = (await fetch('http://localhost:' + porta + '/')).ok; } catch (e) { /* subindo */ } }
      assert.ok(subiu, 'o server subiu');
      for (const r of [await cru('/interno/conferir-chaves'), await cru('/interno/conferir-chaves?k=chute-errado'), await cru('/interno/conferir-chaves?k=' + IK)]) {
        assert.ok(r.st === 404 && !/BLING_RITMO/.test(r.texto), 'sem a ADMIN_KEY (nem com a INTERNAL_KEY): 404, sem dizer nada (' + r.st + ')');
      }
      const r = await cru('/interno/conferir-chaves?k=' + AK);
      const j = JSON.parse(r.texto);
      assert.ok(r.st === 200 && j.ok === true && j.itens.length === 1 && j.itens[0].variavel === 'BLING_RITMO_KEY' && j.itens[0].estado === espera
        && j.itens[0].servico === 'girassol-shopee-sync-organizar-envio', espera + ': ' + r.texto);
      for (const v of [CERTA, VELHA, AK, IK]) assert.ok(!r.texto.includes(v), 'a resposta não leva o valor de chave nenhuma');
    } finally { try { filho.kill('SIGKILL'); } catch (e) { /* já saiu */ } }
  }
};
