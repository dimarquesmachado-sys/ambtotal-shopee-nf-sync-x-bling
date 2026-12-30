// modules/sync-engine.js
// Motor de sincronizacao multi-loja: detecta pedidos sem NF e sincroniza.
// Processa cada loja com suas proprias credenciais.

const shopee = require('./shopee-api');
const bling = require('./bling-api');
const log = require('./supabase-log');
const conf = require('./shopee-nf-conferencia');
const trava = require('./trava-por-loja');
const estado = require('./estado-do-ciclo');

/* 28/12/2026 (Codex A275 — "Uma loja lenta segura o cron e as operações manuais das três"): as lojas eram atendidas uma depois da outra, sob uma
   trava só, e cada NF nova parava o ciclo 30 s esperando a Shopee validar: dez NFs na primeira loja eram 5 minutos antes de a segunda começar.
   Agora:
     · cada loja tem o ciclo e a trava dela, ao mesmo tempo que as outras;
     · a espera da validação não para a fila: o motor segue com os outros pedidos e volta a cada um quando os 30 s dele passaram;
     · a NF que já subiu fica guardada (nf-enviadas-shopee.json): o ciclo seguinte, ou o serviço que reiniciou no meio, retoma da validação sem
       mandar o XML de novo. Passados 20 min sem ficar pronta, manda outra vez, como antes;
     · cada loja tem um tempo por ciclo; o que não couber fica pro próximo, e quem espera há mais tempo vai na frente. */
const VALIDACAO_MS = 30000;
const RETOMAR_MS = 20 * 60000;
const ORCAMENTO_MS = 9 * 60000;
const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
const { lojasConfiguradas, getConfigLoja } = require('./lojas');

// Processa o fluxo completo de UM pedido pra uma loja: a nota, a espera da validacao e o envio.
async function processarPedido(loja, orderSn, opts = {}) {
  const a = await prepararNota(loja, orderSn, opts);
  if (a.status) return a;
  if (a.validaEm > Date.now()) await dorme(a.validaEm - Date.now());
  return organizarEnvio(loja, orderSn, a);
}

/* A 1a metade: confere quem envia, acha a NF e a sobe. → o resultado final (tem `status`), ou o que a 2a metade precisa
   ({ pedidoBling, nfeId, nfData, notaSemConferir, validaEm }: `validaEm` = quando da pra conferir a prontidao) */
