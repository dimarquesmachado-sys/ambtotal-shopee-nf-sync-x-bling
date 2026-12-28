'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHAS A248 E A249 (o vínculo NF × pedido do Shopee Full):
     A248 "A consulta por pedido esconde a segunda nota vinculada": vêm todas, com o sentido; a singular só sem dúvida; a lista tem páginas;
     A249 "Falha de leitura pode apagar o histórico de vínculos": o arquivo que não se lê fica como está, e a falha aparece na rodada.
   Roda com: node test/fbs-vinculo-nota-pedido.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const net = require('net'); const http = require('http'); const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbs-vinculo-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
Object.assign(process.env, { DATA_DIR: dir, FBS_DOC_TYPES: '4', FBS_CNPJ_AMB: '12345678000199' });
let zip = null;
require.cache[require.resolve('node-fetch')] = { id: 'nf', filename: 'nf', loaded: true, exports: async () => ({ ok: true, status: 200, arrayBuffer: async () => zip }) };
const esperaReal = global.setTimeout; global.setTimeout = (fn, ms, ...a) => esperaReal(fn, ms >= 100 ? 0 : ms, ...a);
const shopee = require('../modules/shopee-api');
const fbs = require('../modules/fbs-nf');
const LOJA = { key: 'amb', fbs: 'sim', prefixo: 'AMB_SYNC' }, NF = fbs.NF_DIR, ARQ = path.join(NF, '_depara-pedido-amb.json');
fs.mkdirSync(NF, { recursive: true });
const chave = (n) => ('35' + '2612' + '12345678000199' + '55' + '001' + String(n).padStart(9, '0') + '1' + '12345678').padEnd(44, '0');
const num = (c) => Number(String(c).slice(25, 34));
const xml = (n, tp, ped) => Buffer.from('<NFe><infNFe Id="NFe' + chave(n) + '"><ide><tpNF>' + tp + '</tpNF></ide><emit><CNPJ>12345678000199</CNPJ></emit><xPed>' + ped + '</xPed></infNFe></NFe>');
shopee.shopeeApiCall = async (l, api) => (/generate_fbs/.test(api) ? { ok: true, data: { result_list: [{ request_id: 1 }] } } : /get_fbs/.test(api) ? { ok: true, data: { result_list: [{ request_id: 1, status: 'AVAILABLE' }] } } : { ok: true, data: { response: [{ request_id: 1, file_link: 'http://cdn/1' }] } });
const buscar = (...notas) => { const z = new AdmZip(); for (const [n, tp, ped] of notas) z.addFile('NFe' + chave(n) + '.xml', xml(n, tp, ped)); zip = z.toBuffer(); return fbs.rotina(LOJA, {}); };
const guarda = (o) => fs.writeFileSync(ARQ, typeof o === 'string' ? o : JSON.stringify(o));
const calado = console.log; console.log = () => {}; console.error = () => {}; console.warn = () => {};

