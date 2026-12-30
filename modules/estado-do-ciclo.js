'use strict';
/* modules/estado-do-ciclo.js — 28/12/2026, auditoria do Codex, ficha A276: "O ciclo sem acesso aos pedidos prontos declara zero erros".

   O ciclo lê duas listas da Shopee (os que esperam a NF e os prontos pra organizar o envio). A segunda falhou, e o resumo dizia "nenhum
   pendente, zero erros": a falha ficava no console, e o pedido parado só aparecia quando alguém olhava o Seller Center. O mesmo com o pedido
   que o motor segurou de propósito (nota que não confere, dois pedidos no Bling, mais de um volume): ele esperava uma pessoa que ninguém chamava.

   Aqui fica, por loja, em disco (<DATA_DIR>/<loja>/estado-ciclo.json): o último ciclo, o último COMPLETO (as duas listas lidas e ninguém
   adiado), desde quando uma lista falha, e cada pedido que ficou pra trás, com o motivo e a data em que apareceu. `resumo` transforma isso no que
   se mostra (GET /estado-ciclo, e o Mover). Só número do pedido, NF e motivo — nada do comprador. */
const fs = require('fs'); const path = require('path');
const { DATA_DIR } = require('./lojas');
const { gravarInteiro } = require('./gravar-inteiro');
const login = require('./login-da-loja');

