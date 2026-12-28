'use strict';
/* A SHOPEE FALSA — carregada com `node -r` no servidor que um teste sobe: troca o node-fetch pelas respostas do arquivo
   SHOPEE_FALSA (relido a cada chamada, pro teste mudar o cenario com o servidor no ar) e anota cada chamada em
   SHOPEE_FALSA + '.log'. O arquivo: { "<caminho da API>": corpo | [ { se: { <parametro>: "<valor>" }, status, corpo, demora_ms } ] }.
   Sem resposta pro caminho: o erro que a Shopee da pra endpoint que nao existe. */
const fs = require('fs');
const ARQ = process.env.SHOPEE_FALSA;
const resp = (status, corpo) => { const t = JSON.stringify(corpo); return { ok: status < 300, status, headers: { get: () => null }, text: async () => t, json: async () => JSON.parse(t), buffer: async () => Buffer.from(t) }; };
const falso = async (url) => {
  const u = new URL(String(url));
  fs.appendFileSync(ARQ + '.log', JSON.stringify({ p: u.pathname, q: Object.fromEntries([...u.searchParams].filter(([k]) => !/token|sign|partner|timestamp|shop_id/.test(k))) }) + '\n');
  const r = JSON.parse(fs.readFileSync(ARQ, 'utf8'))[u.pathname];
  if (Array.isArray(r)) {
    const x = r.find((c) => !c.se || Object.keys(c.se).every((k) => u.searchParams.get(k) === String(c.se[k])));
    if (x && x.demora_ms) await new Promise((ok) => setTimeout(ok, x.demora_ms));
    if (x) return resp(x.status || 200, x.corpo);
  } else if (r) return resp(200, r);
  return resp(404, { error: 'error_not_found', message: 'rota falsa: ' + u.pathname });
};
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: Object.assign(falso, { default: falso }) };