(async () => {
  /* ═══ A248 ═══ a devolução gravada ANTES da venda, e na outra ordem */
  for (const ordem of [[[2, 0, 'PED1'], [1, 1, 'PED1']], [[1, 1, 'PED1'], [2, 0, 'PED1']]]) {
    guarda({}); for (const n of ordem) await buscar(n);
    const l = fbs.notasDoPedido('amb', ' ped1 ');
    assert.deepStrictEqual([l.map((x) => [num(x.chave), x.tipo]), num(fbs.acharPorPedido('amb', 'PED1').chave)], [[[1, 'saida'], [2, 'entrada']], 1], 'A248: as duas, com o sentido; a singular é a da venda');
  }
  await buscar([3, 1, 'PED1']);
  assert.deepStrictEqual([fbs.notasDoPedido('amb', 'PED1').map((x) => num(x.chave)), fbs.acharPorPedido('amb', 'PED1')], [[1, 3, 2], null], 'duas vendas: não escolhe');
  await buscar([4, 0, 'PED2']);
  assert.deepStrictEqual([fbs.acharPorPedido('amb', 'PED2').tipo, fbs.notasDoPedido('amb', 'PED9'), fbs.notasDoPedido('amb', '')], ['entrada', [], []], 'só a devolução: é ela, dita como devolução');
  /* os vínculos de antes, sem o sentido: das importadas; e a busca seguinte o grava sem mexer na data */
  guarda({ [chave(5)]: { pedido_loja: 'PED5', em: '2026-09-13T10:00:00.000Z' }, [chave(6)]: { pedido_loja: 'PED5', em: '2026-09-14T10:00:00.000Z' }, [chave(7)]: { pedido_loja: 'PED5', em: '2026-09-15T10:00:00.000Z' } });
  fbs.marcarImportadas('amb', 'saida', [chave(5)]); fbs.marcarImportadas('amb', 'entrada', [chave(6)]);
  assert.deepStrictEqual([fbs.notasDoPedido('amb', 'PED5').map((x) => [num(x.chave), x.tipo]), fbs.acharPorPedido('amb', 'PED5')], [[[5, 'saida'], [7, null], [6, 'entrada']], null], 'a que ninguém sabe o sentido pode ser outra venda: não escolhe');
  await buscar([7, 0, 'PED5']);
  assert.deepStrictEqual([num(fbs.acharPorPedido('amb', 'PED5').chave), fbs.lerDePara('amb')[chave(7)]], [5, { pedido_loja: 'PED5', em: '2026-09-15T10:00:00.000Z', tipo: 'entrada' }]);
  /* reconstruir pelos ZIPs em disco também grava o sentido */
  guarda({}); assert.ok(fbs.reconstruirDePara('amb').ok);
  assert.deepStrictEqual(fbs.notasDoPedido('amb', 'PED1').map((x) => x.tipo).filter((x) => !x), []); assert.ok(fbs.notasDoPedido('amb', 'PED1').length >= 1);
  /* a lista em páginas */
  const muitos = {}; for (let i = 1; i <= 201; i++) muitos[chave(i)] = { pedido_loja: 'P' + i, em: new Date(1.79e12 + i * 1000).toISOString(), tipo: 'saida' };
  guarda(muitos);
  const p1 = fbs.listarDePara('amb'), p2 = fbs.listarDePara('amb', { pular: p1.proximo });
  assert.deepStrictEqual([p1.total, p1.registros.length, num(p1.registros[0].chave), p1.proximo, p2.registros.length, p2.proximo, new Set(p1.registros.concat(p2.registros).map((x) => x.chave)).size], [201, 200, 201, 200, 1, null, 201], 'as 201, sem repetir nem sumir, a última primeiro');
  assert.deepStrictEqual([fbs.listarDePara('amb', { pular: 'x', limite: -3 }).registros.length, fbs.listarDePara('amb', { limite: 5000 }).registros.length], [1, 201]);

  /* ═══ A249 ═══ */
  guarda({ [chave(50)]: { pedido_loja: 'VELHO', em: '2026-09-13T10:00:00.000Z' } }); const antes = fs.readFileSync(ARQ, 'utf8');
  const le = fs.readFileSync; fs.readFileSync = (p, ...a) => { if (String(p) === ARQ) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }); return le(p, ...a); };
  let r; try { r = await buscar([60, 1, 'NOVO']); } finally { fs.readFileSync = le; }
  assert.strictEqual(fs.readFileSync(ARQ, 'utf8'), antes, 'A249: o disco falhou na leitura: o arquivo fica como estava');
  assert.deepStrictEqual([r.ok, r.rodada.estado, r.arquivos.saida.qtd >= 1, /o vínculo das notas com os pedidos não foi gravado.*EIO/.test(r.alerta)], [true, 'parcial', true, true], 'o lote sai do mesmo jeito, e a falha aparece: ' + r.alerta);
  r = await buscar([60, 1, 'NOVO']);
  assert.deepStrictEqual([Object.keys(fbs.lerDePara('amb')).map(num), fbs.lerDePara('amb')[chave(50)].em, r.rodada.estado, r.alerta], [[50, 60], '2026-09-13T10:00:00.000Z', 'completa', null], 'voltou: junta, com a data original');
  for (const ruim of [antes.slice(0, 30), '[]', 'null', '']) {
    guarda(ruim); r = await buscar([61, 1, 'NOVO2']);
    assert.deepStrictEqual([fs.readFileSync(ARQ, 'utf8'), r.rodada.estado], [ruim, 'parcial'], 'cortado ou trocado: ninguém grava por cima (' + ruim.slice(0, 5) + ')');
    assert.ok(/ilegível/.test(fbs.reconstruirDePara('amb').erro));
    assert.throws(() => fbs.acharPorPedido('amb', 'VELHO'), /ilegível/);
  }
  fs.unlinkSync(ARQ); assert.deepStrictEqual(fbs.lerDePara('amb'), {}, 'o que não existe é mapa vazio');

  /* ═══ a rota ═══ */
  guarda({ [chave(1)]: { pedido_loja: 'PED1', em: '2026-09-13T10:00:00.000Z', tipo: 'saida' }, [chave(2)]: { pedido_loja: 'PED1', em: '2026-09-14T10:00:00.000Z', tipo: 'entrada' }, [chave(3)]: { pedido_loja: 'PED3', em: '2026-09-15T10:00:00.000Z', tipo: 'saida' }, [chave(4)]: { pedido_loja: 'PED3', em: '2026-09-16T10:00:00.000Z', tipo: 'saida' } });
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), stdio: 'ignore', env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2' } });
  const pedir = (q) => new Promise((ok, nok) => { http.get({ host: '127.0.0.1', port: porta, path: '/amb/nf-pedido?k=chave-do-teste-1' + q, agent: false }, (x) => { let b = ''; x.on('data', (d) => { b += d; }); x.on('end', () => { try { ok({ st: x.statusCode, j: JSON.parse(b) }); } catch (e) { nok(new Error(b.slice(0, 200))); } }); }).on('error', nok); });
  try {
    for (let i = 0; ; i++) { try { await pedir('&chave=1'); break; } catch (x) { if (i > 150) throw x; await new Promise((ok) => esperaReal(ok, 100)); } }
    let q = await pedir('&pedido=PED1');
    assert.deepStrictEqual([q.j.ok, q.j.chave_nfe, q.j.ambiguo, q.j.notas.map((n) => [num(n.chave_nfe), n.tipo])], [true, chave(1), undefined, [[1, 'venda'], [2, 'devolucao']]]);
    q = await pedir('&pedido=PED3'); assert.deepStrictEqual([q.j.ok, q.j.chave_nfe, q.j.ambiguo, q.j.notas.length], [true, null, true, 2]);
    q = await pedir('&pedido=NADA'); assert.strictEqual(q.j.ok, false);
    q = await pedir('&limite=3'); assert.deepStrictEqual([q.j.total, q.j.registros.length, q.j.proximo, q.j.registros[0].tipo], [4, 3, 3, 'venda']);
    q = await pedir('&limite=3&pular=3'); assert.deepStrictEqual([q.j.registros.length, q.j.proximo], [1, null]);
    guarda('{cortado'); q = await pedir('&pedido=PED1'); assert.deepStrictEqual([q.st, /ilegível/.test(q.j.erro)], [500, true], 'ilegível não é "sem NF registrada"');
  } finally { srv.kill('SIGKILL'); }
  calado('=== TODOS OS CASOS PASSARAM (o vínculo NF × pedido)');
  process.exit(0);
})().catch((e) => { process.stderr.write('FALHOU: ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
