'use strict';
/* 17/12/2026 — O SERVIDOR DE VERDADE NÃO DEVOLVE SEGREDO. O dono colou numa conversa o JSON de uma rota de estado e a
   ADMIN_KEY dele estava lá dentro ("Tem q ajustar essas configuracoes pra NUNCA LIBERAR A SENHA ADMIN KEY em nenhum
   acesso, teste, sonda, etc" … "Jamais pode entregar a admin key ou outras senhas"). Neste serviço a sonda do mesmo dia
   achou mais: o TOKEN DA SHOPEE — que vai na URL de toda chamada — saindo em 52 rotas e no log a cada erro de rede.

   Sobe o server.js inteiro, com SENTINELAS no lugar das senhas (ADMIN_KEY, INTERNAL_KEY, a Partner Key, o client secret
   do Bling, os tokens da Shopee e do Bling no disco) e a rede cortada (test/_sem-rede.js: nada de fora é tocado), e chama
   as rotas com a chave. Nenhuma sentinela — nem o COMEÇO de uma — pode aparecer em corpo, cabeçalho ou log.

   DUAS VOLTAS:
   A) como roda em produção (a rede da saída ligada — modules/saida-sem-segredo.js);
   B) com a rede DESLIGADA (SEGREDOS_SAIDA=desligado): o conserto NA ORIGEM se sustenta sozinho — o estado da extensão (o
      link do ZIP sem a chave), o painel do Full (sem a chave escrita na página), o /debug-env (sem o tamanho dos segredos)
      e o erro de rede da Shopee (a URL sem o token e sem a assinatura).

   Marcador estável: [SEGREDO-NA-SAIDA]. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');

const RAIZ = path.join(__dirname, '..');
const MARCA = 'S3NT-';
const S = { admin: 'S3NT-adminKey-9001x', interna: 'S3NT-internaKey-9002x', partner: 'S3NT-partnerKey-9003x', blingSegredo: 'S3NT-blingSecret-9004x',
  shopeeAcesso: 'S3NT-shopee-acesso-0001', shopeeRefresh: 'S3NT-shopee-refresh-0002', blingAcesso: 'S3NT-bling-acesso-0003', blingRefresh: 'S3NT-bling-refresh-0004' };
const LOTE = 'amb-saida-v1797000000000-abc123.zip';

function semear(dir) {
  fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'fbs-nf'), { recursive: true });
  const fut = Date.now() + 4 * 3600e3;
  fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: S.shopeeAcesso, refresh_token: S.shopeeRefresh, shop_id: '111222', expires_at: fut }));
  fs.writeFileSync(path.join(dir, 'amb', 'tokens-bling.json'), JSON.stringify({ access_token: S.blingAcesso, refresh_token: S.blingRefresh, expires_at: fut }));
  /* um lote do Shopee Full com 1 nota de saída NOVA: é o que faz o estado devolver o link do ZIP */
  const chave = '35261212345678000199550010000000011123456780';
  const z = new AdmZip();
  z.addFile('NFe' + chave + '.xml', Buffer.from('<NFe><infNFe Id="NFe' + chave + '"><ide><tpNF>1</tpNF></ide><emit><CNPJ>12345678000199</CNPJ></emit></infNFe></NFe>'));
  fs.writeFileSync(path.join(dir, 'fbs-nf', LOTE), z.toBuffer());
}
/* o disco de PRODUÇÃO tem estado gravado ANTES do conserto: a última rodada do Full guardada com o erro de rede inteiro — a
   URL com o token. O estado da extensão devolve esse texto; só a rede da saída cobre o que já está no disco (volta A). */
