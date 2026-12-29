'use strict';
/* 29/12/2026 — SHOPEE FULL: A CHAVE CHEGA PELO CABEÇALHO, DE DENTRO DA ABA DO BLING.
   A Toolbox 2.1.68 (revisão geral pedida pelo dono) parou de mandar a chave de admin no endereço (`?k=`): o endereço aparece
   na aba Rede do navegador, no print dela e em registro de servidor. Ela passa a mandar o cabeçalho X-Admin-Key — e, de
   dentro da página do Bling, o navegador PERGUNTA antes (a pré-consulta, OPTIONS, sem a chave) se esse cabeçalho pode vir.
   Este serviço respondia que só o Content-Type podia, e não lia o X-Admin-Key: o navegador barrava o pedido e a Toolbox caía
   pro endereço (ela foi feita pra isso — nenhuma importação parou —, mas a chave seguia no endereço).
   Prova, no SERVIDOR DE VERDADE (o server.js de produção, de pé, sem rede):
   1) a pré-consulta de cada rota do Shopee Full que a Toolbox chama passa sem chave e responde que o X-Admin-Key pode vir —
      só pra página do Bling;
   2) o pedido de verdade com a chave SÓ no cabeçalho passa (a de admin e a interna, como o `?k=` já aceitava); sem chave ou
      com a errada, 401; o `?k=` da Toolbox antiga e o x-internal-key do Mover continuam valendo;
   3) a resposta não devolve a chave. */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const net = require('net'); const http = require('http'); const { spawn } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbs-cabecalho-'));
const NF = path.join(dir, 'nf'); fs.mkdirSync(NF, { recursive: true });
const ADMIN = 'chave-do-teste-1', INTERNA = 'chave-do-teste-2';
const BLING = 'https://www.bling.com.br';

