'use strict';
/* 17/12/2026 — NENHUM SEGREDO SAI DO SERVIÇO (modules/saida-sem-segredo.js — a mesma peça do Mover-Pedidos, com o mesmo teste).
   O dono, depois de colar numa conversa um JSON de rota que trazia a ADMIN_KEY dele: "Tem q ajustar essas configuracoes
   pra NUNCA LIBERAR A SENHA ADMIN KEY em nenhum acesso, teste, sonda, etc" … "Jamais pode entregar a admin key ou outras
   senhas."

   Prova, exercendo a peça de produção:
   1) QUEM é segredo (pelo nome da variável) e quem só parece; valor curto ou só de número fica de fora e é dito pelo nome;
   2) o valor é trocado em todas as formas em que sai (puro, em URL, em JSON, em HTML), do MESMO tamanho em bytes, e o que
      não é segredo passa intacto — inclusive a data, o exemplo "?k=SUA_ADMIN_KEY" e o app key (público) do TikTok;
   3) os campos de token (access_token, refresh_token, client_secret), "Bearer …", "Basic …" e chave privada em PEM;
   4) SEM ORÁCULO (Codex, 17/12): na RESPOSTA nada depende de o palpite ser segredo — o começo de uma chave volta como
      veio, senha de usuário e chave de menos de 16 não são procuradas, e a chave que a requisição trouxe é coberta seja
      qual for; a mensagem de erro de rede (node-fetch) já NASCE sem a chave, antes de alguém fatiá-la;
   5) a resposta HTTP de verdade: corpo e cabeçalho cobertos, Content-Length valendo, o que não tem segredo sai byte a byte
      igual, binário só perde o valor exato, comprimido não é tocado, e a rota que entrega token de propósito;
   6) o log do processo (stdout e stderr);
   7) os arquivos de token do disco (lidos de novo a cada volta);
   8) SEGREDOS_SAIDA=desligado desliga tudo; e nada aqui dentro derruba uma resposta. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const S = require('../modules/saida-sem-segredo');

const ADMIN = 'Abc123-chaveDoDono_9Z';
const SYNC = 'sync+key/Com&Simbolo="1"';
const ENV = {
  ADMIN_KEY: ADMIN, GBO_SHOPEE_SYNC_KEY: SYNC, AMB_BLING_CLIENT_SECRET: 'segredoDoCliente0001', EMAIL_PASS: 'Senh@DoEmail9', BLING_COOKIE: 'PHPSESSID=abcdef0123456789; outro=1',
  GIRABKP_OPERADORES: 'ana:Senha#Forte2026, ze:1234 ,bia:outraSenha77', FRAGIL_USUARIOS_GOOD: 'leo:SenhaDoLeo#1;rui:SenhaBemComprida#2026', ADMIN_USER: 'diego-admin-2026',
  GOODBKP_QZ_PRIVKEY: '-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\\n-----END PRIVATE KEY-----',
  /* parecem, mas não são segredo */
  SHOPEE_KEY_VENCE: '2026-12-31', TOKEN_FILE: '/data/tokens-da-girassol.json', TIKTOK_APP_KEY: '6abcdefghij123', BLING_CLIENT_ID: 'clientid0123456789abcdef', AMB_SYNC_SHOPEE_PARTNER_ID: 'parceiro-1001-abc', PASSO_ATUAL: 'terceiro-passo-9',
  TOKEN_POLITICA_AMB_ML: 'leitura-remota-1', ML_TOKEN_TTL_MIN: 'trinta-minutos-30',
  /* segredo de nome, mas curto/simples demais pra trocar na saída */
  FRACA_KEY: 'girassol', PIN_TOKEN: '1234567890', LIGA_TOKEN: 'true',
};

const avisos = [];
function instalarDoZero(env, opcoes) { S._zerar(); avisos.length = 0; return S.instalar(Object.assign({ env, semLog: true, intervaloMs: 3600000, aoAvisar: (l) => avisos.push(l) }, opcoes || {})); }

/* ── 1) quem é segredo ── */
{
  for (const n of ['ADMIN_KEY', 'TOOLBOX_KEY', 'AMB_BLING_CLIENT_SECRET', 'BACKUP_GITHUB_TOKEN', 'EMAIL_PASS', 'GOODBKP_EMAIL_PASS', 'FRAGIL_ADMIN_PASSWORD', 'BLING_COOKIE', 'GOODBKP_QZ_PRIVKEY', 'CALLMEBOT_APIKEY', 'PONTO_SUPABASE_SERVICE_KEY', 'SESSION_SECRET_WMS', 'SINTEGRA_TOKEN', 'X_SENHA'])
    assert.ok(S.ehNomeDeSegredo(n), n + ' é nome de segredo');
  for (const n of ['SHOPEE_KEY_VENCE', 'TOKEN_FILE', 'ML_TOKEN_FILE', 'TIKTOK_APP_KEY', 'BLING_CLIENT_ID', 'AMB_SYNC_SHOPEE_PARTNER_ID', 'SHOPEE_LOJA_KEY', 'TOKEN_POLITICA_AMB_ML', 'ML_TOKEN_TTL_MIN', 'LIXAS_IA_API_KEY_VAR', 'PASSO_ATUAL', 'COMPASSO', 'SUPABASE_URL', 'ADMIN_USER', 'PORT', 'TZ'])
    assert.ok(!S.ehNomeDeSegredo(n), n + ' NÃO é segredo (só parece, ou nem isso)');
  for (const v of ['Abc123-x', 'abcdefgh1', 'abcdefghijklmnop', 'Senha#Forte2026']) assert.ok(S.forte(v), JSON.stringify(v) + ' dá pra proteger');
  for (const v of ['', 'abc', 'girassol', 'ABCDEFGHIJ', '1234567890', '2026-12-31', '12345678901234567890', 'true']) assert.ok(!S.forte(v), JSON.stringify(v) + ' NÃO dá pra trocar na saída (acertaria dado legítimo)');

  const r = instalarDoZero(ENV);
  assert.strictEqual(r.ativo, true);
  assert.deepStrictEqual(r.fracas, ['FRACA_KEY'], 'só a variável com cara de senha e valor fraco é dita pelo nome (liga/desliga e número não): ' + r.fracas);
  assert.deepStrictEqual(r.curtas, ['EMAIL_PASS'], 'a variável de 8 a 15 caracteres (coberta só no log) é dita pelo nome: ' + r.curtas);
  /* ADMIN, SYNC, client secret, senha do email, cookie, 4 senhas fortes de usuário (ana, bia, leo, rui), e a chave privada nas duas formas */
  assert.strictEqual(r.valores, 11, 'valores protegidos: ' + r.valores);
}

