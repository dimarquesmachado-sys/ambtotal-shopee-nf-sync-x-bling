'use strict';
/* modules/religar-bling.js — 01/01/2027. O login do Bling da Girassol e o da GOOD venceram no mesmo dia ("Refresh token has expired") e os pedidos da Shopee
   pararam. Só o dono autoriza de novo, e a volta era um POST montado à mão (/:loja/setup-bling), com um código que vence em um minuto.

   A tela: GET /religar-bling?k=ADMIN_KEY — cada loja com a situação do login, o botão que abre a autorização do Bling e um campo pra colar o endereço da página
   que abrir depois. (O Bling volta pro endereço cadastrado no aplicativo, que pode ser qualquer um: a página pode dar erro, o que interessa é o endereço dela.)
   POST /:loja/religar-bling { endereco } — a chave de admin no cabeçalho X-Admin-Key.

   Antes de valer, o login novo é conferido:
     · o endereço é o da loja certa (o `state` que o botão pôs);
     · a conta que autorizou não é a de OUTRA loja daqui: cada empresa tem o navegador dela, e abrir no errado ligaria uma loja na conta da outra. O Bling diz o nome da
       conta em /empresas/me/dados-basicos; sem permissão pra ler isso, a tela avisa que não deu pra conferir e o login vale.
   Recusado, o que estava guardado fica como estava. Nenhuma resposta leva o código nem o login. */
const fs = require('fs'), path = require('path');
const { lojasConfiguradas } = require('./lojas');
const tokenManager = require('./token-manager'), login = require('./login-da-loja');

const AUTORIZAR = 'https://www.bling.com.br/Api/v3/oauth/authorize';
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
  if (e.state && e.state !== 'religar-' + loja.key) return { st: 400, corpo: { ok: false, erro: 'esse endereço é da autorização de outra loja — toque no 1 da ' + loja.nome + ' e cole o que abrir' } };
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

/* { key, nome, autorizar, situacao: 'ok' | 'caiu' | 'sem_login', detalhe, desde } — sem nenhum pedaço do login */
function situacao(loja) {
  let t = null; try { t = tokenManager.loadTokens(loja); } catch (e) { /* ilegível: precisa autorizar */ }
  const a = login.alertas(loja.key).find((x) => x.qual === 'Bling' && x.tipo === 'renovacao');
  return { key: loja.key, nome: loja.nome, autorizar: AUTORIZAR + '?response_type=code&client_id=' + encodeURIComponent(loja.bling.clientId) + '&state=religar-' + loja.key,
    situacao: !t || !t.refresh_token ? 'sem_login' : a ? 'caiu' : 'ok', desde: a ? a.desde : null, detalhe: a ? a.texto : null };
}

function rotas(app, o) {
  app.get('/religar-bling', (req, res) => {
    if (!o.telaOk(req)) return res.status(404).send('Not found');
    const lojas = JSON.stringify(lojasConfiguradas().map(situacao)).replace(/</g, '\\u003c');
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Frame-Options', 'DENY');
    res.send(fs.readFileSync(path.join(__dirname, 'religar-bling-tela.html'), 'utf8').replace('/*LOJAS*/[]', () => lojas));
  });
  app.post('/:loja/religar-bling', o.resolverLoja, async (req, res) => {
    if (!o.soAdmin(req)) return res.status(401).json({ ok: false, erro: 'chave inválida (é a ADMIN_KEY deste serviço)' });
    const r = await religar(req.loja, req.body && req.body.endereco);
    res.status(r.st).json(r.corpo);
  });
}

module.exports = { rotas, religar, lerEndereco, contaDe, deOutra, situacao };
