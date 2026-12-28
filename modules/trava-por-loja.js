'use strict';
/* modules/trava-por-loja.js — 28/12/2026, auditoria do Codex, ficha A275: "Uma loja lenta segura o cron e as operações manuais das três". A
   trava do ciclo era UMA pro serviço inteiro: com a primeira loja esperando resposta, as outras duas ficavam sem ciclo (e o dono, sem poder
   sincronizar um pedido delas). Agora é uma por loja, e vale pra tudo que escreve nela: o ciclo automático, o manual, o pedido único e a troca
   de NF em lote. `pegar` → a função que solta (chamar uma vez só), ou null se a loja está ocupada. */
const _ocupadas = new Map();   // loja → { quem, desde }
function pegar(lojaKey, quem) {
  if (_ocupadas.has(lojaKey)) return null;
  const eu = { quem, desde: Date.now() };
  _ocupadas.set(lojaKey, eu);
  return () => { if (_ocupadas.get(lojaKey) === eu) _ocupadas.delete(lojaKey); };
}
function quemOcupa(lojaKey) { const o = _ocupadas.get(lojaKey); return o ? { quem: o.quem, ha_s: Math.round((Date.now() - o.desde) / 1000) } : null; }
function recado(lojaKey) { const o = quemOcupa(lojaKey); return o ? 'esta loja está ocupada agora (' + o.quem + ', há ' + o.ha_s + ' s) — tente de novo em 1-2 min' : null; }
module.exports = { pegar, quemOcupa, recado };