async function prepararNota(loja, orderSn, opts = {}) {
  /* 28/12/2026 (Codex A256 — "A NF de um pedido Full com vínculo no Bling segue o fluxo de envio próprio"): QUEM ENVIA vem antes de tudo. Só se
     perguntava quando o Bling não tinha NF; com a nota ligada (conciliação ou à mão), o motor subia o XML e organizava uma remessa que é da
     Shopee. Full: nada nosso a fazer. Sem dar pra saber (a consulta falhou, ou o pedido veio sem marcador): não escreve, confere no próximo
     ciclo. O ciclo traz a resposta pronta, em lote (opts.logistica); o que faltar é perguntado aqui. */
  let quem = opts.logistica && opts.logistica.get(orderSn);
  if (!quem || quem.desconhecido) quem = await shopee.ehPedidoFull(loja, orderSn);
  if (quem.full) return { order_sn: orderSn, loja: loja.key, status: 'full_shopee_ignorado', detalhe: 'Shopee Full (' + quem.motivo + '): envio e NF-e são da Shopee' };
  if (quem.desconhecido) return { order_sn: orderSn, loja: loja.key, status: 'logistica_a_conferir', detalhe: 'não deu pra saber se o envio é nosso ou da Shopee (' + quem.motivo + ') — nada foi enviado, confiro no próximo ciclo' };
  /* 10/09: a busca sem janela via só os 10 pedidos mais RECENTES do Bling (o filtro
     numeroLoja é ignorado pela API — ver bling-api.js) — pedido de ontem já estava
     fora do topo e a rota manual respondia pedido_bling_nao_encontrado MESMO com o
     numeroLoja preenchido. As rotas manuais passam janela funda (12 páginas, como o
     re-sync aprendeu); o CRON segue sem opts (pedido novo está no topo, e paginar
     fundo a cada não-importado multiplicaria chamadas ao Bling). 10/12: o topo NÃO basta — ver abaixo. */
  let pedidoBling;
  try {
    pedidoBling = await bling.buscarPedidoPorNumeroLoja(loja, orderSn, { maxPaginas: Number(opts.maxPaginas) || 1 });
    /* 10/12: fora do topo, o CRON procura na janela de datas do ciclo (ver criarBuscaPorJanela no bling-api.js) —
       o pedido que esperava a NF ficava "nao encontrado" pra sempre. */
    if (!pedidoBling && typeof opts.acharNaJanela === 'function') pedidoBling = await opts.acharNaJanela(orderSn);
  } catch (e) {
    /* 28/12 (Codex A261): parou no teto de paginas — nao e "nao esta no Bling"; o proximo ciclo continua dali */
    if (e && e.codigo === 'busca_incompleta') return { order_sn: orderSn, loja: loja.key, status: 'busca_bling_incompleta', detalhe: String(e.message).slice(0, 300), continua_de: e.continua_de };
    /* 17/12 (Codex A258): dois pedidos no Bling com este numeroLoja e nenhum criterio separa — nada segue pro envio */
    if (e && e.codigo === 'pedido_bling_ambiguo') {
      return { order_sn: orderSn, loja: loja.key, status: 'pedido_bling_ambiguo', detalhe: String(e.message).slice(0, 300), candidatos: e.candidatos };
    }
    throw e;
  }
  if (!pedidoBling) {
    return { order_sn: orderSn, loja: loja.key, status: 'pedido_bling_nao_encontrado' };
  }

  const nfeId = await bling.buscarNfPorPedido(loja, pedidoBling.id);
  if (!nfeId) {
    /* (13/09: o Full também chega aqui sem NF — a Shopee emite a nota e despacha do armazém dela; desde 28/12 ele já saiu lá em cima) */
    return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, status: 'sem_nf_bling' };
  }

  let nfData;
  try { nfData = await bling.baixarXmlAutorizado(loja, nfeId); }
  catch (e) {
    /* 28/12 (A259): o XML não é o desta nota, ou veio quebrado — nada sobe, e o motivo fica registrado */
    if (e && e.codigo === 'xml_nf_invalido') return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, status: 'xml_nf_invalido', detalhe: String(e.motivo || e.message).slice(0, 300) };
    throw e;
  }

  // Tenta subir a NF. Se ja existe na Shopee (erro de duplicada/ja enviada),
  // nao aborta - segue pro organizar envio, que pode ser o que falta.
  let notaSemConferir = null, validaEm = 0;
  const jaSubiu = conf.quandoEnviamos(loja.key, orderSn, nfData.chave);
  if (jaSubiu && Date.now() - jaSubiu < RETOMAR_MS) {
    console.log(`[sync-engine][${loja.key}] ${orderSn}: a NF ${nfData.numero} subiu ha ${Math.round((Date.now() - jaSubiu) / 1000)} s, retomo da validacao (sem reenviar)`);
    return { pedidoBling, nfeId, nfData, notaSemConferir, validaEm: jaSubiu + VALIDACAO_MS };
  }
  try {
    await shopee.uploadInvoice(loja, orderSn, nfData.xmlConteudo, nfData.chave, nfData.numero);
    conf.anotarNotaEnviada(loja.key, orderSn, nfData.chave);   // (A257) a prova de qual nota subiu, pra quando a Shopee disser "ja tem"
    await log.logSync({
      order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId,
      chave_acesso: nfData.chave, status: 'sucesso', etapa: 'upload_invoice'
    });
    validaEm = Date.now() + VALIDACAO_MS;   // a Shopee processa a NF antes de liberar o envio (validacao SERPRO)
  } catch (e) {
    // "ja tem nota" nao e falha — mas TAMBEM NAO E PROVA de que a nota de la e a certa (28/12, Codex A257): confere qual e
    const recusa = conf.lerRecusaDaNota(e);
    if (recusa === 'presenca') return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, chave: nfData.chave, status: 'nf_presenca_recusada', detalhe: 'NF ' + nfData.numero + ' com indPres ' + nfData.presenca };
    if (recusa !== 'ja_tem') throw e; // erro real no upload, aborta
    const c = await qualNotaEstaLa(loja, orderSn, nfData);
    if (c.tipo === 'diverge') {
      console.warn(`[sync-engine][${loja.key}] ${orderSn}: ${c.motivo} — envio NAO organizado`);
      return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, chave: nfData.chave, status: 'nf_divergente_na_shopee', detalhe: c.motivo };
    }
    if (c.tipo === 'sem_nota') notaSemConferir = c.motivo;
    console.log(`[sync-engine][${loja.key}] NF ja estava na Shopee p/ ${orderSn}: ${c.motivo}`);
  }

  return { pedidoBling, nfeId, nfData, notaSemConferir, validaEm };
}

