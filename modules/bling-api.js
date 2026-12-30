// modules/bling-api.js
// Interface com Bling, por loja. Cada funcao recebe o objeto "loja" (config de lojas.js).

const fetch = require('node-fetch');
const https = require('https');
const { getValidBlingToken, refreshBlingToken } = require('./token-manager');
const conferencia = require('./shopee-nf-conferencia');   // 28/12: o XML conferido antes de subir (Codex A259)

const BLING_BASE = 'https://api.bling.com.br/Api/v3';

// Agent HTTPS sem reuso de conexao (evita "Premature close" por socket quebrado)
// e forcando IPv4 (egress IPv6 instavel em alguns ambientes).
const blingAgent = new https.Agent({ keepAlive: false, family: 4 });

// Throttle: o Bling permite no maximo 3 req/seg. Garantimos um intervalo
// minimo entre chamadas (fila simples) pra nunca estourar o limite.
const MIN_INTERVALO_MS = 400; // ~2.5 req/seg, com folga
/* 28/12/2026 (Codex A277 — "A espera local permite rajadas e ignora o prazo do Bling"): eram dois furos, e os dois gastavam cota justo com o
   porteiro fora do ar:
     · a espera era calculada sobre a ultima chamada, igual pra todas as que chegavam juntas: cinco saiam no mesmo milissegundo. Agora cada
       chamada RESERVA o horario dela na fila da CONTA (o limite do Bling e por conta: uma loja nao atrasa a outra);
     · no 429 o Bling diz quanto esperar (`Retry-After`), e aqui eram sempre 1,2 s. Agora a conta inteira para pelo prazo dele. Pausa maior
       que o que a chamada pode esperar (1 min, o de sempre) nao segura ninguem: sobe `bling_em_pausa`, e o ciclo deixa o resto pra proxima. */
const MAX_ESPERA_MS = 60000;
const PAUSA_TETO_MS = 3600000;
const PAUSA_CURTA_MS = 5000;   // pausa curta todo mundo espera, mesmo quem ja gastou o tempo dele na fila
const _contas = new Map();   // conta → { proximo, pausaAte }
const contaDe = (loja) => { const k = String((loja && loja.key) || '?'); if (!_contas.has(k)) _contas.set(k, { proximo: 0, pausaAte: 0 }); return _contas.get(k); };
const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
function pausarConta(loja, ms) { const c = contaDe(loja); c.pausaAte = Math.max(c.pausaAte, Date.now() + Math.min(Math.max(Number(ms) || 0, 0), PAUSA_TETO_MS)); }
/* o Retry-After: segundos, ou a data. → ms | null */
function prazoDoBling(v) {
  const t = String(v == null ? '' : v).trim();
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t) * 1000;
  const d = Date.parse(t);
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : null;
}
async function esperarPausa(loja, limite) {
  const c = contaDe(loja);
  while (c.pausaAte > Date.now()) {
    if (c.pausaAte > Math.max(limite, Date.now() + PAUSA_CURTA_MS)) {
      const s = Math.ceil((c.pausaAte - Date.now()) / 1000);
      throw Object.assign(new Error(`[${loja.key}] o Bling pediu pausa nesta conta (faltam ${s} s) — fica pra proxima vez`), { codigo: 'bling_em_pausa', ate: c.pausaAte });
    }
    await dorme(c.pausaAte - Date.now());
  }
}
async function aguardarVez(loja, limite) {
  const c = contaDe(loja);
  for (;;) {
    await esperarPausa(loja, limite);
    const vez = Math.max(Date.now(), c.proximo);
    c.proximo = vez + MIN_INTERVALO_MS;
    if (vez > Date.now()) await dorme(vez - Date.now());
    if (c.pausaAte <= Date.now()) return;   // (um 429 chegou enquanto esta esperava na fila: espera a pausa e pega outro horario)
  }
}

