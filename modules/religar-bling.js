'use strict';
/* modules/religar-bling.js — 01/01/2027. O login do Bling da Girassol e o da GOOD venceram no mesmo dia ("Refresh token has expired") e os pedidos da Shopee
   pararam. Só o dono autoriza de novo, e a volta era um POST montado à mão (/:loja/setup-bling), com um código que vence em um minuto.

   A tela: GET /religar-bling — pede a chave de admin num campo (GET /religar-bling/lojas, no cabeçalho) e mostra cada loja com a situação do login, o botão que abre a autorização do Bling e um campo pra colar o endereço da página
   que abrir depois. (O Bling volta pro endereço cadastrado no aplicativo, que pode ser qualquer um: a página pode dar erro, o que interessa é o endereço dela.)
   POST /:loja/religar-bling { endereco } — a chave de admin no cabeçalho X-Admin-Key.

   Antes de valer, o login novo é conferido:
     · o endereço é o da loja certa (o `state` que o botão pôs);
     · a conta que autorizou não é a de OUTRA loja daqui: cada empresa tem o navegador dela, e abrir no errado ligaria uma loja na conta da outra. O Bling diz o nome da
       conta em /empresas/me/dados-basicos; sem permissão pra ler isso, a tela avisa que não deu pra conferir e o login vale.
   Recusado, o que estava guardado fica como estava. Nenhuma resposta leva o código nem o login. */
const fs = require('fs'), path = require('path');
const { lojasConfiguradas } = require('./lojas');
const tokenManager = require('./token-manager'), login = require('./login-da-loja'), confirmada = require('./autorizacao-confirmada');

const ESPERA_MS = 20000, AUTORIZAR = 'https://www.bling.com.br/Api/v3/oauth/authorize';
/* como o nome de cada empresa aparece no Bling: serve pra reconhecer a conta de OUTRA loja */
const NOMES = { amb: /amb\s*total/i, girassol: /girassol/i, good: /\bgood\b|gimpo/i };

/* o que a pessoa colou: o endereço inteiro, ou só o código → { code, state } | { erro } */
function lerEndereco(texto) {
  const t = String(texto == null ? '' : texto).trim();
  if (!t) return { erro: 'cole o endereço da página que abriu depois de autorizar' };
  if (/^[\w.~-]{16,}$/.test(t)) return { code: t, state: null };
  let q; try { q = new URL(t).searchParams; } catch (e) { return { erro: 'isso não é um endereço — copie o endereço inteiro, lá de cima do navegador' }; }
  if (q.get('error')) return { erro: 'o Bling não autorizou (' + String(q.get('error_description') || q.get('error')).slice(0, 120) + ')' };
  const code = q.get('code');
  if (!code) return { erro: 'esse endereço não tem o código do Bling — copie o da página que abre DEPOIS de tocar em Autorizar' };
  return { code, state: q.get('state') };
}
/* a conta que autorizou → { nome } | { nome: null } (o Bling não disse) */
async function contaDe(acesso, buscar) {
  try {
    const r = await buscar('https://api.bling.com.br/Api/v3/empresas/me/dados-basicos', { headers: { Authorization: 'Bearer ' + acesso, Accept: 'application/json', 'enable-jwt': '1' }, timeout: 15000 });
    const j = r.ok ? await r.json() : null, n = j && j.data && j.data.nome;
    return { nome: typeof n === 'string' && n.trim() ? n.trim().slice(0, 80) : null };
  } catch (e) { return { nome: null }; }
}
const deOutra = (key, nome) => !!nome && !(NOMES[key] && NOMES[key].test(nome)) && Object.keys(NOMES).some((k) => k !== key && NOMES[k].test(nome));

async function religar(loja, endereco, buscar) {
  const e = lerEndereco(endereco);
  if (e.erro) return { st: 400, corpo: { ok: false, erro: e.erro } };
  /* (a tela acrescenta um número dela depois do ponto: religar-good.a1b2…) */
  if (e.state && e.state.split('.')[0] !== 'religar-' + loja.key) return { st: 400, corpo: { ok: false, erro: 'esse endereço é da autorização de outra loja — toque no 1 da ' + loja.nome + ' e cole o que abrir' } };
  let conta = { nome: null };
  try {
    await tokenManager.setupBlingWithCode(loja, e.code, async (t) => {
      conta = await contaDe(t.access_token, buscar || require('node-fetch'));
      if (deOutra(loja.key, conta.nome)) throw Object.assign(new Error('a conta que autorizou é "' + conta.nome + '", e não a da ' + loja.nome + '. Nada mudou: abra esta tela no navegador em que o Bling da ' + loja.nome + ' está aberto'), { conta: true });
    });
  } catch (err) {
    if (err.conta) return { st: 409, corpo: { ok: false, erro: err.message } };
    const m = String((err && err.message) || err).slice(0, 240);
    return { st: 502, corpo: { ok: false, erro: /invalid_grant|expired|code/i.test(m) ? 'o Bling não aceitou esse código: ele vale um minuto e uma vez só. Toque no 1 de novo e cole logo em seguida (' + m + ')' : m } };
  }
  console.log('[religar-bling] ' + loja.key + ': login do Bling religado' + (conta.nome ? ' (conta ' + conta.nome + ')' : ''));
  return { st: 200, corpo: { ok: true, loja: loja.key, nome: loja.nome, conta: conta.nome } };
}