/* ── 2) o valor, em todas as formas; do mesmo tamanho; e o que não é segredo intacto ── */
{
  instalarDoZero(ENV);
  const limpo = '{"pedido":"2000020202075236","vence":"2026-12-31","app":"6abcdefghij123","cid":"clientid0123456789abcdef","arq":"/data/tokens-da-girassol.json","dica":"use /x?id=1&k=SUA_ADMIN_KEY","ze":"1234","fraca":"girassol","pin":"1234567890","adm":"diego-admin-2026","passo":"terceiro-passo-9"}';
  assert.strictEqual(S.mascararTexto(limpo), limpo, 'o que não é segredo (data, app key, client id, caminho, o exemplo, senha fraca, número) passa INTACTO');
  const longas = [ADMIN, SYNC, encodeURIComponent(SYNC), JSON.stringify(SYNC).slice(1, -1), SYNC.replace(/&/g, '&amp;').replace(/"/g, '&quot;'), 'segredoDoCliente0001', 'PHPSESSID=abcdef0123456789; outro=1'];
  const soNoLog = ['Senh@DoEmail9', 'Senha#Forte2026', 'outraSenha77', 'SenhaDoLeo#1', 'SenhaBemComprida#2026'];   /* a chave de menos de 16 e as senhas de usuário (até a comprida) */
  for (const f of longas.concat(soNoLog)) {
    const antes = 'antes [' + f + '] depois — ação';
    const depois = S.mascararTexto(antes);
    assert.ok(!depois.includes(f), 'a forma ' + JSON.stringify(f.slice(0, 6) + '…') + ' saiu inteira');
    assert.strictEqual(depois, 'antes [' + '*'.repeat(Buffer.byteLength(f)) + '] depois — ação', 'troca por asteriscos do mesmo tamanho, sem mexer no resto');
    assert.strictEqual(Buffer.byteLength(depois), Buffer.byteLength(antes), 'o tamanho em bytes não muda (o Content-Length já calculado continua valendo)');
  }
  /* na RESPOSTA: o valor de 16+ é coberto do mesmo jeito; o de menos de 16 e a senha de usuário não são procurados */
  for (const f of longas) assert.strictEqual(S.mascararTexto('antes [' + f + '] depois', 'resposta'), 'antes [' + '*'.repeat(Buffer.byteLength(f)) + '] depois', 'na resposta, o valor de 16+ sai coberto: ' + f.slice(0, 6) + '…');
  for (const f of soNoLog) assert.strictEqual(S.mascararTexto('antes [' + f + '] depois', 'resposta'), 'antes [' + f + '] depois', 'na resposta, isto não é procurado (viraria oráculo de senha): ' + f);
  /* a chave privada: a forma com \n escrito e a com a quebra de verdade */
  const pem = ENV.GOODBKP_QZ_PRIVKEY;
  assert.ok(!S.mascararTexto('x ' + pem + ' y').includes('MIIEvQ'), 'a chave privada (com \\n escrito) saiu');
  assert.ok(!S.mascararTexto('x ' + pem.replace(/\\n/g, '\n') + ' y').includes('MIIEvQ'), 'a chave privada (com a quebra de verdade) saiu');
  assert.ok(!S.mascararTexto('-----BEGIN RSA PRIVATE KEY-----\nQUALQUEROUTRACHAVEPRIVADA0123456789\n-----END RSA PRIVATE KEY-----').includes('QUALQUEROUTRA'), 'chave privada em PEM que nem está no ambiente também não sai');
  /* Buffer: devolve CÓPIA (quem mandou pode guardar o dele), e o mesmo objeto quando não há o que trocar */
  const b = Buffer.from('k=' + ADMIN + ';');
  const m = S.mascararBuffer(b);
  assert.ok(m !== b && b.toString().includes(ADMIN) && !m.toString().includes(ADMIN) && m.length === b.length, 'o Buffer original não é alterado; a cópia sai coberta, do mesmo tamanho');
  const semNada = Buffer.from('nada aqui');
  assert.strictEqual(S.mascararBuffer(semNada), semNada, 'sem segredo: o MESMO Buffer volta');
  /* uma senha que começa com outra: a mais comprida primeiro */
  instalarDoZero({ A_KEY: 'prefixoComum-1234', B_KEY: 'prefixoComum-1234-EMAIS-5678' });
  assert.strictEqual(S.mascararTexto('[prefixoComum-1234-EMAIS-5678]'), '[' + '*'.repeat(28) + ']', 'a senha mais comprida é coberta inteira');
}

/* ── 3) campos de token, Bearer, Basic ── */
{
  instalarDoZero({});
  const casos = [
    ['https://partner.shopeemobile.com/api/v2/order/get_order_list?partner_id=1001&timestamp=1&access_token=TOKENdaShopee123&shop_id=9&sign=abc', 'TOKENdaShopee123'],
    ['grant_type=refresh_token&refresh_token=RefreshDoBling_987&client_secret=SegredoNoForm1', 'RefreshDoBling_987'],
    ['grant_type=refresh_token&refresh_token=RefreshDoBling_987&client_secret=SegredoNoForm1', 'SegredoNoForm1'],
    ['{"access_token":"APP_USR-123-abc","token_type":"Bearer","refresh_token":"TG-abc-123","user_id":5}', 'APP_USR-123-abc'],
    ['{"access_token":"APP_USR-123-abc","token_type":"Bearer","refresh_token":"TG-abc-123","user_id":5}', 'TG-abc-123'],
    ['{ "client_secret" : "com \\" aspas dentro 1" }', 'aspas dentro'],
    ['<pre>{&quot;access_token&quot;:&quot;tokenNaTela123&quot;,&quot;expires_in&quot;:21600}</pre>', 'tokenNaTela123'],
    ["config: { headers: { Authorization: 'Bearer abcdefghij0123456789.xyz' }, refresh_token: 'refreshNoObjeto1' }", 'abcdefghij0123456789.xyz'],
    ["config: { headers: { Authorization: 'Bearer abcdefghij0123456789.xyz' }, refresh_token: 'refreshNoObjeto1' }", 'refreshNoObjeto1'],
    ['Authorization: Basic Y2xpZW50ZTpzZWdyZWRvMTIzNDU2', 'Y2xpZW50ZTpzZWdyZWRvMTIzNDU2'],
    ['...&access_token=abc', 'abc'],
  ];
  for (const [texto, segredo] of casos) {
    const d = S.mascararTexto(texto);
    assert.ok(!d.includes(segredo), 'saiu ' + JSON.stringify(segredo) + ' em: ' + d);
    assert.strictEqual(Buffer.byteLength(d), Buffer.byteLength(texto), 'tamanho igual: ' + texto.slice(0, 30));
  }
  for (const fica of ['{"next_page_token":"abc123456","token_type":"Bearer"}', 'faltou o refresh_token — rode /amb/setup', 'Authorization: Bearer <a chave>', '{"shop_id":111222,"partner_id":1001}', '?page_token=abcdef123456', 'https://x.supabase.co/storage/v1/object/sign/fotos/a.jpg?token=eyJhbGciOiJIUzI1NiJ9.eyJ1cmwiOiJmb3Rvcy9hLmpwZyJ9.assinatura'])
    assert.strictEqual(S.mascararTexto(fica), fica, 'não é campo de token e tem que ficar: ' + fica);
}

/* ── 4) SEM ORÁCULO: na resposta, nada depende de o palpite ser (começo de) segredo ── */
{
  instalarDoZero(ENV);
  /* o COMEÇO de uma chave, de qualquer tamanho, depois de ?k= / key= / apikey= ou solto: volta como veio — em resposta e
     em log. (A 1ª versão cobria o começo: pedindo /apikey=Abc e olhando o asterisco, dava pra achar a chave letra por letra.) */
  for (const chave of [ADMIN, encodeURIComponent(SYNC)]) {
    for (let n = 1; n < chave.length; n++) {
      for (const molde of ['<pre>Cannot GET /apikey=@</pre>', '{"erro":"request to https://api.x/y?key=@"}', '/x?k=@', 'Shopee (request to https://s.onrender.com/girassol/interno/cancelados?dias=1&k=@) — vale o que veio do Bling', '@']) {
        const t = molde.replace('@', chave.slice(0, n));
        assert.strictEqual(S.mascararTexto(t, 'resposta'), t, 'começo de chave (' + n + ' de ' + chave.length + ') não pode mudar a resposta: ' + molde);
        assert.strictEqual(S.mascararTexto(t), t, 'nem o log: não existe cobertura de começo de chave');
      }
    }
  }
  /* palpite de senha de usuário ou de chave curta refletido (o 404 repete o caminho): a resposta é a MESMA pro palpite
     certo e pro errado */
  for (const palpite of ['Senha#Forte2026', 'outraSenha77', 'SenhaDoLeo#1', 'SenhaBemComprida#2026', 'Senh@DoEmail9', 'palpiteErrado#2026']) {
    const t = '<pre>Cannot GET /' + palpite + '</pre> {"usuario":"' + palpite + '"}';
    assert.strictEqual(S.mascararTexto(t, 'resposta'), t, 'palpite refletido não muda a resposta: ' + palpite);
  }
  for (const fica of ['/embarcar/status?empresa=amb&k=SUA_ADMIN_KEY', '/x?k=ab', '/x?k=outraCoisaQualquer', 'https://www.amazon.com.br/s?k=banqueta+infantil&token=abc123def456', 'fetch(`/api/x?k=${encodeURIComponent(chave)}&token=${t}`)']) {
    assert.strictEqual(S.mascararTexto(fica, 'resposta'), fica, 'isto não é segredo e fica: ' + fica);
    assert.strictEqual(S.mascararTexto(fica), fica, 'idem no log: ' + fica);
  }

  /* a mensagem de erro de rede: o valor do parâmetro que é chave some pelo NOME dele (seja qual for o valor); o resto fica */
  assert.strictEqual(S.limparMensagemDeRede('request to https://s.onrender.com/amb/interno/etiqueta?rapido=1&k=qualquerCoisa&order_sn=2512ABC failed, reason: socket hang up'),
    'request to https://s.onrender.com/amb/interno/etiqueta?rapido=1&k=*** failed, reason: socket hang up'.replace('&k=***', '&k=***&order_sn=2512ABC'), 'k= coberto, o pedido continua pra diagnóstico');
  assert.strictEqual(S.limparMensagemDeRede('invalid json response body at https://x/y?token=1234&apikey=7654321&sign=abc&pagina=2 reason: Unexpected token <'), 'invalid json response body at https://x/y?token=***&apikey=***&sign=***&pagina=2 reason: Unexpected token <');
  assert.strictEqual(S.limparMensagemDeRede('request to https://api.telegram.org/bot' + ADMIN + '/sendMessage failed'), 'request to https://api.telegram.org/bot' + '*'.repeat(21) + '/sendMessage failed', 'o valor conhecido (16+) fora de parâmetro também não nasce na mensagem');
  assert.strictEqual(S.limparMensagemDeRede('network timeout at: https://x/y?pagina=2&limite=100'), 'network timeout at: https://x/y?pagina=2&limite=100', 'mensagem sem chave nasce igual');
  assert.strictEqual(S.limparMensagemDeRede(undefined), undefined);
}

/* ── 5) a resposta HTTP de verdade ── */
async function comServidor(manipulador, fn) {
  const srv = http.createServer((req, res) => { S.protegerResposta(res, req); manipulador(req, res); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const porta = srv.address().port;
  const pedir = (caminho, headers) => new Promise((ok, erro) => {
    http.get({ host: '127.0.0.1', port: porta, path: caminho, agent: false, headers: headers || {} }, (r) => { const p = []; r.on('data', (d) => p.push(d)); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, corpo: Buffer.concat(p) })); r.on('error', erro); }).on('error', erro);
  });
  try { return await fn(pedir); } finally { await new Promise((ok) => srv.close(ok)); }
}
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'segredos-'));
  fs.mkdirSync(path.join(dir, 'amb'));
  fs.writeFileSync(path.join(dir, 'amb', 'bling-tokens.json'), JSON.stringify({ access_token: 'tokenDoArquivoAMB_001', refresh_token: 'refreshDoArquivoAMB_001', expira_em: 1 }));
  fs.writeFileSync(path.join(dir, '_tiktok_token_amb.json'), JSON.stringify({ accessToken: 'tiktokDoArquivo_002', dentro: { shop_cipher: 'cipherDoArquivo_003' } }));
  fs.writeFileSync(path.join(dir, 'pedidos.json'), JSON.stringify({ access_token: 'naoEhArquivoDeToken_004' }));
  fs.writeFileSync(path.join(dir, 'amb', 'quebrado-token.json'), '{ cortado');
  fs.mkdirSync(path.join(dir, 'fundo', 'demais'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'fundo', 'demais', 'x-tokens.json'), JSON.stringify({ access_token: 'fundoDemaisNaoLe_005' }));
  const r0 = instalarDoZero(ENV, { pastasDeToken: [{ pasta: dir, fundo: 1 }, { pasta: path.join(dir, 'nao-existe'), fundo: 0 }] });
  /* ── 7) os arquivos de token ── */
  assert.strictEqual(r0.arquivos, 2, 'lidos: os 2 .json com token/cookie no nome, até 1 pasta abaixo (o cortado, o sem nome de token e o fundo demais ficam de fora): ' + r0.arquivos);
  assert.strictEqual(r0.de_arquivo, 4, 'valores dos arquivos: ' + r0.de_arquivo);
  assert.strictEqual(S.mascararTexto('t=tokenDoArquivoAMB_001;r=refreshDoArquivoAMB_001;k=tiktokDoArquivo_002;c=cipherDoArquivo_003;n=naoEhArquivoDeToken_004'), 't=' + '*'.repeat(21) + ';r=' + '*'.repeat(23) + ';k=' + '*'.repeat(19) + ';c=' + '*'.repeat(19) + ';n=naoEhArquivoDeToken_004');
  fs.writeFileSync(path.join(dir, 'amb', 'bling-tokens.json'), JSON.stringify({ access_token: 'tokenRENOVADO_AMB_006' }));
  S.varrerPastas();
  assert.ok(!S.mascararTexto('novo=tokenRENOVADO_AMB_006 velho=tokenDoArquivoAMB_001').match(/RENOVADO|DoArquivoAMB/), 'o token renovado entra na volta seguinte, e o antigo continua coberto');
  assert.ok(S.registrar('valorRegistradoNaMao_007', 'teste') && !S.mascararTexto('x valorRegistradoNaMao_007').includes('NaMao') && !S.registrar('curto', 'teste'), 'registrar(): valor forte entra, fraco não');

  const corpoJson = JSON.stringify({ ok: true, url: '/magalu/nf-full/arquivo?nome=x.zip&k=' + ADMIN, erro: 'request to https://s/amb/interno/x?k=' + encodeURIComponent(SYNC) + ' failed', acento: 'ação — ✓' });
  const limpoJson = JSON.stringify({ ok: true, pedido: '2000020202075236', nome: 'Lixa d’água — grão 120 ✓', valor: 14.9 });
  await comServidor((req, res) => {
    const u = req.url.split('?')[0];
    if (u === '/json') { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(corpoJson) }); return res.end(corpoJson); }
    if (u === '/limpo') { res.setHeader('Content-Type', 'application/json'); res.setHeader('Content-Length', Buffer.byteLength(limpoJson)); return res.end(limpoJson); }
    if (u === '/pedacos') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.write('<a href="/x?k=' + ADMIN + '">a</a>'); res.write(Buffer.from('<b>meio</b>')); return res.end('<i>' + ADMIN + '</i>', 'utf8', () => {}); }
    if (u === '/redireciona') { res.writeHead(302, { Location: '/painel?k=' + ADMIN + '&x=1', 'Cache-Control': 'no-store' }); return res.end(); }
    if (u === '/cabecalho-lista') { res.writeHead(200, 'OK', [['Content-Type', 'text/plain'], ['X-Eco', ADMIN]]); return res.end('ok', () => {}); }
    if (u === '/cabecalho-plano') { res.writeHead(200, ['Content-Type', 'text/plain', 'X-Eco', 'k=' + ADMIN]); return res.end('ok'); }
    if (u === '/cookie') { res.setHeader('Set-Cookie', ['a=1; Path=/', 's=' + ADMIN + '; HttpOnly']); res.setHeader('X-Numero', 7); return res.end('ok'); }
    if (u === '/binario') { res.writeHead(200, { 'Content-Type': 'application/zip' }); return res.end(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from('access_token=ISTO-E-BYTE-DE-ZIP;Bearer abcdefghijklmnopqrstu;' + ADMIN)])); }
    if (u === '/comprimido') { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }); return res.end(Buffer.from('k=' + ADMIN)); }
    if (u === '/token-de-proposito') { S.liberarTokens(res); res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ ok: true, access: 'tokenRENOVADO_AMB_006', access_token: 'tokenRENOVADO_AMB_006', admin: ADMIN })); }
    if (u === '/token-sem-pedir') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ token: 'tokenRENOVADO_AMB_006' })); }
    if (u === '/vazio') { res.writeHead(204); return res.end(); }
    if (u === '/eco') { const k = new URL(req.url, 'http://x').searchParams.get('k'); res.setHeader('Content-Type', 'application/json'); res.setHeader('X-Voce-Pediu', req.url); return res.end(JSON.stringify({ voce_pediu: req.url, link: '/arquivo?nome=a.zip&k=' + encodeURIComponent(k || ''), solta: k, do_header: req.headers['x-admin-key'] || null, interna: req.headers['x-internal-key'] || null, sessao: String(req.headers.authorization || '').replace(/^Bearer /, '') })); }
    if (u.indexOf('/aviso/') === 0) { res.setHeader('Content-Type', 'text/plain'); return res.end('k=' + ADMIN); }
    if (u === '/eco-cab') { const c = new URL(req.url, 'http://x').searchParams.get('c'); res.setHeader('Content-Type', 'text/plain'); return res.end('veio: ' + req.headers[c]); }
    if (u === '/etag') { const b = /sem=1/.test(req.url) ? '{"ok":true}' : JSON.stringify({ k: ADMIN }); res.setHeader('Content-Type', 'application/json'); res.setHeader('ETag', 'W/"resumo-do-corpo-original"'); res.setHeader('Content-MD5', 'bWQ1ZG9jb3Jwbw=='); return res.end(b); }
    if (u === '/etag-em-pedacos') { res.setHeader('Content-Type', 'text/plain'); res.setHeader('ETag', '"resumo"'); res.write('k=' + ADMIN); return res.end(' fim'); }
    if (u.indexOf('/reflete/') === 0) { res.statusCode = 404; res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end('<pre>Cannot GET ' + decodeURIComponent(u) + '</pre>'); }
    if (u === '/estranho') { res.setHeader('Content-Type', 'text/plain'); res.write(new Uint8Array(Buffer.from('k=' + ADMIN + ' '))); return res.end(String(12345)); }
    res.writeHead(404); res.end('nao');
  }, async (pedir) => {
    let r = await pedir('/json?k=' + ADMIN);
    assert.ok(r.status === 200 && !r.corpo.includes(ADMIN) && !r.corpo.includes(encodeURIComponent(SYNC)), 'o JSON saiu com segredo: ' + r.corpo);
    assert.strictEqual(r.corpo.length, Buffer.byteLength(corpoJson), 'o corpo chegou INTEIRO, do tamanho do Content-Length');
    const j = JSON.parse(r.corpo.toString('utf8'));
    assert.ok(j.ok === true && j.acento === 'ação — ✓' && /k=\*{21}$/.test(j.url) && /\?k=\*+ failed$/.test(j.erro), 'continua sendo o mesmo JSON, com asteriscos no lugar: ' + r.corpo);

    r = await pedir('/limpo');
    assert.ok(r.corpo.equals(Buffer.from(limpoJson)), 'resposta sem segredo sai byte a byte igual');

    r = await pedir('/pedacos');
    assert.ok(!r.corpo.includes(ADMIN) && r.corpo.toString() === '<a href="/x?k=' + '*'.repeat(21) + '">a</a><b>meio</b><i>' + '*'.repeat(21) + '</i>', 'write + write + end, cada pedaço coberto: ' + r.corpo);

    r = await pedir('/redireciona');
    assert.ok(r.status === 302 && r.headers.location === '/painel?k=' + '*'.repeat(21) + '&x=1' && r.headers['cache-control'] === 'no-store', 'cabeçalho Location coberto, os outros intactos: ' + r.headers.location);
    r = await pedir('/cabecalho-lista');
    assert.ok(r.status === 200 && r.headers['x-eco'] === '*'.repeat(21) && r.corpo.toString() === 'ok', 'writeHead com lista de pares');
    r = await pedir('/cabecalho-plano');
    assert.ok(r.headers['x-eco'] === 'k=' + '*'.repeat(21), 'writeHead com lista plana');
    r = await pedir('/cookie');
    assert.ok(r.headers['set-cookie'].length === 2 && r.headers['set-cookie'][0] === 'a=1; Path=/' && !r.headers['set-cookie'][1].includes(ADMIN) && r.headers['x-numero'] === '7', 'setHeader com lista e com número');

    r = await pedir('/binario');
    const txt = r.corpo.toString('latin1');
    assert.ok(!txt.includes(ADMIN) && txt.includes('access_token=ISTO-E-BYTE-DE-ZIP') && txt.includes('Bearer abcdefghijklmnopqrstu') && r.corpo[0] === 0x50, 'binário: só o valor exato sai coberto — as regras de campo não leem byte de ZIP');
    r = await pedir('/comprimido');
    assert.ok(r.corpo.toString() === 'k=' + ADMIN, 'conteúdo marcado como comprimido não é tocado (não dá pra ler por dentro)');

    r = await pedir('/token-de-proposito');
    const jt = JSON.parse(r.corpo.toString());
    assert.ok(jt.access === 'tokenRENOVADO_AMB_006' && jt.access_token === 'tokenRENOVADO_AMB_006', 'a rota que entrega token de propósito entrega: ' + r.corpo);
    assert.ok(!r.corpo.includes(ADMIN), '…mas nem ela entrega valor de variável (a ADMIN_KEY)');
    r = await pedir('/token-sem-pedir');
    assert.ok(!r.corpo.includes('tokenRENOVADO'), 'sem a liberação, o token do disco não sai nem em campo com outro nome: ' + r.corpo);

    r = await pedir('/vazio'); assert.strictEqual(r.status, 204);

    /* a chave que a REQUISIÇÃO trouxe não volta — seja a certa, a errada ou um palpite (não olha segredo nenhum) */
    for (const chave of ['palpiteQualquer-123', 'Chave#Curta1 +x', ADMIN]) {
      r = await pedir('/eco?a=1&k=' + encodeURIComponent(chave) + '&q=outroValor-456');
      const txt = r.corpo.toString('utf8');
      assert.ok(!txt.includes(chave) && !txt.includes(encodeURIComponent(chave)) && !String(r.headers['x-voce-pediu']).includes(encodeURIComponent(chave)), 'a chave que veio em ?k= voltou na resposta (' + chave.slice(0, 5) + '…): ' + txt + ' | ' + r.headers['x-voce-pediu']);
      const j2 = JSON.parse(txt);
      assert.ok(/^\/eco\?a=1&k=\*+&q=outroValor-456$/.test(j2.voce_pediu) && /^\/arquivo\?nome=a\.zip&k=\*+$/.test(j2.link) && /^\*+$/.test(j2.solta), 'coberta onde aparece (na URL repetida, no link montado e solta); o resto igual: ' + txt);
    }
    /* a chave codificada de outro jeito por quem chamou (%76 = v, %21 = !): a forma CRUA, como veio na URL, também não volta */
    r = await pedir('/eco?k=Cha%76e%21Curta1');
    { const j4 = JSON.parse(r.corpo.toString('utf8'));
      assert.ok(j4.voce_pediu === '/eco?k=' + '*'.repeat(16) && /^\*{12}$/.test(j4.solta) && j4.link === '/arquivo?nome=a.zip&k=' + '*'.repeat(12) && r.headers['x-voce-pediu'] === '/eco?k=' + '*'.repeat(16), 'a forma crua (como veio) e a decodificada: ' + r.corpo + ' | ' + r.headers['x-voce-pediu']); }
    r = await pedir('/eco?key=' + encodeURIComponent('vindaEmKey-0001'), { 'x-admin-key': 'vindaNoHeader-789', 'x-internal-key': 'internaNoHeader-55', Authorization: 'Bearer sessaoDoUsuario-123456' });
    { const j3 = JSON.parse(r.corpo.toString('utf8'));
      assert.ok(/^\*+$/.test(j3.do_header) && /^\*+$/.test(j3.interna) && /^\/eco\?key=\*+$/.test(j3.voce_pediu), 'x-admin-key, x-internal-key e ?key= também são lugar de chave: ' + r.corpo);
      assert.strictEqual(j3.sessao, 'sessaoDoUsuario-123456', 'o token de SESSÃO (Authorization) não é chave de serviço: a tela que devolve a própria sessão continua funcionando'); }
    r = await pedir('/eco?q=naoSouChave-12345&pagina=k=naoSouChave-12345');
    assert.ok(JSON.parse(r.corpo.toString('utf8')).voce_pediu === '/eco?q=naoSouChave-12345&pagina=k=naoSouChave-12345', 'parâmetro que não é chave volta como veio: ' + r.corpo);
    /* o teto: requisição de verdade traz UMA chave — só as 4 primeiras de uma URL são procuradas na resposta */
    r = await pedir('/eco?' + [1, 2, 3, 4, 5, 6].map((n) => 'k=chaveNumero-000' + n).join('&'));
    { const vp = JSON.parse(r.corpo.toString('utf8')).voce_pediu;
      assert.ok(/^\/eco\?(k=\*{16}&){4}k=chaveNumero-0005&k=chaveNumero-0006$/.test(vp), 'as 4 primeiras cobertas, as outras não (sem o teto, mil chaves na URL = mil varreduras da resposta): ' + vp); }
    /* os outros cabeçalhos que são chave nestes serviços */
    for (const cab of ['x-ritmo-key', 'x-toolbox-key', 'x-mm-key', 'x-admin-token', 'x-token-leitura', 'x-api-key']) {
      const srvEco = await pedir('/eco-cab?c=' + cab, { [cab]: 'chaveNoCabecalho-77' });
      assert.strictEqual(srvEco.corpo.toString('utf8'), 'veio: ' + '*'.repeat(19), cab + ' é lugar de chave: ' + srvEco.corpo);
    }
    r = await pedir('/eco-cab?c=x-session-token', { 'x-session-token': 'sessaoDoGalpao-1234' });
    assert.strictEqual(r.corpo.toString('utf8'), 'veio: sessaoDoGalpao-1234', 'x-session-token é sessão, não chave de serviço: volta como veio');

    /* a resposta que teve algo coberto não leva o resumo (ETag, Content-MD5) do conteúdo ORIGINAL; a que não teve, leva */
    r = await pedir('/etag');
    assert.ok(!r.corpo.includes(ADMIN) && r.headers.etag === undefined && r.headers['content-md5'] === undefined, 'coberta: sem ETag nem Content-MD5 do texto com o segredo: ' + JSON.stringify(r.headers));
    r = await pedir('/etag?sem=1');
    assert.ok(r.headers.etag === 'W/"resumo-do-corpo-original"' && r.headers['content-md5'] === 'bWQ1ZG9jb3Jwbw==', 'sem nada coberto: o ETag e o Content-MD5 ficam: ' + JSON.stringify(r.headers));
    r = await pedir('/etag-em-pedacos');
    assert.ok(r.corpo.toString() === 'k=' + '*'.repeat(21) + ' fim' && r.headers.etag === undefined, 'coberta no write(): o ETag sai antes dos cabeçalhos irem: ' + JSON.stringify(r.headers));

    /* o aviso tem teto por minuto (o caminho entra no aviso, e quem pede escolhe o caminho): 80 rotas diferentes vazando
       de uma vez continuam TODAS cobertas, mas o log não recebe 80 linhas */
    for (let n = 0; n < 80; n++) { const ra = await pedir('/aviso/' + n); assert.strictEqual(ra.corpo.toString(), 'k=' + '*'.repeat(21), 'a resposta ' + n + ' continua coberta, com ou sem aviso'); }
    { const linhas = avisos.filter((l) => l.includes('GET /aviso/')).length;
      assert.ok(linhas >= 1 && linhas <= 60, 'o aviso tem teto de 30 por minuto (80 pedidos pegam no máximo dois minutos): ' + linhas); }

    r = await pedir('/eco?k=curta1');
    assert.ok(JSON.parse(r.corpo.toString('utf8')).solta === 'curta1', 'valor curto demais (acertaria texto legítimo da página) não é trocado');

    /* o 404 que repete o caminho: palpite de senha de usuário / chave curta volta IGUAL pro certo e pro errado (sem oráculo) */
    for (const palpite of ['Senha#Forte2026', 'SenhaBemComprida#2026', 'Senh@DoEmail9', 'palpiteErrado#2026', ADMIN.slice(0, 12), 'apikey=' + ADMIN.slice(0, 7)]) {
      r = await pedir('/reflete/' + encodeURIComponent(palpite));
      assert.strictEqual(r.corpo.toString('utf8'), '<pre>Cannot GET /reflete/' + palpite + '</pre>', 'o palpite refletido não pode mudar a resposta: ' + palpite);
    }
    r = await pedir('/reflete/' + encodeURIComponent(ADMIN));
    assert.strictEqual(r.corpo.toString('utf8'), '<pre>Cannot GET /reflete/' + '*'.repeat(21) + '</pre>', 'a chave INTEIRA de 16+ colada no caminho por engano sai coberta (confirmar exige já ter a chave toda)');
    r = await pedir('/estranho');
    assert.ok(r.corpo.toString() === 'k=' + '*'.repeat(21) + ' 12345', 'Uint8Array e texto curto: ' + r.corpo);
  });
  const res1 = S.resumo();
  assert.ok(res1.mascaradas.respostas >= 8 && res1.mascaradas.falhas === 0, 'contou as trocas e não falhou nenhuma vez: ' + JSON.stringify(res1.mascaradas));
  /* o rastro: cada rota que ia vazar é dita UMA vez (por hora), com o caminho sem o `?…` e o NOME do que ia sair */
  assert.ok(avisos.some((l) => /⚠ GET \/json ia devolver ADMIN_KEY, GBO_SHOPEE_SYNC_KEY — troquei/.test(l)), 'aviso do /json: ' + avisos.join(''));
  assert.ok(avisos.some((l) => /⚠ GET \/redireciona ia devolver ADMIN_KEY \(no cabeçalho\) — troquei/.test(l)), 'aviso do cabeçalho');
  assert.ok(avisos.some((l) => /⚠ GET \/token-sem-pedir ia devolver amb\/bling-tokens\.json › access_token — troquei/.test(l)), 'aviso do token do disco diz o arquivo e o campo');
  assert.ok(!avisos.join('').includes(ADMIN) && !avisos.join('').includes('tokenRENOVADO'), 'o aviso nunca leva o valor');
  assert.strictEqual(avisos.filter((l) => l.includes('GET /pedacos ia devolver ADMIN_KEY —')).length, 1, 'a mesma rota com o mesmo segredo avisa uma vez só: ' + avisos.filter((l) => l.includes('/pedacos')).join(''));

  /* ── 4b) o erro de rede de verdade (node-fetch), onde ele existe: a mensagem já NASCE sem a chave ── */
  let nodeFetch = null;
  try { nodeFetch = require('node-fetch'); } catch (e) { /* serviço sem node-fetch (usa o fetch do Node, que não escreve a URL no erro) */ }
  if (nodeFetch) {
    const url = 'http://127.0.0.1:1/amb/interno/etiqueta?rapido=1&k=' + encodeURIComponent(SYNC) + '&order_sn=2512ABC&key=curta1A&apikey=7654321';
    const e1 = await nodeFetch(url, { timeout: 5000 }).then(() => null, (e) => e);
    assert.ok(e1 && e1.name === 'FetchError' && e1.type === 'system' && e1.code === 'ECONNREFUSED', 'o erro continua sendo o FetchError de sempre (nome, tipo, código): ' + (e1 && e1.name + ' ' + e1.type + ' ' + e1.code));
    assert.ok(e1.message.indexOf('request to http://127.0.0.1:1/amb/interno/etiqueta?rapido=1&k=***&order_sn=2512ABC&key=***&apikey=*** failed, reason: ') === 0, 'a mensagem nasce sem o valor das chaves (pelo NOME do parâmetro: a conhecida, a curta e a de número), com o resto pra diagnóstico: ' + e1.message);
    for (const corte of [60, 80, 100, 120]) assert.ok(!/k=[^*&]/.test(e1.message.slice(0, corte)) && !e1.message.slice(0, corte).includes('sync'), 'fatiada em ' + corte + ', a mensagem não tem começo de chave: ' + e1.message.slice(0, corte));
    assert.ok(!String(e1.stack).includes('curta1A') && !String(e1.stack).includes(encodeURIComponent(SYNC)) && /^FetchError: request to http/.test(String(e1.stack)), 'a pilha do erro também nasce limpa: ' + String(e1.stack).split('\n')[0]);
    assert.ok(Object.keys(e1).includes('message') && JSON.parse(JSON.stringify(e1)).message === e1.message, 'a mensagem continua sendo propriedade comum do erro (quem serializa o erro vê a mesma coisa)');
    e1.message = 'trocada por quem tratou'; assert.strictEqual(e1.message, 'trocada por quem tratou', 'e quem trata o erro ainda pode trocar a mensagem');
    /* o corpo que não é JSON (a página de erro do provedor durante um deploy): a mensagem também leva a URL */
    const srvJson = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<html>502 Bad Gateway</html>'); });
    await new Promise((ok) => srvJson.listen(0, '127.0.0.1', ok));
    try {
      const base = 'http://127.0.0.1:' + srvJson.address().port + '/magalu/pedidos-do-dia?empresa=amb&k=';
      const resp = await nodeFetch(base + ADMIN + '&desde=2026-12-01');
      const e2 = await resp.json().then(() => null, (e) => e);
      assert.ok(e2 && e2.type === 'invalid-json' && e2.message.indexOf('invalid json response body at ' + base + '***&desde=2026-12-01 reason: ') === 0, 'erro de leitura do corpo: ' + (e2 && e2.message));
    } finally { await new Promise((ok) => srvJson.close(ok)); }
    /* a chave no CAMINHO (o bot do Telegram): o valor conhecido de 16+ */
    const e3 = await nodeFetch('http://127.0.0.1:1/bot' + ADMIN + '/sendMessage', { timeout: 5000 }).then(() => null, (e) => e);
    assert.ok(e3 && !e3.message.includes(ADMIN) && e3.message.includes('/bot' + '*'.repeat(21) + '/sendMessage'), 'chave no caminho da URL: ' + (e3 && e3.message));
  }

  /* nada aqui dentro derruba uma resposta: pedaço de tipo que não é texto nem Buffer passa como veio */
  { const falso = { setHeader() {}, writeHead() {}, write(c) { this.w = c; return true; }, end(c) { this.e = c; } };
    S.protegerResposta(falso, { method: 'GET', url: '/x?k=1' });
    const obj = { nao: 'sou texto' };
    falso.write(obj); falso.end(undefined);
    assert.ok(falso.w === obj && falso.e === undefined, 'pedaço que não é texto/Buffer passa intacto');
    assert.strictEqual(S.protegerResposta(falso, {}), falso, 'proteger duas vezes não empilha'); }

  /* ── 8) desligado ── */
  { const r = instalarDoZero(Object.assign({ SEGREDOS_SAIDA: 'desligado' }, ENV));
    assert.strictEqual(r.ativo, false);
    assert.strictEqual(S.mascararTexto('k=' + ADMIN), 'k=' + ADMIN, 'desligado: sai como está');
    await comServidor((req, res) => { res.end('k=' + ADMIN + ' ' + req.url); }, async (pedir) => { assert.strictEqual((await pedir('/x?k=' + ADMIN)).corpo.toString(), 'k=' + ADMIN + ' /x?k=' + ADMIN); });
    assert.strictEqual(S.limparMensagemDeRede('request to https://s/x?k=' + ADMIN + ' failed'), 'request to https://s/x?k=' + ADMIN + ' failed', 'desligado: a mensagem de erro de rede nasce como sempre nasceu');
    if (nodeFetch) { const e4 = await nodeFetch('http://127.0.0.1:1/x?k=' + ADMIN, { timeout: 5000 }).then(() => null, (e) => e); assert.ok(e4 && e4.message.includes('k=' + ADMIN), 'desligado: o erro do node-fetch também'); } }

  /* ── 6) o log do processo: noutro processo, pra ler o que saiu de verdade no stdout e no stderr ── */
  const filho = spawnSync(process.execPath, ['-e', `
    const S = require(${JSON.stringify(path.join(__dirname, '..', 'modules', 'saida-sem-segredo.js'))});
    S.instalar({ intervaloMs: 3600000 });
    console.log('[A] request to https://s/x?k=' + process.env.ADMIN_KEY + ' failed');
    console.error('[B] erro:', { config: { headers: { Authorization: 'Bearer ' + process.env.DINAMICO }, url: 'https://p/a?access_token=' + process.env.DINAMICO } });
    process.stdout.write(Buffer.from('[C] ' + process.env.ADMIN_KEY + '\\n'));
    console.log('[D] linha sem segredo nenhum — ação');
    const res = { setHeader() {}, writeHead() {}, write() {}, end() {} };
    S.protegerResposta(res, { method: 'GET', url: '/rota/que/vaza?k=' + process.env.ADMIN_KEY });
    res.end('{"k":"' + process.env.ADMIN_KEY + '"}');
    const res2 = { setHeader() {}, writeHead() {}, write() {}, end() {} };
    S.protegerResposta(res2, { method: 'GET', url: '/' + process.env.ADMIN_KEY + '/colada-no-caminho' });
    res2.end('Cannot GET /' + process.env.ADMIN_KEY);
  `], { encoding: 'utf8', env: { PATH: process.env.PATH, ADMIN_KEY: ADMIN, DINAMICO: 'tokenQueNinguemRegistrou99', FRACA_KEY: 'girassol' } });
  const saiu = filho.stdout + '\n' + filho.stderr;
  assert.strictEqual(filho.status, 0, 'o processo do log falhou: ' + saiu);
  assert.ok(!saiu.includes(ADMIN) && !saiu.includes('tokenQueNinguemRegistrou99'), 'segredo no log: ' + saiu);
  assert.ok(/\[A\] request to https:\/\/s\/x\?k=\*{21} failed/.test(filho.stdout) && /\[C\] \*{21}/.test(filho.stdout) && filho.stdout.includes('[D] linha sem segredo nenhum — ação'), 'stdout coberto, e a linha limpa igual: ' + filho.stdout);
  assert.ok(/\[B\] erro:/.test(filho.stderr) && /Bearer \*+/.test(filho.stderr) && /access_token=\*+/.test(filho.stderr), 'stderr coberto (objeto de erro com cabeçalho e URL): ' + filho.stderr);
  assert.ok(/\[segredos\] saída protegida: 1 valor/.test(filho.stdout), 'o boot diz quantos valores protege: ' + filho.stdout);
  assert.ok(/\[segredos\] ⚠ curto ou simples demais[^\n]*FRACA_KEY/.test(saiu) && !saiu.includes('girassol'), 'a variável fraca é dita pelo NOME, nunca pelo valor');
  assert.ok(/\[segredos\] ⚠ GET \/rota\/que\/vaza ia devolver ADMIN_KEY — troquei por asteriscos/.test(filho.stderr), 'a troca numa resposta deixa o rastro: a rota (sem o ?…) e o NOME da variável: ' + filho.stderr);
  assert.ok(/\[segredos\] ⚠ GET \/\*{21}\/colada-no-caminho ia devolver ADMIN_KEY/.test(filho.stderr), 'a chave colada no CAMINHO da requisição não sai no próprio aviso: ' + filho.stderr);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('ok — nenhum segredo sai: valor de variável (em URL, JSON, HTML), token do disco, campo de token, Bearer/Basic e a chave que a requisição trouxe — em resposta (corpo e cabeçalho, mesmo tamanho), sem oráculo de palpite; tudo isso e as senhas de usuário no log; a mensagem de erro de rede' + (nodeFetch ? '' : ' (sem node-fetch aqui)') + ' nasce sem chave; o resto passa intacto');
})().catch((e) => { console.error('FALHOU:', e && (e.stack || e.message)); process.exit(1); });
