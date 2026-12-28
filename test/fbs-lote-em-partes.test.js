'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHAS A242, A243 E A244 (as notas do Shopee Full):
     A242 "Dois XMLs de mesmo nome viram um só no pacote": o nome no lote é a chave da nota;
     A243 "O limite de cinco mil registros recria pendências antigas": só sai do histórico a nota velha;
     A244 "O lote pode ultrapassar o limite que a extensão aceita": o lote grande sai em partes, uma por vez, sem pular nota.
   Roda com: node test/fbs-lote-em-partes.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
const net = require('net'); const http = require('http'); const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbs-partes-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
Object.assign(process.env, { DATA_DIR: dir, FBS_NF_DIR: path.join(dir, 'fbs-nf'), FBS_NF_LOTE_MAX_BYTES: '100000', FBS_DOC_TYPES: '4', FBS_CNPJ_AMB: '12345678000199' });
let baixar = () => null;
require.cache[require.resolve('node-fetch')] = { id: 'nf', filename: 'nf', loaded: true, exports: async (link) => { const b = baixar(link); return { ok: !!b, status: b ? 200 : 404, arrayBuffer: async () => b }; } };
const esperaReal = global.setTimeout; global.setTimeout = (fn, ms, ...a) => esperaReal(fn, ms >= 100 ? 0 : ms, ...a);
const shopee = require('../modules/shopee-api');
const fbs = require('../modules/fbs-nf');
const raioX = require('../modules/fbs-raio-x');
const LOJA = { key: 'amb', fbs: 'sim', prefixo: 'AMB_SYNC' };
const NF = fbs.NF_DIR; fs.mkdirSync(NF, { recursive: true });

const hoje = new Date(), AAMM = (mesesAtras) => { const d = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - mesesAtras, 1)); return String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, '0'); };
const chave = (n, meses) => ('35' + AAMM(meses || 0) + '12345678000199' + '55' + '001' + String(n).padStart(9, '0') + '1' + '12345678').padEnd(44, '0');
const num = (c) => Number(c.slice(25, 34));
/* `kb` de texto que o ZIP não comprime */
const xml = (n, kb, tp) => Buffer.from('<NFe><infNFe Id="NFe' + chave(n) + '"><ide><tpNF>' + (tp || '1') + '</tpNF></ide><emit><CNPJ>12345678000199</CNPJ></emit><infCpl>' + crypto.randomBytes(Math.round((kb || 1) * 750)).toString('base64') + '</infCpl></infNFe></NFe>');
const zipDe = (pares) => { const z = new AdmZip(); for (const [nome, dados] of pares) z.addFile(nome, dados); return z.toBuffer(); };
let zips = [];
shopee.shopeeApiCall = async (loja, api) => {
  const ids = zips.map((_, i) => i + 1);
  if (/generate_fbs/.test(api)) return { ok: true, data: { result_list: ids.map((request_id) => ({ request_id })) } };
  if (/get_fbs/.test(api)) return { ok: true, data: { result_list: ids.map((request_id) => ({ request_id, status: 'AVAILABLE' })) } };
  return { ok: true, data: { response: ids.map((request_id) => ({ request_id, file_link: 'http://cdn/' + request_id })) } };
};
baixar = (link) => zips[Number(link.split('/').pop()) - 1];
const buscar = (...z) => { zips = z.length ? z : [zipDe([])]; return fbs.rotina(LOJA, {}); };
const notas = (ns, kb) => zipDe(ns.map((n) => ['NFe' + chave(n) + '.xml', xml(n, kb)]));
const seq = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const doLote = (nome) => { const l = fbs.lerLote(nome); assert.ok(l.ok, nome + ': ' + l.erro); return l.chaves.map(num).sort((x, y) => x - y); };
const todas = () => [].concat(...fbs.ultimoLote('amb', 'saida').map(doLote)).sort((x, y) => x - y);
const limpa = () => { for (const f of fs.readdirSync(NF)) fs.unlinkSync(path.join(NF, f)); };
const calado = console.log; console.log = () => {}; console.error = () => {}; console.warn = () => {};