/* A 2a metade: a NF esta la (e validada, se subiu agora) — confere a prontidao e organiza o envio. So fala com a Shopee. */
async function organizarEnvio(loja, orderSn, { pedidoBling, nfeId, nfData, notaSemConferir }) {
  // Antes de organizar envio, CHECA se o pedido esta pronto (recomendacao oficial
  // Shopee FAQ 727: so chamar ship_order quando READY_TO_SHIP e nao arranjado).
  // Isso evita chamadas que falhariam e derrubariam a taxa de sucesso do app.
  let prontidao;
  try {
    prontidao = await shopee.checarProntidaoEnvio(loja, orderSn);
  } catch (e) {
    /* 15/12 (auditoria do Codex A253) erro no check e "nao sei", nao "pronto": nao organiza agora — o proximo ciclo tenta
       de novo (antes: pronto=true e ship_order sem conferir nada) */
    console.log(`[sync-engine][${loja.key}] erro ao checar prontidao ${orderSn}: ${e.message} - tenta no proximo ciclo`);
    prontidao = { pronto: false, jaArranjado: false, desconhecido: true, status: 'check_erro' };
  }

  if (prontidao.impedido) {
    /* 15/12 (A254) cancelado ou em cancelamento — antes contava como "ja organizado" e virava SUCESSO */
    console.log(`[sync-engine][${loja.key}] ${orderSn} cancelado/em cancelamento (status=${prontidao.status}): nao organiza`);
    return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, chave: nfData.chave, status: 'impedido_cancelamento', order_status: prontidao.status };
  }

  if (prontidao.jaArranjado) {
    console.log(`[sync-engine][${loja.key}] ${orderSn} envio ja organizado (status=${prontidao.status}), nada a fazer`);
    return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, chave: nfData.chave, status: 'sucesso', detalhe: 'ja_arranjado' };
  }

  if (prontidao.multiVolume) {
    /* 17/12/2026 (auditoria do Codex A255): pedido com mais de um volume e nem todos organizados — não organiza sozinho (o
       ship_order só com o order_sn não diz o pacote) e NÃO conclui: fica registrado pra conferir no Seller Center */
    console.log(`[sync-engine][${loja.key}] ${orderSn} tem ${prontidao.volumes} volumes (${prontidao.organizados} organizado(s)): conferir no Seller Center`);
    return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, chave: nfData.chave, status: 'multi_volume_conferir',
             detalhe: prontidao.organizados + ' de ' + prontidao.volumes + ' volumes organizados — conferir e organizar no Seller Center' };
  }

  if (!prontidao.pronto) {
    // Ainda nao esta READY_TO_SHIP (NF em validacao, alocando, etc).
    // NAO chama ship_order agora - sera tentado no proximo ciclo do cron.
    console.log(`[sync-engine][${loja.key}] ${orderSn} ainda nao pronto p/ envio (status=${prontidao.status}), tentar proximo ciclo`);
    return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, chave: nfData.chave, status: 'aguardando_prontidao', order_status: prontidao.status };
  }

  if (notaSemConferir) {
    /* 28/12 (A257): pronto pra organizar, mas ninguém confirmou que a nota de lá é a desta venda — não organiza sozinho */
    return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, chave: nfData.chave, status: 'nf_a_conferir', detalhe: notaSemConferir };
  }

  // Pedido READY_TO_SHIP -> organiza envio/coleta. Se falhar por estado, nao e erro real.
  try {
    await shopee.shipOrder(loja, orderSn);
    await log.logSync({
      order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId,
      chave_acesso: nfData.chave, status: 'sucesso', etapa: 'ship_order'
    });
  } catch (e) {
    const msg = String(e.message || '');
    /* 17/12 (Codex A280): o ship_order foi e a resposta se perdeu — pode ter organizado. Não repete agora: o próximo ciclo
       relê a prontidão (organizado vira sucesso; não organizado tenta de novo) */
    if (e && e.incerto) {
      console.log(`[sync-engine][${loja.key}] ${orderSn} ship_order com resultado incerto: confere no proximo ciclo`);
      return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, chave: nfData.chave, status: 'envio_incerto', detalhe: msg.slice(0, 160) };
    }
    // Erros de estado/timing que NAO sao falha real nossa - serao resolvidos no proximo ciclo.
    if (msg.includes('arranged') || msg.includes('already') || msg.includes('has been') ||
        msg.includes('not ready') || msg.includes('lack_of_invoice_data') || msg.includes('Pending invoice')) {
      console.log(`[sync-engine][${loja.key}] ${orderSn} envio nao concluido (estado/timing), tentar proximo ciclo`);
      return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, chave: nfData.chave, status: 'aguardando_prontidao', detalhe: msg.slice(0, 120) };
    } else {
      throw e;
    }
  }

  return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId, chave: nfData.chave, status: 'sucesso' };
}

