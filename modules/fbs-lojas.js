'use strict';
/* modules/fbs-lojas.js — QUAIS lojas o cron do Shopee Full (FBS) percorre.

   18/12/2026 (auditoria do Codex de 14/12, A336). O cron lia `FBS_NF_LOJAS` com o padrão "amb" (a única no Full em 2025):
   uma segunda loja que declarasse Full (`<PREFIXO>_FBS=1`, modules/lojas.js) ficava FORA da coleta das notas sem ninguém
   saber — a declaração existia e o agendador não a lia. Agora:
     · SEM lista explícita: a AMB (o padrão histórico, a não ser que ela mesma declare que não tem Full) + toda loja
       DECLARADA com Full;
     · COM lista explícita (`FBS_NF_LOJAS`): ela manda, como sempre — e a loja declarada com Full que ficou de fora é
       DITA (`fora`), pra restrição nunca ser silenciosa; nome que não é loja também é dito, em vez de falhar a cada rodada.
   O pré-aquecimento do índice de rastreamento (`TRACKING_PREWARM_LOJAS`) é outra escolha e fica como está. */

const { LOJAS, getConfigLoja } = require('./lojas');

const PADRAO_HISTORICO = 'amb';

/**
 * @param {object} [env]  (process.env)
 * @returns {{ lojas: string[], fora: Array<{ loja: string, motivo: string }>, origem: 'explicita'|'declaracao' }}
 */
function lojasDoCron(env) {
  const E = env || process.env;
  const declaradas = Object.keys(LOJAS).filter((k) => getConfigLoja(k).fbs === 'sim');
  const bruto = String(E.FBS_NF_LOJAS || '').trim();
  if (bruto) {
    const pedidas = bruto.split(',').map((s) => s.trim()).filter(Boolean);
    const lojas = []; const fora = [];
    for (const k of pedidas) {
      if (!LOJAS[k]) fora.push({ loja: k, motivo: 'não é loja deste serviço (FBS_NF_LOJAS)' });
      else if (!lojas.includes(k)) lojas.push(k);
    }
    for (const k of declaradas) {
      if (!lojas.includes(k)) fora.push({ loja: k, motivo: 'declarada com Full (' + LOJAS[k].prefixo + '_FBS=1), mas fora de FBS_NF_LOJAS' });
    }
    return { lojas, fora, origem: 'explicita' };
  }
  const lojas = [];
  if (LOJAS[PADRAO_HISTORICO] && getConfigLoja(PADRAO_HISTORICO).fbs !== 'nao') lojas.push(PADRAO_HISTORICO);
  for (const k of declaradas) if (!lojas.includes(k)) lojas.push(k);
  return { lojas, fora: [], origem: 'declaracao' };
}

module.exports = { lojasDoCron, PADRAO_HISTORICO };