(async () => {
  /* ═══ A242 ═══ */
  let r = await buscar(zipDe([['item.xml', xml(1)]]), zipDe([['item.xml', xml(2)]]), zipDe([['outro.xml', xml(1)]]));
  assert.deepStrictEqual([r.novas.saida, r.arquivos.saida.qtd, todas(), r.rodada.estado], [2, 2, [1, 2], 'completa'], 'A242: duas notas com o mesmo nome de arquivo são duas no lote; a mesma nota repetida é uma: ' + JSON.stringify(r.rodada));
  assert.ok(/^amb-saida-v\d+-[0-9a-z]{4,6}\.zip$/.test(r.arquivos.saida.nome) && !r.arquivos.saida.partes, 'o lote pequeno segue num arquivo só, com o nome de sempre');

  /* ═══ A244 — o lote grande ═══ */
  limpa();
  r = await buscar(notas(seq(1, 10), 30));
  const P = r.arquivos.saida.partes;
  assert.ok(P.length >= 4 && P.every((n) => fs.statSync(path.join(NF, n)).size <= 100000), 'cada parte cabe: ' + P.map((n) => fs.statSync(path.join(NF, n)).size));
  assert.deepStrictEqual([todas(), P, r.arquivos.saida.qtd], [seq(1, 10), fbs.ultimoLote('amb', 'saida'), 10], 'nenhuma nota pulada nem repetida');
  let e = fbs.estadoAtual(LOJA);
  assert.deepStrictEqual([e.precisa, e.arquivo_saida, e.novas_saida, e.novas_saida_total], [true, P[0], doLote(P[0]).length, 10]);
  assert.ok(/📦 10 nota\(s\) de saída em \d partes/.test(e.alerta), 'e diz que tem mais: ' + e.alerta);
  const olhar = () => raioX.raioX(LOJA, { tudo: 1, blingFetchFn: async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) }) });
  const rx = await olhar();
  assert.strictEqual(rx.pendentes, 10, 'o raio-x olha as pendentes de todas as partes');
  /* importa uma por vez até o fim */
  const foram = [];
  for (let i = 0; i < 30 && fbs.estadoAtual(LOJA).precisa; i++) { const a = fbs.estadoAtual(LOJA).arquivo_saida; foram.push(...doLote(a)); assert.ok(fbs.confirmarLote('amb', a).ok); }
  assert.deepStrictEqual([foram.sort((x, y) => x - y), fbs.estadoAtual(LOJA).alerta], [seq(1, 10), null], 'uma parte por vez, todas entraram, e o aviso some');

  assert.strictEqual((await olhar()).veredito, 'SEM_PENDENTES', 'tudo importado não é "nenhum arquivo baixado"');

  /* nota nova com partes pendentes: a versão nova leva o que falta */
  limpa(); r = await buscar(notas(seq(1, 6), 30)); const p1 = r.arquivos.saida.partes[0], saiu = doLote(p1); fbs.confirmarLote('amb', p1);
  r = await buscar(notas([7], 30));
  assert.deepStrictEqual([todas(), r.arquivos.saida.novas_nesta_rodada], [seq(1, 7).filter((n) => !saiu.includes(n)), 1]);
  /* caiu no meio da publicação: a versão incompleta não vale */
  const antes = fbs.ultimoLote('amb', 'saida'), tem = todas();
  r = await buscar(notas([8, 9], 30)); assert.ok(r.arquivos.saida.partes.length > 1);
  fs.unlinkSync(path.join(NF, r.arquivos.saida.partes[1]));
  assert.deepStrictEqual([fbs.ultimoLote('amb', 'saida'), todas()], [antes, tem], 'vale a anterior, inteira');
  /* disco cheio na 2ª parte: nada da versão nova fica */
  { const w = fs.writeFileSync; let k = 0; fs.writeFileSync = (p, ...a) => { if (/saida-v.*\.tmp$/.test(String(p)) && ++k === 2) throw new Error('ENOSPC'); return w(p, ...a); };
    const nomes = fs.readdirSync(NF).filter((n) => /\.zip/.test(n)).sort();
    try { r = await buscar(notas([20, 21, 22, 23], 30)); } finally { fs.writeFileSync = w; }
    assert.deepStrictEqual([r.rodada.estado, /não consegui publicar/.test(r.alerta), fs.readdirSync(NF).filter((n) => /\.zip/.test(n)).sort()], ['parcial', true, nomes], r.alerta); }
  /* parou ao trocar o nome da 2ª parte: a 1ª, que já tinha entrado, sai junto */
  { const rn = fs.renameSync; let k = 0; fs.renameSync = (a, b) => { if (/saida-v.*\.zip$/.test(String(b)) && ++k === 2) throw new Error('EIO'); return rn(a, b); };
    const nomes = fs.readdirSync(NF).filter((n) => /\.zip/.test(n)).sort();
    try { r = await buscar(notas([20, 21, 22, 23], 30)); } finally { fs.renameSync = rn; }
    assert.deepStrictEqual([r.rodada.estado, fs.readdirSync(NF).filter((n) => /\.zip/.test(n)).sort()], ['parcial', nomes]); }
  /* uma parte ilegível não leva as outras */
  limpa(); r = await buscar(notas(seq(1, 10), 30)); const ruim = r.arquivos.saida.partes[1], perdidas = doLote(ruim); fs.writeFileSync(path.join(NF, ruim), 'x');
  e = fbs.estadoAtual(LOJA); assert.ok(e.precisa && e.arquivo_saida === r.arquivos.saida.partes[0] && /ilegível/.test(e.alerta), 'as outras seguem oferecidas, e a falha aparece');
  { const x = await olhar(); assert.deepStrictEqual([x.veredito, x.varredura_completa, x.partes_ilegiveis, x.pendentes], ['INDETERMINADO', false, [ruim], 10 - perdidas.length], 'o raio-x não fecha veredito com uma parte ilegível'); assert.ok(x.detalhe.includes(ruim)); }
  { const guardadas = fbs.lerImportadas('amb').saida; fbs.marcarImportadas('amb', 'saida', seq(1, 10).filter((n) => !perdidas.includes(n)).map((n) => chave(n)));
    const x = await olhar(); assert.deepStrictEqual([x.veredito, x.varredura_completa, x.pendentes], ['INDETERMINADO', false, 0], 'nem com o resto todo importado');
    fs.writeFileSync(path.join(NF, '_importado-amb.json'), JSON.stringify({ saida: guardadas, entrada: [] })); }
  r = await buscar(notas([11], 1));
  assert.deepStrictEqual([todas(), r.rodada.faltantes.ilegivel.map((x) => x.lote)], [seq(1, 11).filter((n) => !perdidas.includes(n)), [ruim]]);
  /* os lotes que ficam são contados por versão, não por arquivo */
  for (let i = 30; i < 30 + fbs.LOTES_MANTER + 1; i++) await buscar(notas([i], 30));
  assert.strictEqual(new Set(fbs.lotesDe('amb', 'saida').map((n) => /-v(\d+)-/.exec(n)[1])).size, fbs.LOTES_MANTER);

  /* a nota que sozinha não cabe */
  limpa(); r = await buscar(zipDe([['a.xml', xml(1, 160)], ['b.xml', xml(2, 30)], ['c.xml', xml(3, 30)]]));
  assert.deepStrictEqual([doLote(r.arquivos.saida.partes[r.arquivos.saida.partes.length - 1]), todas()], [[1], [1, 2, 3]], 'fica na parte dela, por último');
  e = fbs.estadoAtual(LOJA); assert.ok(e.precisa && !doLote(e.arquivo_saida).includes(1) && /A NF 1 série 1 sozinha passa do limite/.test(e.alerta), e.alerta);
  while (fbs.estadoAtual(LOJA).precisa) fbs.confirmarLote('amb', fbs.estadoAtual(LOJA).arquivo_saida);
  e = fbs.estadoAtual(LOJA); assert.deepStrictEqual([e.precisa, e.arquivo_saida, /🚨 A NF 1 série 1/.test(e.alerta), fbs.lerImportadas('amb').saida.map(num).sort()], [false, null, true, [2, 3]], 'as outras entram; ela não é oferecida nem dada como importada');
  assert.strictEqual((await olhar()).pendentes, 1, 'o raio-x a mostra: ela está em disco e fora do Bling');
  const nada = fbs.lotesDe('amb', 'saida').length; await buscar(); assert.strictEqual(fbs.lotesDe('amb', 'saida').length, nada, 'e não publica de novo à toa');

  /* o lote grande de antes, num arquivo só: a próxima busca o divide, mesmo sem nota nova */
  limpa(); fs.writeFileSync(path.join(NF, 'amb-saida-v1000-abc123.zip'), notas(seq(1, 6), 30));
  e = fbs.estadoAtual(LOJA); assert.deepStrictEqual([e.precisa, /passa do limite de 3 MB do Bling — rode a busca/.test(e.alerta)], [false, true], 'não oferece o que o Bling recusa: ' + e.alerta);
  fbs.marcarImportadas('amb', 'saida', [chave(6)]);
  const gerar = shopee.shopeeApiCall; shopee.shopeeApiCall = async () => ({ ok: true, data: { result_list: [] } });   /* a Shopee não tem nada no período */
  try { r = await fbs.rotina(LOJA, {}); } finally { shopee.shopeeApiCall = gerar; }
  e = fbs.estadoAtual(LOJA);
  assert.deepStrictEqual([r.sem_documento, e.precisa, e.novas_saida_total, todas()], [true, true, 5, seq(1, 5)], 'a busca que não trouxe nada também o divide');
  limpa(); fs.writeFileSync(path.join(NF, 'amb-saida-v1000-abc123.zip'), notas(seq(1, 6), 30)); r = await buscar(notas([7], 1));
  assert.deepStrictEqual([todas(), r.rodada.estado], [seq(1, 7), 'completa'], 'e com nota nova, tudo junto');

  /* ═══ A243 ═══ */
  limpa();
  const recentes = seq(1, 5001).map((n) => chave(n, n % 12)), velhas = seq(6001, 6100).map((n) => chave(n, 20));
  assert.deepStrictEqual(fbs.marcarImportadas('amb', 'saida', velhas.concat(recentes)), { adicionadas: 5101, total: 5001 }, 'passou de 5 mil: saem só as velhas (emitidas há mais de 13 meses)');
  assert.deepStrictEqual(recentes.filter((c) => !fbs.lerImportadas('amb').saida.includes(c)), [], 'A243: nenhuma da janela sai');
  zips = [zipDe(seq(1, 5001).filter((n) => n % 500 === 1 && n % 12 === 0 || n === 12).map((n) => ['x' + n + '.xml', xml(n)]))]; r = await fbs.rotina(LOJA, {});
  assert.strictEqual(r.novas.saida, 0, 'as já confirmadas não voltam');
  limpa(); fbs.marcarImportadas('amb', 'entrada', velhas.concat(['chave-torta'])); assert.strictEqual(fbs.lerImportadas('amb').entrada.length, 101, 'abaixo do tamanho, ninguém sai');
  fbs.marcarImportadas('amb', 'entrada', recentes); assert.ok(fbs.lerImportadas('amb').entrada.includes('chave-torta'), 'a que não se lê fica');

  /* ═══ as rotas: o painel e a extensão ═══ */
  limpa(); await buscar(notas(seq(1, 6), 30));
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), stdio: 'ignore', env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, FBS_NF_DIR: NF, FBS_NF_LOTE_MAX_BYTES: '100000', FBS_CNPJ_AMB: '12345678000199', ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2' } });
  const pedir = (cam) => new Promise((ok, nok) => { http.get({ host: '127.0.0.1', port: porta, path: cam, headers: { 'x-internal-key': 'chave-do-teste-2' }, agent: false }, (x) => { const b = []; x.on('data', (d) => b.push(d)); x.on('end', () => ok({ st: x.statusCode, b: Buffer.concat(b) })); }).on('error', nok); });
  try {
    for (let i = 0; ; i++) { try { await pedir('/health'); break; } catch (x) { if (i > 150) throw x; await new Promise((ok) => esperaReal(ok, 100)); } }
    const est = JSON.parse((await pedir('/amb/fbs/ext/estado?k=chave-do-teste-1')).b), nomes = fbs.ultimoLote('amb', 'saida');
    assert.deepStrictEqual([est.arquivo, est.novas_saida_total, est.precisa], [nomes[0], 6, true]);
    const z = await pedir(est.url_zip_saida + '?k=chave-do-teste-1'); assert.ok(z.st === 200 && z.b.length <= 100000 && new AdmZip(z.b).getEntries().length === est.novas_saida, 'o ZIP que a extensão baixa');
    const pn = JSON.parse((await pedir('/amb/fbs/pendentes?k=chave-do-teste-1')).b); assert.deepStrictEqual(pn.arquivos.map((a) => a.arquivo).sort(), nomes.slice().sort(), 'o painel mostra todas as partes');
  } finally { srv.kill('SIGKILL'); }
  calado('=== TODOS OS CASOS PASSARAM (o lote do Shopee Full em partes)');
  process.exit(0);
})().catch((e) => { process.stderr.write('FALHOU: ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
