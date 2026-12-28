// modules/fbs-nf.js
// =============================================================================
// Importação dos XMLs das NF-e do Shopee Full (FBS) — mesmo desenho do Magalu.
//
// A Shopee, no Full, EMITE as NF-e (a mercadoria sai do CD dela). Este módulo
// PUXA esses XMLs pela API oficial (fluxo de 3 etapas), junta num ZIP, separa
// por chave de acesso e deduplica pelas que já foram importadas. Quem sobe no
// Bling é a extensão do navegador (a API do Bling não importa XML) — este
// módulo só entrega o ZIP de XMLs NOVOS pronto pra ela.
//
// Fluxo FBS (confirmado 31/07, todos POST /api/v2/order/...):
//   1) generate_fbs_invoices  { batch_download: { start, end, document_type, file_type, document_status } }
//        → result_list[].request_id (número). start/end = AAAAMMDD numérico.
//        document_type: 1=Remessa 2=Return 3=RetSimbólico 4=VENDA 5=Entrada 6=RemSimb 7=Todos
//        file_type: 1=XML 2=PDF 3=ambos | document_status: 1=autorizadas
//   2) get_fbs_invoices_result { request_id_list: { request_id: [...] } }
//        → result_list[].status = PROCESSING | AVAILABLE | DOWNLOADED | ERROR
//   3) download_fbs_invoices   { request_id_list: { request_id: [...] } }
//        → response[].file_link (ZIP no CDN, EXPIRA em 30min → baixar na hora)
// =============================================================================

const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');
const AdmZip = require('adm-zip');
const shopee = require('./shopee-api');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const NF_DIR = path.join(DATA_DIR, 'fbs-nf');

// Quantos dias pra trás cada rodada cobre (o Bling deduplica por chave, então
// cobrir demais não faz mal; a extensão só importa o que é novo).
const NF_DIAS = Number(process.env.FBS_NF_DIAS || 30);
// Quantos ZIPs guardar em disco por loja (limpeza).
const NF_MANTER = Number(process.env.FBS_NF_MANTER || 20);
// Espera entre tentativas de status (a tarefa leva alguns segundos pra ficar pronta).
const STATUS_ESPERA_MS = Number(process.env.FBS_STATUS_ESPERA_MS || 6000);
const STATUS_MAX_TENT = Number(process.env.FBS_STATUS_MAX_TENT || 20);

// Quais tipos de documento buscar. Por padrão VENDA (4). A operação de Full
// gera também Remessa (1) e às vezes Entrada/Retorno; o dono pode ampliar por
// env (ex.: "4,1,5"). Cada tipo vira uma tarefa separada na etapa 1.
function tiposDoc() {
  return String(process.env.FBS_DOC_TYPES || '4')
    .split(',').map(s => Number(s.trim())).filter(n => n >= 1 && n <= 7);
}

