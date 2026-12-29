'use strict';
/* 16/09 — a Shopee avisou que ia exigir o CNPJ no generate_fbs_invoices (a data hoje e 11/01/2027). O dono
   confirmou que NÃO há CNPJ separado de filial: é o mesmo da empresa. Com isso, dá pra
   descobrir sozinho em vez de ele digitar — a CHAVE DE ACESSO de toda NF-e que já importamos
   carrega o CNPJ do emitente nas posições 7 a 20, e nós já guardamos essas chaves por loja
   para deduplicar. O dado estava em casa. */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbs-cnpj-')); Object.assign(process.env, { DATA_DIR: dir, FBS_NF_DIR: path.join(dir, 'fbs-nf') });
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
const m = require('../modules/fbs-nf');

/* extração da chave: UF(2) + AAMM(4) + CNPJ(14) + resto */
const chave = '35' + '2609' + '12345678000195' + '55' + '001' + '000000123' + '1' + '00000001' + '7';
assert.strictEqual(chave.length, 44, 'a chave de exemplo precisa ter 44 dígitos');
assert.strictEqual(m.cnpjDaChave(chave), '12345678000195');

/* o que não é chave não vira CNPJ: melhor null do que um número errado indo pra Shopee */
assert.strictEqual(m.cnpjDaChave('123'), null);
assert.strictEqual(m.cnpjDaChave(''), null);
assert.strictEqual(m.cnpjDaChave(null), null);
assert.strictEqual(m.cnpjDaChave('x'.repeat(44)), null, 'letras não formam chave');

/* a env GANHA do descoberto: se um dia a Shopee exigir um CNPJ diferente, é só defini-la */
const antes = process.env.FBS_CNPJ_TESTE;
process.env.FBS_CNPJ_TESTE = '98.765.432/0001-10';
assert.strictEqual(m.cnpjDaLoja({ key: 'teste' }), '98765432000110',
  'a env tem precedência e aceita pontuação');
delete process.env.FBS_CNPJ_TESTE;
assert.strictEqual(m.cnpjDaLoja({ key: 'teste' }), null,
  'sem env e sem nota importada, devolve null — e o chamador falha ALTO em vez de mandar requisição incompleta');
if (antes !== undefined) process.env.FBS_CNPJ_TESTE = antes;

/* 29/12/2026 — A EXIGÊNCIA PASSOU PRA 11/01/2027, E NINGUÉM LIGA NADA. Antes da data a Shopee pode recusar o campo (recusou em 16/09, com a importação parada); depois, recusa sem ele.
   O pedido vai do jeito da data e, recusado, do outro, uma vez. Aqui é o pedido que a rotina de produção manda, com a Shopee falsa. */
