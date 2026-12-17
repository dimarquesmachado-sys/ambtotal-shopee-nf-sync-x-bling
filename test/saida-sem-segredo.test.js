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
   4) a chave CORTADA no meio de uma URL (o `.slice()` de quem montou a mensagem de erro);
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
  GIRABKP_OPERADORES: 'ana:Senha#Forte2026, ze:1234 ,bia:outraSenha77', FRAGIL_USUARIOS_GOOD: 'leo:SenhaDoLeo#1', ADMIN_USER: 'diego-admin-2026',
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
  for (const n of ['SHOPEE_KEY_VENCE', 'TOKEN_FILE', 'ML_TOKEN_FILE', 'TIKTOK_APP_KEY', 'BLING_CLIENT_ID', 'AMB_SYNC_SHOPEE_PARTNER_ID', 'SHOPEE_LOJA_KEY', 'TOKEN_POLITICA_AMB_ML', 'ML_TOKEN_TTL_MIN', 'PASSO_ATUAL', 'COMPASSO', 'SUPABASE_URL', 'ADMIN_USER', 'PORT', 'TZ'])
    assert.ok(!S.ehNomeDeSegredo(n), n + ' NÃO é segredo (só parece, ou nem isso)');
  for (const v of ['Abc123-x', 'abcdefgh1', 'abcdefghijklmnop', 'Senha#Forte2026']) assert.ok(S.forte(v), JSON.stringify(v) + ' dá pra proteger');
  for (const v of ['', 'abc', 'girassol', 'ABCDEFGHIJ', '1234567890', '2026-12-31', '12345678901234567890', 'true']) assert.ok(!S.forte(v), JSON.stringify(v) + ' NÃO dá pra trocar na saída (acertaria dado legítimo)');

  const r = instalarDoZero(ENV);
  assert.strictEqual(r.ativo, true);
  assert.deepStrictEqual(r.fracas, ['FRACA_KEY'], 'só a variável com cara de senha e valor fraco é dita pelo nome (liga/desliga e número não): ' + r.fracas);
  /* ADMIN, SYNC, client secret, senha do email, cookie, 3 senhas fortes de usuário (ana, bia, leo), e a chave privada nas duas formas */
  assert.strictEqual(r.valores, 10, 'valores protegidos: ' + r.valores);
}

/* ── 2) o valor, em todas as formas; do mesmo tamanho; e o que não é segredo intacto ── */
{
  instalarDoZero(ENV);
  const limpo = '{"pedido":"2000020202075236","vence":"2026-12-31","app":"6abcdefghij123","cid":"clientid0123456789abcdef","arq":"/data/tokens-da-girassol.json","dica":"use /x?id=1&k=SUA_ADMIN_KEY","ze":"1234","fraca":"girassol","pin":"1234567890","adm":"diego-admin-2026","passo":"terceiro-passo-9"}';
  assert.strictEqual(S.mascararTexto(limpo), limpo, 'o que não é segredo (data, app key, client id, caminho, o exemplo, senha fraca, número) passa INTACTO');
  const formas = [ADMIN, SYNC, encodeURIComponent(SYNC), JSON.stringify(SYNC).slice(1, -1), SYNC.replace(/&/g, '&amp;').replace(/"/g, '&quot;'), 'segredoDoCliente0001', 'Senh@DoEmail9', 'PHPSESSID=abcdef0123456789; outro=1', 'Senha#Forte2026', 'outraSenha77', 'SenhaDoLeo#1'];
  for (const f of formas) {
    const antes = 'antes [' + f + '] depois — ação';
    const depois = S.mascararTexto(antes);
    assert.ok(!depois.includes(f), 'a forma ' + JSON.stringify(f.slice(0, 6) + '…') + ' saiu inteira');
    assert.strictEqual(depois, 'antes [' + '*'.repeat(Buffer.byteLength(f)) + '] depois — ação', 'troca por asteriscos do mesmo tamanho, sem mexer no resto');
    assert.strictEqual(Buffer.byteLength(depois), Buffer.byteLength(antes), 'o tamanho em bytes não muda (o Content-Length já calculado continua valendo)');
  }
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

/* ── 4) a chave cortada no meio da URL ── */
{
  instalarDoZero(ENV);
  const cortes = [
    'Shopee (request to https://s.onrender.com/girassol/interno/cancelados?dias=1&k=' + encodeURIComponent(SYNC).slice(0, 12) + ') — vale o que veio do Bling',
    '[VENDAS-SYNC] fase shopee_direto falhou: request to https://s/x?horas=168&k=' + ADMIN.slice(0, 9),
    '{"erro":"request to https://api.x/y?key=' + ADMIN.slice(0, 5) + '"}',
    'https://api.callmebot.com/whatsapp.php?phone=1&apikey=' + ADMIN.slice(0, 7) + '&text=oi',
  ];
  for (const c of cortes) {
    const d = S.mascararTexto(c);
    assert.ok(/[?&](k|key|apikey)=\*{3,}(\)|"|&|$)/.test(d), 'o começo da chave, cortado numa URL, tinha que ser coberto: ' + d);
    assert.strictEqual(d.length, c.length);
  }
  for (const fica of ['/embarcar/status?empresa=amb&k=SUA_ADMIN_KEY', '/x?k=ab', '/x?pack=' + ADMIN.slice(0, 4), '/x?k=outraCoisaQualquer'])
    assert.strictEqual(S.mascararTexto(fica), fica, 'isto não é começo de chave nenhuma e fica: ' + fica);
}

/* ── 5) a resposta HTTP de verdade ── */
async function comServidor(manipulador, fn) {
  const srv = http.createServer((req, res) => { S.protegerResposta(res, req); manipulador(req, res); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const porta = srv.address().port;
  const pedir = (caminho) => new Promise((ok, erro) => {
    http.get({ host: '127.0.0.1', port: porta, path: caminho, agent: false }, (r) => { const p = []; r.on('data', (d) => p.push(d)); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, corpo: Buffer.concat(p) })); r.on('error', erro); }).on('error', erro);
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
    await comServidor((req, res) => { res.end('k=' + ADMIN); }, async (pedir) => { assert.strictEqual((await pedir('/x')).corpo.toString(), 'k=' + ADMIN); }); }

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
  console.log('ok — nenhum segredo sai: valor de variável (em URL, JSON, HTML), senha de usuário, token do disco, campo de token, Bearer/Basic, chave cortada em URL — em resposta (corpo e cabeçalho, mesmo tamanho) e em log; o resto passa intacto');
})().catch((e) => { console.error('FALHOU:', e && (e.stack || e.message)); process.exit(1); });
