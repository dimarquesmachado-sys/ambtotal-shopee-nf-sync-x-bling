// modules/token-manager.js
// Gerencia rotacao automatica de access_token Bling, por loja.
// Cada funcao recebe o objeto "loja" (config de modules/lojas.js).

const fetch = require('node-fetch');
const fs = require('fs');
const path = require('path');
const login = require('./login-da-loja');   // 28/12 (Codex A281): uma renovação por conta, conferida, e que não se perde com o disco cheio

function ensureDir(file) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function loadTokens(loja) {
  const file = loja.bling.tokenFile;
  const guardado = login.daMemoria({ arquivo: file, gravar: (t) => saveTokens(loja, t) });
  if (guardado) return guardado;
  ensureDir(file);
  if (!fs.existsSync(file)) {
    const initial = { access_token: '', refresh_token: '', expires_at: 0 };
    saveTokens(loja, initial);
    return initial;
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function saveTokens(loja, tokens) {
  const file = loja.bling.tokenFile;
  ensureDir(file);
  require('./gravar-inteiro').gravarInteiro(file, JSON.stringify(tokens, null, 2));   /* 26/12: uma queda no meio não estraga o login */
  login.gravou(file);
}

/* `recusado` = o login de acesso que o Bling recusou (401) ou que venceu: se outra rotina já renovou depois dele, vale o renovado */
function refreshBlingToken(loja, recusado) {
  return login.renovar({ loja: loja.key, qual: 'Bling', arquivo: loja.bling.tokenFile, ler: () => loadTokens(loja), gravar: (t) => saveTokens(loja, t), pedir: (tokens) => pedirRenovacao(loja, tokens) }, recusado);
}
async function pedirRenovacao(loja, tokens) {
  const clientId = loja.bling.clientId;
  const clientSecret = loja.bling.clientSecret;

  if (!tokens.refresh_token) {
    throw new Error(`[${loja.key}] Bling refresh_token ausente. Faca OAuth inicial via /${loja.key}/setup-bling com {code}`);
  }

  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const response = await fetch('https://api.bling.com.br/Api/v3/oauth/token', {
    method: 'POST', timeout: 90000,   // 28/12 (Codex A275): prazo largo — o login e de uso unico
    headers: {
      'Authorization': `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': '1.0',
      'enable-jwt': '1'
    },
    body: `grant_type=refresh_token&refresh_token=${tokens.refresh_token}`
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`[${loja.key}] Refresh Bling falhou: ${login.motivoDaRecusa(data, response.status)}`);
  return login.conferirResposta(data, { prazo: 'expires_in', antigo: tokens, status: response.status });
}

async function getValidBlingToken(loja) {
  let tokens = loadTokens(loja);
  if (!tokens.access_token || Date.now() >= tokens.expires_at) {
    tokens = await refreshBlingToken(loja, tokens.access_token);
  }
  return tokens.access_token;
}

/* `conferir(tokens)` (01/01/2027, modules/religar-bling.js): olha o login novo ANTES de ele valer; se reclamar, o que estava guardado fica */
async function setupBlingWithCode(loja, authCode, conferir) {
  const clientId = loja.bling.clientId;
  const clientSecret = loja.bling.clientSecret;
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const response = await fetch('https://api.bling.com.br/Api/v3/oauth/token', {
    method: 'POST', timeout: 90000,   // 28/12 (Codex A275): prazo largo — o login e de uso unico
    headers: {
      'Authorization': `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': '1.0',
      'enable-jwt': '1'
    },
    body: `grant_type=authorization_code&code=${encodeURIComponent(authCode)}`
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`[${loja.key}] Setup Bling falhou: ${login.motivoDaRecusa(data, response.status)}`);
  const newTokens = login.conferirResposta(data, { prazo: 'expires_in', antigo: null, status: response.status }).tokens;

  if (conferir) await conferir(newTokens);
  saveTokens(loja, newTokens);
  return newTokens;
}

module.exports = {
  getValidBlingToken,
  refreshBlingToken,
  setupBlingWithCode,
  loadTokens
};