/* 28/12/2026 (Codex A257): a Shopee disse que o pedido já tem nota. É a NF autorizada desta venda?
   1º a nota que a própria Shopee mostra no pedido; se ela não disser, 2º a que ESTE serviço subiu e ela aceitou (guardada por pedido, ou no
   registro dos últimos eventos). → { tipo: 'confere' | 'diverge' | 'sem_nota', motivo } */
async function qualNotaEstaLa(loja, orderSn, nf) {
  const fim = (c) => String(c || '').slice(-8);
  let erro = null, la = null;
  try { la = typeof shopee.notaDoPedido === 'function' ? await shopee.notaDoPedido(loja, orderSn) : null; } catch (e) { erro = String((e && e.message) || e).slice(0, 120); }
  const r = conf.compararNota(la, nf);
  if (r === 'confere') return { tipo: 'confere', motivo: 'a nota que a Shopee tem e a desta venda (NF ' + nf.numero + ')' };
  if (r === 'diverge') return { tipo: 'diverge', motivo: 'a Shopee tem OUTRA nota neste pedido (' + (la.number ? 'NF ' + la.number + ', ' : '') + 'chave final ' + fim(la.access_key) + '); a desta venda e a NF ' + nf.numero + ' (final ' + fim(nf.chave) + ') — trocar no Seller Center' };
  let nossa = conf.notaQueEnviamos(loja.key, orderSn);
  if (!nossa && typeof log.lerLogDoDisco === 'function') {
    const reg = log.lerLogDoDisco(400).find(x => x && x.order_sn === orderSn && (!x.loja || x.loja === loja.key) && x.etapa === 'upload_invoice' && x.status === 'sucesso' && x.chave_acesso);
    nossa = reg ? String(reg.chave_acesso).replace(/\D/g, '') : null;
  }
  if (nossa && nossa === String(nf.chave).replace(/\D/g, '')) return { tipo: 'confere', motivo: 'e a que nos subimos (NF ' + nf.numero + ')' };
  if (nossa) return { tipo: 'diverge', motivo: 'a nota que subimos antes (final ' + fim(nossa) + ') nao e a que esta no pedido do Bling agora (NF ' + nf.numero + ', final ' + fim(nf.chave) + ') — conferir no Seller Center' };
  return { tipo: 'sem_nota', motivo: 'a Shopee diz que o pedido ja tem nota, mas nao ' + (erro ? 'consegui ler qual e (' + erro + ')' : 'mostra qual e') + ' — conferir no Seller Center se e a NF ' + nf.numero + ' antes de organizar o envio' };
}