const RESOLVIDO = new Set(['sucesso', 'full_shopee_ignorado', 'ja_sincronizado_recente']);
/* cancelado acabou; "em cancelamento" não — o pedido de cancelar pode ser negado, e aí ele volta a esperar o envio (Codex #61) */
const resolvido = (d) => RESOLVIDO.has(d.status) || (d.status === 'impedido_cancelamento' && d.order_status === 'CANCELLED');
/* o motor não anda sozinho: alguém tem que olhar */
const ESPERA_PESSOA = {
  nf_divergente_na_shopee: 'a nota que está na Shopee não é a desta venda',
  nf_a_conferir: 'a Shopee diz que já tem nota, mas não deu pra confirmar qual',
  xml_nf_invalido: 'o XML da nota não confere com a do Bling',
  nf_presenca_recusada: 'a Shopee recusou a nota porque ela diz que a venda foi presencial. No Bling, o indicador de presença tem que ser 2 (internet): corrigir e emitir outra nota',
  pedido_bling_ambiguo: 'há mais de um pedido no Bling com este número',
  multi_volume_conferir: 'tem mais de um volume: organizar no Seller Center',
  logistica_a_conferir: 'não deu pra saber se o envio é nosso ou da Shopee',
};
const MIN = 60000, H = 60 * MIN;
const LIMITES = { presencial: 24 * H, lista: 30 * MIN, adiando: H, semCiclo: 40 * MIN, pessoa: 15 * MIN, erro: 2 * H, parado: 48 * H };
const QUEBROU = 'o ciclo parou no meio: ', ATRASADA = new RegExp(require('./shopee-lista-atrasada').MOTIVO);
const arquivoDe = (lojaKey) => path.join(DATA_DIR, String(lojaKey), 'estado-ciclo.json');
function ler(lojaKey) { try { const j = JSON.parse(fs.readFileSync(arquivoDe(lojaKey), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch (e) { return {}; } }

/* `r` = o resultado do cicloLoja: { listas: { aguardando_nf, prontos } (null = lida; texto = o erro), na_lista: [order_sn], detalhes, adiados… };
   fora_da_lista: { <order_sn acompanhado que não está nela, dos que deu pra perguntar neste ciclo>: 'aberto' | 'fechado' | 'nao_sei' } }; ou { erro_geral } quando o ciclo quebrou antes de ter lista */
function anotar(lojaKey, r) {
  const antes = ler(lojaKey), agora = new Date().toISOString();
  const quebrou = r.listas ? null : QUEBROU + String(r.erro_geral || 'sem dizer por quê').slice(0, 240);
  const listas = r.listas || { aguardando_nf: quebrou, prontos: quebrou };
  const falha = listas.aguardando_nf || listas.prontos || null, leuTudo = !falha;
  const pend = Object.assign({}, antes.pendentes), naLista = new Set(r.na_lista || []);
  for (const d of r.detalhes || []) {
    if (!d || !d.order_sn) continue;
    if (resolvido(d)) { delete pend[d.order_sn]; continue; }
    const p = pend[d.order_sn] || { desde: agora };
    pend[d.order_sn] = { desde: p.desde, status: d.status, desde_status: p.status === d.status ? p.desde_status : agora, detalhe: String(d.detalhe || d.erro || '').slice(0, 240) || undefined, visto_em: agora, continua_de: d.continua_de || undefined,   /* (A261) a pagina do Bling de onde o proximo ciclo segue */ aberto: p.aberto };
  }
  const tratados = new Set((r.detalhes || []).map((d) => d && d.order_sn));
  for (const sn of naLista) if (!tratados.has(sn) && !pend[sn]) pend[sn] = { desde: agora, status: 'adiado', desde_status: agora, visto_em: agora };
  /* saiu das listas: só sai daqui quando a Shopee DIZ que o pedido andou (enviado, cancelado…). Com mais de 7 dias ele some das listas e continua parado */
  for (const [sn, st] of Object.entries(r.fora_da_lista || {})) {
    if (!pend[sn] || naLista.has(sn) || tratados.has(sn)) continue;
    if (st === 'fechado') delete pend[sn]; else pend[sn] = Object.assign({}, pend[sn], { perguntado_em: agora }, st === 'aberto' ? { aberto: true } : {});   // (é a vez dos outros no próximo ciclo; o aberto volta pra fila do motor — A262)
  }
  const completo = leuTudo && !r.erro_geral && !r.adiados;
  const est = {
    ultimo: { em: agora, listas, detectados: r.detectados || 0, sucessos: r.sucessos || 0, erros: r.erros || 0, adiados: r.adiados || 0, motivo_adiados: r.motivo_adiados || undefined },
    ultimo_completo: completo ? agora : antes.ultimo_completo || null,
    lista_falha_desde: falha ? antes.lista_falha_desde || agora : null,
    adiando_desde: r.adiados ? antes.adiando_desde || agora : null,
    nota_presencial: (r.presenciais || []).length ? Object.assign({ em: agora }, r.presenciais[r.presenciais.length - 1]) : antes.nota_presencial || null,
    pendentes: pend,
  };
  try { fs.mkdirSync(path.dirname(arquivoDe(lojaKey)), { recursive: true }); gravarInteiro(arquivoDe(lojaKey), JSON.stringify(est)); }
  catch (e) { console.error('[estado-do-ciclo][' + lojaKey + '] não gravei: ' + e.message); }
  return est;
}

const hora = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(', ', ' ');
/* → { loja, nome, ultimo_ciclo, ultimo_completo, listas, pendentes: { total, mais_antigo, lista }, alertas: [{ tipo, texto, pedidos }] } */
function resumo(loja, { agora = Date.now(), noArDesde = 0 } = {}) {
  const e = ler(loja.key), idade = (iso) => (iso ? agora - Date.parse(iso) : null), alertas = [];
  const lista = Object.entries(e.pendentes || {}).map(([order_sn, p]) => Object.assign({ order_sn, horas: Math.round(idade(p.desde) / H * 10) / 10 }, p)).sort((a, b) => (a.desde < b.desde ? -1 : 1));
  for (const a of login.alertas(loja.key)) alertas.push({ tipo: 'login', texto: a.texto + ' (desde ' + hora(a.desde) + ')' });
  const u = e.ultimo || null, falha = u && u.listas ? u.listas.aguardando_nf || u.listas.prontos : null;
  if (falha && idade(e.lista_falha_desde) >= LIMITES.lista && ATRASADA.test(falha) && ![u.listas.aguardando_nf, u.listas.prontos].some((x) => x && !ATRASADA.test(x))) {
    /* 29/12/2026: não é falha de leitura — é a Shopee no pico (shopee-lista-atrasada.js). O que veio foi feito; o que ela ainda não listou entra quando ela listar */
    alertas.push({ tipo: 'lista_atrasada', texto: 'a Shopee está atrasando a lista de pedidos desde ' + hora(e.lista_falha_desde) + ' (pico de campanha): a nota e o envio de pedido novo podem demorar, e entram sozinhos quando ela atualizar' });
  } else if (falha && idade(e.lista_falha_desde) >= LIMITES.lista) {
    const qual = u.listas.aguardando_nf && u.listas.prontos ? 'os pedidos' : u.listas.prontos ? 'os pedidos prontos pra envio' : 'os pedidos que esperam a nota';
    alertas.push({ tipo: 'lista', texto: String(falha).startsWith(QUEBROU) ? falha + ' (desde ' + hora(e.lista_falha_desde) + ')' : 'não consigo ler ' + qual + ' na Shopee desde ' + hora(e.lista_falha_desde) + ' (' + String(falha).slice(0, 160) + ')' });
  }
  /* 29/12/2026: a última nota que saiu dizendo venda presencial (shopee-nf-conferencia.js). Um dia sem outra assim, o aviso sai */
  const np = e.nota_presencial;
  if (np && idade(np.em) < LIMITES.presencial && !(e.pendentes && e.pendentes[np.order_sn] && e.pendentes[np.order_sn].status === 'nf_presenca_recusada')) alertas.push({ tipo: 'nota_presencial', texto: 'a nota ' + np.nf + ' (pedido ' + np.order_sn + ') saiu do Bling como venda presencial (indicador de presença ' + np.valor + '). A Shopee vai recusar nota assim a partir de 18/01/2027: no Bling, ele tem que ser 2 (internet)' });
  /* o serviço acabou de subir: o 1º ciclo ainda não teve tempo */
  if (agora - noArDesde >= LIMITES.semCiclo && !(u && idade(u.em) < LIMITES.semCiclo)) alertas.push({ tipo: 'sem_ciclo', texto: u ? 'o ciclo não roda desde ' + hora(u.em) : 'o ciclo ainda não rodou nenhuma vez' });
  if (u && u.adiados && idade(e.adiando_desde) >= LIMITES.adiando) alertas.push({ tipo: 'adiados', texto: 'desde ' + hora(e.adiando_desde) + ' o ciclo não dá conta de todos: ' + u.adiados + ' pedido(s) ficaram pro próximo (' + String(u.motivo_adiados || '').slice(0, 160) + ')' });
  for (const [status, porque] of Object.entries(ESPERA_PESSOA)) {
    const l = lista.filter((p) => p.status === status && idade(p.desde_status) >= LIMITES.pessoa);
    if (l.length) alertas.push({ tipo: 'pessoa', status, texto: (l.length === 1 ? 'o pedido ' + l[0].order_sn : l.length + ' pedidos (' + l.slice(0, 5).map((p) => p.order_sn).join(', ') + (l.length > 5 ? '…' : '') + ')') + ' não ' + (l.length === 1 ? 'vai' : 'vão') + ' andar sozinho' + (l.length === 1 ? '' : 's') + ': ' + porque, pedidos: l.slice(0, 20).map((p) => p.order_sn) });
  }
  const comErro = lista.filter((p) => p.status === 'erro' && idade(p.desde_status) >= LIMITES.erro);
  if (comErro.length) alertas.push({ tipo: 'erro', texto: comErro.length + ' pedido(s) dando erro há mais de 2 h (' + comErro.slice(0, 5).map((p) => p.order_sn).join(', ') + '): ' + String(comErro[0].detalhe || '').slice(0, 160), pedidos: comErro.slice(0, 20).map((p) => p.order_sn) });
  const parados = lista.filter((p) => !(p.status in ESPERA_PESSOA) && p.status !== 'erro' && idade(p.desde) >= LIMITES.parado);
  if (parados.length) alertas.push({ tipo: 'parado', texto: parados.length + ' pedido(s) esperando há mais de 2 dias (o mais antigo é o ' + parados[0].order_sn + ', desde ' + hora(parados[0].desde) + ': ' + (MOTIVO[parados[0].status] || parados[0].status) + ')', pedidos: parados.slice(0, 20).map((p) => p.order_sn) });
  return {
    loja: loja.key, nome: loja.nome, ultimo_ciclo: u, ultimo_completo: e.ultimo_completo || null,
    pendentes: { total: lista.length, mais_antigo: lista[0] ? { order_sn: lista[0].order_sn, desde: lista[0].desde, horas: lista[0].horas, status: lista[0].status } : null, lista: lista.slice(0, 50) },
    alertas,
  };
}
const MOTIVO = { busca_bling_incompleta: 'a lista do Bling é grande e a busca ainda não chegou nele', sem_nf_bling: 'sem nota no Bling', pedido_bling_nao_encontrado: 'não achei o pedido no Bling', aguardando_prontidao: 'a Shopee ainda não liberou o envio', envio_incerto: 'o envio ficou sem confirmação', impedido_cancelamento: 'o cancelamento foi pedido e ainda não teve resposta', adiado: 'ainda não chegou a vez dele' };

module.exports = { anotar, resumo, ler, ESPERA_PESSOA, LIMITES };