// 13/10 (dono: 'descobre' quem consome a cota do Bling) — este servico chamava o Bling das 3 lojas DIRETO, sem passar
// pelo porteiro central (Mover-Pedidos /bling-ritmo). Agora, com BLING_RITMO_URL e BLING_RITMO_KEY no ambiente, cada
// chamada pede a vez na conta da loja (servico=shopee-nf-sync, prioridade operacao — o ciclo de NF e operacao) e avisa
// os 429. Sem as variaveis, ou com o porteiro fora do ar, segue no ritmo local de sempre (falha aberta, nunca trava).
const RITMO_URL = (process.env.BLING_RITMO_URL || '').replace(/\/+$/, '');
const RITMO_KEY = process.env.BLING_RITMO_KEY || '';
const RITMO_SERVICO = process.env.BLING_RITMO_SERVICO || 'shopee-nf-sync';
let ritmoForaAte = 0;   // circuito: porteiro sem responder -> 30 s sem perguntar
async function ritmoChamar(rota, params) {
  if (!RITMO_URL || !RITMO_KEY || Date.now() < ritmoForaAte) return null;
  try {
    const qs = new URLSearchParams(Object.assign({ servico: RITMO_SERVICO, prioridade: 'operacao' }, params)).toString();
    const r = await fetch(RITMO_URL + '/bling-ritmo/' + rota + '?' + qs, { method: 'POST', timeout: 1500, headers: { 'x-ritmo-key': RITMO_KEY } });
    if (!r.ok) { ritmoForaAte = Date.now() + 30000; return null; }
    return await r.json();
  } catch (e) { ritmoForaAte = Date.now() + 30000; return null; }
}
async function pedirVez(loja, ate) {   // nunca segura uma NF mais de 1 min esperando a vez (falha aberta)
  while (Date.now() < ate) {
    const r = await ritmoChamar('permissao', { conta: loja.key });
    if (!r || r.ok) return (r && r.ficha) || null;
    /* 28/12 (A277): a conta esta em pausa por 429 (de qualquer servico) — vale aqui tambem, inteira: antes, passado 1 min, chamava mesmo assim.
       (a "cota diaria" do porteiro e outra coisa: segue como era, falha aberta) */
    if (r.pausa_s && /^pausa/i.test(String(r.motivo || ''))) { pausarConta(loja, r.pausa_s * 1000); await esperarPausa(loja, ate); continue; }
    const ms = r.esperar_ms || (r.pausa_s ? r.pausa_s * 1000 : 500);
    await new Promise(res => setTimeout(res, Math.min(Math.max(ms, 50), 10000)));
  }
  return null;
}
async function blingFetch(loja, url, options = {}, tentativa = 1, limite = Date.now() + MAX_ESPERA_MS) {
  // Codex #28: o token (que pode ser renovado pela rede) vem ANTES da vez — a vez vale pra chamada que sai logo em seguida
  let token = await getValidBlingToken(loja);
  let ficha = await pedirVez(loja, limite);   // 13/10: vez no porteiro (sem env: nada muda)
  await aguardarVez(loja, limite);
  let response = await fetch(url, {
    timeout: 30000,   // 28/12 (A275): sem prazo, uma resposta que nao vinha segurava o ciclo inteiro
    ...options,
    headers: {
      ...options.headers,
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/json',
      'enable-jwt': '1'
    }
  });

  if (response.status === 401) {
    console.log(`[bling-api][${loja.key}] 401 recebido, forcando refresh token`);
    const newTokens = await refreshBlingToken(loja, token);   // (28/12, A281) outra rotina já renovou? usa o dela, sem gastar outro
    ficha = await pedirVez(loja, limite);   // Codex #28: a 2a chamada ao Bling (depois do refresh) tambem pede a vez
    await aguardarVez(loja, limite);
    response = await fetch(url, {
      timeout: 30000,
      ...options,
      headers: {
        ...options.headers,
        'Authorization': `Bearer ${newTokens.access_token}`,
        'Accept': 'application/json',
        'enable-jwt': '1'
      }
    });
  }

  // 429 = rate limit: a conta para pelo prazo que o Bling pediu (sem prazo, 1,2 s) e tenta de novo (ate 3 vezes).
  if (response.status === 429) {
    const prazo = prazoDoBling(response.headers.get('retry-after'));
    pausarConta(loja, prazo == null ? 1200 : prazo);
  }
  if (response.status === 429) {   // 13/10: o porteiro fica sabendo (e os outros servicos recuam junto)
    ritmoChamar('aviso-429', { conta: loja.key, retry_after_s: response.headers.get('retry-after') || '', ficha: ficha || '' }).catch(() => {});
  } else if (response.ok && ficha) {
    ritmoChamar('aviso-ok', { conta: loja.key, ficha }).catch(() => {});
  }
  if (response.status === 429 && tentativa <= 3) {
    console.log(`[bling-api][${loja.key}] 429 rate limit, tentativa ${tentativa}, aguardando ${Math.ceil(Math.max(0, contaDe(loja).pausaAte - Date.now()) / 1000)}s`);
    return blingFetch(loja, url, options, tentativa + 1, limite);
  }

  return response;
}