// 10/12 — janela de datas da busca do ciclo no Bling. O order_sn da Shopee comeca com AAMMDD do dia da compra (no fuso
// da Shopee, ate 1 dia A FRENTE do Brasil: 261211JBBKANRE apareceu as 16:40 de 10/12 em SP). Vai do pedido mais antigo
// - 2 dias ate amanha, no maximo 8 dias pra tras: um pedido velho nao alarga a janela de todos. Sem nenhuma data legivel,
// os mesmos 8 dias. 28/12 (Codex A262): o pedido velho tem a janela DELE (janelaDoAntigo), em volta do dia da compra.
const DIA_MS = 864e5, DIAS_JANELA = 8;
const isoDia = (t) => new Date(t).toISOString().slice(0, 10);
const oHoje = (agora) => Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate());
/* o dia da compra no numero do pedido (ms), ou null */
function diaDaCompra(sn, agora = new Date()) {
  const m = /^(\d{2})(\d{2})(\d{2})/.exec(String(sn || '').trim());
  if (!m) return null;
  const mes = Number(m[2]), dia = Number(m[3]);
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
  const t = Date.UTC(2000 + Number(m[1]), mes - 1, dia);
  return t > oHoje(agora) + DIA_MS ? null : t;   // data no futuro nao e data de compra
}
function janelaDosPedidos(orderSns, agora = new Date()) {
  const hoje = oHoje(agora), dias = (orderSns || []).map((sn) => diaDaCompra(sn, agora)).filter((t) => t !== null);
  const menor = dias.length ? Math.max(Math.min(...dias), hoje - DIAS_JANELA * DIA_MS) : hoje - DIAS_JANELA * DIA_MS;
  return { dataInicial: isoDia(menor - 2 * DIA_MS), dataFinal: isoDia(hoje + DIA_MS) };
}
/* a janela do pedido mais velho que isso: de 2 dias antes da compra ate 8 depois (o Bling pode ter importado atrasado). null = cabe na geral */
const VELHO_DEMAIS = 90 * DIA_MS;
function janelaDoAntigo(sn, agora = new Date()) {
  const t = diaDaCompra(sn, agora), hoje = oHoje(agora);
  if (t === null || t >= hoje - DIAS_JANELA * DIA_MS || t < hoje - VELHO_DEMAIS) return null;
  return { dataInicial: isoDia(t - 2 * DIA_MS), dataFinal: isoDia(Math.min(t + 8 * DIA_MS, hoje + DIA_MS)) };
}

/* 28/12/2026 (Codex A262 — "Pedido antigo que se torna pronto sai da recuperação automática"): de quantos dias pedir as listas. Sao 7; depois de uma parada,
   o tamanho dela mais 7 (o pedido que ficou pronto no meio e nao mudou desde entao), ate 45. Sem saber de ciclo nenhum (loja nova, ou o
   1o ciclo com este registro), 15. */
function diasDasListas(est, agora = Date.now()) {
  const ult = Date.parse((est && est.ultimo_completo) || '');
  if (!(ult > 0)) return 15;
  const parada = (agora - ult) / DIA_MS;
  return parada <= 1 ? 7 : Math.min(45, Math.ceil(parada) + 7);
}
/* os que o motor acompanha, a Shopee disse que seguem abertos e as listas nao trazem mais: voltam pra fila, poucos por ciclo e de hora em hora */
const ANTIGOS_POR_CICLO = 10, ANTIGO_DE_NOVO_MS = 55 * 60000;
function antigosPraTentar(pendentes, temNaLista, agora = Date.now()) {
  return Object.entries(pendentes || {}).filter(([sn, p]) => p && p.aberto && !temNaLista(sn) && agora - (Date.parse(p.visto_em) || 0) >= ANTIGO_DE_NOVO_MS)
    .sort((a, b) => String(a[1].visto_em).localeCompare(String(b[1].visto_em))).slice(0, ANTIGOS_POR_CICLO).map(([sn]) => sn);
}

/* quem espera ha mais tempo vai na frente (A275): sem isto, com o tempo do ciclo acabando antes da lista, o fim dela nunca chegava */
const _ultimaVez = new Map();   // loja → Map(order_sn → quando foi tentado)
function porEspera(lojaKey, lista) {
  const antes = _ultimaVez.get(lojaKey) || new Map(), agora = new Map();
  for (const p of lista) if (antes.has(p.order_sn)) agora.set(p.order_sn, antes.get(p.order_sn));
  _ultimaVez.set(lojaKey, agora);   // (so os que continuam na lista)
  return lista.slice().sort((a, b) => (agora.get(a.order_sn) || 0) - (agora.get(b.order_sn) || 0));
}

/* (Codex #61) os que ficaram pra trás e não estão nas listas (que só cobrem 7 dias): pergunta por eles, em vez de supor que foram resolvidos.
   DEPOIS dos pedidos do dia e uma consulta por ciclo (o tempo do ciclo é dos que estão nas listas); os que esperam a resposta há mais tempo na frente */
