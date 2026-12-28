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

//
// 28/12/2026 (auditoria do Codex, ficha A283): a parte da mensagem procurava frases no fonte. Agora e a rotina de producao, com a Shopee falsa.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erro-full-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
Object.assign(process.env, { DATA_DIR: dir, FBS_NF_DIR: path.join(dir, 'fbs-nf'), FBS_DOC_TYPES: '4,5', FBS_CNPJ_AMB: '12345678000199' }); delete process.env.FBS_ENVIAR_CNPJ;
const esperaReal = global.setTimeout; global.setTimeout = (fn, ms, ...a) => esperaReal(fn, ms >= 100 ? 0 : ms, ...a);
const shopee = require('../modules/shopee-api'), { rotina, conselhoDaRecusa } = require('../modules/fbs-nf');
const loja = { key: 'amb', prefixo: 'AMB_SYNC', fbs: 'sim' };
const em = async (iso, ligado, fn) => { const real = Date.now; Date.now = () => Date.parse(iso); if (ligado) process.env.FBS_ENVIAR_CNPJ = '1'; else delete process.env.FBS_ENVIAR_CNPJ; try { return await fn(); } finally { Date.now = real; delete process.env.FBS_ENVIAR_CNPJ; } };
const calado = console.log; console.log = () => {}; console.error = () => {}; console.warn = () => {};
let gerar; const pedidos = [];
shopee.shopeeApiCall = async (l, api, metodo, corpo) => { if (/generate_fbs/.test(api)) { pedidos.push(corpo.batch_download); return gerar(corpo.batch_download); } return { ok: true, data: { result_list: [{ request_id: 1, status: 'FAILED', error_msg: 'no permission' }] } }; };
const SET = '2026-09-16T12:00:00-03:00', DEZ = '2026-12-28T12:00:00-03:00';

(async () => {
  /* ── nenhum erro: periodo sem nota, ou empresa sem Full — calmo ── */
  gerar = () => ({ ok: true, data: { result_list: [] } });
  let r = await em(DEZ, true, () => rotina(loja, {}));
  assert.deepStrictEqual([r.ok, r.sem_documento, r.erro_api, /^nenhuma nota de Full no periodo/.test(r.motivo), /declare AMB_SYNC_FBS=0/.test(r.motivo)], [true, true, null, true, true], JSON.stringify(r));
  /* ── a API recusou: alto, com o erro dela, e NUNCA mandando desligar o Full ── */
  gerar = () => ({ ok: false, data: { error: 'ERROR_SP_SERVICE_UNEXPECTED_V2' } });
  for (const [iso, ligado] of [[SET, true], [SET, false], [DEZ, true], [DEZ, false]]) {
    r = await em(iso, ligado, () => rotina(loja, {})); const qual = iso.slice(0, 7) + (ligado ? ' com' : ' sem') + ' o CNPJ ligado: ' + r.motivo;
    assert.ok(/a Shopee RECUSOU o pedido: .*ERROR_SP_SERVICE_UNEXPECTED_V2/.test(r.motivo) && /ERROR_SP_SERVICE/.test(r.erro_api), qual);
    assert.ok(!/se esta empresa nao usa Full|(?<!NAO )declare AMB_SYNC_FBS=0/.test(r.motivo), 'nao aconselha tirar a empresa do ciclo — ' + qual);
    assert.strictEqual(/DESLIGUE/.test(r.motivo), iso === SET && ligado, 'desligar o campo so antes de 30/10 — ' + qual);
    /* `sem_documento` e contrato com a extensao do navegador (server.js repassa em /fbs/ext/buscar): continua true */
    assert.deepStrictEqual([r.ok, r.sem_documento, r.rodada.estado], [true, true, 'falha'], 'e a rodada fica marcada — ' + qual);
  }
  /* um tipo de nota recusado e o outro vazio: ainda e erro */
  gerar = (b) => (b.document_type === 5 ? { ok: false, data: { error: 'system_busy' } } : { ok: true, data: { result_list: [] } });
  r = await em(DEZ, true, () => rotina(loja, {})); assert.ok(/system_busy/.test(r.motivo) && /system_busy/.test(r.erro_api), r.motivo);
  /* a tarefa foi aceita e o documento voltou recusado: com CNPJ conhecido, tenta de novo; sem, pode ser empresa sem Full */
  gerar = () => ({ ok: true, data: { result_list: [{ request_id: 1 }] } });
  r = await em(DEZ, true, () => rotina(loja, {})); assert.ok(r.sem_documento && /recusou os documentos/.test(r.motivo) && /tenta de novo sozinha/.test(r.motivo) && !/_FBS=0/.test(r.motivo), r.motivo);
  delete process.env.FBS_CNPJ_AMB; r = await em(DEZ, true, () => rotina(loja, {})); assert.ok(/declare AMB_SYNC_FBS=0/.test(r.motivo), r.motivo);

  /* ── o conselho, na funcao e na data (28/12/2026, Codex A245): este teste EXIGIA "DESLIGUE a env" sem olhar a data ── */
  process.env.FBS_CNPJ_AMB = '12345678000199'; const c = (iso, l) => em(iso, l, () => conselhoDaRecusa(loja));
  assert.ok(/DESLIGUE a env e a busca volta/.test(await c(SET, true)) && /30\/10\/2026/.test(await c(SET, true)), 'setembro, CNPJ ligado: aponta a env, com a data (o caso real de 16/09)');
  assert.ok(/ISTO NAO E "empresa sem Full"/.test(await c(SET, false)) && /NAO declare AMB_SYNC_FBS=0/.test(await c(SET, false)));
  assert.ok(!/DESLIGUE/i.test(await c(DEZ, true)) && /NAO declare AMB_SYNC_FBS=0/.test(await c(DEZ, true)), 'A245: dezembro, CNPJ ligado: NUNCA manda desligar o campo obrigatorio');
  calado('=== TODOS OS CASOS PASSARAM (erro da API nao e empresa sem Full)');
  process.exit(0);
})().catch((e) => { process.stderr.write('FALHOU: ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
