// modules/supabase-log.js
// Registro de cada tentativa de sync, por loja.
// Funciona sem Supabase configurado (apenas pula o log).

const { createClient } = require('@supabase/supabase-js');

let supabase = null;

function getClient() {
  if (supabase) return supabase;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    return null;
  }
  supabase = createClient(url, key);
  return supabase;
}

/* 11/09 — LOG EM DISCO, porque o do Supabase está mudo: as envs SUPABASE_URL e
   SUPABASE_SERVICE_KEY nunca foram preenchidas neste serviço, então getClient()
   devolvia null, logSync não gravava nada e /logs respondia [] — foi o que me deixou
   cego na caça dos 2 pedidos "Retirada pelo Comprador" (10/09): sem registro, não dava
   pra saber o que a Shopee tinha recusado. Agora todo evento cai também num arquivo
   local (anel de 400 linhas, em /data quando existe disco). Não substitui o Supabase
   — se as envs forem preenchidas, os dois passam a valer. */
const _fsL = require('fs');
const _pathL = require('path');
const LOG_ARQ = process.env.SHOPEE_SYNC_LOG_ARQ || (() => {   /* (a variável é dos testes) */
  try { return _fsL.existsSync('/data') ? '/data/shopee-sync-log.json' : _pathL.join(__dirname, '..', 'shopee-sync-log.json'); }
  catch (e) { return _pathL.join(__dirname, '..', 'shopee-sync-log.json'); }
})();
const LOG_PERSISTENTE = (() => { try { return _fsL.existsSync('/data'); } catch (e) { return false; } })();
if (!LOG_PERSISTENTE) console.warn('[log] sem disco em /data — o log local é EFÊMERO (some no deploy). Monte um disco ou configure SUPABASE_URL/SUPABASE_SERVICE_KEY para histórico durável.');
const LOG_TETO = 400;
function logEmDisco(reg) {
  try {
    let arr = [];
    try { arr = JSON.parse(_fsL.readFileSync(LOG_ARQ, 'utf8')); } catch (e) { arr = []; }
    if (!Array.isArray(arr)) arr = [];
    arr.unshift(Object.assign({ criado_em: new Date().toISOString() }, reg));
    if (arr.length > LOG_TETO) arr = arr.slice(0, LOG_TETO);
    _fsL.writeFileSync(LOG_ARQ + '.tmp', JSON.stringify(arr));
    _fsL.renameSync(LOG_ARQ + '.tmp', LOG_ARQ);
  } catch (e) { /* melhor-esforço: log nunca derruba o fluxo */ }
}
function lerLogDoDisco(limit) {
  try {
    const arr = JSON.parse(_fsL.readFileSync(LOG_ARQ, 'utf8'));
    return Array.isArray(arr) ? arr.slice(0, limit || 50) : [];
  } catch (e) { return []; }
}

async function logSync({ order_sn, loja, pedido_bling_id, nfe_id, chave_acesso, status, erro, etapa }) {
  const criado_em = new Date().toISOString();   /* 28/12 (Codex A278): a MESMA hora nos dois — é o que diz que é o mesmo evento */
  logEmDisco({ criado_em, order_sn, loja, pedido_bling_id, nfe_id, chave_acesso, status, erro, etapa });
  const client = getClient();
  if (!client) return;

  try {
    const { error } = await client.from('shopee_nf_sync').insert({
      loja: loja || 'desconhecida',
      order_sn,
      pedido_bling_id,
      nfe_id,
      chave_acesso,
      status,
      etapa,
      erro,
      criado_em
    });
    if (error) console.warn('[supabase-log] insert err:', error.message);
  } catch (e) {
    console.warn('[supabase-log] exception:', e.message);
  }
}

// Idempotencia: ja foi sincronizado com sucesso (ship_order) recentemente?
// Sem Supabase, retorna false (sempre processa) - seguro pois a Shopee rejeita NF duplicada.
/* 28/12/2026 (Codex A278 — "A deduplicação do Supabase ignora a empresa"): o sucesso é DESTA loja. Sem ela, o mesmo número em duas contas fazia
   o envio de uma impedir o da outra por 6 horas */
async function jaSincronizado(orderSn, horasAtras = 6, loja = null) {
  if (!loja) return false;   // sem saber a loja não dá pra dizer que já foi: processa (a Shopee recusa a repetida)
  const client = getClient();
  if (!client) return false;

  const desde = new Date(Date.now() - horasAtras * 60 * 60 * 1000).toISOString();

  const { data, error } = await client
    .from('shopee_nf_sync')
    .select('id, status, etapa')
    .eq('loja', loja)
    .eq('order_sn', orderSn)
    .eq('status', 'sucesso')
    .eq('etapa', 'ship_order')
    .gte('criado_em', desde)
    .limit(1);

  if (error) {
    console.warn('[supabase-log] jaSincronizado err:', error.message);
    return false;
  }
  return (data || []).length > 0;
}

async function ultimasExecucoes(limit = 50) {
  const client = getClient();
  if (!client) return [];

  const { data, error } = await client
    .from('shopee_nf_sync')
    .select('*')
    .order('criado_em', { ascending: false })
    .limit(limit);

  if (error) {
    console.warn('[supabase-log] ultimasExecucoes err:', error.message);
    return [];
  }
  return data || [];
}

/* os eventos do Supabase e os do disco, sem repetir (28/12, Codex A278): o mesmo evento é a mesma loja, pedido, etapa e resultado, na mesma hora —
   e um do banco responde por UM do disco. Duas tentativas no mesmo minuto são duas; o que só está no disco (o banco falhou) aparece. Os de
   antes gravavam a hora duas vezes, com milissegundos de diferença: vale até 1,5 s. */
function unirRegistros(supa, disco) {
  const chave = (x) => [x.loja || 'desconhecida', x.order_sn, x.etapa, x.status].join('|');
  const livres = new Map();
  for (const x of supa) { const k = chave(x); if (!livres.has(k)) livres.set(k, []); livres.get(k).push(Date.parse(x.criado_em)); }
  return disco.filter((x) => {
    const l = livres.get(chave(x)) || [], t = Date.parse(x.criado_em);
    let melhor = -1;
    l.forEach((v, i) => { if (Math.abs(v - t) <= 1500 && (melhor < 0 || Math.abs(v - t) < Math.abs(l[melhor] - t))) melhor = i; });
    if (melhor < 0) return true;
    l.splice(melhor, 1);
    return false;
  });
}

module.exports = { unirRegistros, logSync, jaSincronizado, ultimasExecucoes, lerLogDoDisco, LOG_ARQ, LOG_PERSISTENTE };