async function perguntarPelosDeFora(loja, resultado) {
  const naLista = new Set(resultado.na_lista), pend = estado.ler(loja.key).pendentes || {};
  const fora = Object.keys(pend).filter(sn => !naLista.has(sn)).sort((a, b) => String(pend[a].perguntado_em || '').localeCompare(String(pend[b].perguntado_em || '')));
  const sit = fora.length && typeof shopee.situacaoDosPedidos === 'function' ? await shopee.situacaoDosPedidos(loja, fora) : new Map();
  Object.defineProperty(resultado, 'fora_da_lista', { value: Object.fromEntries(sit), enumerable: false });
}

// Ciclo de UMA loja.
async function cicloLoja(loja, opts = {}) {
  const resultado = await cicloDaLista(loja, opts);
  if (!opts.dryRun) await perguntarPelosDeFora(loja, resultado);
  return resultado;
}

async function cicloDaLista(loja, { dryRun = false, orcamentoMs = ORCAMENTO_MS } = {}) {
  const acaba = Date.now() + orcamentoMs;
  const resultado = {
    loja: loja.key,
    detectados: 0, processados: 0, sucessos: 0, erros: 0, detalhes: [],
    listas: { aguardando_nf: null, prontos: null }   // (28/12, A276) null = lida; texto = o erro
  };

  console.log(`[sync-engine][${loja.key}] === Iniciando ciclo ===`);

  // Busca 2 grupos:
  // 1) INVOICE_PENDING: pedidos que precisam ter a NF enviada (+ organizar envio depois)
  // 2) READY_TO_SHIP: pedidos que ja tem NF mas podem ter envio nao organizado
  /* 28/12/2026 (Codex A276): a lista que falhou CONTA como erro e fica no estado da loja (estado-do-ciclo.js); a outra segue — antes, sem a dos
     que esperam NF nada rodava, e sem a dos prontos o resumo dizia "nenhum pendente, zero erros" */
  const falhou = (qual, nome, motivo) => {
    console.error(`[sync-engine][${loja.key}] Erro listando ${nome}:`, motivo);
    resultado.listas[qual] = motivo.slice(0, 300);
    resultado.erros++;
    resultado.erro_geral = [resultado.erro_geral, nome + ': ' + resultado.listas[qual]].filter(Boolean).join(' | ');
  };
  const listar = async (qual, nome, fn) => {
    try {
      const l = await fn();
      if (!l.truncado) return l;
      /* (Codex #61) veio pela metade: o que veio é feito, mas a lista não foi lida inteira */
      falhou(qual, nome, 'a lista veio incompleta (' + l.truncado.map(t => t.motivo).join(', ').slice(0, 120) + ')');
      return l;
    } catch (e) { falhou(qual, nome, String(e.message || e)); return []; }
  };
  /* (28/12, A262) pela data da ATUALIZACAO (shopee-api.js): a compra de 8 dias que ficou pronta hoje vem; e, depois de uma parada, mais dias */
  const est = estado.ler(loja.key), dias = diasDasListas(est);
  if (dias !== 7) console.log(`[sync-engine][${loja.key}] listas de ${dias} dias (ultimo ciclo completo: ${est.ultimo_completo || 'nenhum'})`);
  const pendentesNf = await listar('aguardando_nf', 'INVOICE_PENDING', () => shopee.listarPedidosPendentesNf(loja, dias));
  const readyToShip = await listar('prontos', 'READY_TO_SHIP', () => shopee.listarPedidosReadyToShip(loja, dias));

  // Junta as duas listas sem duplicar order_sn
  const mapa = new Map();
  for (const p of pendentesNf) mapa.set(p.order_sn, p);
  for (const p of readyToShip) if (!mapa.has(p.order_sn)) mapa.set(p.order_sn, p);
  const antigos = antigosPraTentar(est.pendentes, (sn) => mapa.has(sn));
  for (const sn of antigos) mapa.set(sn, { order_sn: sn });
  const listaPedidos = porEspera(loja.key, Array.from(mapa.values()));
  Object.defineProperty(resultado, 'na_lista', { value: listaPedidos.map(p => p.order_sn), enumerable: false });   // (pro estado; fora da resposta)

  if (listaPedidos.length === 0) {
    console.log(`[sync-engine][${loja.key}] ` + (resultado.erro_geral ? 'nada pra fazer com o que deu pra ler — uma lista falhou' : 'Nenhum pedido pendente (NF ou envio)'));
    return resultado;
  }

  resultado.detectados = listaPedidos.length;
  console.log(`[sync-engine][${loja.key}] Detectados ${listaPedidos.length} (INVOICE_PENDING=${pendentesNf.length}, READY_TO_SHIP=${readyToShip.length}${antigos.length ? ', antigos=' + antigos.length : ''})`);

  if (dryRun) {
    resultado.detalhes = listaPedidos.map(p => ({ order_sn: p.order_sn, status: 'dry_run' }));
    return resultado;
  }

  /* a busca da janela geral, e a do pedido velho (uma por janela); quem parou no teto continua de onde parou (A261) */
  const deOnde = (sn) => Number(((est.pendentes || {})[sn] || {}).continua_de) || 1, buscas = new Map();
  const geral = janelaDosPedidos(listaPedidos.map(p => p.order_sn).filter(sn => !janelaDoAntigo(sn)));
  const acharNaJanela = (sn) => {
    const j = janelaDoAntigo(sn) || geral, k = j.dataInicial + '|' + j.dataFinal;
    if (!buscas.has(k)) buscas.set(k, bling.criarBuscaPorJanela(loja, Object.assign({ continuando: listaPedidos.some(p => deOnde(p.order_sn) > 1) }, j)));
    return buscas.get(k)(sn, { de: deOnde(sn) });
  };

  /* 28/12 (Codex A256): quem envia cada pedido, em lote, antes de mexer em qualquer um */
  const logistica = typeof shopee.logisticaDosPedidos === 'function' ? await shopee.logisticaDosPedidos(loja, listaPedidos.map(p => p.order_sn)) : null;

  /* (29/12) as notas que dizem venda presencial: pro estado, que avisa antes de a Shopee começar a recusar */
  const presenciais = []; Object.defineProperty(resultado, 'presenciais', { value: presenciais, enumerable: false });
  /* o resultado de um pedido, no resumo e no registro */
  let pausa = null;
  const tentar = async (orderSn, fn) => {
    try {
      const r = await fn();
      if (!r) return;   // (ficou esperando a validacao)
      if (r.status === 'sucesso') {
        resultado.sucessos++;
      } else {
        /* Codex #14: gravar `erro: r.status` guardava só o rótulo (ex.: aguardando_prontidao)
           e jogava fora a MENSAGEM da Shopee que o processarPedido preservou em r.detalhe —
           justo o texto que faltou na caça dos 2 pedidos de 10/09 e que motivou este log. */
        await log.logSync({ order_sn: orderSn, loja: loja.key, status: r.status, etapa: r.etapa || 'detect',
                            erro: r.detalhe ? (r.status + ': ' + String(r.detalhe).slice(0, 400)) : r.status,
                            pedido_bling_id: r.pedido_bling_id, nfe_id: r.nfe_id, chave_acesso: r.chave });
      }
      resultado.detalhes.push(r);
    } catch (e) {
      if (e && e.codigo === 'bling_em_pausa') { pausa = e; return; }   // (A277) nao e falha do pedido: ele fica pro proximo ciclo
      console.error(`[sync-engine][${loja.key}] Erro processando ${orderSn}:`, e.message);
      resultado.erros++;
      resultado.detalhes.push({ order_sn: orderSn, status: 'erro', erro: e.message });
      await log.logSync({ order_sn: orderSn, loja: loja.key, status: 'erro', etapa: 'sync', erro: e.message });
    }
  };
  /* os que subiram a NF e esperam a Shopee validar, na ordem em que ficam prontos */
  const validando = [];
  const organizarOsProntos = async (esperar) => {
    while (validando.length && (esperar || validando[0].validaEm <= Date.now())) {
      const v = validando.shift();
      if (v.validaEm > Date.now()) await dorme(v.validaEm - Date.now());
      await tentar(v.orderSn, () => organizarEnvio(loja, v.orderSn, v));
    }
  };

  const vez = _ultimaVez.get(loja.key);
  const adiar = (motivo) => { resultado.adiados = listaPedidos.length - resultado.processados; resultado.motivo_adiados = motivo; };
  for (let i = 0; i < listaPedidos.length; i++) {
    const orderSn = listaPedidos[i].order_sn;
    await organizarOsProntos(false);
    if (Date.now() >= acaba) { adiar('o tempo do ciclo acabou'); break; }
    vez.set(orderSn, Date.now());
    if (await log.jaSincronizado(orderSn, 6, loja.key)) {
      resultado.processados++;
      resultado.detalhes.push({ order_sn: orderSn, status: 'ja_sincronizado_recente' });
      continue;
    }
    await tentar(orderSn, async () => {
      const a = await prepararNota(loja, orderSn, { acharNaJanela, logistica });
      if (a.nfData && conf.presencaErrada(a.nfData.presenca)) presenciais.push({ order_sn: orderSn, nf: a.nfData.numero, valor: a.nfData.presenca });
      if (a.status) return a;
      if (a.validaEm > Date.now()) { validando.push(Object.assign({ orderSn }, a)); validando.sort((x, y) => x.validaEm - y.validaEm); return null; }
      return organizarEnvio(loja, orderSn, a);
    });
    if (pausa) {
      /* (A277) o Bling pediu pausa nesta conta: cabe no tempo do ciclo, espera (e organiza os que ja tem a NF) e volta NESTE pedido; nao cabe,
         ele e os que faltam ficam pro proximo ciclo */
      const { ate, message } = pausa;
      pausa = null;
      vez.delete(orderSn);
      if (!(ate < acaba)) { adiar(message); break; }
      while (validando.length && validando[0].validaEm < ate) { await dorme(validando[0].validaEm - Date.now()); await organizarOsProntos(false); }
      await dorme(ate - Date.now());
      i--;
      continue;
    }
    resultado.processados++;
    await dorme(2000);
  }
  await organizarOsProntos(true);
  if (resultado.adiados) console.warn(`[sync-engine][${loja.key}] ${resultado.adiados} pedido(s) ficam pro proximo ciclo: ${resultado.motivo_adiados}`);

  console.log(`[sync-engine][${loja.key}] === Fim: ${resultado.sucessos} sucesso, ${resultado.erros} erros ===`);
  return resultado;
}

