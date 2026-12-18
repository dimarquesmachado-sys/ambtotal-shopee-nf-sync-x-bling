'use strict';
/* test/conferir-chaves.test.js — A CHAVE QUE ESTE SERVIÇO GUARDA DO MOVER-PEDIDOS AINDA BATE? (18/12/2026 — o dono: "Trm como ver se os
   totens q tem q ser iguais entre os serviços, estao corretos? Sem.mostrar senha sem exportar nem nada. Só fazer um teste e dizer
   se tao ok ou nao" … "E o dos outros 2 serviços?")
   Um porteiro de mentira com as MESMAS respostas do de verdade (Mover-Pedidos › bling-ritmo.js: ?k= 400; sem a chave lá 503; chave
   errada 404 { error:'not found' }; chave certa sem a conta 400 { ok:false }) e a peça de produção (modules/conferir-chaves.js); depois o
   server.js DE VERDADE: a rota só abre com a ADMIN_KEY e a resposta não leva o valor de chave nenhuma. */
const assert = require('assert');
const http = require('http');
const path = require('path');
const ONDE = process.env.CONFERIR_CHAVES_MODULO || path.join(__dirname, '..', 'modules', 'conferir-chaves.js');
const { criar: criarDeVerdade, origemValida } = require(ONDE);
const criar = (o) => criarDeVerdade(Object.assign({ servico: 'servico-de-teste' }, o));

const CERTA = 'ritmoDoMover-0000001', VELHA = 'chaveVelhaQueVazou-99';
const visto = { porteiro: [], outro: [] };
let modo = 'normal';
const servidor = (t) => new Promise((ok) => { const s = http.createServer(t); s.listen(0, '127.0.0.1', () => ok(s)); });
const J = (res, st, o) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