/* 17/12/2026 (auditoria do Codex A258: "mesmo número de loja em dois pedidos do Bling seleciona o primeiro sem conferência"):
   o Bling pode ter DOIS pedidos com o mesmo numeroLoja (a venda importada duas vezes: uma cópia cancelada e a outra ativa).
   Pegar o primeiro que casava deixava a ORDEM da resposta decidir de qual pedido sairia a NF. Agora todos os candidatos
   exatos entram na decisão:
   · um só → ele (como sempre);
   · vários → fora os cancelados (situação 12, o "Cancelado" padrão do Bling); sobrou UM → ele;
   · sobrou mais de um (ou nenhum) → AMBÍGUO: não escolhe — sobe erro com os candidatos e nada segue pro envio. */
const SITUACAO_CANCELADO = 12;
function escolherPedido(loja, alvo, candidatos) {
  const vistos = new Map();
  for (const p of candidatos || []) if (p && p.id != null && !vistos.has(String(p.id))) vistos.set(String(p.id), p);
  const unicos = [...vistos.values()];
  if (unicos.length <= 1) return unicos[0] || null;
  const validos = unicos.filter(p => Number(p && p.situacao && p.situacao.id) !== SITUACAO_CANCELADO);
  if (validos.length === 1) {
    console.log(`[bling-api][${loja.key}] numeroLoja ${alvo}: ${unicos.length} pedidos no Bling, so ${validos[0].id} nao esta cancelado — usa ele`);
    return validos[0];
  }
  const lista = unicos.map(p => ({ id: p.id, numero: p.numero || null, situacao: (p.situacao && (p.situacao.valor != null ? p.situacao.valor : p.situacao.id)) != null ? (p.situacao.valor != null ? p.situacao.valor : p.situacao.id) : null }));
  const err = new Error(`numeroLoja ${alvo}: ${unicos.length} pedidos no Bling (${lista.map(c => c.numero || c.id).join(', ')}) e ${validos.length} sem cancelamento — nao escolho: conferir no Bling qual e o da venda`);
  err.codigo = 'pedido_bling_ambiguo'; err.candidatos = lista;
  throw err;
}