// Ciclo de TODAS as lojas configuradas (usado pelo cron).
async function cicloTodasLojas({ dryRun = false, orcamentoMs } = {}) {
  const lojas = lojasConfiguradas();
  const resultado = { inicio: new Date().toISOString(), lojas: {} };

  /* (A275) as lojas ao mesmo tempo, cada uma com a trava dela; o erro de uma nao tira as outras */
  await Promise.all(lojas.map(async (loja) => {
    const soltar = dryRun ? () => {} : trava.pegar(loja.key, 'ciclo automático');
    if (!soltar) {
      resultado.lojas[loja.key] = { loja: loja.key, ocupada: trava.quemOcupa(loja.key) };
      console.log(`[sync-engine][${loja.key}] ocupada (${(trava.quemOcupa(loja.key) || {}).quem}): fica pro proximo disparo`);
      return;
    }
    try { resultado.lojas[loja.key] = await cicloLoja(loja, { dryRun, orcamentoMs }); }
    catch (e) { console.error(`[sync-engine][${loja.key}] ciclo falhou:`, e.message); resultado.lojas[loja.key] = { loja: loja.key, erro_geral: e.message }; }
    finally { if (!dryRun) estado.anotar(loja.key, resultado.lojas[loja.key]); soltar(); }
  }));

  resultado.fim = new Date().toISOString();
  return resultado;
}

// Sincroniza UM pedido especifico de UMA loja (pra testes manuais).
async function sincronizarPedido(lojaKey, orderSn, opts = {}) {
  const loja = getConfigLoja(lojaKey);
  console.log(`[sync-engine][${loja.key}] Sincronizando pedido especifico: ${orderSn}`);
  const r = await processarPedido(loja, orderSn, opts);
  if (r.status !== 'sucesso') {
    throw new Error(`Falha ao sincronizar ${orderSn}: ${r.status}`);
  }
  await log.logSync({
    order_sn: orderSn, loja: loja.key, pedido_bling_id: r.pedido_bling_id,
    nfe_id: r.nfe_id, chave_acesso: r.chave, status: 'sucesso', etapa: 'manual_sync'
  });
  return r;
}

module.exports = { cicloLoja, cicloTodasLojas, sincronizarPedido, processarPedido, janelaDosPedidos, janelaDoAntigo, diasDasListas, antigosPraTentar };