/* { key, nome, autorizar, situacao: 'ok' | 'caiu' | 'sem_login' | 'nao_sei', detalhe, desde } — sem nenhum pedaço do login.
   01/01/2027, a 2ª volta: o aviso da queda mora na memória e some quando o serviço reinicia, e a tela dizia "ligado" da loja caída. Agora ela prova: o login vencido é
   renovado na hora (a mesma renovação do ciclo, uma por conta). O que não deu pra saber (rede, Bling fora do ar) não é "ligado" nem "desligado" */
async function situacao(loja) {
  const base = { key: loja.key, nome: loja.nome, autorizar: AUTORIZAR + '?response_type=code&client_id=' + encodeURIComponent(loja.bling.clientId) + '&state=religar-' + loja.key, desde: null, detalhe: null };
  let t = null; try { t = tokenManager.loadTokens(loja); } catch (e) { /* ilegível: precisa autorizar */ }
  if (!t || !t.refresh_token) return Object.assign(base, { situacao: 'sem_login' });
  /* o Bling já tinha recusado a renovação: o de acesso guardado pode estar no prazo e não valer mais (Codex, 01/01). Com a queda anotada, a prova é renovar de verdade */
  const queda = () => login.alertas(loja.key).find((x) => x.qual === 'Bling' && x.tipo === 'renovacao');
  let relogio;
  try {
    /* a tela não espera o prazo inteiro da renovação (90 s): ela segue por trás, e a tela diz que não sabe */
    await Promise.race([queda() ? tokenManager.refreshBlingToken(loja) : tokenManager.getValidBlingToken(loja), new Promise((ok, nao) => { relogio = setTimeout(() => nao(new Error('o Bling está demorando — abra a tela de novo em um minuto')), ESPERA_MS); })]);
    return Object.assign(base, { situacao: 'ok' });
  }
  catch (e) {
    const a = queda(), m = String((e && e.message) || e);
    return Object.assign(base, { situacao: /invalid_grant|expired/i.test(m) ? 'caiu' : 'nao_sei', desde: a ? a.desde : null, detalhe: m.slice(0, 240) });
  } finally { clearTimeout(relogio); }
}

/* a chave vem só no cabeçalho. → null (pode) | { st, erro }. Quem erra 5 vezes espera 15 min (o freio da autorização da Shopee) */
const SERVICO = 'girassol-shopee-sync-organizar-envio', ONDE = 'Render → serviço ' + SERVICO + ' → aba Environment → ADMIN_KEY';
function criarPorteira(chaveDe) {
  const freio = confirmada.criarFreio(() => Date.now());
  return (req) => {
    const certa = String(chaveDe() || '').trim(), veio = String(req.headers['x-admin-key'] || '').trim(), ip = confirmada.ipDe(req);
    if (!certa) return { st: 503, erro: 'este serviço está sem a ADMIN_KEY (' + ONDE + ')' };
    if (!veio) return { st: 401, erro: 'digite a chave de admin' };
    const espera = freio.espera(ip);
    if (espera) return { st: 429, erro: 'muitas chaves erradas: espere ' + espera + ' min' };
    if (veio === certa || veio.replace(/ /g, '+') === certa) { freio.acertou(ip); return null; }
    freio.errou(ip);
    return { st: 401, erro: 'essa não é a chave deste serviço (não é a do Mover-Pedidos nem a do Devoluções)' };
  };
}

function rotas(app, o) {
  const barrado = criarPorteira(o.chave);
  /* a página não leva dado nenhum: pede a chave e só então busca as lojas. (Com a chave no endereço, a errada respondia "Not found" e ninguém sabia o que fazer) */
  app.get('/religar-bling', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Frame-Options', 'DENY');
    res.send(fs.readFileSync(path.join(__dirname, 'religar-bling-tela.html'), 'utf8'));
  });
  /* a página que o Bling abre depois de autorizar, quando o aplicativo aponta pra este serviço (o dono viu "Cannot GET /oauth/callback"): passa o endereço dela pra tela de
     religar, na outra aba do mesmo navegador, e a tela religa sozinha. Ela mesma não troca login nenhum: sem a tela aberta, só ensina a copiar */
  app.get('/oauth/callback', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'no-referrer');
    res.send(fs.readFileSync(path.join(__dirname, 'religar-bling-volta.html'), 'utf8'));
  });
  app.get('/religar-bling/lojas', async (req, res) => {
    const n = barrado(req); res.setHeader('Cache-Control', 'no-store');
    if (n) return res.status(n.st).json({ ok: false, erro: n.erro });
    res.json({ ok: true, lojas: await Promise.all(lojasConfiguradas().map(situacao)) });
  });
  app.post('/:loja/religar-bling', o.resolverLoja, async (req, res) => {
    const n = barrado(req);
    if (n) return res.status(n.st).json({ ok: false, erro: n.erro });
    const r = await religar(req.loja, req.body && req.body.endereco);
    res.status(r.st).json(r.corpo);
  });
}

module.exports = { rotas, religar, lerEndereco, contaDe, deOutra, situacao };