async function buscarPedidoPorNumeroLoja(loja, orderSn, opts = {}) {
  // 13/08 — o filtro `numeroLoja` do Bling e IGNORADO: ele responde a lista geral
  // (mais recentes primeiro). Pro fluxo do dia isso bastava, porque o pedido novo
  // esta nas primeiras posicoes. Pro RE-SYNC de pedidos antigos nao: o de 09/08
  // caia fora das 10 primeiras e voltava como "nao encontrado". Entao paginamos e
  // so aceitamos casamento EXATO — o teto evita varrer o historico inteiro.
  const maxPaginas = Number(opts.maxPaginas) || 1;
  const porPagina = maxPaginas > 1 ? 100 : 10;
  const alvoP = String(orderSn).trim();
  let pedidos = [];
  for (let pagina = 1; pagina <= maxPaginas; pagina++) {
    const url = `${BLING_BASE}/pedidos/vendas?numeroLoja=${encodeURIComponent(orderSn)}&limite=${porPagina}&pagina=${pagina}`;
    const response = await blingFetch(loja, url);
    const data = await response.json();
    if (!response.ok) {
      throw new Error(`[${loja.key}] Bling buscarPedidoPorNumeroLoja erro: ${JSON.stringify(data)}`);
    }
    const lote = data.data || [];
    pedidos = pedidos.concat(lote);
    /* 17/12 (A258): TODOS os que casam nesta pagina — o primeiro nao decide sozinho */
    const achadosAqui = lote.filter(p => String((p && p.numeroLoja) || '').trim() === alvoP);
    if (achadosAqui.length) return escolherPedido(loja, alvoP, achadosAqui);
    if (lote.length < porPagina) break;   // acabou a lista
    if (pagina < maxPaginas) await new Promise(r => setTimeout(r, 400));   // respiro do rate limit do Bling
  }
  if (pedidos.length === 0) return null;
  // 12/08 — CAUSA RAIZ das 29 DANFEs trocadas: quando o filtro numeroLoja nao casa
  // (pedido ainda nao importado no Bling, ex. token Shopee vencido), o Bling NAO
  // devolve lista vazia: devolve a lista geral, mais recente primeiro. Pegar
  // pedidos[0] as cegas mandava a NF de OUTRO pedido (ate de outro canal) pro
  // upload_invoice/ship_order, e a Shopee imprimia DANFE alheia na etiqueta.
  // Agora exige casamento EXATO do numeroLoja; sem isso, trata como "sem pedido".
  const alvo = String(orderSn).trim();
  const exatos = pedidos.filter(p => String((p && p.numeroLoja) || '').trim() === alvo);
  if (!exatos.length) {
    console.log(`[bling-api][${loja.key}] numeroLoja ${alvo}: Bling devolveu ${pedidos.length} pedido(s) e NENHUM bate — ignorado (evita NF de outro pedido)`);
    return null;
  }
  return escolherPedido(loja, alvo, exatos);
}

/* 10/12 — o CRON procurava cada pedido so nos 10 mais RECENTES do Bling (o numeroLoja acima e ignorado pela API).
   Pedido que chega na 1a passada ainda sem NF fica pendente e, nas seguintes, ja saiu do topo: AMB 10/12, 11 pedidos
   em "pedido_bling_nao_encontrado" a cada 10 min das 18:40 a 01:00 — o 7796 (261209EW6VAGM4) entre eles, e ele ESTA
   no Bling (o checkout mostra). Sem o pedido do Bling o cron nunca sobe a NF nem organiza o envio.
   Esta busca vale por UM ciclo: pagina a janela de datas so ate achar, e cada pagina lida serve a todos os pedidos
   do ciclo (nao repagina por pedido). Casamento EXATO do numeroLoja, como acima. Erro do Bling SOBE (o ciclo registra
   'erro' no pedido) e a pagina que falhou e relida no proximo pedido — nunca vira "nao encontrado" calado.

   28/12/2026 (Codex A261 — "Busca do Bling interrompida no teto vira pedido inexistente"): com mais de 1.500 pedidos na janela, a busca
   parava na 15a pagina, dizia "nao existe" e no ciclo seguinte recomecava do alto: o que estava na 16a nunca era achado. Agora parar no teto e
   `busca_incompleta` (com a pagina onde parou), e quem ficou assim recomeca DALI no proximo ciclo (`de`) — a ultima pagina e relida, porque os
   pedidos novos empurram os outros pra baixo. O teto de paginas por ciclo e o mesmo; quando alguem esta continuando, os que comecam do alto
   ficam com metade dele. So a lista lida ate o fim diz "nao esta no Bling". */