function semearRodadaAntiga(dir) {
  const urlVelha = 'request to https://partner.shopeemobile.com/api/v2/order/generate_fbs_invoices?partner_id=1001&timestamp=1&access_token=' + S.shopeeAcesso + '&shop_id=111222&sign=abcdef0123 failed, reason: socket hang up';
  fs.writeFileSync(path.join(dir, 'fbs-nf', '_rodada-amb.json'), JSON.stringify({ estado: 'falha', em: new Date().toISOString(), faltantes: { gerar: [{ tipo: 4, erro: urlVelha }], tarefas_erro: [{ request_id: 1, erro: urlVelha }] } }));
}
function pedir(porta, caminho, headers) {
  return new Promise((ok) => {
    const rq = http.request({ host: '127.0.0.1', port: porta, path: caminho, method: 'GET', headers: headers || {}, agent: false }, (r) => {
      const p = []; r.on('data', (c) => p.push(c)); r.on('end', () => ok({ st: r.statusCode, h: r.headers, b: Buffer.concat(p).toString('utf8') }));
    });
    rq.on('error', (e) => ok({ st: 0, h: {}, b: 'erro: ' + e.message })); rq.setTimeout(60000, () => { rq.destroy(); }); rq.end();
  });
}
function semSentinela(r, onde) {
  const tudo = r.b + '\n' + JSON.stringify(r.h);
  const i = tudo.indexOf(MARCA);
  assert.ok(i < 0, '[SEGREDO-NA-SAIDA] ' + onde + ' devolveu um segredo: …' + tudo.slice(Math.max(0, i - 160), i).replace(/\s+/g, ' ') + '«aqui»');
}
async function volta(nome, extraEnv, fn, antes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'segredos-shopee-'));
  semear(dir);
  if (antes) antes(dir);
  const porta = await new Promise((res) => { const sv = net.createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => res(p)); }); });
  /* do zero: nada do ambiente de quem roda o teste entra no servidor */
  const env = Object.assign({ PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TZ: 'America/Sao_Paulo', PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir,
    ADMIN_KEY: S.admin, INTERNAL_KEY: S.interna, AMB_SYNC_BLING_CLIENT_ID: 'cid-amb', AMB_SYNC_BLING_CLIENT_SECRET: S.blingSegredo, AMB_SYNC_SHOPEE_PARTNER_ID: '1001', AMB_SYNC_SHOPEE_PARTNER_KEY: S.partner,
    FBS_STATUS_ESPERA_MS: '1', FBS_STATUS_MAX_TENT: '1' }, extraEnv || {});
  let log = '';
  const srv = spawn(process.execPath, ['-r', path.join(__dirname, '_sem-rede.js'), 'server.js'], { cwd: RAIZ, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  try {
    let pronto = false;
    for (let i = 0; i < 80 && !pronto; i++) { await new Promise((ok) => setTimeout(ok, 250)); pronto = (await pedir(porta, '/')).st === 200; }
    assert.ok(pronto, nome + ': o servidor não subiu:\n' + log.slice(-1500).replace(/S3NT-\S*/g, '«SEGREDO»'));
    await fn((c, h) => pedir(porta, c, h), () => log);
    await new Promise((ok) => setTimeout(ok, 800));
  } finally { try { srv.kill('SIGKILL'); } catch (e) {} await new Promise((ok) => setTimeout(ok, 200)); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} }
  return log;
}

const K = '?k=' + encodeURIComponent(S.admin);
const KE = '&k=' + encodeURIComponent(S.admin);
const INT = { 'x-internal-key': S.interna };

