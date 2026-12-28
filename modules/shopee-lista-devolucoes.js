'use strict';
/* modules/shopee-lista-devolucoes.js — 28/12/2026, auditoria do Codex, fichas A270 e A271.

   A lista de devoluções da Shopee (get_return_list) era lida em três lugares, cada um do seu jeito:
     · A271 "A consulta individual ignora a segunda página e a lista coletiva também pode ser cortada": a da chegada no estoque pedia só a 1ª página de
       cada trecho; a do Devoluções ia até a 7ª e parava calada. O pedido que estava na página seguinte "não tinha devolução";
     · A270 "Consulta curta serve de resposta para pesquisa de 120 dias": a lista guardada valia 10 minutos pra loja, sem olhar de quantos dias ela
       era — quem pedia 120 recebia a de 1 dia, e quem pedia 1 dia recebia a de 120.
   Agora é um leitor só (`lerDevolucoes`) e uma guarda que sabe o que cobre (`guardar` / `guardada`). Leitura cortada é DITA (`cortes`), e não tira da
   guarda o que uma leitura inteira já tinha achado. */
const shopee = require('./shopee-api');
const DIA = 86400, FATIA = 14 * DIA;   // 14 dias, com folga (o limite da Shopee e 15 por consulta)
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

/* os itens da resposta; null = a resposta não trouxe a lista (não é "nenhuma"). A vazia pode vir sem o campo, com o `more: false` */
function itensDaResposta(data) {
  const r = (data && data.response) || null;
  if (!r || typeof r !== 'object') return null;
  for (const l of [r.return, r.return_list, r.list, r]) if (Array.isArray(l)) return l;
  return r.more === false ? [] : null;
}
/* tem mais página? Quem manda é o `more` da Shopee: true = tem; false = acabou, mesmo com a página cheia (Codex #49: 100 exatas com `more: false` é
   trecho INTEIRO). Só sem o `more` na resposta a página cheia (100) conta como "pode ter mais". */
function temMais(data, itens) {
  const more = data && data.response && data.response.more;
  return more === true || (more !== false && Array.isArray(itens) && itens.length >= 100);
}
const oErro = (data) => (String((data && data.error) || 'erro sem codigo') + ' / ' + String((data && data.message) || '')).slice(0, 200);

/* As devoluções abertas de `de` até `ate` (segundos).
   → { lista (sem repetida), cortes: [texto], falhou, fatias, base, crua (a 1ª resposta) }
   `cortes` vazio = li tudo. Com `parar`, a 1ª consulta que falha encerra a leitura e vem em `falhou` (senão, null). */
async function lerDevolucoes(loja, de, ate, { pausaMs = 250, maxPaginas = 40, parar = false } = {}) {
  const lista = [], vistas = new Set(), cortes = []; let crua = null, fatias = 0, fim = ate;
  let base = 0;   // (a maioria das contas conta as paginas a partir do 0; a que recusa o 0, do 1 — descoberto a cada leitura)
  const saida = (falhou) => ({ lista, cortes: [...new Set(cortes)], falhou, fatias, base, crua });
  while (fim > de) {
    const ini = Math.max(de, fim - FATIA); fatias++;
    let corte = null, semNovas = 0;
    for (let i = 0; ; i++) {
      if (i >= maxPaginas) { corte = 'mais de ' + maxPaginas * 100 + ' devolucoes num trecho de 14 dias'; break; }
      if (pausaMs) await espera(pausaMs);
      let r;
      try { r = await shopee.shopeeApiCall(loja, '/api/v2/returns/get_return_list', 'GET', null, `page_no=${base + i}&page_size=100&create_time_from=${ini}&create_time_to=${fim}`); }
      catch (e) { r = { ok: false, data: { error: 'rede', message: String((e && e.message) || e).slice(0, 160) } }; }
      if (crua === null && r) crua = r.data;
      if (!r || !r.ok || (r.data && r.data.error)) {
        if (i === 0 && base === 0 && /page/i.test(JSON.stringify((r && r.data) || {}))) { base = 1; i = -1; continue; }
        corte = oErro(r && r.data);
        if (parar) return saida(corte);
        break;
      }
      const itens = itensDaResposta(r.data);
      if (!itens) { corte = 'resposta sem a lista'; if (parar) return saida(corte); break; }
      let novas = 0;
      for (const d of itens) { const k = String((d && (d.return_sn || d.returnSn || d.order_sn)) || JSON.stringify(d).slice(0, 60)); if (!vistas.has(k)) { vistas.add(k); lista.push(d); novas++; } }
      if (!temMais(r.data, itens)) break;
      semNovas = novas ? 0 : semNovas + 1;   // (a conta que comeca no 1 pode repetir a 1a pagina no 0: uma sem nada novo passa)
      if (!itens.length || semNovas > 1) { corte = 'a Shopee disse que tem mais e nao mandou'; break; }
    }
    if (corte) cortes.push(corte);
    fim = ini - 1;   // o trecho seguinte (mais antigo), sem sobrepor
  }
  return saida(null);
}

/* ═══ a lista guardada ═══ loja → { ts, de, dados, incompleto } — `de` = desde quando ela cobre (segundos) */
const VALE_MS = 10 * 60000, VALE_CORTADA_MS = 2 * 60000;
const _guardada = new Map();
const vale = (g, agora) => !!g && agora - g.ts < (g.incompleto.length ? VALE_CORTADA_MS : VALE_MS);
const recorte = (g, de) => Object.assign({}, g, { dados: g.dados.filter((d) => !d.create_time || d.create_time >= de) });
/* a que serve pra quem pede desde `de`: recente E que cobre o período, recortada nele; senão null (ler de novo) */
function guardada(lojaKey, de, agora = Date.now()) {
  const g = _guardada.get(lojaKey);
  return vale(g, agora) && g.de <= de ? recorte(g, de) : null;
}
/* a guardada vai mais longe que `de`? (mesmo vencida: os detalhes já lidos dos outros dias ainda servem) */
const cobre = (lojaKey, de) => { const g = _guardada.get(lojaKey); return !!g && g.de < de; };
/* `nova` = { de, dados, incompleto }. → a que passa a valer, recortada no período pedido */
function guardar(lojaKey, nova, agora = Date.now()) {
  const antes = _guardada.get(lojaKey), tem = new Set(nova.dados.map((d) => d.return_sn));
  const g = { ts: agora, de: nova.de, dados: nova.dados.slice(), incompleto: (nova.incompleto || []).slice() };
  const soma = (de, ate) => { for (const d of antes.dados) if (!tem.has(d.return_sn) && (d.create_time || 0) >= de && (d.create_time || 0) < ate) { tem.add(d.return_sn); g.dados.push(d); } };
  if (antes && g.incompleto.length) soma(g.de, Infinity);                  // a leitura cortada nao apaga o que ja se sabia
  if (vale(antes, agora) && antes.de < g.de) {                              // a de um dia nao encolhe a de 120: os dias que ela nao leu continuam
    soma(antes.de, g.de); g.de = antes.de; g.ts = antes.ts;
    g.incompleto = [...new Set(g.incompleto.concat(antes.incompleto))];
  }
  _guardada.set(lojaKey, g);
  return recorte(g, nova.de);
}

module.exports = { lerDevolucoes, itensDaResposta, temMais, guardar, guardada, cobre, VALE_MS, VALE_CORTADA_MS };
