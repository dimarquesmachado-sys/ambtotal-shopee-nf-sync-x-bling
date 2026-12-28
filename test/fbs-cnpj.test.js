'use strict';
/* 16/09 — a Shopee passa a exigir o CNPJ no generate_fbs_invoices em 30/10/2026. O dono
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

/* 16/09 — a falta de CNPJ NÃO pode derrubar a rotina. A pergunta do dono ("e se uma empresa
   passar a ter Full?") expôs que o `throw` que eu tinha posto quebrava o desenho de 13/09:
   sem CNPJ, a empresa passava a FALHAR onde antes saía calma dizendo que não havia documento
   — e o caso mais comum disso é justamente quem NÃO tem Full (Girassol e GOOD hoje).
   Avisar e seguir sem o campo é melhor nos dois tempos: até 30/10 a Shopee ainda aceita sem
   CNPJ, então nada muda; depois, ela recusa — que é o mesmo resultado que a empresa sem Full
   já tinha. */
(async () => {
  /* 28/12/2026 (Codex A283): a parte de baixo procurava frases no fonte, e o arquivo morava em scripts/, fora da bateria — agora e o pedido que
     a rotina manda pra Shopee */
  const esperaReal = global.setTimeout; global.setTimeout = (fn, ms, ...a) => esperaReal(fn, ms >= 100 ? 0 : ms, ...a);
  const shopee = require('../modules/shopee-api'), pedidos = [], avisos = [], loja = { key: 'teste', prefixo: 'TESTE_SYNC', fbs: 'sim' };
  shopee.shopeeApiCall = async (l, api, metodo, corpo) => { pedidos.push(corpo.batch_download); return { ok: true, data: { result_list: [] } }; };
  const cw = console.warn; console.warn = (...x) => { avisos.push(x.join(' ')); };
  const rodar = async (env) => { pedidos.length = 0; avisos.length = 0; for (const k of ['FBS_ENVIAR_CNPJ', 'FBS_CNPJ_TESTE']) delete process.env[k]; Object.assign(process.env, env); const r = await m.rotina(loja, {}); return { r, cnpj: pedidos.map((p) => p.cnpj) }; };
  try {
    let x = await rodar({ FBS_ENVIAR_CNPJ: '1' });
    assert.deepStrictEqual([x.r.ok, x.cnpj.length > 0, x.cnpj.every((c) => c === undefined)], [true, true, true], 'sem CNPJ a rotina nao cai: pede sem o campo — quem nao tem Full passaria por aqui toda rodada');
    const a = avisos.find((t) => /sem CNPJ pra mandar/.test(t)) || '';
    assert.ok(/TEM Shopee Full/.test(a) && /TESTE_SYNC_FBS=0/.test(a) && /FBS_CNPJ_TESTE/.test(a) && /30\/10/.test(a), 'mas AVISA, separando quem tem Full de quem nao tem, com a data: ' + a);
    x = await rodar({ FBS_ENVIAR_CNPJ: '1', FBS_CNPJ_TESTE: '98.765.432/0001-10' }); assert.ok(x.cnpj.every((c) => c === '98765432000110'), 'com CNPJ: vai no pedido');
    x = await rodar({ FBS_CNPJ_TESTE: '98765432000110' }); assert.ok(x.cnpj.every((c) => c === undefined), 'com a chave desligada, o campo nao vai');
    /* o descoberto: o mais frequente nas notas de saida ja importadas */
    const outra = chave.replace('12345678000195', '11111111000111');
    fs.mkdirSync(m.NF_DIR, { recursive: true }); fs.writeFileSync(path.join(m.NF_DIR, '_importado-teste.json'), JSON.stringify({ saida: [outra, chave, chave.replace('000000123', '000000124')], entrada: [] }));
    x = await rodar({ FBS_ENVIAR_CNPJ: '1' }); assert.ok(x.cnpj.every((c) => c === '12345678000195'), 'uma nota de fora no meio nao decide: ' + x.cnpj);
  } finally { console.warn = cw; }
  console.log('OK: CNPJ do FBS — descoberto pela chave de acesso das notas já importadas, com a env mandando quando existir');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', (e && e.stack) || e); process.exit(1); });
