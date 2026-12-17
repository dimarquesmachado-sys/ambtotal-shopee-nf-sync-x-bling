// modules/sync-engine.js
// Motor de sincronizacao multi-loja: detecta pedidos sem NF e sincroniza.
// Processa cada loja com suas proprias credenciais.

const shopee = require('./shopee-api');
const bling = require('./bling-api');
const log = require('./supabase-log');
const { lojasConfiguradas, getConfigLoja } = require('./lojas');

// Processa o fluxo completo de UM pedido pra uma loja.
async function processarPedido(loja, orderSn, opts = {}) {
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
    /* 13/09: antes de gritar 'sem NF', conferir se é FULL — nesses a Shopee emite a NF-e e
       despacha do armazém dela; a nota entra no Bling pelo XML que importamos, sem vínculo
       com o pedido. Três alarmes de 11 a 13/09 eram exatamente isso. */
    const ff = await shopee.ehPedidoFull(loja, orderSn);
    if (ff.full) {
      return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id,
               status: 'full_shopee_ignorado', detalhe: 'Shopee Full (' + ff.motivo + '): envio e NF-e são da Shopee' };
    }
    return { order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, status: 'sem_nf_bling' };
  }

  const nfData = await bling.baixarXmlAutorizado(loja, nfeId);

  // Tenta subir a NF. Se ja existe na Shopee (erro de duplicada/ja enviada),
  // nao aborta - segue pro organizar envio, que pode ser o que falta.
  let nfJaEstava = false;
  try {
    await shopee.uploadInvoice(loja, orderSn, nfData.xmlConteudo, nfData.chave, nfData.numero);
    await log.logSync({
      order_sn: orderSn, loja: loja.key, pedido_bling_id: pedidoBling.id, nfe_id: nfeId,
      chave_acesso: nfData.chave, status: 'sucesso', etapa: 'upload_invoice'
    });
  } catch (e) {
    const msg = String(e.message || '');
    // Erros que significam "a NF ja esta la" - nao sao falha real
    if (msg.includes('arranged') || msg.includes('duplicat') || msg.includes('already')) {
      nfJaEstava = true;
      console.log(`[sync-engine][${loja.key}] NF ja estava na Shopee p/ ${orderSn}, seguindo pro envio`);
    } else {
      throw e; // erro real no upload, aborta
    }
  }

  // Aguarda a Shopee processar a NF antes de checar prontidao (validacao SERPRO)
  if (!nfJaEstava) await new Promise(r => setTimeout(r, 30000));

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

// 10/12 — janela de datas da busca do ciclo no Bling. O order_sn da Shopee comeca com AAMMDD do dia da compra (no fuso
// da Shopee, ate 1 dia A FRENTE do Brasil: 261211JBBKANRE apareceu as 16:40 de 10/12 em SP). Vai do pedido mais antigo
// - 2 dias ate amanha. As listas da Shopee cobrem 7 dias, entao data mais velha que 8 dias e lixo: fica em 8. Sem
// nenhuma data legivel, os mesmos 8 dias.
const DIA_MS = 864e5;
function janelaDosPedidos(orderSns, agora = new Date()) {
  const hoje = Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate());
  let menor = null;
  for (const sn of orderSns || []) {
    const m = /^(\d{2})(\d{2})(\d{2})/.exec(String(sn || '').trim());
    if (!m) continue;
    const mes = Number(m[2]), dia = Number(m[3]);
    if (mes < 1 || mes > 12 || dia < 1 || dia > 31) continue;
    const t = Date.UTC(2000 + Number(m[1]), mes - 1, dia);
    if (t > hoje + DIA_MS) continue;   // data no futuro nao e data de compra
    if (menor === null || t < menor) menor = t;
  }
  if (menor === null || menor < hoje - 8 * DIA_MS) menor = hoje - 8 * DIA_MS;
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  return { dataInicial: iso(menor - 2 * DIA_MS), dataFinal: iso(hoje + DIA_MS) };
}

// Ciclo de UMA loja.
async function cicloLoja(loja, { dryRun = false } = {}) {
  const resultado = {
    loja: loja.key,
    detectados: 0, processados: 0, sucessos: 0, erros: 0, detalhes: []
  };

  console.log(`[sync-engine][${loja.key}] === Iniciando ciclo ===`);

  // Busca 2 grupos:
  // 1) INVOICE_PENDING: pedidos que precisam ter a NF enviada (+ organizar envio depois)
  // 2) READY_TO_SHIP: pedidos que ja tem NF mas podem ter envio nao organizado
  let pendentesNf = [];
  let readyToShip = [];
  try {
    pendentesNf = await shopee.listarPedidosPendentesNf(loja, 7);
  } catch (e) {
    console.error(`[sync-engine][${loja.key}] Erro listando INVOICE_PENDING:`, e.message);
    resultado.erro_geral = e.message;
    return resultado;
  }
  try {
    readyToShip = await shopee.listarPedidosReadyToShip(loja, 7);
  } catch (e) {
    console.error(`[sync-engine][${loja.key}] Erro listando READY_TO_SHIP:`, e.message);
    // nao aborta - segue com os INVOICE_PENDING ao menos
  }

  // Junta as duas listas sem duplicar order_sn
  const mapa = new Map();
  for (const p of pendentesNf) mapa.set(p.order_sn, p);
  for (const p of readyToShip) if (!mapa.has(p.order_sn)) mapa.set(p.order_sn, p);
  const listaPedidos = Array.from(mapa.values());

  if (listaPedidos.length === 0) {
    console.log(`[sync-engine][${loja.key}] Nenhum pedido pendente (NF ou envio)`);
    return resultado;
  }

  resultado.detectados = listaPedidos.length;
  console.log(`[sync-engine][${loja.key}] Detectados ${listaPedidos.length} (INVOICE_PENDING=${pendentesNf.length}, READY_TO_SHIP=${readyToShip.length})`);

  if (dryRun) {
    resultado.detalhes = listaPedidos.map(p => ({ order_sn: p.order_sn, status: 'dry_run' }));
    return resultado;
  }

  const acharNaJanela = bling.criarBuscaPorJanela(loja, janelaDosPedidos(listaPedidos.map(p => p.order_sn)));

  for (const ped of listaPedidos) {
    const orderSn = ped.order_sn;
    resultado.processados++;
    try {
      if (await log.jaSincronizado(orderSn, 6)) {
        resultado.detalhes.push({ order_sn: orderSn, status: 'ja_sincronizado_recente' });
        continue;
      }
      const r = await processarPedido(loja, orderSn, { acharNaJanela });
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
      console.error(`[sync-engine][${loja.key}] Erro processando ${orderSn}:`, e.message);
      resultado.erros++;
      resultado.detalhes.push({ order_sn: orderSn, status: 'erro', erro: e.message });
      await log.logSync({ order_sn: orderSn, loja: loja.key, status: 'erro', etapa: 'sync', erro: e.message });
    }
    await new Promise(r => setTimeout(r, 2000));
  }

  console.log(`[sync-engine][${loja.key}] === Fim: ${resultado.sucessos} sucesso, ${resultado.erros} erros ===`);
  return resultado;
}

// Ciclo de TODAS as lojas configuradas (usado pelo cron).
async function cicloTodasLojas({ dryRun = false } = {}) {
  const lojas = lojasConfiguradas();
  const resultado = { inicio: new Date().toISOString(), lojas: {} };

  for (const loja of lojas) {
    resultado.lojas[loja.key] = await cicloLoja(loja, { dryRun });
  }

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

module.exports = { cicloLoja, cicloTodasLojas, sincronizarPedido, processarPedido, janelaDosPedidos };
