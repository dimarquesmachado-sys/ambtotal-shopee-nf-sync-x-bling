'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHAS A241, A245 E A247 (Shopee Full):
   A241 "A loja recebe XML de outro emitente no lote de saída": a nota de outra empresa que vem no pacote ia pro ZIP e pro de-para;
   A245 "A instrução de recuperação manda desligar um campo obrigatório desde outubro": o conselho, no calendário de São Paulo;
   A247 "Raio-X declara que a nota está fora do Bling sem receber uma lista".
   Exercita o módulo de produção com a Shopee e o download simulados.
   Roda com: node test/fbs-outro-emitente.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const AdmZip = require('adm-zip');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fbs-emit-'));
process.on('exit', () => { try { fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.FBS_STATUS_ESPERA_MS = '1'; process.env.FBS_STATUS_MAX_TENT = '2'; process.env.FBS_DOC_TYPES = '4';
delete process.env.FBS_ENVIAR_CNPJ; delete process.env.FBS_CNPJ_AMB;
let zipAtual = null;
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: async () => ({ ok: true, status: 200, arrayBuffer: async () => zipAtual }) };
const shopee = require('../modules/shopee-api'), fbs = require('../modules/fbs-nf'), raio = require('../modules/fbs-raio-x');
let recusa = null;
shopee.shopeeApiCall = async (loja, api, metodo, body) => {
  if (/generate_fbs_invoices$/.test(api)) return recusa ? { ok: false, data: { error: recusa } } : { ok: true, data: { result_list: [{ request_id: 41 }] } };
  if (/get_fbs_invoices_result$/.test(api)) return { ok: true, data: { result_list: [{ request_id: 41, status: 'AVAILABLE' }] } };
  return { ok: true, data: { response: [{ request_id: 41, file_link: 'http://cdn/41' }] } };
};
const AMB = '12345678000199', FILIAL = '12345678000270', OUTRA = '99888777000166', FORNEC = '55444333000122';
const LOJA = { key: 'amb', prefixo: 'AMB_SYNC', fbs: 'sim' };
const chave = (n, cnpj) => ('35' + '2612' + cnpj + '55' + '001' + String(n).padStart(9, '0') + '1' + '12345678').padEnd(44, '0');
const nota = (n, o) => { const x = Object.assign({ chaveDe: AMB, emit: AMB, tp: 1, dest: FORNEC }, o || {});
  return { nome: 'NFe' + chave(n, x.chaveDe) + '.xml', dados: Buffer.from('<NFe><infNFe Id="NFe' + chave(n, x.chaveDe) + '"><ide><tpNF>' + x.tp + '</tpNF></ide>' + (x.emit ? '<emit><CNPJ>' + x.emit + '</CNPJ><xNome>X</xNome></emit>' : '') + '<dest><CNPJ>' + x.dest + '</CNPJ></dest><det><prod><xProd>x</xProd><xPed>2612PED' + n + '</xPed></prod></det></infNFe></NFe>') }; };
const pacote = (...ns) => { const z = new AdmZip(); ns.forEach((x) => z.addFile(x.nome, x.dados)); zipAtual = z.toBuffer(); };
const limpo = () => { fs.rmSync(fbs.NF_DIR, { recursive: true, force: true }); };
const doLote = (tipo) => { const n = fbs.lotesDe('amb', tipo)[0]; return n ? fbs.lerLote(n).chaves.map((c) => Number(c.slice(25, 34))).sort((a, b) => a - b) : null; };
const ordem = (l) => l.slice().sort((a, b) => Number(a.numero) - Number(b.numero));   /* (o ZIP vem na ordem dos nomes) */
const agoraReal = Date.now;
const naData = (iso, fn) => { Date.now = () => Date.parse(iso); try { return fn(); } finally { Date.now = agoraReal; } };

(async () => {
  /* ═══ A241 — saída: a de outra empresa fica fora; as da loja seguem ═══ */
  fbs.marcarImportadas('amb', 'saida', [chave(900, AMB), chave(901, AMB)]);   /* (o CNPJ da loja: aprendido das importadas) */
  pacote(nota(1), nota(2, { chaveDe: OUTRA, emit: OUTRA }), nota(3, { chaveDe: FILIAL, emit: FILIAL }), nota(4, { emit: OUTRA }), nota(5, { emit: null }));
  let r = await fbs.rotina(LOJA, { dias: 1 });
  assert.deepStrictEqual(doLote('saida'), [1, 3], 'A241: só as da empresa (a filial é a mesma empresa)');
  assert.deepStrictEqual(ordem(r.outro_emitente).map((x) => [x.numero, x.emitente, x.motivo]), [['2', OUTRA, 'emitida por outra empresa'], ['4', OUTRA, 'o emitente do XML não é o da chave de acesso'], ['5', AMB, 'o XML não diz o CNPJ do emitente']], 'as outras, listadas com o motivo');
  assert.deepStrictEqual([r.rodada.estado, r.total.saida, r.novas.saida], ['completa', 2, 2], 'a busca não falhou: elas não são desta empresa');
  assert.ok(/3 nota\(s\) do pacote da Shopee não são desta empresa e ficaram FORA/.test(r.alerta) && /NF 2 série 1/.test(r.alerta), 'e o alerta diz quais: ' + r.alerta);
  assert.deepStrictEqual([!!fbs.acharPorPedido('amb', '2612PED1'), fbs.acharPorPedido('amb', '2612PED2')], [true, null], 'o de-para também é só das da empresa');
  assert.ok(/ficaram FORA/.test(fbs.estadoAtual(LOJA).alerta), 'a extensão mostra');
  naData(new Date(agoraReal() + 3 * 864e5).toISOString(), () => assert.strictEqual(fbs.estadoAtual(LOJA).alerta, null, 'a mesma nota volta em toda busca por 30 dias: depois de 2 dias, sem alerta'));
  Date.now = () => agoraReal() + 3 * 864e5;
  try { r = await fbs.rotina(LOJA, { dias: 30 }); } finally { Date.now = agoraReal; }
  assert.deepStrictEqual([r.outro_emitente.length, r.alerta], [3, null], 'a busca de 3 dias depois a traz de novo: segue fora do lote e na lista, sem repetir o alerta');
  fbs.confirmarLote('amb', fbs.lotesDe('amb', 'saida')[0]);
  assert.strictEqual(fbs.cnpjDaLoja(LOJA), AMB, 'o CNPJ aprendido segue o da empresa');
  assert.ok(!fbs.lerImportadas('amb').saida.some((c) => c.slice(6, 20) === OUTRA), 'a baixa não levou nota de fora');

  /* ═══ A241 — entrada: o emissor pode ser de fora, o destinatário não ═══ */
  pacote(nota(11, { tp: 0 }), nota(12, { tp: 0, chaveDe: FORNEC, emit: FORNEC, dest: AMB }), nota(13, { tp: 0, chaveDe: FORNEC, emit: FORNEC, dest: OUTRA }), nota(14, { tp: 0, chaveDe: OUTRA, emit: FORNEC, dest: AMB }));
  r = await fbs.rotina(LOJA, { dias: 1 });
  assert.deepStrictEqual([doLote('entrada'), ordem(r.outro_emitente).map((x) => [x.numero, x.tipo, x.motivo])], [[11, 12], [['13', 'entrada', 'o destinatário não é esta empresa'], ['14', 'entrada', 'o emitente do XML não é o da chave de acesso']]]);

  /* ═══ A241 — o lote publicado ANTES do conserto, com nota de fora ═══ */
  limpo(); fbs.marcarImportadas('amb', 'saida', [chave(900, AMB)]);
  const z = new AdmZip(); [nota(21), nota(22, { chaveDe: OUTRA, emit: OUTRA })].forEach((x) => z.addFile(x.nome, x.dados));
  fs.writeFileSync(path.join(fbs.NF_DIR, 'amb-saida-v1000-abc.zip'), z.toBuffer());
  let e = fbs.estadoAtual(LOJA);
  assert.deepStrictEqual([e.precisa, e.arquivo_saida, /tem nota de outra empresa/.test(e.alerta)], [false, null, true], 'não é oferecido pra importar');
  pacote(nota(21), nota(22, { chaveDe: OUTRA, emit: OUTRA }));
  await fbs.rotina(LOJA, { dias: 1 });
  e = fbs.estadoAtual(LOJA);
  assert.deepStrictEqual([doLote('saida'), e.precisa, e.novas_saida, /tem nota de outra empresa/.test(e.alerta || '')], [[21], true, 1, false], 'a busca monta outro, só com as da empresa, mesmo sem nota nova');
  const nLotes = fbs.lotesDe('amb', 'saida').length;
  await fbs.rotina(LOJA, { dias: 1 });
  assert.strictEqual(fbs.lotesDe('amb', 'saida').length, nLotes, 'e não fica publicando de novo');
  fs.writeFileSync(path.join(fbs.NF_DIR, '_depara-pedido-amb.json'), '{}');
  const rec = fbs.reconstruirDePara('amb');
  assert.deepStrictEqual([rec.de_outra_empresa, !!fbs.acharPorPedido('amb', '2612PED21'), fbs.acharPorPedido('amb', '2612PED22')], [1, true, null], 'refazer o de-para pelos ZIPs do disco também não a traz');

  /* (Codex #54) a de fora já MARCADA como importada continua dentro do ZIP: o lote também não é oferecido, e é refeito */
  limpo(); fbs.marcarImportadas('amb', 'saida', [chave(900, AMB), chave(901, AMB), chave(24, OUTRA)]);
  const z2 = new AdmZip(); [nota(23), nota(24, { chaveDe: OUTRA, emit: OUTRA })].forEach((x) => z2.addFile(x.nome, x.dados));
  fs.writeFileSync(path.join(fbs.NF_DIR, 'amb-saida-v1000-abc.zip'), z2.toBuffer());
  e = fbs.estadoAtual(LOJA);
  assert.deepStrictEqual([e.precisa, e.arquivo_saida, /tem nota de outra empresa/.test(e.alerta)], [false, null, true]);
  pacote(nota(900));
  await fbs.rotina(LOJA, { dias: 1 });
  assert.deepStrictEqual([doLote('saida'), fbs.estadoAtual(LOJA).novas_saida], [[23], 1]);

  /* ═══ A241 — a 1ª busca de uma empresa nova (sem CNPJ conhecido) ═══ */
  limpo();
  pacote(nota(31), nota(32), nota(33, { chaveDe: OUTRA, emit: OUTRA }));
  await fbs.rotina(LOJA, { dias: 1 });
  assert.deepStrictEqual(doLote('saida'), [31, 32], 'a maioria do pacote é de uma empresa só: é ela');
  /* (Codex #54) a busca seguinte, antes de alguém importar, só traz nota de fora: a empresa não muda */
  pacote(nota(33, { chaveDe: OUTRA, emit: OUTRA }), nota(34, { chaveDe: OUTRA, emit: OUTRA }), nota(35, { chaveDe: OUTRA, emit: OUTRA }));
  r = await fbs.rotina(LOJA, { dias: 1 });
  assert.deepStrictEqual([doLote('saida'), r.outro_emitente.length, fbs.estadoAtual(LOJA).novas_saida], [[31, 32], 3, 2], 'as pendentes de verdade continuam');
  /* sem a dedução guardada (o disco não gravou): as pendentes do lote contam na maioria */
  fs.unlinkSync(path.join(fbs.NF_DIR, '_cnpj-deduzido-amb.json'));
  pacote(nota(33, { chaveDe: OUTRA, emit: OUTRA }));
  await fbs.rotina(LOJA, { dias: 1 });
  assert.deepStrictEqual(doLote('saida'), [31, 32]);
  limpo();
  pacote(nota(31), nota(33, { chaveDe: OUTRA, emit: OUTRA }));
  r = await fbs.rotina(LOJA, { dias: 1 });
  assert.deepStrictEqual([doLote('saida'), r.rodada.estado, /não sei qual é o CNPJ desta loja .*FBS_CNPJ_AMB/.test(r.alerta)], [null, 'parcial', true], 'meio a meio: não escolho, e peço o CNPJ — ' + r.alerta);
  process.env.FBS_CNPJ_AMB = '12.345.678/0001-99';
  r = await fbs.rotina(LOJA, { dias: 1 });
  assert.deepStrictEqual([doLote('saida'), r.rodada.estado], [[31], 'completa'], 'com o CNPJ definido, segue');
  delete process.env.FBS_CNPJ_AMB;

  /* ═══ A245 — o conselho quando a Shopee recusa, na data ═══ */
  limpo();
  const conselho = (iso, env, comNota) => { if (env === null) delete process.env.FBS_ENVIAR_CNPJ; else process.env.FBS_ENVIAR_CNPJ = env; if (comNota) process.env.FBS_CNPJ_AMB = AMB; else delete process.env.FBS_CNPJ_AMB; return naData(iso, () => fbs.conselhoDaRecusa(LOJA)); };
  assert.ok(/DESLIGUE a env/.test(conselho('2026-10-29T23:59:00-03:00', '1', true)), 'até 29/10 à noite (São Paulo), ligado: desligar');
  assert.ok(/NAO declare AMB_SYNC_FBS=0/.test(conselho('2026-10-20T10:00:00-03:00', null, true)));
  const dez = conselho('2026-12-28T10:00:00-03:00', '1', true);
  assert.ok(!/DESLIGUE/i.test(dez) && /generate_fbs_invoices/.test(dez) && /tenta de novo/.test(dez) && /deixe FBS_ENVIAR_CNPJ=1/.test(dez) && /NAO declare AMB_SYNC_FBS=0/.test(dez), 'A245: em dezembro, tudo certo com o CNPJ: a etapa e tentar de novo — ' + dez);
  assert.ok(!/DESLIGUE/i.test(conselho('2026-10-30T00:00:00-03:00', '1', true)), 'a virada é a meia-noite de São Paulo');
  assert.ok(/JA EXIGE O CNPJ/.test(conselho('2026-12-28T10:00:00-03:00', '1', false)) && /JA EXIGE O CNPJ/.test(conselho('2026-12-28T10:00:00-03:00', null, true)), 'sem o CNPJ, ou com a chave desligada: o que falta');
  process.env.FBS_ENVIAR_CNPJ = '1'; process.env.FBS_CNPJ_AMB = AMB; recusa = 'ERROR_SP_SERVICE_UNEXPECTED_V2';
  if (agoraReal() >= Date.UTC(2026, 9, 30, 3)) {
    r = await fbs.rotina(LOJA, { dias: 1 });
    assert.ok(/ERROR_SP_SERVICE_UNEXPECTED_V2/.test(r.motivo) && !/DESLIGUE/i.test(r.motivo) && /tenta de novo/.test(r.motivo) && r.sem_documento === true && r.rodada.estado === 'falha', 'a rotina usa o mesmo conselho: ' + r.motivo);
  }
  recusa = null; delete process.env.FBS_ENVIAR_CNPJ; delete process.env.FBS_CNPJ_AMB;

  /* ═══ A247 — sem a lista, o raio-x não afirma ausência ═══ */
  const c1 = chave(51, AMB);
  const rx = (corpo) => raio.raioX(LOJA, { listarPendentesFn: () => ({ arquivo: 'a.zip', arquivo_gerado_em: null, total_no_zip: 1, ja_marcadas: 0, pendentes: [c1], quando_marcou: null }), BLING_BASE: 'http://b', blingFetchFn: async () => ({ ok: true, status: 200, json: async () => corpo }) });
  for (const corpo of [{}, null, { data: null }, { data: {} }, { data: 'x' }, { error: { type: 'UNKNOWN' } }, []]) {
    const v = await rx(corpo);
    assert.deepStrictEqual([v.veredito, v.fora_do_bling, v.consultas_com_erro], ['INDETERMINADO', 0, 1], 'A247: ' + JSON.stringify(corpo) + ' não é "a nota não está lá"');
  }
  assert.strictEqual((await rx({ data: [] })).veredito, 'HA_NOTAS_REALMENTE_FORA_DO_BLING', 'a lista vazia, sim');
  console.log('OK: Shopee Full — só as notas da empresa no lote e no de-para, o conselho certo pra data, e o raio-x sem lista não afirma nada');
})().catch((x) => { console.error('FALHOU:', (x && x.stack) || x); process.exit(1); });