(async () => {
  let fim = false;
  process.on('exit', (c) => { if (!fim && c === 0) { console.error('FALHOU: parou no meio'); process.exitCode = 1; } });
  let outro = null;
  const porteiro = await servidor((req, res) => {
    const u = new URL(req.url, 'http://x');
    visto.porteiro.push(req.method + ' ' + req.url);
    if (modo === 'deploy') { res.writeHead(502, { 'Content-Type': 'text/html' }); return res.end('<html>Bad Gateway</html>'); }
    if (modo === 'lento') return;
    if (modo === 'redireciona') { res.writeHead(302, { Location: 'http://127.0.0.1:' + outro.address().port + '/pega' }); return res.end(); }
    if (modo === 'outro-servico') return J(res, 400, { erro: 'pedido ruim' });
    if (u.searchParams.get('k')) return J(res, 400, { ok: false, erro: 'credencial na URL não é aceita nesta rota' });
    if (modo === 'sem-chave-la') return J(res, 503, { ok: false, erro: 'porteiro desligado' });
    if (req.headers['x-ritmo-key'] !== CERTA) return J(res, 404, { error: 'not found', path: u.pathname });
    if (!u.searchParams.get('conta')) return J(res, 400, { ok: false, erro: 'conta fora do contrato de empresas' });
    return J(res, 200, { ok: true, conta: u.searchParams.get('conta') });
  });
  outro = await servidor((req, res) => { visto.outro.push(req.headers['x-ritmo-key'] || ''); J(res, 400, { ok: false }); });
  const U = (s) => 'http://127.0.0.1:' + s.address().port;
  const so = (r) => { assert.strictEqual(r.itens.length, 1); assert.strictEqual(r.itens[0].variavel, 'BLING_RITMO_KEY'); return r.itens[0]; };
  const semChave = (r) => { const t = JSON.stringify(r); for (const v of [CERTA, VELHA]) assert.ok(!t.includes(v), 'a resposta não leva o valor de chave nenhuma'); };
  try {
    /* 1) os estados */
    let r = await criar({ env: { BLING_RITMO_URL: U(porteiro) + '/', BLING_RITMO_KEY: CERTA } }).conferir();
    assert.ok(so(r).estado === 'ok' && r.tudo_certo === true && /está batendo/.test(r.resumo), JSON.stringify(r));
    assert.deepStrictEqual(visto.porteiro, ['GET /bling-ritmo/estado'], 'uma leitura só, sem conta e sem nada na URL (não pede vez, não avisa nada)');
    assert.deepStrictEqual(Object.keys(so(r)).sort(), ['destino', 'estado', 'o_que_fazer', 'servico', 'variavel', 'variavel_la']);
    semChave(r);
    r = await criar({ env: { BLING_RITMO_URL: U(porteiro), BLING_RITMO_KEY: VELHA } }).conferir();
    assert.ok(so(r).estado === 'recusada' && r.tudo_certo === false && r.resumo === 'TROCAR: BLING_RITMO_KEY — veja "o_que_fazer" de cada uma.'
      && /Copie o valor da BLING_RITMO_KEY do serviço 127\.0\.0\.1 .* cole em BLING_RITMO_KEY neste serviço \(servico-de-teste\)/.test(so(r).o_que_fazer), JSON.stringify(r));
    semChave(r);
    modo = 'sem-chave-la';
    r = await criar({ env: { BLING_RITMO_URL: U(porteiro), BLING_RITMO_KEY: CERTA } }).conferir();
    assert.ok(so(r).estado === 'recusada' && /está SEM a BLING_RITMO_KEY/.test(so(r).o_que_fazer), 'o Mover sem a chave: fica dito que é LÁ');
    modo = 'normal';

    /* 2) valor com espaço nas pontas: vai assim mesmo no header de quem usa — não é "ok", e nem pergunta; só espaço não é "sem a variável" */
    const antes = visto.porteiro.length;
    for (const v of [CERTA + ' ', '\n' + CERTA, '   ']) {
      r = await criar({ env: { BLING_RITMO_URL: U(porteiro), BLING_RITMO_KEY: v } }).conferir();
      assert.ok(so(r).estado === 'tem_espaco' && r.tudo_certo === false && /^TROCAR: BLING_RITMO_KEY/.test(r.resumo), JSON.stringify(v) + ' → ' + so(r).estado);
    }
    assert.strictEqual(visto.porteiro.length, antes, 'com espaço nas pontas nem pergunta');

    /* 3) NÃO SEI não é "recusada" */
    for (const m of ['deploy', 'outro-servico']) {
      modo = m;
      r = await criar({ env: { BLING_RITMO_URL: U(porteiro), BLING_RITMO_KEY: CERTA } }).conferir();
      assert.ok(so(r).estado === 'nao_consegui_conferir' && r.tudo_certo === false && !/TROCAR/.test(r.resumo) && /Não troque nada/.test(so(r).o_que_fazer), m + ': ' + JSON.stringify(r));
    }
    modo = 'lento';
    r = await Promise.race([criar({ env: { BLING_RITMO_URL: U(porteiro), BLING_RITMO_KEY: CERTA }, prazoMs: 300 }).conferir(), new Promise((o) => setTimeout(() => o(null), 4000))]);
    assert.ok(r && so(r).estado === 'nao_consegui_conferir' && /demorou/.test(so(r).o_que_fazer), 'o serviço que não responde tem prazo');
    modo = 'normal';
    r = await criar({ env: { BLING_RITMO_URL: 'http://127.0.0.1:1', BLING_RITMO_KEY: CERTA } }).conferir();
    assert.ok(so(r).estado === 'nao_consegui_conferir' && /sem resposta \(rede\)/.test(so(r).o_que_fazer)); semChave(r);
    /* o erro de rede costuma trazer o endereço (e o que mais a biblioteca quiser): o motivo é um texto fixo, nunca a mensagem dele */
    r = await criar({ env: { BLING_RITMO_URL: U(porteiro), BLING_RITMO_KEY: CERTA }, fetch: async () => { throw new Error('request to x failed, header x-ritmo-key=' + CERTA); } }).conferir();
    assert.strictEqual(so(r).estado, 'nao_consegui_conferir'); semChave(r);
    /* o 404 de OUTRO serviço naquele endereço (texto, ou JSON sem a cara do porteiro) não é "chave errada" */
    r = await criar({ env: { BLING_RITMO_URL: U(porteiro) + '/caminho-que-nao-existe', BLING_RITMO_KEY: CERTA }, fetch: async () => ({ status: 404, text: async () => 'Not found' }) }).conferir();
    assert.strictEqual(so(r).estado, 'nao_consegui_conferir');

    /* 4) a chave não segue redirecionamento, nem vai pra endereço torto */
    modo = 'redireciona';
    r = await criar({ env: { BLING_RITMO_URL: U(porteiro), BLING_RITMO_KEY: CERTA } }).conferir();
    assert.ok(so(r).estado === 'nao_consegui_conferir' && visto.outro.length === 0, 'a chave NÃO vai atrás do redirecionamento');
    modo = 'normal';
    assert.ok(['http://exemplo.com', 'ftp://x.onrender.com', 'https://usuario:senha@x.onrender.com', 'nada', ''].every((t) => origemValida(t) === null) && origemValida(' https://x.onrender.com/base/ ') === 'https://x.onrender.com/base');
    let chamou = 0;
    r = await criar({ env: { BLING_RITMO_URL: 'http://exemplo.com', BLING_RITMO_KEY: CERTA }, fetch: async () => { chamou++; throw new Error('não era pra chamar'); } }).conferir();
    assert.ok(so(r).estado === 'nao_configurada' && /não é um https válido/.test(so(r).o_que_fazer) && chamou === 0, 'endereço sem https: nem pergunta');

    /* 5) não configurada não é "tudo certo" */
    for (const env of [{}, { BLING_RITMO_URL: U(porteiro) }, { BLING_RITMO_KEY: CERTA }, { BLING_RITMO_URL: '', BLING_RITMO_KEY: '' }]) {
      r = await criar({ env, fetch: async () => { chamou++; throw new Error('não era pra chamar'); } }).conferir();
      assert.ok(so(r).estado === 'nao_configurada' && r.tudo_certo === false && r.resumo === 'Não configurada (não conferida): BLING_RITMO_KEY.' && chamou === 0, JSON.stringify(env) + ' → ' + JSON.stringify(r));
      semChave(r);
    }

    /* 6) a rota no servidor de verdade (cada repositório tem a sua parte, abaixo) */
    await require('./_conferir-chaves-rota.js')({ porteiro: U(porteiro), CERTA, VELHA });
    fim = true;
    console.log('ok — conferir-chaves: a BLING_RITMO_KEY daqui é perguntada ao porteiro do Mover numa leitura só e cai em ok / recusada / tem espaço / não configurada, pelo nome; deploy, demora, rede e outro serviço no endereço são "não consegui conferir"; a chave não segue redirecionamento nem aparece na resposta; a rota só abre com a ADMIN_KEY');
  } finally { for (const s of [porteiro, outro]) { if (s.closeAllConnections) s.closeAllConnections(); s.close(); } }
})().catch((e) => { console.error('FALHOU:', e && (e.stack || e.message)); process.exit(1); });