function criarBuscaPorJanela(loja, { dataInicial, dataFinal, maxPaginas = 15, continuando = false } = {}) {
  const POR_PAGINA = 100;
  const porNumero = new Map();   /* 17/12 (A258): numeroLoja → TODOS os pedidos da janela com ele (nao so o primeiro) */
  const vistoNaPagina = new Map();
  const lidas = new Set();
  let ultima = null;             // a ultima pagina da lista, quando ja se chegou nela
  const gasto = { alto: 0, continua: 0 }, teto = { alto: continuando ? Math.ceil(maxPaginas / 2) : maxPaginas, continua: Math.floor(maxPaginas / 2) };
  const ler = async (pagina) => {
    if (lidas.size) await new Promise(r => setTimeout(r, 400));   // respiro do rate limit do Bling
    const url = `${BLING_BASE}/pedidos/vendas?dataInicial=${dataInicial}&dataFinal=${dataFinal}&limite=${POR_PAGINA}&pagina=${pagina}`;
    const response = await blingFetch(loja, url);
    const data = await response.json();
    if (!response.ok) {
      throw new Error(`[${loja.key}] Bling pedidos da janela ${dataInicial}..${dataFinal} erro: ${JSON.stringify(data)}`);
    }
    if (!data || !Array.isArray(data.data)) {
      throw new Error(`[${loja.key}] Bling pedidos da janela ${dataInicial}..${dataFinal}: resposta sem lista (pagina ${pagina})`);
    }
    lidas.add(pagina);
    for (const p of data.data) {
      const k = String((p && p.numeroLoja) || '').trim();
      if (!k) continue;
      if (!porNumero.has(k)) { porNumero.set(k, []); vistoNaPagina.set(k, pagina); }
      porNumero.get(k).push(p);
    }
    if (data.data.length < POR_PAGINA && (ultima === null || pagina < ultima)) ultima = pagina;   // acabou a lista
  };
  return async function acharNaJanela(orderSn, { de = 1 } = {}) {
    const alvo = String(orderSn).trim(), via = de > 1 ? 'continua' : 'alto';
    for (let pagina = Math.max(1, de); ;) {
      /* achou: le mais UMA — a copia duplicada costuma cair logo ao lado (a lista e por data) */
      if (porNumero.has(alvo)) { pagina = vistoNaPagina.get(alvo) + 1; if (lidas.has(pagina)) break; }
      else if (lidas.has(pagina)) { pagina++; continue; }
      if (ultima !== null && pagina > ultima) break;
      if (gasto[via] >= teto[via]) {
        if (porNumero.has(alvo)) break;
        const err = new Error(`a lista do Bling de ${dataInicial} a ${dataFinal} e grande: li ate a pagina ${pagina - 1} sem achar o pedido, continuo dali no proximo ciclo`);
        err.codigo = 'busca_incompleta'; err.continua_de = Math.max(1, pagina - 1);
        throw err;
      }
      gasto[via]++;
      await ler(pagina);
    }
    return porNumero.has(alvo) ? escolherPedido(loja, alvo, porNumero.get(alvo)) : null;
  };
}

async function buscarPedidoDetalhes(loja, pedidoId) {
  const url = `${BLING_BASE}/pedidos/vendas/${pedidoId}`;
  const response = await blingFetch(loja, url);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(`[${loja.key}] Bling buscarPedidoDetalhes erro: ${JSON.stringify(data)}`);
  }

  return data.data;
}

async function buscarNfPorPedido(loja, pedidoId) {
  const pedido = await buscarPedidoDetalhes(loja, pedidoId);
  if (pedido && pedido.notaFiscal && pedido.notaFiscal.id) {
    return pedido.notaFiscal.id;
  }
  return null;
}

async function buscarNfPorId(loja, nfeId) {
  const url = `${BLING_BASE}/nfe/${nfeId}`;
  const response = await blingFetch(loja, url);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(`[${loja.key}] Bling buscarNfPorId erro: ${JSON.stringify(data)}`);
  }

  return data.data;
}

