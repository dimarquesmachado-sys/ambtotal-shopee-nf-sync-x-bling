'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHA A250: "Resposta desconhecida do importador libera a baixa do ZIP inteiro". A baixa do
   Shopee Full é só das notas que o Bling confirma que tem. Duas partes: o módulo (modules/fbs-conciliar.js) com o Bling falso, e as rotas da
   extensão e do painel com o server.js no ar.
   Roda com: node test/fbs-baixa-conciliada.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const net = require('net'); const http = require('http');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbs-conc-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
const fbs = require('../modules/fbs-nf'), conc = require('../modules/fbs-conciliar');
const CNPJ = '12345678000199', LOJA = { key: 'amb' };
const ch = (n) => ('35' + '2612' + CNPJ + '55' + '002' + String(n).padStart(9, '0') + '1' + '12345678').padEnd(44, '0');
const lote = (nome, ns, tp) => { const z = new AdmZip(); ns.forEach((n) => z.addFile('NFe' + ch(n) + '.xml', Buffer.from('<NFe><infNFe Id="NFe' + ch(n) + '"><ide><tpNF>' + (tp == null ? 1 : tp) + '</tpNF></ide><emit><CNPJ>' + CNPJ + '</CNPJ></emit></infNFe></NFe>'))); fs.mkdirSync(path.join(dir, 'fbs-nf'), { recursive: true }); fs.writeFileSync(path.join(dir, 'fbs-nf', nome), z.toBuffer()); return nome; };
/* o Bling: `tem` (as que estão lá), `depois` (aparecem só na 2ª pergunta), `falha` */
const B = { tem: new Set(), depois: new Set(), soComTipo: new Set(), falha: () => false, lista: null, perguntas: [], demora: 0 };
const bling = async (l, url) => {
  if (B.demora) await new Promise((r) => setTimeout(r, B.demora));
  const m = /\/nfe\?chaveAcesso=(\d{44})(&tipo=0)?/.exec(url), d = /\/nfe\/(\d+)$/.exec(url);
  if (m) {
    const n = Number(m[1].slice(25, 34)); B.perguntas.push(n);
    if (B.falha(n)) return { ok: false, status: 429, json: async () => ({}) };
    if (B.lista) return { ok: true, status: 200, json: async () => B.lista };
    const ja = B.perguntas.filter((x) => x === n).length > 1;
    const tem = B.tem.has(n) || (B.depois.has(n) && ja) || (B.soComTipo.has(n) && !!m[2]);
    return { ok: true, status: 200, json: async () => ({ data: tem ? [{ id: n }] : [] }) };
  }
  return { ok: true, status: 200, json: async () => ({ data: { id: Number(d[1]), chaveAcesso: ch(Number(d[1])) } }) };
};
const zerar = (o) => Object.assign(B, { tem: new Set(), depois: new Set(), soComTipo: new Set(), falha: () => false, lista: null, perguntas: [], demora: 0 }, o || {});
const dar = (arq, extra) => conc.conciliarLote(LOJA, arq, Object.assign({ blingFetchFn: bling, BLING_BASE: 'http://b', reconferirMs: 1, esperaMs: 3000 }, extra || {}));
const marcadas = (t) => fbs.lerImportadas('amb')[t || 'saida'].map((c) => Number(c.slice(25, 34))).sort((a, b) => a - b);

