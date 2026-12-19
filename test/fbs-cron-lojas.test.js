'use strict';
/* 18/12/2026 — A LOJA QUE DECLARA SHOPEE FULL ENTRA NA COLETA DAS NOTAS (auditoria do Codex de 14/12, A336).
   O cron do Full lia FBS_NF_LOJAS com o padrão "amb": uma segunda loja declarada com Full (<PREFIXO>_FBS=1) ficava fora da
   coleta em silêncio. Aqui, rodando a escolha de produção (modules/fbs-lojas.js) e conferindo que o server.js a usa. */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fbs-lojas-'));
const ENVS = ['FBS_NF_LOJAS', 'AMB_SYNC_FBS', 'GIRASSOL_SYNC_FBS', 'GOOD_SYNC_FBS'];
const antes = Object.fromEntries(ENVS.map((n) => [n, process.env[n]]));
function cenario(envs) {
  for (const n of ENVS) delete process.env[n];
  Object.assign(process.env, envs);
  return require('../modules/fbs-lojas').lojasDoCron();
}

try {
  // 1) ninguém declara nada: o padrão histórico, a AMB (como sempre)
  let r = cenario({});
  assert.deepStrictEqual(r.lojas, ['amb'], 'sem declaração e sem lista: só a AMB, como era');
  assert.strictEqual(r.origem, 'declaracao');

  // 2) duas lojas declaradas com Full: as duas entram, junto com a AMB
  r = cenario({ GIRASSOL_SYNC_FBS: '1', GOOD_SYNC_FBS: 'sim' });
  assert.deepStrictEqual(r.lojas, ['amb', 'girassol', 'good'], '⚠️ a loja declarada com Full entra na coleta sem precisar de FBS_NF_LOJAS — veio ' + r.lojas);

  // 3) a loja declarada SEM Full não entra; a AMB que se declara sem Full também sai
  r = cenario({ GOOD_SYNC_FBS: '0', AMB_SYNC_FBS: 'nao', GIRASSOL_SYNC_FBS: '1' });
  assert.deepStrictEqual(r.lojas, ['girassol'], 'declarada sem Full fica fora, inclusive a AMB — veio ' + r.lojas);

  // 4) lista explícita RESTRITA: ela manda, e quem tem Full e ficou de fora é DITO
  r = cenario({ FBS_NF_LOJAS: 'amb', GIRASSOL_SYNC_FBS: '1' });
  assert.deepStrictEqual(r.lojas, ['amb'], 'a lista explícita manda');
  assert.strictEqual(r.origem, 'explicita');
  assert.ok(r.fora.some((f) => f.loja === 'girassol' && /declarada com Full/.test(f.motivo)),
    '⚠️ a loja com Full fora da lista explícita tem que ser dita — veio ' + JSON.stringify(r.fora));

  // 5) nome que não é loja na lista: dito, não coletado
  r = cenario({ FBS_NF_LOJAS: 'amb,fantasma,amb' });
  assert.deepStrictEqual(r.lojas, ['amb'], 'sem repetição e sem o nome inválido');
  assert.ok(r.fora.some((f) => f.loja === 'fantasma'), 'o nome inválido é dito');

  // 6) o server.js agenda pela escolha (lida a cada rodada) e mostra quem ficou fora; o pré-aquecimento fica como era
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(/const \{ lojas: FBS_LOJAS \} = lojasDoCron\(\);\s*\n\s*for \(const key of FBS_LOJAS\)/.test(srv), 'o cron do Full percorre a escolha de modules/fbs-lojas');
  assert.ok(!/process\.env\.FBS_NF_LOJAS \|\| 'amb'/.test(srv), 'o padrão fixo "amb" saiu do server.js');
  assert.ok(/FORA da coleta do Full/.test(srv), 'o boot diz quem ficou fora');
  assert.ok(/TRACKING_PREWARM_LOJAS \|\| 'good'/.test(srv), 'o pré-aquecimento do rastreamento segue a escolha dele');
} finally {
  for (const n of ENVS) { if (antes[n] == null) delete process.env[n]; else process.env[n] = antes[n]; }
}
console.log('OK: a coleta do Full pega toda loja declarada com Full; com lista restrita, quem ficou fora é dito');