// Baixa o XML da URL do Bling com retry. O Bling as vezes derruba a conexao
// no meio do download ("Premature close" / ECONNRESET / socket hang up).
// Tentamos ate 4 vezes com espera crescente antes de desistir.
async function baixarXmlComRetry(loja, url, maxTentativas = 4) {
  let ultimoErro;
  for (let tentativa = 1; tentativa <= maxTentativas; tentativa++) {
    try {
      const resp = await fetch(url, {
        agent: blingAgent,
        headers: { 'Connection': 'close', 'Accept': 'application/xml, text/xml, */*' },
        timeout: 30000
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const texto = await resp.text();
      // Valida que veio conteudo de verdade (nao vazio/cortado)
      if (!texto || texto.length < 100) {
        throw new Error(`XML vazio ou muito curto (${texto ? texto.length : 0} chars)`);
      }
      // 28/12/2026 (Codex A259): a pagina de erro e o arquivo cortado no meio passavam daqui (comecam com "<") — baixa de novo
      const est = conferencia.estruturaDoXml(texto);
      if (est.erro) throw new Error(`o arquivo da NF ${est.erro}`);
      if (tentativa > 1) {
        console.log(`[baixarXmlComRetry][${loja.key}] sucesso na tentativa ${tentativa}`);
      }
      return texto;
    } catch (e) {
      ultimoErro = e;
      const msg = String(e.message || '');
      console.log(`[baixarXmlComRetry][${loja.key}] tentativa ${tentativa}/${maxTentativas} falhou: ${msg}`);
      if (tentativa < maxTentativas) {
        // Espera crescente: 1.5s, 3s, 4.5s
        await new Promise(r => setTimeout(r, 1500 * tentativa));
      }
    }
  }
  throw new Error(`[${loja.key}] Falha ao baixar XML do Bling apos ${maxTentativas} tentativas: ${ultimoErro && ultimoErro.message}`);
}

async function baixarXmlAutorizado(loja, nfeId) {
  const nf = await buscarNfPorId(loja, nfeId);

  if (!nf) throw new Error(`[${loja.key}] NF ${nfeId} nao encontrada`);

  const situacao = nf.situacao;
  if (situacao !== 5 && situacao !== 6) {
    throw new Error(`[${loja.key}] NF ${nfeId} nao esta autorizada (situacao=${situacao})`);
  }

  if (!nf.xml) {
    throw new Error(`[${loja.key}] NF ${nfeId} autorizada mas sem campo xml. Resposta: ${JSON.stringify(nf).slice(0, 500)}`);
  }

  // O Bling retorna no campo "xml" uma URL pra baixar o XML, nao o conteudo.
  let xmlConteudo;
  const campoXml = String(nf.xml).trim();
  if (campoXml.startsWith('http://') || campoXml.startsWith('https://')) {
    console.log(`[baixarXmlAutorizado][${loja.key}] campo xml e URL, baixando: ${campoXml}`);
    xmlConteudo = await baixarXmlComRetry(loja, campoXml);
  } else {
    xmlConteudo = campoXml;
  }

  const inicioXml = xmlConteudo.trimStart().slice(0, 60);
  console.log(`[baixarXmlAutorizado][${loja.key}] XML inicio: ${inicioXml}`);
  console.log(`[baixarXmlAutorizado][${loja.key}] tamanho: ${xmlConteudo.length} chars`);
  /* 28/12/2026 (Codex A259 — "XML divergente dos dados da NF é encaminhado à Shopee"): qualquer coisa com um "<" passava. Agora o XML tem que
     estar inteiro e ser DESTA nota: a chave e o numero do cadastro, o emitente, e o protocolo da SEFAZ quando vem. Senao: nada sobe. */
  let cnpjLoja = null;
  try { cnpjLoja = require('./fbs-nf').cnpjDaLoja(loja); } catch (e) { /* sem CNPJ conhecido: confere so contra a chave */ }
  const cf = conferencia.conferirXmlDaNf(xmlConteudo, { chave: nf.chaveAcesso, numero: nf.numero, serie: nf.serie, cnpjLoja });
  if (!cf.ok) throw Object.assign(new Error(`[${loja.key}] NF ${nf.numero || nfeId}: ${cf.motivo}`), { codigo: 'xml_nf_invalido', motivo: cf.motivo });
  if (cf.semProtocolo) console.warn(`[baixarXmlAutorizado][${loja.key}] NF ${nf.numero || nfeId}: o XML veio sem o protocolo da SEFAZ (o Bling diz autorizada)`);

  return {
    chave: cf.chave,
    numero: nf.numero,
    serie: nf.serie,
    xmlConteudo: xmlConteudo,
    situacao: nf.situacao,
    dataEmissao: nf.dataEmissao,
    presenca: cf.presenca
  };
}

module.exports = {
  BLING_BASE,
  buscarPedidoPorNumeroLoja,
  criarBuscaPorJanela,
  escolherPedido,
  buscarPedidoDetalhes,
  buscarNfPorPedido,
  buscarNfPorId,
  baixarXmlAutorizado,
  blingFetch,
  prazoDoBling
};