function ensureDir(d) { try { fs.mkdirSync(d, { recursive: true }); } catch (e) {} }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// AAAAMMDD numérico no fuso de São Paulo (o serviço roda TZ=America/Sao_Paulo,
// mas forçamos o timeZone pra não depender da env).
function ymdSP(d) {
  const s = (d || new Date()).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }); // AAAA-MM-DD
  return Number(s.replace(/-/g, ''));
}
function ymdRotulo(n) { const s = String(n); return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`; }

// ── ETAPA 1: gera as tarefas de um tipo de documento, devolve os request_id ──
/* 16/09 — AVISO DA SHOPEE (e-mail de 16/09, válido a partir de 30/10/2026): o CNPJ passa a
   ser OBRIGATÓRIO no generate_fbs_invoices, um por requisição, e precisa ser de filial
   registrada do seller. Sem isso, a importação das NF-e do Full para de funcionar naquela
   data — em silêncio do nosso lado, porque hoje a chamada simplesmente não manda o campo.

   Por que atrás de uma chave (FBS_ENVIAR_CNPJ=1) e não ligado direto: não dá pra testar a API
   da Shopee daqui, e mandar um campo novo ANTES de a mudança valer pode ser aceito ou pode
   dar erro — e errar aqui derruba a importação de NF hoje, pra consertar um problema de
   outubro. Com a chave, o dono liga, confere numa rodada e deixa ligado.

   O que NÃO nos afeta, conferido: o `file_name` novo ({CNPJ}FULLInvoiceXML{n}.zip), porque
   nós mesmos nomeamos os zips que salvamos; e os document_type novos, porque só pedimos os
   que já usamos. */
/* 16/09 — o dono confirmou que NÃO há CNPJ separado de filial: é o mesmo da empresa. Então
   dá pra descobrir sozinho, sem ele digitar nada: a CHAVE DE ACESSO de toda NF-e que já
   importamos carrega o CNPJ do emitente nas posições 7 a 20, e nós já guardamos essas chaves
   por loja pra deduplicar. O dado estava em casa.
   A env continua existindo e GANHA do descoberto — se um dia a Shopee exigir um CNPJ de
   filial diferente, é só defini-la, sem mexer em código. */
// ⚠️ O LEMBRETE DE 30/10 MORA NO CODIGO, NAO NA MEMORIA DE NINGUEM.
//
// [stated 16/09] "eu nao vou lembrar. vc consegue lembrar?" — nao de forma
// confiavel: eu leio minhas anotacoes quando ele fala comigo, mas nada me
// cutuca numa data.
//
// 📌 O que funciona e o que ele mesmo descobriu hoje: principio depende de
// alguem lembrar; CODIGO AVISA SOZINHO. A data fica aqui, e o aviso aparece
// justamente quando ele abre o painel pra trabalhar.
//
// O QUE ACONTECE, POR FASE:
//   ate 24/10   silencio (nada a fazer, a Shopee recusa o campo hoje)
//   25→29/10    AVISO: ligue a env, a virada esta chegando
//   30/10 em diante, SEM a env:  ALERTA — a busca vai falhar
//
// ⚠️ A janela de 5 dias existe pra ele ligar e CONFERIR com calma, em vez de
// descobrir no dia com o galpao operando.
// ⚠️ b-tdz2 (Codex, P2): a data e do CALENDARIO DE SAO PAULO, nao UTC.
//
// `Date.UTC(2026,9,30)` chega a zero as 21:00 de 29/10 em Sao Paulo — nas
// 3 horas finais do dia 29 o aviso ja diria "atrasado", e o dono acharia
// que perdeu o prazo tendo um dia inteiro pela frente.
//
// 📌 O resto deste modulo ja trata data em America/Sao_Paulo (ymdSP). Uso
// 03:00 UTC = 00:00 em SP (UTC-3), entao a virada acontece na meia-noite
// dele.
const CNPJ_OBRIGATORIO_EM = Date.UTC(2026, 9, 30, 3, 0, 0);   // 00:00 de 30/10 em SP

function avisoPrazoCnpj(loja) {
  // ⚠️ b-av3 (Codex, P2): LOJA SEM FULL NAO PRECISA DESTE AVISO.
  //
  // Quem declarou `<PREFIXO>_FBS=0` nao usa Shopee Full — nao vai chamar a
  // API, nao tem o que ligar, e receberia um alerta urgente sobre um prazo
  // que nao a atinge.
  //
  // 📌 Alerta que nao cabe e como vermelho falso em teste: ensina a ignorar
  // o que importa. GOOD e Girassol estao nesse caso hoje.
  if (String(loja && loja.fbs) === 'nao') return null;

  // ⚠️ b-tdz2 (Codex, P2): LIGADO NAO E O MESMO QUE RESOLVIDO.
  //
  // Se a env esta ligada mas a loja nao tem CNPJ (empresa nova no Full, sem
  // nota importada ainda e sem `FBS_CNPJ_<LOJA>`), o `fbsGerar` manda SEM o
  // campo — e depois de 30/10 a Shopee recusa.
  //
  // ⚠️ Eu calava o aviso justamente nesse caso: a env ligada dava a
  // impressao de resolvido, e o unico sinal restante seria a busca falhando
  // sem ninguem entender por que.
  const ligado = String(process.env.FBS_ENVIAR_CNPJ || '') === '1';
  const temCnpj = !!cnpjDaLoja(loja);
  // ⚠️ a funcao ja declara `agora` mais abaixo — reuso em vez de duplicar
  const jaVale = Date.now() >= CNPJ_OBRIGATORIO_EM;

  // ⚠️ b-av7 (Codex, P1) - "LIGADO E COM CNPJ" SO E BOM DEPOIS DA DATA.
  //
  // Eu calava o aviso sempre que a env estivesse ligada com CNPJ. Mas ANTES
  // de 30/10 esse e o PIOR estado possivel: o `fbsGerar` manda o campo, a
  // Shopee RECUSA (provado em producao hoje) e a importacao esta PARADA
  // agora — e era justamente aí que eu ficava calado.
  //
  // 📌 Quem mais precisa do aviso era quem menos recebia.
  if (!jaVale && ligado) {
    return `🚨 ${'FBS_ENVIAR_CNPJ'}=1 esta LIGADO, mas a Shopee so aceita o `
      + `CNPJ a partir de 30/10/2026 — ate la ela RECUSA o campo e a `
      + `importacao de XML do Full esta PARADA. DESLIGUE a env no Render e `
      + `ligue de novo no dia 30.`;
  }
  if (jaVale && ligado && temCnpj) return null;   // so DEPOIS da data e resolvido

  const agora = Date.now();
  const diasPra = Math.ceil((CNPJ_OBRIGATORIO_EM - agora) / 864e5);

  if (diasPra > 5) return null;   // ainda cedo

  const env = 'FBS_ENVIAR_CNPJ=1';
  if (diasPra > 0) {
    // ⚠️ b-av4 (Codex): A JANELA DE AVISO TAMBEM TEM OS DOIS MOTIVOS.
    //
    // Eu corrigi so a mensagem DEPOIS do prazo. Nos 5 dias ANTES, uma loja
    // com a env JA ligada mas sem CNPJ ouviria "ligue a env" — que ja esta
    // ligada. Ela gastaria a janela inteira de preparacao sem descobrir o
    // que realmente falta.
    //
    // 📌 E a janela existe PRA ISSO: descobrir e resolver com calma. Mandar
    // pro lugar errado a anula.
    if (ligado) {
      return `⚠️ FALTAM ${diasPra} DIA(S) pra a Shopee exigir o CNPJ no Full `
        + `(30/10/2026). ${env} ja esta ligado, mas esta loja NAO TEM CNPJ: `
        + `nenhuma NF-e importada ainda (de onde ele sairia) e sem `
        + `FBS_CNPJ_${String(loja.key || '').toUpperCase()}. Defina essa env, `
        + `ou importe uma nota antes da data.`;
    }
    // ⚠️ b-av6 (Codex) - NAO MANDAR LIGAR ANTES DA DATA. CONTRADICAO MINHA.
    //
    // A Shopee SO ACEITA o campo a partir de 30/10 — provado em producao
    // hoje: o dono ligou a env e levou ERROR_SP_SERVICE_UNEXPECTED_V2, com a
    // importacao parada ate apagar.
    //
    // ⚠️ E EU MANDAVA LIGAR NOS 5 DIAS ANTES. Seguir o meu proprio aviso
    // QUEBRARIA a importacao hoje, pra prevenir algo que so acontece depois.
    // E o MESMO erro do PR #22, que o dono ja pagou na pele.
    //
    // 📌 O aviso agora PREPARA em vez de mandar agir: diz a data, diz pra
    // deixar pronto, e diz explicitamente pra NAO ligar antes.
    return `⚠️ FALTAM ${diasPra} DIA(S) pra a Shopee exigir o CNPJ no Full `
      + `(30/10/2026). NAO ligue ${env} ainda — antes da data a Shopee `
      + `RECUSA o campo e a importacao para. No dia 30, ligue e rode uma `
      + `busca pra conferir.`;
  }
  // ⚠️ b-av3 (Codex, P2): depois do prazo ha DOIS motivos, e a acao e
  // diferente. Minha mensagem so falava do primeiro — e mandaria ligar uma
  // env que JA esta ligada, deixando o dono girando.
  if (ligado) {
    return `🚨 A SHOPEE JA EXIGE O CNPJ (desde 30/10/2026). ${env} esta `
      + `ligado, mas esta loja NAO TEM CNPJ: nenhuma NF-e importada ainda `
      + `(de onde ele sairia) e sem FBS_CNPJ_${String(loja.key || '').toUpperCase()}. `
      + `Defina essa env com o CNPJ do emitente, ou importe uma nota primeiro.`;
  }
  return `🚨 A SHOPEE JA EXIGE O CNPJ (desde 30/10/2026) e ${env} NAO esta `
    + `ligado. A busca de XML do Shopee Full vai FALHAR ate ligar. `
    + `Render > Shopee-Sync-Organizar-Envio-Coleta > Environment.`;
}

/* 28/12/2026 (Codex A245 — "A instrução de recuperação manda desligar um campo obrigatório desde outubro"): o que dizer quando a
   Shopee RECUSA a geração, no MESMO calendário do aviso de prazo. Com o envio do CNPJ ligado, qualquer erro mandava DESLIGAR a
   env — certo até 29/10, errado de 30/10 em diante: seguir a instrução tirava um campo que a Shopee exige. Agora:
     antes da data, ligado          → desligar (a Shopee ainda recusa o campo);
     da data em diante, sem CNPJ    → o que falta (a mesma frase do aviso de prazo);
     da data em diante, com o CNPJ  → a etapa que falhou, tentar de novo, e conferir o CNPJ se repetir — nunca desligar. */
function conselhoDaRecusa(loja) {
  const ligado = String(process.env.FBS_ENVIAR_CNPJ || '') === '1';
  const naoESemFull = ' — ISTO NAO E "empresa sem Full": e erro da API. NAO declare ' + loja.prefixo + '_FBS=0 por causa disto.';
  if (Date.now() < CNPJ_OBRIGATORIO_EM) {
    return ligado ? ' — FBS_ENVIAR_CNPJ esta LIGADO. A Shopee so aceita o campo CNPJ a partir de 30/10/2026; DESLIGUE a env e a busca volta.' : naoESemFull;
  }
  const falta = avisoPrazoCnpj(loja);
  if (falta) return ' — ' + falta;
  return naoESemFull + ' A etapa que falhou foi o pedido das notas (generate_fbs_invoices): a proxima busca tenta de novo sozinha, '
    + 'ou rode agora (Ctrl+Alt+S). Se repetir, confira se o CNPJ enviado (final ' + String(cnpjDaLoja(loja) || '').slice(-6) + ') e o do cadastro da loja na Shopee — o CNPJ e obrigatorio desde 30/10/2026, deixe FBS_ENVIAR_CNPJ=1.';
}

function cnpjDaChave(chave) {
  const c = String(chave || '').replace(/\D/g, '');
  return c.length === 44 ? c.slice(6, 20) : null;
}

function cnpjDaLoja(loja) {
  const env = 'FBS_CNPJ_' + String(loja.key || '').toUpperCase();
  const v = String(process.env[env] || '').replace(/\D/g, '');
  if (v.length === 14) return v;

  /* descoberto: o CNPJ mais frequente entre as notas de SAÍDA já importadas. Frequência e não
     "a primeira" porque uma nota de outro emitente no meio do pacote (já aconteceu com pedido
     que o token alcança e não é da empresa) não pode decidir sozinha. */
  try {
    const reg = lerImportadas(loja.key);
    const cont = new Map();
    for (const ch of (reg.saida || [])) {
      const c = cnpjDaChave(ch);
      if (c) cont.set(c, (cont.get(c) || 0) + 1);
    }
    if (!cont.size) return null;
    return [...cont.entries()].sort((a2, b2) => b2[1] - a2[1])[0][0];
  } catch (e) { return null; }
}

async function fbsGerar(loja, start, end, documentType, fileType = 1, documentStatus = 1) {
  const bd = { start, end, document_type: documentType, file_type: fileType, document_status: documentStatus };
  if (String(process.env.FBS_ENVIAR_CNPJ || '') === '1') {
    const cnpj = cnpjDaLoja(loja);
    if (cnpj) bd.cnpj = cnpj;
    else {
      /* 16/09 — NÃO derruba. A pergunta do dono ("e se uma empresa passar a ter Full?")
         expôs que meu `throw` aqui quebrava o desenho de 13/09: sem CNPJ descoberto, a
         empresa passava a FALHAR onde antes saía calma dizendo que não havia documento.
         E o caso mais comum disso é justamente quem não tem Full — Girassol e GOOD hoje.
         Avisar e seguir sem o campo é melhor nos dois tempos: até 30/10 a Shopee ainda
         aceita sem CNPJ, então nada muda; depois de 30/10 ela recusa, e recusar é o MESMO
         resultado que a empresa sem Full já tinha. Quem tem Full não cai aqui: basta uma
         nota importada pra o CNPJ sair da chave de acesso.
         O ovo-e-galinha real — empresa COM Full, nenhuma nota ainda, depois de 30/10 — é
         pra isso que a env existe. */
      console.warn('[' + loja.key + ' FBS] sem CNPJ pra mandar: nenhuma NF-e importada ainda. ' +
        'Se esta empresa TEM Shopee Full, a primeira importação já resolve (o CNPJ sai da chave de ' +
        'acesso) ou defina FBS_CNPJ_' + String(loja.key || '').toUpperCase() + '. Se ela NÃO tem Full, ' +
        'declare ' + (loja.prefixo || '<PREFIXO>') + '_FBS=0 e a rotina sai limpa. Seguindo sem o campo — ' +
        'a partir de 30/10/2026 a Shopee recusa a requisição sem CNPJ.');
    }
  }
  const body = { batch_download: bd };
  const { ok, data } = await shopee.shopeeApiCall(loja, '/api/v2/order/generate_fbs_invoices', 'POST', body, null);
  if (!ok || (data && data.error)) throw new Error(`generate_fbs_invoices erro: ${JSON.stringify(data && (data.error || data))}`);
  const lista = (data && data.result_list) || [];
  return lista.map(r => r.request_id).filter(x => x != null);
}

// ── ETAPA 2: checa status até todos saírem de PROCESSING ──
async function fbsAguardar(loja, requestIds) {
  const pendentes = new Set(requestIds.map(Number));
  const prontos = new Set();
  const erros = [];
  /* 16/12/2026 (Codex A246): a consulta RECUSADA (erro da API, ou a chamada que estoura) virava lista vazia — a tarefa
     seguia "processando" e o fim parecia só demora. Agora conta, e a última mensagem vai junto pro estado da rodada. */
  let falhasConsulta = 0, ultimaFalhaConsulta = null;
  for (let t = 0; t < STATUS_MAX_TENT && pendentes.size; t++) {
    const body = { request_id_list: { request_id: Array.from(pendentes) } };
    let data = null;
    try {
      const r = await shopee.shopeeApiCall(loja, '/api/v2/order/get_fbs_invoices_result', 'POST', body, null);
      data = r && r.data;
      if (!r || !r.ok || (data && data.error)) { falhasConsulta++; ultimaFalhaConsulta = String(JSON.stringify(data && (data.error || data)) || 'sem resposta').slice(0, 200); data = null; }
    } catch (e) { falhasConsulta++; ultimaFalhaConsulta = String(e.message || e).slice(0, 200); }
    const lista = (data && data.result_list) || [];
    for (const r of lista) {
      const st = String(r.status || '').toUpperCase();
      if (st === 'AVAILABLE' || st === 'DOWNLOADED' || st === 'READY') { prontos.add(Number(r.request_id)); pendentes.delete(Number(r.request_id)); }
      else if (st === 'ERROR' || st === 'FAILED') { erros.push({ request_id: r.request_id, msg: r.error_message || st }); pendentes.delete(Number(r.request_id)); }
      // PROCESSING → continua esperando
    }
    if (pendentes.size) await sleep(STATUS_ESPERA_MS);
  }
  return { prontos: Array.from(prontos), erros, aindaProcessando: Array.from(pendentes), falhas_consulta: falhasConsulta, ultima_falha_consulta: ultimaFalhaConsulta };
}

// ── ETAPA 3: pega os links e BAIXA o conteúdo (link expira em 30min) ──
/* 16/12/2026 (Codex A246): o download recusado, sem link ou que falha virava lista vazia — "nada baixado no período", rodada
   limpa. A lista continua a mesma (a sonda dos tipos usa), e cada tarefa que não baixou vai em `.falhas` com o motivo. */
async function fbsBaixar(loja, requestIds) {
  const bufs = [];
  bufs.falhas = [];
  if (!requestIds.length) return bufs;
  const body = { request_id_list: { request_id: requestIds.map(Number) } };
  let data = null, recusa = null;
  try {
    const r = await shopee.shopeeApiCall(loja, '/api/v2/order/download_fbs_invoices', 'POST', body, null);
    data = r && r.data;
    if (!r || !r.ok || (data && data.error)) recusa = 'download recusado: ' + String(JSON.stringify(data && (data.error || data)) || 'sem resposta').slice(0, 180);
  } catch (e) { recusa = 'download falhou: ' + String(e.message || e).slice(0, 180); }
  if (recusa) { for (const id of requestIds) bufs.falhas.push({ request_id: Number(id), motivo: recusa }); return bufs; }
  const resp = (data && data.response) || [];
  const vistos = new Set();
  for (const item of resp) {
    vistos.add(Number(item.request_id));
    const link = item.file_link;
    if (!link) { bufs.falhas.push({ request_id: Number(item.request_id), motivo: 'sem link de download' }); continue; }
    try {
      const r = await fetch(link, { timeout: 60000 });
      if (!r.ok) { console.error(`[fbs-nf] download HTTP ${r.status} req ${item.request_id}`); bufs.falhas.push({ request_id: Number(item.request_id), motivo: 'HTTP ' + r.status }); continue; }
      const ab = await r.arrayBuffer();
      bufs.push({ request_id: item.request_id, buf: Buffer.from(ab) });
    } catch (e) { console.error(`[fbs-nf] download falhou req ${item.request_id}: ${e.message}`); bufs.falhas.push({ request_id: Number(item.request_id), motivo: String(e.message || e).slice(0, 120) }); }
  }
  for (const id of requestIds) if (!vistos.has(Number(id))) bufs.falhas.push({ request_id: Number(id), motivo: 'a Shopee não devolveu esta tarefa no download' });
  return bufs;
}

// ── Extrai a chave de acesso (44 díg) de um XML de NF-e ──
function nfChave(dados, nome) {
  const txt = dados.toString('utf8', 0, Math.min(dados.length, 4000));
  let m = /Id="NFe(\d{44})"/.exec(txt) || /<chNFe>(\d{44})<\/chNFe>/.exec(txt);
  if (m) return m[1];
  m = /(\d{44})/.exec(String(nome || ''));
  return m ? m[1] : null;
}

// ── Extrai o CNPJ do emitente (pra sabermos de quem é a nota) ──
/* 13/09 — O NÚMERO DO PEDIDO DA SHOPEE ESTÁ NA NOTA, no campo xPed do ITEM (o DANFE o
   imprime colado na descrição, e por isso parecia parte do título do produto). Sem ler
   isso, a NF do Full entrava no Bling sem nenhuma ligação com o pedido: o dono só achou a
   757/série 5 garimpando pelo nome do cliente, e o robô de envio dava a nota por ausente.
   É campo próprio da NF-e, então a leitura é exata — não quebra quando a Shopee mudar o
   nome do produto. */
function nfPedidoLoja(dados) {
  try {
    const txt = dados.toString('utf8');
    const m = /<xPed>\s*([^<\s]+)\s*<\/xPed>/.exec(txt);
    if (m && m[1]) return m[1].trim();
    /* emissor que não usa xPed às vezes joga o pedido na descrição — só como reserva,
       e exigindo o formato de order_sn da Shopee pra não capturar lixo. */
    const d = /<xProd>([^<]*)<\/xProd>/.exec(txt);
    if (d) { const p = /\b(\d{6}[A-Z0-9]{8,10})\b/.exec(d[1]); if (p) return p[1]; }
    return null;
  } catch (e) { return null; }
}

function nfEmitente(dados) {
  const txt = dados.toString('utf8');
  // pega o primeiro <emit>...</emit> e dentro dele o CNPJ e o Nome
  const bloco = /<emit>([\s\S]*?)<\/emit>/.exec(txt);
  const alvo = bloco ? bloco[1] : txt;
  const cnpj = /<CNPJ>(\d{14})<\/CNPJ>/.exec(alvo);
  const nome = /<xNome>([^<]+)<\/xNome>/.exec(alvo);
  return { cnpj: cnpj ? cnpj[1] : null, nome: nome ? nome[1].trim() : null };
}

/* ═══ A NOTA É DESTA LOJA? (28/12/2026 — Codex A241, "A loja recebe XML de outro emitente no lote de saída") ════════════════
   O pacote da Shopee pode trazer nota de outro emitente (já aconteceu: pedido que o token alcança e não é da empresa). A rotina só
   olhava o emitente de UMA nota, pra mostrar na tela; todas iam pro ZIP e pro de-para — ou seja, pro Bling da empresa errada. Agora:
     · SAÍDA: o emitente do XML e o da chave de acesso têm que ser da empresa da loja;
     · ENTRADA (retorno, devolução): o emissor pode ser de fora — aí o DESTINATÁRIO tem que ser a empresa;
     · compara a RAIZ do CNPJ (os 8 primeiros): filial é a mesma empresa. As três do dono têm raízes diferentes;
     · qual é o CNPJ da loja: FBS_CNPJ_<LOJA>, ou o das notas já importadas (cnpjDaLoja); na primeira busca de uma empresa nova, o
       do pacote, se a maioria das saídas for de um só. Sem dar pra saber, nada vai pro lote, e o alerta pede o CNPJ.
   A nota que não é da loja fica FORA do lote, do de-para e do aprendizado do CNPJ, e é listada (`outro_emitente`); as da loja seguem. */
const raizCnpj = (c) => { const d = String(c || '').replace(/\D/g, ''); return d.length === 14 ? d.slice(0, 8) : null; };
function cnpjDoBloco(dados, tag) {
  const bloco = new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>').exec(dados.toString('utf8'));
  const m = bloco && /<CNPJ>\s*(\d{14})\s*<\/CNPJ>/.exec(bloco[1]);
  return m ? m[1] : null;
}
/* (Codex #54) o CNPJ deduzido do pacote fica GUARDADO: até a 1ª nota ser confirmada como importada, cada busca deduzia de novo — e uma
   busca curta que só trouxesse nota de fora trocava a empresa, e as pendentes de verdade saíam do lote. A env e as notas importadas
   mandam sobre ele. */
function arqCnpjDeduzido(lojaKey) { return path.join(NF_DIR, '_cnpj-deduzido-' + lojaKey + '.json'); }
function cnpjConhecido(loja) {
  const c = cnpjDaLoja(loja);
  if (c) return c;
  try { const j = JSON.parse(fs.readFileSync(arqCnpjDeduzido(loja.key), 'utf8')); return raizCnpj(j && j.cnpj) ? j.cnpj : null; } catch (e) { return null; }
}
function cnpjEsperado(loja, saidas) {
  const sabido = cnpjConhecido(loja);
  if (sabido) return sabido;
  const deduzido = cnpjDaMaioria(saidas);
  if (deduzido) {
    const arq = arqCnpjDeduzido(loja.key);
    try { ensureDir(NF_DIR); fs.writeFileSync(arq + '.tmp', JSON.stringify({ cnpj: deduzido, em: new Date(Date.now()).toISOString() })); fs.renameSync(arq + '.tmp', arq); }
    catch (e) { console.error('[fbs-nf][' + loja.key + '] não guardei o CNPJ deduzido: ' + e.message); }
  }
  return deduzido;
}
function cnpjDaMaioria(saidas) {
  const cont = new Map();
  for (const it of saidas || []) { const c = cnpjDaChave(it.chave); if (raizCnpj(c)) cont.set(raizCnpj(c), { n: ((cont.get(raizCnpj(c)) || {}).n || 0) + 1, c }); }
  const [maior] = [...cont.values()].sort((a, b) => b.n - a.n);
  return maior && maior.n * 2 > (saidas || []).length ? maior.c : null;
}
/* null = é da loja; senão o motivo */
function porQueNaoEDaLoja(it, tipo, esperado) {
  const raiz = raizCnpj(esperado), daChave = cnpjDaChave(it.chave), doXml = cnpjDoBloco(it.dados, 'emit');
  if (!raiz) return 'não sei qual é o CNPJ desta loja';
  if (raizCnpj(doXml) === raiz && raizCnpj(daChave) === raiz) return null;
  if (tipo === 'entrada') {
    if (doXml && raizCnpj(doXml) !== raizCnpj(daChave)) return 'o emitente do XML não é o da chave de acesso';
    return raizCnpj(cnpjDoBloco(it.dados, 'dest')) === raiz ? null : 'o destinatário não é esta empresa';
  }
  if (!doXml) return 'o XML não diz o CNPJ do emitente';
  return raizCnpj(doXml) !== raizCnpj(daChave) ? 'o emitente do XML não é o da chave de acesso' : 'emitida por outra empresa';
}
function daLojaOuNao(itens, tipo, esperado) {
  const daLoja = [], fora = [];
  for (const it of itens) {
    const motivo = it.chave ? porQueNaoEDaLoja(it, tipo, esperado) : null;   // (sem chave: já contada como ilegível, e nunca publicada)
    if (!motivo) { daLoja.push(it); continue; }
    fora.push({ chave: it.chave, tipo, serie: String(Number(String(it.chave).slice(22, 25))), numero: String(Number(String(it.chave).slice(25, 34))), emitente: cnpjDoBloco(it.dados, 'emit') || cnpjDaChave(it.chave), motivo });
  }
  return { daLoja, fora };
}
/* as de outro emitente que já apareceram, com a data da 1ª vez: a mesma nota volta em toda busca por 30 dias — o alerta é só nos
   2 primeiros dias, a lista fica */
const ALERTA_EMITENTE_MS = 2 * 864e5;
function arqOutroEmitente(lojaKey) { return path.join(NF_DIR, '_outro-emitente-' + lojaKey + '.json'); }
function lerOutroEmitente(lojaKey) { try { const j = JSON.parse(fs.readFileSync(arqOutroEmitente(lojaKey), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch (e) { return {}; } }
function anotarOutroEmitente(lojaKey, fora) {
  if (!fora.length) return;
  const reg = lerOutroEmitente(lojaKey), agora = new Date(Date.now()).toISOString();
  for (const f of fora) reg[f.chave] = Object.assign({}, f, { em: (reg[f.chave] && reg[f.chave].em) || agora });
  const chaves = Object.keys(reg).sort((a, b) => (reg[a].em < reg[b].em ? 1 : -1)).slice(0, 300), novo = {};
  chaves.forEach(c => { novo[c] = reg[c]; });
  try { ensureDir(NF_DIR); fs.writeFileSync(arqOutroEmitente(lojaKey) + '.tmp', JSON.stringify(novo)); fs.renameSync(arqOutroEmitente(lojaKey) + '.tmp', arqOutroEmitente(lojaKey)); }
  catch (e) { console.error('[fbs-nf][' + lojaKey + '] não gravei a lista das notas de outro emitente: ' + e.message); }
}
function alertaOutroEmitente(lojaKey) {
  const l = Object.values(lerOutroEmitente(lojaKey)).filter(f => f && Date.now() - Date.parse(f.em) < ALERTA_EMITENTE_MS);
  if (!l.length) return null;
  return '⚠️ ' + l.length + ' nota(s) do pacote da Shopee não são desta empresa e ficaram FORA do lote: ' + l.slice(0, 4).map(f => 'NF ' + f.numero + ' série ' + f.serie + ' (' + (f.emitente || 'sem CNPJ') + ', ' + f.motivo + ')').join('; ') + (l.length > 4 ? '…' : '') + '. As desta empresa seguem normais.';
}

// ── Junta vários ZIPs baixados num só conjunto de XMLs, separando por tpNF ──
// tpNF=1 → saída (venda/remessa); tpNF=0 → entrada (retorno simbólico).
/* 16/12/2026 (Codex A240): o ZIP (ou o XML) ilegível sumia da contagem — a rodada dizia "em dia". Agora é contado, com a
   tarefa, e vira rodada parcial. */
function separarXmls(bufsZip) {
  const saida = [], entrada = [], indefinido = [];
  const ilegiveis = [];
  const vistos = new Set(); // dedup dentro do próprio pacote (mesma chave em ZIPs diferentes)
  for (const { buf, request_id } of bufsZip) {
    let zip, entradas;
    try { zip = new AdmZip(buf); entradas = zip.getEntries(); } catch (e) { ilegiveis.push({ request_id, motivo: 'ZIP ilegível' }); continue; }
    for (const e of entradas) {
      if (e.isDirectory) continue;
      const nome = e.entryName.split('/').pop();
      if (!/\.xml$/i.test(nome)) continue;
      let dados; try { dados = e.getData(); } catch (err) { ilegiveis.push({ request_id, motivo: 'XML ilegível: ' + nome }); continue; }
      const chave = nfChave(dados, nome);
      if (chave && vistos.has(chave)) continue;
      if (chave) vistos.add(chave);
      const m = /<tpNF>\s*([01])\s*<\/tpNF>/.exec(dados.toString('utf8'));
      /* Codex #38: o XML que abre mas não se identifica (sem chave de acesso) ou não se classifica (sem tpNF) nunca é publicado
         — sem contar como falha, a rodada saía "completa" com nota faltando */
      if (!chave) ilegiveis.push({ request_id, motivo: 'XML sem chave de acesso legível: ' + nome });
      else if (!m) ilegiveis.push({ request_id, motivo: 'XML sem tipo (tpNF) legível: ' + nome });
      const alvo = !m ? indefinido : (m[1] === '1' ? saida : entrada);
      alvo.push({ nome, dados, chave, pedido_loja: nfPedidoLoja(dados) });
    }
  }
  return { saida, entrada, indefinido, ilegiveis };
}

function montarZip(itens) {
  const out = new AdmZip();
  /* 28/12/2026 (Codex A242): o nome vem da CHAVE. Com o nome que a Shopee deu, duas notas diferentes chamadas "item.xml" (uma em cada ZIP dela)
     viravam uma so aqui: a segunda entrava por cima da primeira, e o resumo dizia duas. */
  itens.forEach(it => out.addFile(it.chave ? 'NFe' + it.chave + '.xml' : it.nome, it.dados));
  return out.toBuffer();
}

/* ── DE-PARA NF ↔ PEDIDO DA SHOPEE (13/09) ────────────────────────────────────
   A NF do Full entra no Bling sem vínculo com o pedido, e a nota autorizada não
   pode mais ser editada — então o vínculo vive AQUI, em disco, e é consultável
   pelas duas pontas: "de que pedido é a NF X" e "qual a NF do pedido Y". É o que
   faltava quando o dono precisou garimpar a 757/série 5 pelo nome do cliente. */
function arqDePara(lojaKey) { return path.join(NF_DIR, '_depara-pedido-' + lojaKey + '.json'); }
/* 28/12/2026 (Codex A249 — "Falha de leitura pode apagar o histórico de vínculos ao gravar uma nota nova"): qualquer falha ao ler virava mapa
   VAZIO, e a gravação seguinte trocava o arquivo inteiro só pelas notas da rodada — o vínculo das antigas não se refaz (o ZIP delas já
   saiu do disco). Agora só o arquivo que NÃO EXISTE é mapa vazio; o que não se lê é erro, e fica como está. */
function lerDePara(lojaKey) {
  let txt;
  try { txt = fs.readFileSync(arqDePara(lojaKey), 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT') return {};
    throw Object.assign(new Error('não consegui ler o vínculo das notas com os pedidos (' + String(e.message || e).slice(0, 120) + ')'), { naoLeu: true });
  }
  let j = null;
  try { j = JSON.parse(txt); } catch (e) { /* fica null */ }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw Object.assign(new Error('o vínculo das notas com os pedidos (' + path.basename(arqDePara(lojaKey)) + ') está ilegível — ficou como estava, pra recuperação'), { naoLeu: true });
  return j;
}
function gravarDePara(lojaKey, itens) {
  const novos = (itens || []).filter(it => it && it.chave && it.pedido_loja);
  if (!novos.length) return 0;
  ensureDir(NF_DIR);
  const mapa = lerDePara(lojaKey);
  let add = 0;
  for (const it of novos) {
    const antigo = mapa[it.chave];
    if (!antigo) add++;
    /* Codex #17: reconstrução re-escrevia TODOS os vínculos com a data de agora, apagando
       quando cada um foi visto pela primeira vez — e esse carimbo é justamente o que diz
       se um vínculo é antigo ou acabou de entrar. Só muda quando o valor muda. */
    mapa[it.chave] = (antigo && antigo.pedido_loja === it.pedido_loja)
      ? antigo
      : { pedido_loja: it.pedido_loja, em: new Date().toISOString() };
    if (it.tipo) mapa[it.chave].tipo = it.tipo;   /* 28/12 (Codex A248): 'saida' (venda) ou 'entrada' (devolução, retorno) */
  }
  /* Codex #17: disco cheio ou somente-leitura fazia o write falhar em silêncio e a
     resposta anunciava sucesso — quem chamou precisa saber que NADA foi gravado. */
  /* Codex #17 r2 (P1): escrever direto no mapa vivo significa que disco cheio no meio da
     escrita deixa o arquivo TRUNCADO — perdendo vínculos que já existiam. Grava no tmp e
     renomeia (o rename é atômico): ou o mapa novo entra inteiro, ou o antigo continua. */
  const arq = arqDePara(lojaKey);
  try {
    fs.writeFileSync(arq + '.tmp', JSON.stringify(mapa));
    fs.renameSync(arq + '.tmp', arq);
  } catch (e) {
    try { fs.unlinkSync(arq + '.tmp'); } catch (e2) {}
    const err = new Error('nao consegui gravar o de-para: ' + String(e.message || e).slice(0, 160));
    err.naoGravou = true; throw err;
  }
  return add;
}
/* 13/09 — PREENCHER O PASSADO. O de-para só nasce quando a importação roda, então as
   notas do Full já baixadas ficariam de fora. Esta varredura abre os ZIPs que estão em
   disco, lê o xPed de cada XML e completa o mapa — sem falar com a Shopee, sem baixar
   nada de novo e sem tocar no Bling. Idempotente: chave já registrada é reescrita com o
   mesmo valor. */
function reconstruirDePara(lojaKey) {
  let nomes = [];
  try { nomes = fs.readdirSync(NF_DIR); } catch (e) { return { ok: false, erro: 'pasta de NFs não existe ainda' }; }
  const zips = nomes.filter(n => n.startsWith(lojaKey + '-') && /\.zip$/i.test(n));
  let xmls = 0, comPedido = 0, semPedido = 0, ruins = 0, zipsRuins = 0, semChave = 0, deFora = 0;
  const esperado = cnpjConhecido({ key: lojaKey });
  /* Codex #17 r2 (P1): a rotina APAGA os ZIPs antigos (limpar()), então esta varredura só
     alcança o que ainda está em disco — prometer 'preencher o passado' sem dizer até onde
     seria mentira. A resposta declara a janela coberta; nota mais velha que isso só volta
     se a Shopee for consultada de novo. */
  let maisVelho = null, maisNovo = null;
  for (const n of zips) {
    try {
      const st = fs.statSync(path.join(NF_DIR, n));
      const t = st.mtime.toISOString();
      if (!maisVelho || t < maisVelho) maisVelho = t;
      if (!maisNovo || t > maisNovo) maisNovo = t;
    } catch (e) {}
  }
  const itens = [];
  for (const n of zips) {
    try {
      const zip = new AdmZip(path.join(NF_DIR, n));
      for (const e of zip.getEntries()) {
        if (!/\.xml$/i.test(e.entryName)) continue;
        /* Codex #17: um XML danificado estourava pro catch do ZIP inteiro e todos os
           seguintes eram perdidos em silêncio — um arquivo ruim escondia dezenas de bons. */
        let dados;
        try { dados = e.getData(); } catch (err) { ruins++; continue; }
        const chave = nfChave(dados, e.entryName);
        if (!chave) { semChave++; continue; }   /* Codex #17 r2: XML sem chave legível também conta */
        xmls++;
        /* (28/12, A241) o de-para é só das notas desta empresa */
        if (esperado && daLojaOuNao([{ nome: e.entryName, dados, chave }], /-entrada-/.test(n) ? 'entrada' : 'saida', esperado).fora.length) { deFora++; continue; }
        const ped = nfPedidoLoja(dados);
        if (ped) { comPedido++; itens.push({ chave, pedido_loja: ped, tipo: /-entrada-/.test(n) ? 'entrada' : 'saida' }); } else semPedido++;
      }
    } catch (err) { zipsRuins++; /* Codex #17 r2: ZIP ilegível agora é CONTADO, não some em silêncio */ }
  }
  let add = 0;
  try { add = gravarDePara(lojaKey, itens); }
  catch (e) {
    return { ok: false, loja: lojaKey, zips: zips.length, zip_ilegivel: zipsRuins, xmls, com_pedido: comPedido,
             sem_pedido: semPedido, sem_chave: semChave, xml_ilegivel: ruins,
             janela_em_disco: { mais_velho: maisVelho, mais_novo: maisNovo },
             erro: e.message, aviso: 'NADA foi gravado — o mapa segue como estava' };
  }
  return { ok: true, loja: lojaKey, zips: zips.length, zip_ilegivel: zipsRuins, xmls, com_pedido: comPedido, de_outra_empresa: deFora || undefined,
           sem_pedido: semPedido, sem_chave: semChave, xml_ilegivel: ruins,
           janela_em_disco: { mais_velho: maisVelho, mais_novo: maisNovo },
           aviso: 'a rotina apaga ZIPs antigos — nota anterior à janela acima só volta consultando a Shopee de novo',
           novos_no_mapa: add, total_no_mapa: Object.keys(lerDePara(lojaKey)).length };
}

/* 28/12/2026 (Codex A248 — "A consulta por pedido esconde a segunda nota vinculada"): o mesmo pedido pode ter a nota da venda E a da
   devolução (ou duas vendas), e a consulta devolvia a primeira gravada, sem dizer qual era. Agora vêm TODAS, com o sentido. O vínculo gravado
   antes disto não o tem: sai da lista das importadas, que é separada; não estando lá, é null ("não sei"). */
function comSentido(lojaKey, pares) {
  let imp = null;
  if (pares.some(([, v]) => !v.tipo)) { try { imp = lerImportadas(lojaKey); } catch (e) { imp = null; } }
  const saida = new Set(imp ? imp.saida : []), entrada = new Set(imp ? imp.entrada : []);
  return pares.map(([chave, v]) => ({ chave, pedido_loja: v.pedido_loja, tipo: v.tipo || (saida.has(chave) ? 'saida' : entrada.has(chave) ? 'entrada' : null), em: v.em }));
}
function notasDoPedido(lojaKey, pedidoLoja) {
  const alvo = String(pedidoLoja || '').trim().toUpperCase();
  if (!alvo) return [];
  const ordem = { saida: 0, entrada: 2 }, posto = (t) => (t in ordem ? ordem[t] : 1);
  return comSentido(lojaKey, Object.entries(lerDePara(lojaKey)).filter(([, v]) => v && String(v.pedido_loja || '').trim().toUpperCase() === alvo))
    .sort((a, b) => posto(a.tipo) - posto(b.tipo) || String(a.em || '').localeCompare(String(b.em || '')));
}
/* A nota do pedido, só quando não há dúvida: a única venda; ou a única nota. Senão null (use notasDoPedido). */
function acharPorPedido(lojaKey, pedidoLoja) {
  const l = notasDoPedido(lojaKey, pedidoLoja), vendas = l.filter(n => n.tipo !== 'entrada');
  return vendas.length === 1 ? vendas[0] : (l.length === 1 ? l[0] : null);
}
/* os vínculos da loja, os últimos primeiro, em páginas */
function listarDePara(lojaKey, { pular = 0, limite = 200 } = {}) {
  const todos = Object.entries(lerDePara(lojaKey)).filter(([, v]) => v).sort((a, b) => String(b[1].em || '').localeCompare(String(a[1].em || '')) || (a[0] < b[0] ? -1 : 1));
  const p = Math.max(0, Math.floor(Number(pular)) || 0), n = Math.min(1000, Math.max(1, Math.floor(Number(limite)) || 200));
  return { total: todos.length, registros: comSentido(lojaKey, todos.slice(p, p + n)), proximo: p + n < todos.length ? p + n : null };
}

// ── Dedup por chave já importada (arquivo por loja) ──
function arqImportadas(lojaKey) { return path.join(NF_DIR, '_importado-' + lojaKey + '.json'); }
/* 16/12/2026 (Codex A239): o arquivo que evita reenvio era lido "na marra" (cortado = histórico vazio, e a próxima gravação
   apagava o que havia) e gravado direto por cima (disco cheio = truncado, e a falha era engolida — a extensão ouvia "marcado").
   Agora: só o arquivo que NÃO EXISTE é histórico vazio (1ª vez); o que não se lê é ERRO e fica intacto pra recuperação; e a
   gravação vai num temporário renomeado (ou entra inteira, ou a anterior fica), com a falha subindo pra quem chamou. */
function lerImportadas(lojaKey) {
  let txt;
  try { txt = fs.readFileSync(arqImportadas(lojaKey), 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { quando: null, saida: [], entrada: [] };
    const err = new Error('não consegui ler o registro das notas importadas (' + String(e.message || e).slice(0, 120) + ')'); err.naoLeu = true; throw err;
  }
  let j;
  try { j = JSON.parse(txt); } catch (e) { j = null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) {
    const err = new Error('o registro das notas importadas (' + path.basename(arqImportadas(lojaKey)) + ') está ilegível — ficou como estava, pra recuperação'); err.naoLeu = true; throw err;
  }
  return { quando: j.quando || null, saida: Array.isArray(j.saida) ? j.saida : [], entrada: Array.isArray(j.entrada) ? j.entrada : [] };
}
/* 28/12/2026 (Codex A243): o arquivo guardava as 5.000 ULTIMAS registradas, sem olhar a data: numa loja com mais que isso na janela da
   busca, as cortadas voltavam como novas em toda rodada. Agora so sai a VELHA — emitida ha mais de 13 meses (o ano e o mes estao na
   chave), bem alem do que se busca —, e so quando a lista passa do tamanho. Chave que nao se le fica. */
const IMPORTADAS_MAX = 5000, IMPORTADAS_MESES = 13;
function semAsVelhas(chaves, agora = new Date(Date.now())) {
  if (chaves.length <= IMPORTADAS_MAX) return chaves;
  const corte = (agora.getUTCFullYear() - 2000) * 12 + agora.getUTCMonth() - IMPORTADAS_MESES;
  return chaves.filter(c => { const m = /^\d{2}(\d{2})(0[1-9]|1[0-2])\d{38}$/.exec(String(c)); return !m || Number(m[1]) * 12 + Number(m[2]) - 1 >= corte; });
}
function gravarImportadas(lojaKey, reg) {
  ensureDir(NF_DIR);
  reg.saida = semAsVelhas(reg.saida); reg.entrada = semAsVelhas(reg.entrada);
  const arq = arqImportadas(lojaKey);
  try {
    fs.writeFileSync(arq + '.tmp', JSON.stringify(reg));
    fs.renameSync(arq + '.tmp', arq);
  } catch (e) {
    try { fs.unlinkSync(arq + '.tmp'); } catch (e2) {}
    const err = new Error('não consegui gravar o registro das notas importadas (' + String(e.message || e).slice(0, 120) + ') — nada foi marcado'); err.naoGravou = true; throw err;
  }
}

/* ── LOTES IMUTÁVEIS (16/12/2026, Codex A237/A238/A240) ───────────────────────
   Antes, cada busca SOBRESCREVIA <loja>-saida-atual.zip: (A237) a extensão baixava o lote A, a busca seguinte gravava A+B no
   mesmo nome, e a confirmação — que relê o arquivo pelo nome — dava baixa em B sem B ter ido pro Bling; (A238) uma busca curta
   com uma nota nova trocava o ZIP de 30 dias por um de uma nota só, e as pendentes antigas sumiam da extensão.
   Agora cada publicação é um LOTE com a versão no nome (<loja>-saida-v<versão>.zip), que nunca muda depois de publicado: a
   confirmação de um lote dá baixa só no que ele tem. O lote novo leva as pendentes do anterior (o que não foi importado) mais o
   que a rodada achou — a pendência segue até ser confirmada. O ZIP é conferido (relido) antes de publicar; se não passa, o
   anterior fica. Os últimos LOTES_MANTER de cada sentido ficam em disco (a extensão que baixou um lote ainda o confirma);
   lote mais velho que isso pede nova conferência. O -atual.zip da versão anterior é lido como o lote mais antigo. */
const LOTES_MANTER = Math.max(2, Number(process.env.FBS_NF_LOTES_MANTER || 5));
const RE_LOTE = (lojaKey, tipo) => new RegExp('^' + lojaKey.replace(/[^a-z0-9_-]/gi, '') + '-' + tipo + '-(atual|v(\\d+)-[0-9a-z]+)\\.zip$');
function versaoDoLote(nome) { const m = /-v(\d+)-[0-9a-z]+\.zip$/.exec(nome); return m ? Number(m[1]) : 0; }
function lotesDe(lojaKey, tipo) {
  let nomes = [];
  try { nomes = fs.readdirSync(NF_DIR); } catch (e) { return []; }
  const re = RE_LOTE(lojaKey, tipo);
  return nomes.filter(n => re.test(n)).sort((a, b) => versaoDoLote(b) - versaoDoLote(a) || (parteDoLote(a) || { i: 0 }).i - (parteDoLote(b) || { i: 0 }).i || (b < a ? -1 : b > a ? 1 : 0));
}
/* ── O LOTE EM PARTES (28/12/2026, Codex A244: "O lote pode ultrapassar o limite que a extensao aceita") ──────
   O importador do Bling recusa ZIP com mais de 3 MB, e a extensao nem tenta. O lote saia inteiro: passou disso, NENHUMA nota entrava, e a
   busca seguinte so aumentava o lote. Agora a publicacao que nao cabe sai em PARTES da mesma versao (<loja>-saida-v<versao>-1de3x….zip),
   cada uma dentro do limite; a extensao continua vendo um ZIP por vez (estadoAtual oferece a 1a que ainda tem pendente), e cada parte e
   confirmada sozinha. Versao com parte faltando (o servico caiu no meio da publicacao) nao vale: vale a anterior. */
const LOTE_MAX_BYTES = Math.max(100000, Number(process.env.FBS_NF_LOTE_MAX_BYTES || 2900000));
function parteDoLote(nome) { const m = /-v\d+-(\d+)de(\d+)x([0-9a-z]+)\.zip$/.exec(nome); return m ? { i: Number(m[1]), n: Number(m[2]), serie: m[3] } : null; }
/* os arquivos do ultimo lote publicado, na ordem ([] = nenhum) */
function ultimoLote(lojaKey, tipo) {
  const todos = lotesDe(lojaKey, tipo);
  for (const versao of new Set(todos.map(versaoDoLote))) {
    const dela = todos.filter(n => versaoDoLote(n) === versao), p = parteDoLote(dela[0]);
    if (!p) return [dela[0]];
    const partes = dela.filter(n => (parteDoLote(n) || {}).serie === p.serie);
    if (partes.length === p.n) return partes;
  }
  return [];
}
function tamanhoDoLote(nome) { try { return fs.statSync(path.join(NF_DIR, nome)).size; } catch (e) { return 0; } }
/* as notas do ultimo lote inteiro. A parte que nao se le nao leva as outras junto. → { nomes, itens, erros: [{ lote, motivo }], grande } */
function lerUltimoLote(lojaKey, tipo) {
  const r = { nomes: ultimoLote(lojaKey, tipo), itens: [], erros: [], grande: false };
  for (const nome of r.nomes) {
    const l = lerLote(nome);
    if (!l.ok) { r.erros.push({ lote: nome, motivo: l.erro }); continue; }
    r.itens.push(...l.itens);
    if (l.itens.length > 1 && tamanhoDoLote(nome) > LOTE_MAX_BYTES) r.grande = true;   // (publicado antes de existirem as partes)
  }
  return r;
}
/* o lote grande publicado antes de existirem as partes: refeito em partes com o que falta importar. Nao depende do que a Shopee devolve — a
   busca sem nenhuma nota no periodo tambem o destrava (Codex #59) */
function dividirOGrande(loja, faltantes) {
  for (const tipo of ['saida', 'entrada']) {
    try {
      const l = lerUltimoLote(loja.key, tipo);
      if (!l.grande) continue;
      const ja = new Set(lerImportadas(loja.key)[tipo]), sabido = cnpjConhecido(loja);
      const faltam = (sabido ? daLojaOuNao(l.itens, tipo, sabido).daLoja : l.itens).filter(i => !ja.has(i.chave));
      if (faltam.length) { faltantes.ilegivel.push(...l.erros); publicarLote(loja.key, tipo, faltam); }
    } catch (e) { faltantes.publicar = e.message; console.error(`[fbs-nf][${loja.key}] ${e.message}`); }
  }
}
/* o que falta importar do ultimo lote inteiro, e o que nele nao se le — pro raio-x (o estadoAtual diz so a parte que a extensao importa AGORA) */
function pendentesDoUltimoLote(loja, tipo) {
  const l = lerUltimoLote(loja.key, tipo), ja = new Set(lerImportadas(loja.key)[tipo]), sabido = cnpjConhecido(loja);
  const daLoja = sabido ? daLojaOuNao(l.itens, tipo, sabido).daLoja : l.itens;
  return { nomes: l.nomes, total: l.itens.length, ja_marcadas: l.itens.filter(i => ja.has(i.chave)).length, pendentes: daLoja.filter(i => !ja.has(i.chave)).map(i => i.chave), ilegiveis: l.erros.map(x => x.lote) };
}
/* corta no meio ate caber. A nota que sozinha nao cabe fica na parte dela, por ultimo. → [{ itens, buf }] */
function dividirEmPartes(itens) {
  const corta = (l) => { const buf = montarZip(l); if (buf.length <= LOTE_MAX_BYTES || l.length < 2) return [{ itens: l, buf }]; const m = Math.ceil(l.length / 2); return corta(l.slice(0, m)).concat(corta(l.slice(m))); };
  const partes = corta(itens), cabe = (p) => p.buf.length <= LOTE_MAX_BYTES;
  return partes.filter(cabe).concat(partes.filter(p => !cabe(p)));
}
/* lê um lote INTEIRO: as notas (nome, dados, chave). Qualquer parte ilegível = lote ilegível (não dá pra saber o que ele tem,
   então não se confirma nem se conta como "em dia"). Lote que não existe = expirado. */
function lerLote(nomeArquivo) {
  let buf;
  try { buf = fs.readFileSync(path.join(NF_DIR, nomeArquivo)); }
  catch (e) { return { ok: false, expirado: e && e.code === 'ENOENT', erro: e && e.code === 'ENOENT' ? 'o lote ' + nomeArquivo + ' não existe mais — confira de novo' : 'não consegui ler o lote ' + nomeArquivo }; }
  let ents;
  try { ents = new AdmZip(buf).getEntries(); } catch (e) { return { ok: false, ilegivel: true, erro: 'o lote ' + nomeArquivo + ' está ilegível (ZIP corrompido ou cortado)' }; }
  const itens = [];
  for (const e of ents) {
    if (e.isDirectory || !/\.xml$/i.test(e.entryName)) continue;
    let dados; try { dados = e.getData(); } catch (err) { return { ok: false, ilegivel: true, erro: 'o lote ' + nomeArquivo + ' tem XML ilegível (' + e.entryName + ')' }; }
    const chave = nfChave(dados, e.entryName);
    if (!chave) return { ok: false, ilegivel: true, erro: 'o lote ' + nomeArquivo + ' tem XML sem chave de acesso legível (' + e.entryName + ')' };
    itens.push({ nome: e.entryName.split('/').pop(), dados, chave });
  }
  if (!itens.length) return { ok: false, ilegivel: true, erro: 'o lote ' + nomeArquivo + ' não tem nenhuma nota legível' };
  return { ok: true, itens, chaves: itens.map(i => i.chave) };
}
/* publica um lote novo: grava num temporário, RELÊ e confere as chaves, e só então renomeia pro nome final. → os arquivos (mais de um = partes) */
function publicarLote(lojaKey, tipo, itens) {
  ensureDir(NF_DIR);
  const partes = dividirEmPartes(itens), serie = Math.random().toString(36).slice(2, 8), base = lojaKey + '-' + tipo + '-v' + Date.now() + '-';
  const nomes = partes.map((p, i) => base + (partes.length > 1 ? (i + 1) + 'de' + partes.length + 'x' : '') + serie + '.zip');
  const caminhos = nomes.map(n => path.join(NF_DIR, n));
  try {
    partes.forEach((p, i) => {
      const tmp = caminhos[i] + '.tmp';
      fs.writeFileSync(tmp, p.buf);
      let conf = null;
      try { conf = new AdmZip(fs.readFileSync(tmp)).getEntries().filter(e => !e.isDirectory).map(e => nfChave(e.getData(), e.entryName)); } catch (e) { conf = null; }
      const esperadas = p.itens.map(x => x.chave).sort().join(',');
      if (!conf || conf.slice().sort().join(',') !== esperadas) throw new Error('o ZIP gravado não confere na releitura');
    });
    caminhos.forEach(c => fs.renameSync(c + '.tmp', c));
  } catch (e) {
    for (const c of caminhos) for (const x of [c + '.tmp', c]) { try { fs.unlinkSync(x); } catch (e2) {} }
    const err = new Error('não consegui publicar o lote de ' + tipo + ' (' + String(e.message || e).slice(0, 140) + ') — o lote anterior continua valendo'); err.naoPublicou = true; throw err;
  }
  // os mais velhos que LOTES_MANTER saem (a extensão que baixou um deles recebe "confira de novo")
  const todos = lotesDe(lojaKey, tipo), ficam = new Set([...new Set(todos.map(versaoDoLote))].slice(0, LOTES_MANTER));
  for (const velho of todos.filter(n => !ficam.has(versaoDoLote(n)))) { try { fs.unlinkSync(path.join(NF_DIR, velho)); } catch (e) {} }
  return nomes;
}

/* ── ESTADO DA RODADA (16/12/2026, Codex A246) ────────────────────────────────
   O que faltou na última rodada (tipo recusado na geração, tarefa com erro ou ainda processando, consulta recusada, download
   que falhou, ZIP ilegível, lote que não publicou), por loja, em disco — pro cron, o painel e a extensão apontarem a falha
   mesmo com zero notas novas. `ultima_integra` é a última rodada sem falta nenhuma. */
function arqRodada(lojaKey) { return path.join(NF_DIR, '_rodada-' + lojaKey + '.json'); }
function lerRodada(lojaKey) { try { return JSON.parse(fs.readFileSync(arqRodada(lojaKey), 'utf8')); } catch (e) { return null; } }
function alertaDaRodada(rod) {
  if (!rod || rod.estado === 'completa') return null;
  const f = rod.faltantes || {}, partes = [];
  if (f.gerar && f.gerar.length) partes.push('a Shopee recusou ' + f.gerar.map(g => 'o tipo ' + g.tipo).join(', ') + ' (' + String(f.gerar[0].erro || '').slice(0, 120) + ')');
  if (f.tarefas_erro && f.tarefas_erro.length) partes.push(f.tarefas_erro.length + ' tarefa(s) com erro na Shopee');
  if (f.processando && f.processando.length) partes.push(f.processando.length + ' tarefa(s) ainda processando');
  if (f.consulta) partes.push('a consulta das tarefas foi recusada ' + f.consulta + 'x');
  if (f.download && f.download.length) partes.push(f.download.length + ' download(s) falharam (' + String(f.download[0].motivo || '').slice(0, 80) + ')');
  if (f.ilegivel && f.ilegivel.length) partes.push(f.ilegivel.length + ' arquivo(s) ilegível(is)');
  if (f.publicar) partes.push(f.publicar);
  if (f.depara) partes.push(f.depara);
  if (f.emitente) partes.push(f.emitente);
  return (rod.estado === 'falha' ? '🚨 A última busca de NF do Shopee Full FALHOU: ' : '⚠️ A última busca de NF do Shopee Full veio INCOMPLETA: ')
    + partes.join('; ') + '. Pode haver nota que não apareceu — rode a busca de novo (Ctrl+Alt+S).';
}
/* o que a tela, a extensão e o cron mostram: a falta da última busca e as notas de outra empresa */
function alertasDaLoja(lojaKey, rod) { return [alertaDaRodada(rod), alertaOutroEmitente(lojaKey)].filter(Boolean).join('\n') || null; }
function gravarRodada(lojaKey, estado, faltantes) {
  const antes = lerRodada(lojaKey);
  const agora = new Date().toISOString();
  const rod = { em: agora, estado, faltantes, ultima_integra: estado === 'completa' ? agora : ((antes && antes.ultima_integra) || null) };
  try { ensureDir(NF_DIR); fs.writeFileSync(arqRodada(lojaKey) + '.tmp', JSON.stringify(rod)); fs.renameSync(arqRodada(lojaKey) + '.tmp', arqRodada(lojaKey)); }
  catch (e) { console.error('[fbs-nf][' + lojaKey + '] não gravei o estado da rodada: ' + e.message); }
  return rod;
}
function estadoDaRodada(faltantes, baixouAlgo) {
  const f = faltantes;
  const falta = (f.gerar.length + f.tarefas_erro.length + f.processando.length + f.download.length + f.ilegivel.length) > 0 || f.consulta > 0 || !!f.publicar || !!f.emitente || !!f.depara;
  if (!falta) return 'completa';
  return baixouAlgo ? 'parcial' : 'falha';
}
/* uma rodada por loja de cada vez (cron e extensão juntos não publicam um por cima do outro) */
const _filaRotina = new Map();
function naFila(lojaKey, fn) {
  const antes = _filaRotina.get(lojaKey) || Promise.resolve();
  const vez = antes.catch(() => {}).then(fn);
  const fim = vez.catch(() => {});
  _filaRotina.set(lojaKey, fim);
  fim.then(() => { if (_filaRotina.get(lojaKey) === fim) _filaRotina.delete(lojaKey); });
  return vez;
}

// ── ROTINA COMPLETA: busca na Shopee → devolve o que há de novo ──
// Não importa no Bling (isso é a extensão). Grava o ZIP em disco e devolve
// contagem. A extensão baixa o ZIP de "novas" e sobe no Bling.
/* 13/09, 2ª versão — SEM ADIVINHAÇÃO. A 1ª tentava deduzir, pela MENSAGEM de erro, se a
   loja tem Full, e gravava isso. Cada rodada de revisão achou um jeito novo de a dedução
   errar (pane temporária, um tipo de documento recusado entre vários, mensagem genérica de
   autorização) — e o erro caro é sempre o mesmo: marcar uma loja que TEM Full e ela parar
   de importar em silêncio. Heurística que precisa de exceção atrás de exceção é desenho
   ruim. Ficou o que é verdadeiro e barato: a empresa DECLARA, e sem documento no período a
   rotina sai calma dizendo o que viu — sem memória, sem classificar mensagem, sem risco. */

async function rotina(loja, opts = {}) {
  // ⚠️ b-tdz - A DECLARACAO VEM ANTES DE QUALQUER `return`.
  //
  // Eu tinha posto isto depois do gate "empresa sem Full" — e esse gate
  // RETORNA, usando `aviso_prazo: avisoPrazo`. Resultado:
  //   TypeError: Cannot access 'avisoPrazo' before initialization
  //
  // ⚠️ E o `node --check` NAO PEGA ISSO: e sintaxe valida, erro so em
  // runtime. Quem pegou foi o teste `fbs-sem-full`, que exercita justamente
  // o caminho da empresa SEM Full — o unico que passa por ali.
  //
  // 📌 E a regra 4.4 do dono, literal: "node --check NAO pega TDZ".
// ⚠️ o lembrete de 30/10 aparece AQUI — na rotina que roda no cron e no
  // painel. E o unico lugar que o dono olha de verdade.
  //
  // 📌 Vai no LOG e no CAMPO da resposta: o log pega o cron (que roda
  // sozinho 4x por dia), o campo pega o painel (que ele abre pra trabalhar).
  const avisoPrazo = avisoPrazoCnpj(loja);
  if (avisoPrazo) console.warn(`[${loja.key} FBS] ${avisoPrazo}`);

  /* 13/09 — EMPRESA SEM SHOPEE FULL NÃO É ERRO. Só a AMB tem Full hoje; GOOD e Girassol
     devolviam FAILED na geração do documento, o que parecia falha e era ausência. Com a
     empresa declarando (<PREFIXO>_FBS=0) ou com o serviço aprendendo sozinho no modo auto,
     a rotina sai limpa em vez de gritar — e a próxima empresa entra sem herdar alarme. */
  const decl = String(loja.fbs || 'auto');
  if (decl === 'nao') {
    return { ok: true, aviso_prazo: avisoPrazo, sem_full: true, motivo: 'esta empresa não usa Shopee Full (declarado em ' + (loja.prefixo || '') + '_FBS=0)' };
  }
  return naFila(loja.key, () => rodada(loja, opts, avisoPrazo));
}

async function rodada(loja, opts, avisoPrazo) {
  ensureDir(NF_DIR);
  try { limpar(loja.key); } catch (e) {}   // remove ZIPs antigos com timestamp
  const end = ymdSP();
  const dias = Math.max(1, Number(opts.dias || NF_DIAS));
  const start = ymdSP(new Date(Date.now() - (dias - 1) * 864e5));
  const fileType = 1; // XML
  const docStatus = 1; // autorizadas

  /* o que faltou nesta rodada, por etapa (Codex A246) */
  const faltantes = { gerar: [], tarefas_erro: [], processando: [], consulta: 0, download: [], ilegivel: [], publicar: null, emitente: null, depara: null };
  const fechar = (baixouAlgo) => { const rod = gravarRodada(loja.key, estadoDaRodada(faltantes, baixouAlgo), faltantes); return { rodada: rod, alerta: alertasDaLoja(loja.key, rod) }; };

  dividirOGrande(loja, faltantes);   // (28/12, A244)

  // etapa 1: gera tarefas de cada tipo de documento pedido
  let requestIds = [];
  const errosGerar = [];   /* Codex #18 r2: recusa na geração também ensina */
  for (const dt of tiposDoc()) {
    /* Codex #18 r2 (P2): loja sem Full costuma ser recusada JÁ NA GERAÇÃO da tarefa — o
       erro caía neste catch, virava 'nenhuma tarefa gerada (sem notas no período?)' e o
       aprendizado nunca acontecia, deixando a rotina tentar pra sempre. As mensagens são
       guardadas pra a mesma regra de permissão decidir logo abaixo. */
    try { const ids = await fbsGerar(loja, start, end, dt, fileType, docStatus); requestIds.push(...ids); }
    catch (e) { errosGerar.push(String(e.message || e)); faltantes.gerar.push({ tipo: dt, erro: String(e.message || e).slice(0, 200) }); console.error(`[fbs-nf][${loja.key}] gerar tipo ${dt}: ${e.message}`); }
    await sleep(400);
  }
  requestIds = Array.from(new Set(requestIds.map(Number)));
  if (!requestIds.length) {
    /* sem tarefa gerada: pode ser loja sem Full ou período sem nota — em ambos não há o que
       fazer, e nenhum deles é falha nossa. Sai calmo, com a mensagem da Shopee junto. */
    // ⚠️ b-erro-cnpj - ERRO DA API NAO E "NAO TEM FULL".
    //
    // [stated 16/09] o dono ligou `FBS_ENVIAR_CNPJ=1` e a Shopee recusou com
    // `ERROR_SP_SERVICE_UNEXPECTED_V2` — ela ainda NAO aceita o campo antes
    // de 30/10. Mas a mensagem daqui disse:
    //
    //   "a Shopee não gerou documento de Full — se esta empresa não usa
    //    Full, declare AMB_SYNC_FBS=0 pra sair do ciclo"
    //
    // ⚠️ SEGUIR ESSE CONSELHO DESLIGARIA O FULL DA AMB POR ENGANO. A empresa
    // usa Full, tem 330 notas importadas — o problema era o campo novo.
    //
    // 📌 Sem tarefa gerada tem DUAS causas, e a conduta e OPOSTA:
    //   nenhum erro    -> periodo sem nota, ou empresa sem Full   (calmo)
    //   erro da API    -> ALGO QUEBROU e precisa de acao          (alto)
    const houveErro = errosGerar.length > 0;
    return {
      ok: true,
      aviso_prazo: avisoPrazo,
      ...fechar(false),
      // ⚠️ MANTENHO `sem_documento: true` — NAO mudo a semantica do campo.
      //
      // Minha 1a versao punha `!houveErro` aqui. Mas a EXTENSAO do navegador
      // consome este campo (server.js repassa em /fbs/ext/estado), e eu nao
      // tenho o codigo dela neste repo pra conferir o que ela faz quando ele
      // vira false.
      //
      // 📌 Mudar contrato que outro lado consome, sem poder ler esse outro
      // lado, e como eu quebrei a fila de impressao hoje. O valor que o dono
      // precisa esta na MENSAGEM — e essa eu posso corrigir sem risco.
      sem_documento: true,
      erro_api: houveErro ? errosGerar[0].slice(0, 220) : null,
      motivo: !houveErro
        ? 'nenhuma nota de Full no periodo (ou esta empresa nao usa Full — '
          + 'se for o caso, declare ' + loja.prefixo + '_FBS=0 pra sair do ciclo)'
        : ('⚠️ a Shopee RECUSOU o pedido: ' + errosGerar[0].slice(0, 200) + conselhoDaRecusa(loja)),
      periodo: { de: ymdRotulo(start), ate: ymdRotulo(end) } };
  }

  // etapa 2: espera ficar pronto
  const st = await fbsAguardar(loja, requestIds);
  faltantes.tarefas_erro = (st.erros || []).map(e => ({ request_id: e.request_id, msg: String(e.msg || '').slice(0, 160) }));
  faltantes.processando = (st.aindaProcessando || []).slice();
  faltantes.consulta = st.falhas_consulta || 0;
  // etapa 3: baixa os prontos — a tarefa cujo download falhou tem UMA nova tentativa, só ela (Codex A246)
  const bufs = await fbsBaixar(loja, st.prontos);
  let falhasDl = (bufs.falhas || []).slice();
  if (falhasDl.length) {
    await sleep(2000);
    const de2 = await fbsBaixar(loja, falhasDl.map(f => f.request_id));
    for (const b of de2) bufs.push(b);
    falhasDl = (de2.falhas || []).slice();
  }
  faltantes.download = falhasDl;
  if (!bufs.length) {
    const msgs = (st.erros || []).map(e => e && e.msg).filter(Boolean);
    return { ok: true, aviso_prazo: avisoPrazo, ...fechar(false), sem_documento: true, status: st,
             motivo: msgs.length
               ? ('a Shopee recusou os documentos (' + String(msgs[0]).slice(0, 200) + ')' + (cnpjDaLoja(loja)
                   ? ' — a próxima busca tenta de novo sozinha, ou rode agora (Ctrl+Alt+S)'   /* (A245) já tem CNPJ de Full conhecido: ela usa Full */
                   : ' — se esta empresa não usa Full, declare ' + (loja.prefixo || '') + '_FBS=0 pra sair do ciclo'))
               : 'nada baixado no período',
             periodo: { de: ymdRotulo(start), ate: ymdRotulo(end) } };
  }

  // separa e deduplica contra o histórico
  const sep = separarXmls(bufs);
  faltantes.ilegivel = sep.ilegiveis || [];
  const imp = lerImportadas(loja.key);
  /* (Codex A241) só as notas desta empresa seguem: o lote, o de-para e o CNPJ aprendido saem delas */
  /* (a dedução, quando precisa, olha também as pendentes do lote que já está publicado) */
  const noPacote = new Set(sep.saida.map(i => i.chave));
  const esperado = cnpjEsperado(loja, sep.saida.concat(lerUltimoLote(loja.key, 'saida').itens.filter(i => !noPacote.has(i.chave))));
  const s1 = daLojaOuNao(sep.saida, 'saida', esperado), e1 = daLojaOuNao(sep.entrada, 'entrada', esperado);
  sep.saida = s1.daLoja; sep.entrada = e1.daLoja;
  const outroEmitente = s1.fora.concat(e1.fora);
  if (esperado) anotarOutroEmitente(loja.key, outroEmitente);
  else if (outroEmitente.length) faltantes.emitente = 'não sei qual é o CNPJ desta loja (vieram notas de empresas diferentes) — ' + outroEmitente.length + ' nota(s) ficaram fora do lote; defina FBS_CNPJ_' + String(loja.key || '').toUpperCase() + ' no Render';
  if (outroEmitente.length) console.warn(`[fbs-nf][${loja.key}] ${outroEmitente.length} nota(s) fora do lote: ` + outroEmitente.slice(0, 5).map(f => 'NF ' + f.numero + '/' + f.serie + ' ' + f.motivo).join('; '));
  const jaSaida = new Set(imp.saida), jaEntrada = new Set(imp.entrada);
  const novasSaida = sep.saida.filter(it => it.chave && !jaSaida.has(it.chave));
  const novasEntrada = sep.entrada.filter(it => it.chave && !jaEntrada.has(it.chave));

  // amostra do emitente (pra sabermos de quem é a nota) — primeiro XML de saída
  let emitente = null;
  const amostra = sep.saida[0] || sep.entrada[0] || sep.indefinido[0];
  if (amostra) emitente = nfEmitente(amostra.dados);

  /* publica um LOTE novo por sentido (ver LOTES IMUTÁVEIS): as pendentes do lote anterior + o que esta rodada achou. Sem nada
     novo em relação ao anterior, nada é publicado (o anterior segue). Lote anterior ilegível não segura a rodada: o novo sai
     sem ele, e a falha fica no estado. */
  const escrito = {};
  for (const [tipo, novas, ja] of [['saida', novasSaida, jaSaida], ['entrada', novasEntrada, jaEntrada]]) {
    const anterior = lerUltimoLote(loja.key, tipo);
    // (A241) o lote publicado antes deste conserto pode ter nota de outra empresa: ela não passa pro lote novo — e o lote é refeito sem
    // ela mesmo sem nota nova (o publicado nunca muda, e a extensão não importa o que tem nota de fora: ver estadoAtual)
    // (Codex #54) olha o lote INTEIRO: a de fora que já tinha sido marcada continua dentro do ZIP
    const doAnterior = daLojaOuNao(anterior.itens, tipo, esperado);
    if (!novas.length && !doAnterior.fora.length) continue;
    faltantes.ilegivel.push(...anterior.erros);
    const pendAnt = doAnterior.daLoja.filter(i => !ja.has(i.chave));
    const jaNoLote = new Set(pendAnt.map(i => i.chave));
    const acrescimo = novas.filter(i => !jaNoLote.has(i.chave));
    if (!acrescimo.length && !(doAnterior.fora.length && pendAnt.length)) continue;
    try {
      const nomes = publicarLote(loja.key, tipo, pendAnt.concat(acrescimo));
      escrito[tipo] = { nome: nomes[0], partes: nomes.length > 1 ? nomes : undefined, qtd: pendAnt.length + acrescimo.length, novas_nesta_rodada: acrescimo.length };
    } catch (e) { faltantes.publicar = e.message; console.error(`[fbs-nf][${loja.key}] ${e.message}`); }
  }

  /* (28/12, A249) o vínculo que não gravou não derruba a rodada (o lote já está publicado): fica dito no estado, e a próxima busca tenta */
  let deparaAdd = 0;
  try { deparaAdd = gravarDePara(loja.key, sep.saida.map(i => Object.assign({ tipo: 'saida' }, i)).concat(sep.entrada.map(i => Object.assign({ tipo: 'entrada' }, i)))); }
  catch (e) { faltantes.depara = 'o vínculo das notas com os pedidos não foi gravado: ' + e.message; console.error(`[fbs-nf][${loja.key}] ${faltantes.depara}`); }
  return {
    ok: true,
    ...fechar(true),
    // ⚠️ b-tdz2 (Codex, P2): o retorno de SUCESSO nao levava o aviso.
    //
    // E o caso MAIS COMUM: a Shopee responde, ha notas, tudo certo — e
    // era justamente aí que o lembrete de 30/10 sumia do painel. O aviso
    // so aparecia quando algo dava errado, que e quando ele menos ajuda.
    aviso_prazo: avisoPrazo,
    periodo: { de: ymdRotulo(start), ate: ymdRotulo(end) },
    status: st,
    emitente,
    total: { saida: sep.saida.length, entrada: sep.entrada.length, indefinido: sep.indefinido.length },
    novas: { saida: novasSaida.length, entrada: novasEntrada.length },
    outro_emitente: outroEmitente.length ? outroEmitente : undefined,   // (A241) ficaram fora do lote, com o motivo
    depara_novos: deparaAdd,
    arquivos: escrito
  };
}

// ── Marca chaves como importadas (a extensão chama isto após subir no Bling) ──
function marcarImportadas(lojaKey, tipo, chaves) {
  const imp = lerImportadas(lojaKey);
  const alvo = (tipo === 'E' || tipo === 'entrada') ? imp.entrada : imp.saida;
  const set = new Set(alvo);
  let add = 0;
  for (const c of chaves) { if (c && !set.has(c)) { set.add(c); add++; } }
  if (tipo === 'E' || tipo === 'entrada') imp.entrada = Array.from(set); else imp.saida = Array.from(set);
  imp.quando = new Date().toISOString();
  gravarImportadas(lojaKey, imp);
  return { adicionadas: add, total: (tipo === 'E' || tipo === 'entrada') ? imp.entrada.length : imp.saida.length };
}

// ── Lê um ZIP salvo e devolve as chaves que ele contém (só leitura: a listagem e o raio-x — que já trata a lista vazia
//    como ZIP sem chaves legíveis). Pra DAR BAIXA, use confirmarLote (recusa o lote ilegível). ──
function chavesDoZip(nomeArquivo) {
  try {
    const buf = fs.readFileSync(path.join(NF_DIR, nomeArquivo));
    const zip = new AdmZip(buf);
    const chaves = [];
    for (const e of zip.getEntries()) {
      if (e.isDirectory || !/\.xml$/i.test(e.entryName)) continue;
      const c = nfChave(e.getData(), e.entryName);
      if (c) chaves.push(c);
    }
    return chaves;
  } catch (e) { return []; }
}

function caminhoZip(nomeArquivo) { return path.join(NF_DIR, nomeArquivo); }

// ── Limpeza: agora os ZIPs têm nome fixo (-saida-atual, -entrada-atual).
// Remove qualquer ZIP ANTIGO com timestamp no nome (padrão -saida-DATA-HORA)
// que tenha sobrado da versão anterior, pra o estadoAtual não lê-los.
function limpar(lojaKey) {
  let nomes = [];
  try { nomes = fs.readdirSync(NF_DIR); } catch (e) { return; }
  // apaga os do padrão antigo com data: lojaKey-(saida|entrada)-AAAA-MM-DD-HHMM.zip
  const padraoAntigo = new RegExp('^' + lojaKey + '-(saida|entrada)-\\d{4}-\\d{2}-\\d{2}-\\d{3,4}\\.zip$');
  nomes.filter(n => padraoAntigo.test(n)).forEach(n => { try { fs.unlinkSync(path.join(NF_DIR, n)); } catch (e) {} });
}

// ── Lê o LOTE mais recente de cada sentido e conta as NOVAS (sem buscar na Shopee) ──
// É isto que a extensão consome: não gera nada, só olha o que o cron/painel
// já baixou e diz quantas notas ali dentro ainda não foram importadas.
/* 16/12/2026 (Codex A240/A246): o lote ilegível contava zero e a rota dizia "em dia" (ok, precisa=false); e com lote em disco o
   aviso de prazo e a falha da última rodada não apareciam. Agora: lote ilegível não oferece download (url nula) e vira `alerta`;
   o estado da última rodada (completa/parcial/falha, o que faltou, a última íntegra) e o aviso de prazo vão sempre. */
function estadoAtual(loja) {
  const rod = lerRodada(loja.key);
  const base = { ok: true, aviso_prazo: avisoPrazoCnpj(loja), rodada: rod, alerta: alertasDaLoja(loja.key, rod) };
  const zSaida = ultimoLote(loja.key, 'saida'), zEntrada = ultimoLote(loja.key, 'entrada');
  // ⚠️ b-tdz2 (Codex, P1): o aviso é calculado aqui (`avisoPrazo` é variável da rotina, não desta função).
  if (!zSaida.length && !zEntrada.length) return Object.assign(base, { precisa: false, motivo: 'nenhum arquivo baixado ainda', novas_saida: 0, novas_entrada: 0 });

  const imp = lerImportadas(loja.key);   // ilegível = erro (a rota responde 500 dizendo), nunca "nada importado"
  const jaSaida = new Set(imp.saida), jaEntrada = new Set(imp.entrada);
  const ilegiveis = [], comNotaDeFora = [], naoCabem = [], emPartes = [];
  const sabido = cnpjConhecido(loja);
  /* (A244) o lote pode ter partes: oferece UMA por vez, a primeira com nota pendente; `total` = as pendentes de todas */
  function novasDoLote(nomes, jaSet, tipo) {
    const r = { arquivo: null, novas: 0, total: 0, partes: 0 };
    for (const nome of nomes) {
      const p = novasDaParte(nome, jaSet, tipo);
      if (p.ilegivel && !r.ilegivel) r.ilegivel = p.ilegivel;
      if (!p.novas) continue;
      r.partes++; r.total += p.novas;
      if (!r.arquivo) { r.arquivo = p.arquivo; r.novas = p.novas; }
    }
    if (r.partes > 1) emPartes.push(r.total + ' nota(s) de ' + (tipo === 'saida' ? 'saída' : 'entrada') + ' em ' + r.partes + ' partes');
    return r;
  }
  function novasDaParte(nome, jaSet, tipo) {
    const l = lerLote(nome);
    if (!l.ok) { ilegiveis.push(l.erro); return { arquivo: null, ilegivel: nome, novas: 0 }; }
    /* (A241) o lote de antes do conserto com nota de outra empresa: não é oferecido (importar levaria a nota junto) — a próxima busca
       publica outro só com as desta. Sem as desta, não há nada a fazer. */
    const q = sabido ? daLojaOuNao(l.itens, tipo, sabido) : { daLoja: l.itens, fora: [] };   // (Codex #54) o ZIP inteiro, não só o que falta marcar
    const novas = q.daLoja.filter(i => !jaSet.has(i.chave)).length;
    if (q.fora.length && novas) { comNotaDeFora.push(nome); return { arquivo: null, novas: 0 }; }
    if (novas && tamanhoDoLote(nome) > LOTE_MAX_BYTES) {
      naoCabem.push(l.itens.length > 1 ? 'O último lote passa do limite de 3 MB do Bling — rode a busca de novo (Ctrl+Alt+S): ela o divide em partes.'
        : 'A NF ' + Number(l.chaves[0].slice(25, 34)) + ' série ' + Number(l.chaves[0].slice(22, 25)) + ' sozinha passa do limite de 3 MB da importação do Bling — baixe o ZIP no painel e fale com o suporte do Bling.');
      return { arquivo: null, novas: 0 };
    }
    return { arquivo: nome, novas };
  }
  const s = novasDoLote(zSaida, jaSaida, 'saida');
  const e = novasDoLote(zEntrada, jaEntrada, 'entrada');
  const alertas = [base.alerta].concat(ilegiveis.map(x => '🚨 ' + x + ' — não dá pra importar nem dar baixa nele; rode a busca de novo (Ctrl+Alt+S).'))
    .concat(comNotaDeFora.length ? ['⚠️ O último lote tem nota de outra empresa e não vai ser importado — rode a busca de novo (Ctrl+Alt+S): ela monta outro só com as desta.'] : [])
    .concat(naoCabem.map(x => '🚨 ' + x))
    .concat(emPartes.length ? ['📦 ' + emPartes.join(' e ') + ' (o Bling aceita até 3 MB por vez): importe esta e abra de novo pra próxima.'] : []).filter(Boolean);

  return Object.assign(base, {
    precisa: (s.novas + e.novas) > 0,
    novas_saida: s.novas,
    novas_entrada: e.novas,
    novas_saida_total: s.total,      /* (A244) com as das próximas partes */
    novas_entrada_total: e.total,
    arquivo_saida: s.arquivo,
    arquivo_entrada: e.arquivo,
    arquivo_saida_ilegivel: s.ilegivel || undefined,     /* o raio-x olha o lote ilegível (e diz ZIP_SEM_CHAVES_LEGIVEIS) */
    arquivo_entrada_ilegivel: e.ilegivel || undefined,
    lote_ilegivel: ilegiveis.length ? ilegiveis : undefined,
    alerta: alertas.length ? alertas.join('\n') : null,
    importadas: { saida: imp.saida.length, entrada: imp.entrada.length, quando: imp.quando }
  });
}

/* ── Confirmação de um lote (a extensão chama depois de subir no Bling) — 16/12/2026 (Codex A237/A239/A240): dá baixa só no
   que AQUELE lote tem (ele não muda depois de publicado); lote que não existe mais (expirado) ou ilegível é recusado (409,
   "confira de novo"), e o registro que não grava sobe como erro (nada foi marcado). Repetir a confirmação não soma de novo. */
function confirmarLote(lojaKey, nomeArquivo) {
  const tipo = /-entrada-/.test(nomeArquivo) ? 'entrada' : 'saida';
  const l = lerLote(nomeArquivo);
  if (!l.ok) return { ok: false, status: 409, tipo, expirado: !!l.expirado, ilegivel: !!l.ilegivel, erro: l.erro };
  const r = marcarImportadas(lojaKey, tipo, l.chaves);
  return { ok: true, tipo, chaves: l.chaves.length, marcadas: r };
}

module.exports = {
  // ⚠️ b-av5: a rota /fbs/pendentes precisa calcular o aviso por conta
  // propria (ela nao passa pela `rotina`). Sem exportar, ela chamaria uma
  // funcao inexistente — e o painel quebraria em vez de avisar.
  avisoPrazoCnpj, conselhoDaRecusa,
  cnpjDaLoja, cnpjDaChave,
  lerDePara, acharPorPedido, notasDoPedido, listarDePara, gravarDePara, nfPedidoLoja, reconstruirDePara,
  NF_DIR, rotina, estadoAtual, marcarImportadas, chavesDoZip, caminhoZip, limpar,
  confirmarLote, lerLote, lotesDe, ultimoLote, pendentesDoUltimoLote, LOTE_MAX_BYTES, lerRodada, alertaDaRodada, alertasDaLoja, LOTES_MANTER,
  lerImportadas, nfEmitente, nfChave, ymdSP,
  // expostos p/ teste
  separarXmls, daLojaOuNao, cnpjEsperado, fbsGerar, fbsAguardar, fbsBaixar,
  // 27/11: a sonda dos tipos (fbs-sonda-tipos.js) mostra o que a rotina pede HOJE — a mesma leitura da env, sem copia
  tiposDoc
};