(async () => {
  /* o caso da ficha: o importador respondeu "Serviço indisponível" com 200 — nada entrou no Bling */
  const L1 = lote('amb-saida-v1000-a.zip', [1, 2, 3]);
  zerar();
  let r = await dar(L1);
  assert.deepStrictEqual([r.ok, r.status, r.nao_estao, marcadas()], [false, 409, ['NF 1/2', 'NF 2/2', 'NF 3/2'], []], 'A250: nada está no Bling: nada é marcado');
  assert.ok(/3 de 3 nota\(s\) NÃO estão no Bling \(NF 1\/2, NF 2\/2, NF 3\/2\)/.test(r.erro) && /continuam pendentes/.test(r.erro), r.erro);
  assert.deepStrictEqual(B.perguntas.length, 6, 'quem não foi achada é perguntada de novo, uma vez');
  /* entrou uma parte */
  zerar({ tem: new Set([1]), depois: new Set([2]) });
  r = await dar(L1);
  assert.deepStrictEqual([r.ok, r.nao_estao, marcadas(), r.marcadas], [false, ['NF 3/2'], [1, 2], { adicionadas: 2, total: 2 }], 'marca as que estão — e a que só apareceu na 2ª pergunta');
  /* tudo lá (inclusive "já está registrada") */
  zerar({ tem: new Set([1, 2, 3]) });
  r = await dar(L1);
  assert.deepStrictEqual([r.ok, marcadas(), B.perguntas, r.chaves], [true, [1, 2, 3], [3], 3], 'só pergunta o que falta');
  r = await dar(L1);
  assert.deepStrictEqual([r.ok, r.marcadas], [true, { adicionadas: 0, total: 3 }], 'repetir não soma');
  /* o Bling não responde: não prova nada, e não insiste */
  const L2 = lote('amb-saida-v2000-b.zip', [11, 12, 13, 14, 15, 16]);
  zerar({ tem: new Set([11]), falha: (n) => n > 11 });
  r = await dar(L2);
  assert.deepStrictEqual([r.ok, r.status, r.sem_resposta, r.nao_estao, marcadas(), B.perguntas], [false, 502, 5, [], [1, 2, 3, 11], [11, 12, 13, 14]], 'para depois de 3 seguidas, e marca só o confirmado');
  zerar({ lista: {} });
  r = await dar(L2);
  assert.deepStrictEqual([r.ok, marcadas()], [false, [1, 2, 3, 11]], 'resposta sem a lista também não marca');
  /* lote grande: a resposta não espera, a conferência termina sozinha, e a extensão não oferece o lote no meio */
  const L3 = lote('amb-saida-v3000-c.zip', Array.from({ length: 25 }, (_, i) => 100 + i));
  zerar({ tem: new Set(Array.from({ length: 25 }, (_, i) => 100 + i)), demora: 4 });
  r = await dar(L3, { esperaMs: 40 });
  assert.ok(r.ok && r.conferindo > 0 && r.conferindo < 25, 'responde com o que falta: ' + JSON.stringify(r));
  assert.strictEqual(conc.conferindo('amb').arquivo, L3);
  assert.deepStrictEqual([(await dar(L2, { esperaMs: 1 })).status, /lote anterior/.test((await dar(L2, { esperaMs: 1 })).erro)], [409, true], 'um lote por vez');
  r = await dar(L3);   /* (o mesmo pedido de novo espera a mesma conferência) */
  assert.deepStrictEqual([r.ok, r.conferindo, r.marcadas.adicionadas, new Set(B.perguntas).size, B.perguntas.length, conc.conferindo('amb')], [true, undefined, 25, 25, 25, null]);
  /* entrada: a lista sem o tipo pode trazer só as de saída */
  const E1 = lote('amb-entrada-v1000-d.zip', [50], 0);
  zerar({ soComTipo: new Set([50]) });
  r = await dar(E1);
  assert.deepStrictEqual([r.ok, r.tipo, marcadas('entrada')], [true, 'entrada', [50]]);
  assert.deepStrictEqual([(await dar('amb-saida-v9-z.zip')).expirado], [true], 'o lote que não existe mais');
  /* o registro que não grava sobe como erro */
  fs.mkdirSync(path.join(dir, 'fbs-nf', '_importado-amb.json.tmp'));
  zerar({ tem: new Set([12, 13, 14, 15, 16]) });
  await assert.rejects(dar(L2), /não consegui gravar o registro/);
  fs.rmdirSync(path.join(dir, 'fbs-nf', '_importado-amb.json.tmp'));
  assert.strictEqual(conc.conferindo('amb'), null, 'e a próxima tentativa não fica presa');

  /* ═══ as rotas, com o servidor no ar (sem rede: o Bling não responde) ═══ */
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TZ: 'America/Sao_Paulo', PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2' };
  let log = '', morreu = null, fim = false;
  const srv = spawn(process.execPath, ['-r', path.join(__dirname, '_sem-rede.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; }); srv.on('exit', (x) => { morreu = x; });
  process.on('exit', (cod) => { if (!fim && cod === 0) { console.error('FALHOU: parou no meio'); process.exitCode = 1; } });
  const pedir = (cam) => new Promise((ok, nok) => { http.get({ host: '127.0.0.1', port: porta, path: cam + (cam.includes('?') ? '&' : '?') + 'k=chave-do-teste-1', agent: false }, (x) => { let b = ''; x.on('data', (d) => { b += d; }); x.on('end', () => { try { ok({ st: x.statusCode, j: JSON.parse(b) }); } catch (e) { ok({ st: x.statusCode, b }); } }); }).on('error', nok); });
  try {
    for (let k = 0; ; k++) { if (morreu !== null) throw new Error('o servidor caiu:\n' + log); try { await pedir('/health'); break; } catch (e) { if (k > 150) throw new Error('nao subiu:\n' + log); await new Promise((x) => setTimeout(x, 100)); } }
    r = await pedir('/amb/fbs/ext/registrar?arquivo=' + L2);
    assert.deepStrictEqual([r.st, r.j.ok, /continuam pendentes/.test(r.j.erro), marcadas().includes(12)], [502, false, true, false], 'a extensão: sem o Bling confirmar, nada é marcado');
    r = await pedir('/amb/fbs/confirmar/' + L2);
    assert.deepStrictEqual([r.st, r.j.ok, r.j.sem_resposta > 0], [502, false, true], 'o painel também');
    r = await pedir('/amb/fbs/confirmar/' + L2 + '?mesmo_assim=1');
    assert.deepStrictEqual([r.st, r.j.ok, marcadas().includes(16)], [200, true, true], 'só com a pessoa dizendo, depois de ver quais');
    const tela = await pedir('/amb/fbs/painel');
    const js = /<script>([\s\S]*?)<\/script>/.exec(tela.b)[1];
    new Function(js);
    assert.ok(/mesmo_assim=1/.test(js) && /\\n\\nMarcar mesmo assim/.test(js), 'o painel pergunta antes');
    fim = true;
    console.log('=== TODOS OS CASOS PASSARAM (a baixa conferida no Bling)');
  } finally { srv.kill('SIGKILL'); }
})().catch((x) => { console.error('FALHOU:', (x && x.stack) || x); process.exit(1); });
