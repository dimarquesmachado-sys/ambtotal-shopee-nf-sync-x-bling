'use strict';
// ⚠️ ERRO DA API NÃO É "EMPRESA SEM FULL".
//
// [stated 16/09] o dono ligou `FBS_ENVIAR_CNPJ=1` e a Shopee recusou com
// `ERROR_SP_SERVICE_UNEXPECTED_V2` — ela ainda **não aceita** o campo antes
// de 30/10. Mas a mensagem daqui disse:
//
//   "a Shopee não gerou documento de Full — se esta empresa não usa Full,
//    declare AMB_SYNC_FBS=0 pra sair do ciclo"
//
// ⚠️ Seguir esse conselho **desligaria o Full da AMB por engano**. A empresa
// usa Full e tem 330 notas importadas — o problema era o campo novo.
//
// 📌 Sem tarefa gerada tem DUAS causas, e a conduta é OPOSTA:
//    nenhum erro  → período sem nota, ou empresa sem Full   (calmo)
//    erro da API  → algo quebrou e precisa de ação          (alto)

const fs = require('fs');
const path = require('path');

let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };

const src = fs.readFileSync(
  path.join(__dirname, '..', 'modules', 'fbs-nf.js'), 'utf8');

// ── a mensagem distingue os dois casos ──────────────────────────────
{
  ok(/const houveErro = errosGerar\.length > 0;/.test(src),
     'o codigo separa "houve erro" de "nao houve"');
  ok(/erro_api: houveErro \? errosGerar\[0\]/.test(src),
     '  e expoe o erro da API num campo proprio');
  ok(/errosGerar\[0\]\.slice\(0, 200\) \+ conselhoDaRecusa\(loja\)/.test(src),
     '  e a mensagem leva o conselho certo pra data (conselhoDaRecusa)');
}

// ── ⚠️ o conselho, na função DE PRODUÇÃO e na data (28/12/2026, Codex A245) ──
// Este teste EXIGIA a frase "DESLIGUE a env" sem olhar a data — e de 30/10 em diante ela mandava tirar um campo obrigatório.
{
  process.env.FBS_CNPJ_AMB = '12345678000199';
  const { conselhoDaRecusa } = require('../modules/fbs-nf');
  const loja = { key: 'amb', prefixo: 'AMB_SYNC', fbs: 'sim' };
  const em = (iso, ligado) => { const real = Date.now; Date.now = () => Date.parse(iso); if (ligado) process.env.FBS_ENVIAR_CNPJ = '1'; else delete process.env.FBS_ENVIAR_CNPJ; try { return conselhoDaRecusa(loja); } finally { Date.now = real; } };
  ok(/DESLIGUE a env e a busca volta/.test(em('2026-09-16T12:00:00-03:00', true)) && /30\/10\/2026/.test(em('2026-09-16T12:00:00-03:00', true)),
     '⚠️ setembro, CNPJ ligado: aponta a env, com a data (o caso real de 16/09)');
  ok(/ISTO NAO E "empresa sem Full"/.test(em('2026-09-16T12:00:00-03:00', false)) && /NAO declare AMB_SYNC_FBS=0/.test(em('2026-09-16T12:00:00-03:00', false)),
     '  outro erro: avisa que nao e ausencia de Full, e desaconselha o `_FBS=0`');
  ok(!/DESLIGUE/i.test(em('2026-12-28T12:00:00-03:00', true)) && /NAO declare AMB_SYNC_FBS=0/.test(em('2026-12-28T12:00:00-03:00', true)),
     '⚠️ A245: dezembro, CNPJ ligado: NUNCA manda desligar o campo obrigatorio');
  delete process.env.FBS_ENVIAR_CNPJ; delete process.env.FBS_CNPJ_AMB;
}

// ── ⚠️ e NÃO muda a semântica de `sem_documento` ────────────────────
//
// A extensão do navegador consome esse campo (server.js repassa em
// /fbs/ext/estado), e o código dela não está neste repo. Mudar contrato que
// outro lado consome, sem poder ler esse outro lado, é como a fila de
// impressão quebrou hoje.
{
  const i = src.indexOf('const houveErro = errosGerar.length > 0;');
  const bloco = src.slice(i, src.indexOf('periodo: { de: ymdRotulo(start)', i));
  ok(/sem_documento: true,/.test(bloco),
     '⚠️ `sem_documento` continua `true` (contrato preservado)');
  ok(!/sem_documento: !houveErro/.test(src),
     '  e NAO virou condicional');
}

console.log('');
console.log(falhas === 0 ? '=== TODOS OS CASOS PASSARAM' : '=== ' + falhas + ' FALHA(S)');
process.exit(falhas ? 1 : 0);