(async () => {
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), stdio: 'ignore',
    env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, FBS_NF_DIR: NF, FBS_CNPJ_AMB: '12345678000199', ADMIN_KEY: ADMIN, INTERNAL_KEY: INTERNA } });
  const pedir = (metodo, cam, headers) => new Promise((ok, nok) => {
    const rq = http.request({ host: '127.0.0.1', port: porta, path: cam, method: metodo, headers: headers || {}, agent: false }, (x) => { const b = []; x.on('data', (d) => b.push(d)); x.on('end', () => ok({ st: x.statusCode, h: x.headers, b: Buffer.concat(b).toString('utf8') })); });
    rq.on('error', nok); rq.end();
  });
  const pergunta = (origem) => ({ Origin: origem, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'x-admin-key' });
  const deixa = (r) => /(^|,\s*)x-admin-key(\s*,|$)/i.test(String(r.h['access-control-allow-headers'] || ''));
  try {
    for (let i = 0; ; i++) { try { await pedir('GET', '/health'); break; } catch (x) { if (i > 150) throw x; await new Promise((ok) => setTimeout(ok, 100)); } }

    /* 1) a pré-consulta, sem chave */
    const ROTAS = ['/amb/fbs/ext/estado?idEmpresa=1', '/amb/fbs/ext/buscar', '/amb/fbs/ext/registrar?arquivo=x.zip', '/amb/fbs/zip/amb-saida-v1-abc.zip', '/good/fbs/ext/estado?idEmpresa=1', '/girassol/fbs/ext/estado?idEmpresa=1'];
    for (const rota of ROTAS) {
      for (const origem of [BLING, 'https://bling.com.br']) {
        const r = await pedir('OPTIONS', rota, pergunta(origem));
        assert.strictEqual(r.st, 204, rota + ': a pré-consulta (sem chave) tinha que passar — ' + r.st);
        assert.strictEqual(r.h['access-control-allow-origin'], origem, rota + ': a resposta libera a página do Bling (' + origem + ')');
        assert.ok(deixa(r), rota + ': a resposta diz que o X-Admin-Key pode vir (veio: ' + r.h['access-control-allow-headers'] + ')');
        assert.ok(/content-type/i.test(r.h['access-control-allow-headers']), rota + ': o Content-Type continua liberado');
      }
      const fora = await pedir('OPTIONS', rota, pergunta('https://www.bling.com.br.exemplo.com'));
      assert.ok(!fora.h['access-control-allow-origin'], rota + ': outra origem NÃO ganha permissão (o navegador barra)');
    }

    /* 2) o pedido de verdade */
    const ESTADO = '/amb/fbs/ext/estado?idEmpresa=1';
    let r = await pedir('GET', ESTADO, { Origin: BLING, 'X-Admin-Key': ADMIN });
    assert.ok(r.st !== 401 && r.st !== 404 && /"ok":/.test(r.b), 'com a chave de admin no cabeçalho, quem responde é a ROTA — ' + r.st + ' ' + r.b.slice(0, 120));
    assert.strictEqual(r.h['access-control-allow-origin'], BLING, 'a resposta de verdade também libera a página do Bling (senão a Toolbox não lê)');
    assert.ok(!r.b.includes(ADMIN) && !r.b.includes(INTERNA), 'a resposta não devolve chave');
    r = await pedir('GET', ESTADO, { Origin: BLING, 'X-Admin-Key': INTERNA });
    assert.ok(r.st !== 401, 'a chave interna no X-Admin-Key vale, como já valia no ?k=');
    r = await pedir('GET', ESTADO, { Origin: BLING });
    assert.strictEqual(r.st, 401, 'sem chave: 401');
    r = await pedir('GET', ESTADO, { Origin: BLING, 'X-Admin-Key': 'errada' });
    assert.strictEqual(r.st, 401, 'chave errada no cabeçalho: 401');
    r = await pedir('GET', ESTADO, { Origin: BLING, 'X-Admin-Key': '' });
    assert.strictEqual(r.st, 401, 'cabeçalho vazio: 401');
    r = await pedir('GET', ESTADO + '&k=' + ADMIN, { Origin: BLING });
    assert.ok(r.st !== 401, 'a Toolbox antiga (chave no endereço) continua funcionando');
    r = await pedir('GET', ESTADO, { 'x-internal-key': INTERNA });
    assert.ok(r.st !== 401, 'o x-internal-key (o Mover) continua valendo');
    r = await pedir('GET', '/estado-ciclo', { 'x-internal-key': INTERNA });
    assert.strictEqual(r.st, 200, 'e o estado do ciclo, que o Mover lê com ele, também');

    /* as outras rotas da Toolbox: sem chave não passam; com a chave no cabeçalho chegam na rota (o ZIP que não existe é 404 da rota) */
    for (const rota of ['/amb/fbs/ext/buscar', '/amb/fbs/ext/registrar?arquivo=x.zip', '/amb/fbs/zip/amb-saida-v1-abc.zip']) {
      r = await pedir('GET', rota, { Origin: BLING });
      assert.strictEqual(r.st, 401, rota + ' sem chave: 401');
    }
    r = await pedir('GET', '/amb/fbs/zip/amb-saida-v1-abc.zip', { Origin: BLING, 'X-Admin-Key': ADMIN });
    assert.ok(r.st !== 401, 'o ZIP com a chave no cabeçalho passa da conferência da chave — ' + r.st);
    r = await pedir('GET', '/amb/fbs/ext/registrar?arquivo=amb-saida-v1-abc.zip', { Origin: BLING, 'X-Admin-Key': ADMIN });
    assert.ok(r.st !== 401, 'o registrar com a chave no cabeçalho passa da conferência da chave — ' + r.st);

    console.log('=== TODOS OS CASOS PASSARAM (Shopee Full: a chave chega pelo cabeçalho X-Admin-Key, também de dentro do Bling; o ?k= antigo e o x-internal-key seguem valendo)');
  } finally { srv.kill('SIGKILL'); }
  process.exit(0);
})().catch((e) => { process.stderr.write('FALHOU: ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