/* conferido nas duas voltas: o que foi consertado NA ORIGEM */
async function fontes(get, rotulo) {
  /* 1. o estado da extensão: o link do ZIP vem SEM a chave (o caso do dono, neste serviço) */
  let r = await get('/amb/fbs/ext/estado' + K);
  let j = JSON.parse(r.b);
  assert.ok(r.st === 200 && j.ok && j.precisa === true && j.novas_saida === 1, rotulo + ': o estado tinha que dizer que há 1 nota nova: ' + r.b.slice(0, 300));
  assert.strictEqual(j.url_zip_saida, '/amb/fbs/zip/' + LOTE, rotulo + ': o link do ZIP de saída, sem a chave');
  semSentinela(r, rotulo + ' › /amb/fbs/ext/estado');
  /* …o link, com a chave que a Toolbox põe, baixa; sem a chave, não */
  const z = await get(j.url_zip_saida + K);
  assert.ok(z.st === 200 && /zip/.test(z.h['content-type'] || ''), rotulo + ': o ZIP baixa com a chave posta por quem baixa: ' + z.st);
  assert.ok((await get(j.url_zip_saida)).st >= 400, rotulo + ': sem a chave o ZIP não sai');
  /* a chave também vale pelo header (é assim que os outros serviços chamam) */
  r = await get('/amb/fbs/ext/estado', INT);
  assert.strictEqual(JSON.parse(r.b).url_zip_saida, '/amb/fbs/zip/' + LOTE);
  semSentinela(r, rotulo + ' › /amb/fbs/ext/estado (chave no header)');

  /* 2. o painel do Full: a chave não é escrita na página — o script lê a da barra de endereço */
  r = await get('/amb/fbs/painel' + K);
  assert.ok(r.st === 200 && /text\/html/.test(r.h['content-type'] || '') && r.b.includes('new URLSearchParams(location.search).get("k")') && r.b.includes('LOJA="amb"'), rotulo + ': o painel lê a chave no navegador: ' + r.st);
  assert.ok(!/const K="[^"]/.test(r.b), rotulo + ': o painel ainda escreve a chave na página');
  semSentinela(r, rotulo + ' › /amb/fbs/painel');

  /* 3. /debug-env: diz se a variável existe, sem o tamanho dela */
  r = await get('/debug-env' + K);
  j = JSON.parse(r.b);
  assert.ok(r.st === 200 && j.esperadas.AMB_SYNC._SHOPEE_PARTNER_KEY === 'OK' && j.esperadas.GOOD_SYNC._SHOPEE_PARTNER_KEY === 'AUSENTE/VAZIO' && !/len=/.test(r.b), rotulo + ': /debug-env sem o tamanho: ' + r.b.slice(0, 300));
  semSentinela(r, rotulo + ' › /debug-env');

  /* 4. o erro de rede da Shopee: a URL vai na mensagem SEM o token e SEM a assinatura — pelo fetch com retry (as leituras)
        e pelos fetch diretos (a etiqueta, a lista de pedidos do motor) */
  for (const [rota, h] of [['/amb/interno/pedidos-do-dia?horas=1', INT], ['/amb/interno/cancelados?dias=1', INT], ['/amb/interno/escrow/2612TESTE1', INT],
    ['/amb/interno/anuncio-do-pedido?sn=2612TESTE1', INT], ['/amb/interno/margem-pedidos?order_sns=2612TESTE1', INT], ['/amb/interno/etiqueta?order_sn=2612TESTE1&rapido=1', INT],
    ['/amb/interno/devolucoes?pedido=2612TESTE1', INT], ['/amb/devolucao?order_sn=2612TESTE1' + KE, {}], ['/pendentes' + K, {}], ['/amb/fbs/rodar' + K, {}], ['/amb/fbs/ext/estado' + K, {}], ['/status' + K, {}]]) {
    r = await get(rota, h);
    assert.ok(r.st > 0, rotulo + ': ' + rota.split('?')[0] + ' não respondeu');
    semSentinela(r, rotulo + ' › ' + rota.split('?')[0]);
  }
  r = await get('/amb/interno/pedidos-do-dia?horas=1', INT);
  assert.ok(/partner\.shopeemobile\.com\/api\/v2\/order\/get_order_list\?[^"]*access_token=\*{3}[^"]*sign=\*{3}/.test(r.b), rotulo + ': o erro de rede diz QUAL chamada falhou, com o token e a assinatura trocados por ***: ' + r.b.slice(0, 400).replace(/S3NT-[^\s"&]*/g, '«SEGREDO»'));
}

(async () => {
  /* ── A) como em produção ── */
  const logA = await volta('A', {}, async (get, log) => {
    assert.ok(/\[segredos\] saída protegida: \d+ valor\(es\) de variável e 4 de arquivo de token \(2 arquivo\(s\)\)/.test(log()), 'a rede da saída tinha que subir com o servidor e ler os 2 arquivos de token da AMB: ' + (/\[segredos\][^\n]*/.exec(log()) || ['(sem a linha)'])[0]);
    /* o estado com a rodada ANTIGA do disco (gravada antes do conserto, com o token na URL do erro): a rede da saída cobre */
    const r0 = await get('/amb/fbs/ext/estado' + K);
    const j0 = JSON.parse(r0.b);
    assert.ok(r0.st === 200 && j0.rodada && /access_token=\*+/.test(JSON.stringify(j0.rodada)) && /FALHOU/.test(j0.alerta || ''), 'o estado tinha que trazer a rodada antiga do disco, com o token COBERTO: ' + r0.b.slice(0, 500).replace(/S3NT-[^\s"&]*/g, '«SEGREDO»'));
    semSentinela(r0, 'A › /amb/fbs/ext/estado (rodada antiga do disco)');
    /* a resposta que teve algo coberto não leva o ETag que o Express calcula do corpo ORIGINAL (um resumo do texto com o
       token dentro: dava pra testar palpites contra ele, fora do servidor) */
    assert.strictEqual(r0.h.etag, undefined, 'a resposta coberta saiu com o ETag do conteúdo original: ' + r0.h.etag);
    await fontes(get, 'A');
    /* chave errada e rota que não existe: nada volta do que veio na URL */
    semSentinela(await get('/amb/fbs/ext/estado?k=' + S.admin + 'x'), 'A › chave errada');
    semSentinela(await get('/nao-existe' + K), 'A › 404');
    /* o 404 REPETE o caminho de quem pediu: a chave inteira colada no caminho por engano sai coberta… */
    const r4 = await get('/' + S.admin + '/colada-no-caminho');
    assert.ok(r4.st === 404 && /Cannot GET \/\*{19}\/colada-no-caminho/.test(r4.b), 'o 404 que repete o caminho tinha que sair com a chave coberta: ' + r4.b.slice(0, 300).replace(/S3NT-[^\s"&<]*/g, '«SEGREDO»'));
    /* …e SEM ORÁCULO (Codex, 17/12): o COMEÇO da chave — o palpite de quem está de fora — volta como veio. Se a resposta
       mudasse conforme o palpite acerta ou erra, dava pra descobrir a chave letra por letra. */
    const palpite = '/apikey=' + S.admin.slice(0, 4) + '/' + S.admin.slice(0, 4);
    const r5 = await get(palpite + '?k=' + S.admin.slice(0, 4));
    assert.ok(r5.st === 404 && r5.b.indexOf('Cannot GET ' + palpite + '<') >= 0, 'o começo de uma chave refletido no 404 não pode ser coberto: ' + r5.b.slice(0, 300));
  }, semearRodadaAntiga);
  { const i = logA.indexOf(MARCA);
    assert.ok(i < 0, '[SEGREDO-NA-SAIDA] o log do servidor tem um segredo: …' + logA.slice(Math.max(0, i - 220), i).replace(/\n/g, ' ⏎ ') + '«aqui»'); }
  assert.ok(/\[fetchShopeeComRetry\] tentativa 1\/\d+ falhou: request to https:\/\/partner\.shopeemobile\.com\/[^\n]*access_token=\*+/.test(logA), 'o log tinha que ter o erro de rede da Shopee, com o token coberto');

  /* ── B) a rede desligada: o conserto na ORIGEM se sustenta sozinho (resposta E log) ── */
  const logB = await volta('B', { SEGREDOS_SAIDA: 'desligado' }, async (get, log) => {
    assert.ok(/a proteção da saída está DESLIGADA/.test(log()), 'a volta B roda sem a rede da saída');
    await fontes(get, 'B (sem a rede)');
  });
  { const i = logB.indexOf(MARCA);
    assert.ok(i < 0, '[SEGREDO-NA-SAIDA] sem a rede da saída, o log tem um segredo (a origem ainda escreve a URL com o token): …' + logB.slice(Math.max(0, i - 220), i).replace(/\n/g, ' ⏎ ') + '«aqui»'); }

  console.log('ok — o servidor de verdade não devolve segredo: com a rede da saída, nada sai em resposta nem em log; sem ela, o estado da extensão, o painel do Full, o /debug-env e o erro de rede da Shopee já saem limpos na origem');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', e && (e.stack || e.message)); process.exit(1); });