(async () => {
  const esperaReal = global.setTimeout; global.setTimeout = (fn, ms, ...a) => esperaReal(fn, ms >= 100 ? 0 : ms, ...a);
  process.env.FBS_DOC_TYPES = '4';
  const shopee = require('../modules/shopee-api'), avisos = [], CNPJ = '98765432000110', ANTES = '2026-12-29T12:00:00-03:00', DEPOIS = '2027-01-15T12:00:00-03:00';
  let pedidos = [], shop = () => null, n = 0;
  shopee.shopeeApiCall = async (l, api, metodo, corpo) => { const p = corpo.batch_download; pedidos.push(p); const erro = shop(p); if (erro instanceof Error) throw erro; return erro ? { ok: false, data: { error: erro } } : { ok: true, data: { result_list: [] } }; };
  const cw = console.warn, ce = console.error; console.warn = (...x) => { avisos.push(x.join(' ')); }; console.error = () => {};
  const nova = () => ({ key: 'loja' + (++n), prefixo: 'TESTE_SYNC', fbs: 'sim' });   /* loja nova: sem a lembrança do que serviu */
  const rodar = async (loja, iso, regra, cnpj = CNPJ) => { pedidos = []; avisos.length = 0; shop = regra || (() => null); const env = 'FBS_CNPJ_' + loja.key.toUpperCase(), real = Date.now; if (cnpj) process.env[env] = cnpj; Date.now = () => Date.parse(iso);
    try { const r = await m.rotina(loja, {}); return { r, foi: pedidos.map((p) => p.cnpj || null) }; } finally { Date.now = real; delete process.env[env]; } };
  const RECUSA = 'ERROR_SP_SERVICE_UNEXPECTED_V2', soSem = (p) => (p.cnpj ? RECUSA : null), soCom = (p) => (p.cnpj ? null : RECUSA);
  try {
    let x = await rodar(nova(), ANTES, soSem); assert.deepStrictEqual([x.foi, x.r.erro_api], [[null], null], 'antes da data: sem o CNPJ, de primeira');
    x = await rodar(nova(), DEPOIS, soCom, '98.765.432/0001-10'); assert.deepStrictEqual([x.foi, x.r.erro_api], [[CNPJ], null], 'depois: com ele, de primeira, sem a pontuação');
    x = await rodar(nova(), '2027-01-10T23:59:00-03:00', soSem); assert.deepStrictEqual(x.foi, [null], 'a virada é a meia-noite de São Paulo'); x = await rodar(nova(), '2027-01-11T00:00:00-03:00', soCom); assert.deepStrictEqual(x.foi, [CNPJ]);
    /* a data mudou de novo, ou a virada atrasou, ou veio antes: vai do outro jeito, e a busca seguinte já começa por ele */
    for (const [iso, regra, foi] of [[ANTES, soCom, [null, CNPJ]], [DEPOIS, soSem, [CNPJ, null]]]) { const l = nova(); x = await rodar(l, iso, regra); assert.deepStrictEqual([x.foi, x.r.erro_api, x.r.rodada.estado], [foi, null, 'completa'], iso); assert.ok(avisos.some((a) => /recusou o pedido .*UNEXPECTED_V2.* e aceitou/.test(a)), 'e fica no log: ' + avisos);
      x = await rodar(l, iso, regra); assert.deepStrictEqual(x.foi, [foi[1]], 'sem levar a mesma recusa de novo'); }
    /* o que serviu antes da data não decide depois dela: a loja que vinha sem o CNPJ passa a mandar no dia 11, sozinha */
    { const l = nova(); await rodar(l, ANTES, soSem); x = await rodar(l, DEPOIS, soCom); assert.deepStrictEqual(x.foi, [CNPJ]); }
    /* recusou dos dois jeitos: é erro, com o que ela disse, e não passa de dois pedidos */
    x = await rodar(nova(), ANTES, (p) => (p.cnpj ? 'error_param' : RECUSA)); assert.deepStrictEqual([x.foi.length, x.r.rodada.estado], [2, 'falha']); assert.ok(/UNEXPECTED_V2.* e .*error_param/.test(x.r.erro_api), x.r.erro_api);
    /* a recusa que não é do CNPJ não gasta outro pedido */
    for (const e of ['error_auth', 'invalid_access_token', 'error_sign', 'error_permission', 'error_rate_limit', 'system_busy']) { x = await rodar(nova(), DEPOIS, () => e); assert.deepStrictEqual([x.foi.length, x.r.rodada.estado], [1, 'falha'], e); assert.ok(x.r.erro_api.includes(e)); }
    /* a resposta que se perdeu: a Shopee pode ter gerado, então não pede de novo (A280) */
    x = await rodar(nova(), DEPOIS, () => Object.assign(new Error('resultado incerto da escrita'), { incerto: true })); assert.deepStrictEqual([x.foi.length, /incerto/.test(x.r.erro_api)], [1, true]);
    /* sem CNPJ conhecido a rotina não cai (16/09): pede sem o campo, uma vez; antes da data nem avisa, depois diz o que falta */
    x = await rodar(nova(), ANTES, null, ''); assert.deepStrictEqual([x.r.ok, x.foi, avisos], [true, [null], []]);
    { const l = nova(); x = await rodar(l, DEPOIS, soCom, ''); assert.deepStrictEqual([x.r.ok, x.foi], [true, [null]]); const a = avisos.join(' '); assert.ok(/NAO TEM CNPJ/.test(a) && /TESTE_SYNC_FBS=0/.test(a) && a.includes('FBS_CNPJ_' + l.key.toUpperCase()) && /11\/01\/2027/.test(a), a); }
    /* a env antiga não manda mais em nada: ligada antes da data, parava a importação */
    process.env.FBS_ENVIAR_CNPJ = '1'; x = await rodar(nova(), ANTES, soSem); assert.deepStrictEqual(x.foi, [null]); process.env.FBS_ENVIAR_CNPJ = '0'; x = await rodar(nova(), DEPOIS, soCom); assert.deepStrictEqual(x.foi, [CNPJ]); delete process.env.FBS_ENVIAR_CNPJ;
    /* o descoberto: o mais frequente nas notas de saida ja importadas */
    { const l = nova(), outra = chave.replace('12345678000195', '11111111000111'); fs.mkdirSync(m.NF_DIR, { recursive: true }); fs.writeFileSync(path.join(m.NF_DIR, '_importado-' + l.key + '.json'), JSON.stringify({ saida: [outra, chave, chave.replace('000000123', '000000124')], entrada: [] }));
      x = await rodar(l, DEPOIS, soCom, ''); assert.deepStrictEqual(x.foi, ['12345678000195'], 'uma nota de fora no meio nao decide'); }
  } finally { console.warn = cw; console.error = ce; }
  console.log('OK: CNPJ do FBS — descoberto pela chave das notas já importadas, e o pedido vai com ou sem ele conforme a data, tentando o outro jeito se a Shopee recusar');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', (e && e.stack) || e); process.exit(1); });
