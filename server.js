// server.js
// Shopee NF Sync - Multi-loja (AMBTotal, Girassol, GOOD Import)
// Detecta pedidos Shopee em INVOICE_PENDING e sobe a NF-e autorizada do Bling.

require('dotenv').config();
/* 17/12/2026 — NENHUM SEGREDO SAI (modules/saida-sem-segredo.js): a rede da saída entra ANTES de qualquer módulo carregar,
   pra valer também pro que cada um escreve no log ao subir. O dono: "Jamais pode entregar a admin key ou outras senhas."
   Os tokens da Shopee e do Bling moram em <DATA_DIR>/<loja>/tokens-*.json — a rede relê esses arquivos a cada minuto. */
const saidaSemSegredo = require('./modules/saida-sem-segredo');
saidaSemSegredo.instalar({ pastasDeToken: [{ pasta: require('./modules/lojas').DATA_DIR, fundo: 1 }] });
const express = require('express');
const cron = require('node-cron');
const crypto = require('crypto');
const fetch = require('node-fetch');

const tokenManager = require('./modules/token-manager');
const shopee = require('./modules/shopee-api');
const engine = require('./modules/sync-engine');
const bling = require('./modules/bling-api');

// A trava POR LOJA: cron, lote de re-sync e syncs manuais nao rodam ao mesmo tempo na mesma loja (Codex PR#4; por loja desde 28/12, A275)
const trava = require('./modules/trava-por-loja');
const log = require('./modules/supabase-log');
const { getConfigLoja, lojasValidas, lojasConfiguradas, SHOPEE_BASE } = require('./modules/lojas');
const fbsNf = require('./modules/fbs-nf');
const fbsRaioX = require('./modules/fbs-raio-x');
const fbsSondaTipos = require('./modules/fbs-sonda-tipos');

const app = express();
app.use((req, res, next) => { saidaSemSegredo.protegerResposta(res, req); next(); });   /* 17/12: corpo e cabeçalho de TODA resposta passam pela rede dos segredos */

// ── Chave p/ rotas sensíveis (acessadas com ?k=CHAVE na URL) ─────────────────
// Sem a env ADMIN_KEY configurada no Render, essas rotas ficam DESLIGADAS (404).
const ADMIN_KEY = process.env.ADMIN_KEY || '';
function adminOk(req) {
  if (!ADMIN_KEY) return false;
  const k = String(req.query.k || '');
  /* Codex #9: chave com '+' colada no navegador chega como ESPAÇO (decode de query)
     e a comparação exata dava 404 pra chave válida — restaurar o '+' cobre. */
  return k === ADMIN_KEY || k.replace(/ /g, '+') === ADMIN_KEY;
}
/* 26/12/2026: a volta da autorização da Shopee só troca o login da loja depois que o admin confirma (modules/autorizacao-confirmada.js) */
app.all('/:loja/oauth/callback-shopee', require('./modules/autorizacao-confirmada').naFrente({ chave: () => ADMIN_KEY }));
app.use(express.json({ limit: '5mb' }));
const PORT = process.env.PORT || 3000;

// Middleware: resolve :loja em req.loja (valida contra lojas conhecidas)
function resolverLoja(req, res, next) {
  const key = req.params.loja;
  if (!lojasValidas().includes(key)) {
    return res.status(404).json({ erro: `Loja desconhecida: ${key}. Validas: ${lojasValidas().join(', ')}` });
  }
  req.loja = getConfigLoja(key);
  next();
}

// =============================================================================
// ROTAS INFORMATIVAS
// =============================================================================

app.get('/', (req, res) => {
  res.json({
    service: 'shopee-nf-sync',
    version: '2.7.3-multiloja (tracking reverso via logistics/get_tracking_info order_sn)',
    status: 'rodando',
    shopee_base_url: SHOPEE_BASE,
    timezone: process.env.TZ || 'America/Sao_Paulo',
    lojas_configuradas: lojasConfiguradas().map(l => l.key),
    lojas_disponiveis: lojasValidas(),
    endpoints: {
      status: 'GET /status',
      pendentes: 'GET /pendentes',
      setup_bling: 'POST /:loja/setup-bling  body:{code}',
      callback_shopee: 'GET /:loja/oauth/callback-shopee?code=...&shop_id=...',
      sincronizar_um: 'POST /:loja/sincronizar/:orderSn',
      sincronizar_ciclo: 'POST /sincronizar-ciclo  body:{dryRun?}',
      logs: 'GET /logs?limit=50'
    }
  });
});

/* 28/12/2026 (Codex A276, A281): como está cada loja — o último ciclo (e o último completo), os pedidos que ficaram pra trás com a idade e o
   motivo, e o que precisa de alguém (`alertas`). É o que o Mover lê pra avisar o dono. Sem dado de comprador. */
const _estadoCiclo = require('./modules/estado-do-ciclo');
const NO_AR_DESDE = Date.now();
app.get('/estado-ciclo', (req, res) => {
  if (!fbsAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida' });
  const lojas = lojasConfiguradas().map((l) => _estadoCiclo.resumo(l, { noArDesde: NO_AR_DESDE }));
  res.json({ ok: true, em: new Date().toISOString(), alertas: [].concat(...lojas.map((l) => l.alertas.map((a) => Object.assign({ loja: l.loja, nome: l.nome }, a)))), lojas });
});
app.get('/health', (req, res) => res.json({ ok: true, ts: new Date().toISOString() }));

// =============================================================================
// FBS NF — importação dos XMLs do Shopee Full. O servidor BUSCA na Shopee e
// separa; a EXTENSÃO do navegador (na aba logada do Bling) baixa o ZIP de
// XMLs novos e sobe na tela de importação, entrando como loja Shopee + unidade
// Shopee FULL, com Lançar Contas SIM e Estoque NÃO.
// Auth por ?k=ADMIN_KEY (ou INTERNAL_KEY). Middleware resolverLoja valida :loja.
// =============================================================================
function fbsAuthOk(req) {
  const chave = String(req.headers['x-internal-key'] || req.query.k || '').trim();
  const chavesOk = [process.env.INTERNAL_KEY, process.env.ADMIN_KEY].filter(Boolean).map(s => String(s).trim());
  return chavesOk.some(cv => chave === cv || chave.replace(/ /g, '+') === cv);
}

// ── CORS pro Bling em TODAS as rotas /fbs/ (a extensão chama de dentro da aba
// do Bling; sem isto o navegador bloqueia com NetworkError). Mesmo padrão do
// Magalu. ⚠️ PRECISA vir ANTES de todas as rotas /fbs/ abaixo — no Express a
// ordem importa: um app.use registrado depois de uma rota não pega essa rota.
app.use('/:loja/fbs', (req, res, next) => {
  const origem = req.headers.origin || '';
  if (/^https:\/\/(www\.)?bling\.com\.br$/.test(origem)) {
    res.setHeader('Access-Control-Allow-Origin', origem);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

// Roda a rotina (gera na Shopee → espera → baixa → separa → grava ZIP de novas).
// Retorna o resumo. Pode levar ~30-60s (a tarefa da Shopee demora a ficar pronta).
app.get('/:loja/fbs/rodar', resolverLoja, async (req, res) => {
  if (!fbsAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida (ADMIN_KEY ou INTERNAL_KEY deste servico)' });
  try {
    const dias = req.query.dias ? Number(req.query.dias) : undefined;
    const r = await fbsNf.rotina(req.loja, { forcar: String(req.query.forcar || '') === '1', dias });
    try { fbsNf.limpar(req.loja.key); } catch (e) {}
    res.json({ ok: true, loja: req.loja.key, resultado: r });
  } catch (e) { res.status(500).json({ ok: false, erro: String(e.message || e) }); }
});

// Lista os ZIPs de novas que estão prontos pra importar (por loja).
app.get('/:loja/fbs/pendentes', resolverLoja, (req, res) => {
  if (!fbsAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida' });
  let nomes = [];
  try { nomes = require('fs').readdirSync(fbsNf.NF_DIR); } catch (e) {}
  /* 16/12/2026: os lotes são imutáveis e os últimos de cada sentido ficam em disco (a extensão ainda confirma o que baixou) —
     o painel mostra só o lote VIGENTE de cada sentido (o que tem as pendentes), não os anteriores. */
  const vigentes = new Set([...fbsNf.ultimoLote(req.loja.key, 'saida'), ...fbsNf.ultimoLote(req.loja.key, 'entrada')]);   /* (28/12, A244) com todas as partes */
  const meus = nomes.filter(n => vigentes.has(n)).map(n => {
    let st = null; try { st = require('fs').statSync(require('path').join(fbsNf.NF_DIR, n)); } catch (e) {}
    const tipo = /-entrada-/.test(n) ? 'entrada' : (/-saida-/.test(n) ? 'saida' : '?');
    return { arquivo: n, tipo, bytes: st ? st.size : 0, em: st ? st.mtime.toISOString() : null, chaves: fbsNf.chavesDoZip(n).length };
  }).sort((a, b) => (b.em || '').localeCompare(a.em || ''));
  /* 16/12/2026 (Codex A239): registro ilegível é erro dito, não "nada importado" */
  let imp;
  try { imp = fbsNf.lerImportadas(req.loja.key); } catch (e) { return res.status(500).json({ ok: false, erro: String(e.message || e) }); }
  // ⚠️ b-av5 (Codex): O PAINEL NAO PASSA PELA ROTINA.
  //
  // Abrir /fbs/painel chama `listar()`, que bate em /fbs/pendentes — e
  // essa rota nao calculava nem devolvia o aviso. Quem abre o painel e
  // baixa um ZIP ja pronto, SEM clicar em "Buscar notas", nunca via o
  // lembrete de 30/10.
  //
  // 📌 E esse e o uso mais comum: o cron ja deixou o ZIP pronto, o dono
  // so abre e baixa. O aviso tem que estar AQUI.
  const rodada = fbsNf.lerRodada(req.loja.key);
  res.json({ ok: true, loja: req.loja.key, aviso_prazo: fbsNf.avisoPrazoCnpj(req.loja), rodada, alerta: fbsNf.alertasDaLoja(req.loja.key, rodada), arquivos: meus, importadas: { saida: imp.saida.length, entrada: imp.entrada.length, quando: imp.quando } });
});

// Baixa o conteúdo de um ZIP salvo (a extensão pega este binário e sobe no Bling).
app.get('/:loja/fbs/zip/:arquivo', resolverLoja, (req, res) => {
  if (!fbsAuthOk(req)) return res.status(401).send('nao autorizado');
  const nome = String(req.params.arquivo || '');
  // trava de segurança: só nomes desta loja, sem path traversal
  if (!nome.startsWith(req.loja.key + '-') || nome.includes('/') || nome.includes('..') || !/\.zip$/.test(nome)) return res.status(400).send('nome invalido');
  const p = fbsNf.caminhoZip(nome);
  try { require('fs').accessSync(p); } catch (e) { return res.status(404).send('nao encontrado'); }
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${nome}"`);
  require('fs').createReadStream(p).pipe(res);
});

// A extensão chama isto DEPOIS de subir no Bling, pra marcar as chaves como
// importadas (dedup). body/query: arquivo=NOME (deduz o tipo e as chaves).
/* 28/12/2026 (Codex A250): a baixa e so das notas que o Bling CONFIRMA que tem (modules/fbs-conciliar.js) — nas duas rotas, a do painel e a
   da extensao. `?mesmo_assim=1` (so o painel, depois de a pessoa ler quais nao estao la): marca sem conferir. */
const _fbsConciliar = require('./modules/fbs-conciliar');
app.get('/:loja/fbs/confirmar/:arquivo', resolverLoja, async (req, res) => {
  if (!fbsAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida' });
  const nome = String(req.params.arquivo || '');
  if (!nome.startsWith(req.loja.key + '-') || nome.includes('/') || nome.includes('..')) return res.status(400).json({ ok: false, erro: 'nome invalido' });
  /* 16/12/2026 (Codex A237/A239/A240): baixa só no que aquele lote tem; expirado/ilegível = 409; registro que não grava = 500 */
  let c;
  try { c = String(req.query.mesmo_assim || '') === '1' ? fbsNf.confirmarLote(req.loja.key, nome) : await _fbsConciliar.conciliarLote(req.loja, nome); } catch (e) { return res.status(500).json({ ok: false, erro: String(e.message || e) }); }
  if (!c.ok) return res.status(c.status || 409).json({ ok: false, arquivo: nome, tipo: c.tipo, expirado: c.expirado, ilegivel: c.ilegivel, nao_estao: c.nao_estao, sem_resposta: c.sem_resposta, marcadas: c.marcadas, erro: c.erro });
  res.json({ ok: true, loja: req.loja.key, arquivo: nome, tipo: c.tipo, chaves: c.chaves, marcadas: c.marcadas, conferindo: c.conferindo });
});

// Rota "estado" no dialeto da extensão do Magalu. IMPORTANTE: NÃO busca na
// Shopee (isso geraria um ZIP a cada chamada). Só LÊ o ZIP mais recente que o
// cron/painel já baixou e conta as novas — igual o ext/estado do Magalu.
app.get('/:loja/fbs/ext/estado', resolverLoja, async (req, res) => {
  if (!fbsAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida' });
  try {
    const st = fbsNf.estadoAtual(req.loja);
    /* 17/12/2026 (o dono colou o JSON do estado do Magalu numa conversa e a chave dele estava no link do ZIP: "Tem q ajustar
       essas configuracoes pra NUNCA LIBERAR A SENHA ADMIN KEY em nenhum acesso, teste, sonda, etc"): esta rota fazia o
       mesmo — devolvia a chave de quem perguntou dentro de url_zip_saida/url_zip_entrada. O link agora sai SEM a chave;
       quem baixa (a Toolbox, 2.1.30 em diante) põe a que ela já tem guardada. */
    /* 28/12 (Codex A250): o lote que acabou de ser importado e ainda esta sendo conferido no Bling nao e oferecido de novo */
    const conferindo = _fbsConciliar.conferindo(req.loja.key);
    if (conferindo) Object.assign(st, { precisa: false, novas_saida: 0, novas_entrada: 0, novas_saida_total: 0, novas_entrada_total: 0, arquivo_saida: null, arquivo_entrada: null, motivo: 'conferindo no Bling as notas que acabaram de entrar (faltam ' + conferindo.faltam + ')' });
    const nomeSaida = st.arquivo_saida || null;
    const nomeEntrada = st.arquivo_entrada || null;
    res.json({
      ok: true,
      empresa: req.loja.key,
      // ⚠️ b-av3 (Codex, P2): esta rota REMONTA o JSON, entao campo novo do
      // motor nao chega sozinho. O aviso de 30/10 morreria aqui — e a
      // extensao e onde o dono trabalha, o lugar que mais importa.
      aviso_prazo: st.aviso_prazo || null,
      arquivo: nomeSaida || nomeEntrada || null,
      precisa: st.precisa,
      novas_saida: st.novas_saida,
      novas_entrada: st.novas_entrada,
      novas_saida_total: st.novas_saida_total,       /* (A244) o lote em partes: esta e as próximas */
      novas_entrada_total: st.novas_entrada_total,
      importadas: st.importadas || null,
      /* 16/12/2026 (Codex A240/A246): a falha da última rodada e o lote ilegível — a extensão mostra mesmo com zero novas */
      alerta: st.alerta || null,
      rodada: st.rodada || null,
      url_zip_saida: nomeSaida ? ('/' + req.loja.key + '/fbs/zip/' + encodeURIComponent(nomeSaida)) : null,
      url_zip_entrada: nomeEntrada ? ('/' + req.loja.key + '/fbs/zip/' + encodeURIComponent(nomeEntrada)) : null,
      motivo: st.motivo
    });
  } catch (e) { res.status(500).json({ ok: false, erro: String(e.message || e) }); }
});

// A extensão chama isto UMA VEZ ao abrir, pra buscar o que há de novo na
// Shopee antes de ler o estado. Publica um LOTE novo (imutável, com a versão no
// nome) quando há nota nova. Depois a extensão chama ext/estado (que só lê).
app.get('/:loja/fbs/ext/buscar', resolverLoja, async (req, res) => {
  if (!fbsAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida' });
  try {
    const r = await fbsNf.rotina(req.loja, { forcar: String(req.query.forcar || '') === '1' });   /* Codex #18: a rota de busca da extensão também precisa do forçado */
    /* Codex #18: a extensão perdia sem_documento e o motivo quando a rotina saía calma —
       do outro lado aparecia só 'precisa: false', sem explicar por quê. */
    // ⚠️ b-av3: idem — o aviso de 30/10 tambem chega na extensao por aqui.
    res.json({ ok: true, empresa: req.loja.key, aviso_prazo: r.aviso_prazo || null, alerta: r.alerta || null, rodada: r.rodada || null, resultado: { precisa: r.novas ? (r.novas.saida + r.novas.entrada) > 0 : false, novas: r.novas, emitente: r.emitente, periodo: r.periodo, sem_documento: r.sem_documento || undefined, sem_full: r.sem_full || undefined, motivo: r.motivo } });
  } catch (e) { res.status(500).json({ ok: false, erro: String(e.message || e) }); }
});

// A extensão chama isto após importar, pra marcar as chaves (dedup).
app.get('/:loja/fbs/ext/registrar', resolverLoja, async (req, res) => {
  if (!fbsAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida' });
  const arquivo = String(req.query.arquivo || '');
  if (!arquivo.startsWith(req.loja.key + '-') || arquivo.includes('/') || arquivo.includes('..')) return res.status(400).json({ ok: false, erro: 'arquivo invalido' });
  /* 16/12/2026 (Codex A237/A239/A240): o mesmo da confirmação — o lote é imutável, então a baixa é só do que a extensão baixou;
     lote expirado/ilegível = 409 (a extensão avisa que o lote volta na próxima checagem); registro que não grava = 500 */
  let c;
  try { c = await _fbsConciliar.conciliarLote(req.loja, arquivo); } catch (e) { return res.status(500).json({ ok: false, erro: String(e.message || e) }); }
  if (!c.ok) return res.status(c.status || 409).json({ ok: false, arquivo, tipo: c.tipo, expirado: c.expirado, ilegivel: c.ilegivel, nao_estao: c.nao_estao, sem_resposta: c.sem_resposta, marcadas: c.marcadas, erro: c.erro });
  res.json({ ok: true, arquivo, tipo: c.tipo, marcadas: c.marcadas, conferindo: c.conferindo });
});

// RAIO-X (06/09): confere no Bling, chave a chave, as notas que este servidor
// considera PENDENTES (ZIP atual − _importado) — o conjunto que a extensão
// re-envia. Só leitura; veredito nunca é categórico sobre varredura incompleta.
app.get('/:loja/fbs/raio-x', resolverLoja, async (req, res) => {
  if (!fbsAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida' });
  try {
    const r = await fbsRaioX.raioX(req.loja, { tipo: String(req.query.tipo || 'saida'), limite: req.query.limite, pular: req.query.pular, tudo: req.query.tudo });
    res.json(r);
  } catch (e) { res.status(500).json({ ok: false, erro: String(e.message || e) }); }
});

// SONDA DOS TIPOS (27/11): o que a Shopee tem no Full ALÉM da venda — a rotina só pede os tipos de
// FBS_DOC_TYPES (padrão: 4, venda) e a NF de devolução do cliente não chega ao Bling. Só leitura: pede os
// documentos, abre os XMLs em memória e devolve o resumo por tipo; não grava ZIP, não marca importada,
// não toca no Bling. Leva de 30 s a 2 min (a tarefa da Shopee demora a ficar pronta).
// Uso: GET /:loja/fbs/sonda-tipos?k=ADMIN_KEY[&tipos=2,3,5,6][&de=AAAA-MM-DD&ate=AAAA-MM-DD | &dias=30][&busca=<pedido ou nº da NF de venda>][&limite=200]
// Tarefa que ficou processando: a resposta traz `continuar` — abrir a mesma URL com &tarefas=tipo:numero,... só confere e baixa (não pede de novo).
app.get('/:loja/fbs/sonda-tipos', resolverLoja, async (req, res) => {
  if (!fbsAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida' });
  try {
    const r = await fbsSondaTipos.sondarTipos(req.loja, { tipos: req.query.tipos, dias: req.query.dias, de: req.query.de, ate: req.query.ate, busca: req.query.busca, limite: req.query.limite, tarefas: req.query.tarefas });
    res.status(r.pedido_invalido ? 400 : (r.ja_em_andamento ? 409 : 200)).json(r);
  } catch (e) { res.status(500).json({ ok: false, erro: String(e.message || e) }); }
});

// Painel simples pra acionar/conferir na mão (igual espírito do Magalu).
app.get('/:loja/fbs/painel', resolverLoja, (req, res) => {
  if (!fbsAuthOk(req)) return res.status(404).send('Not found');
  /* 17/12/2026: a página saía com a chave escrita dentro (`const K="<a chave>"`) — quem salvasse ou colasse o HTML levava a
     ADMIN_KEY junto. Agora o servidor não escreve a chave: o script lê a que já está na barra de endereço de quem abriu. */
  const loja = req.loja.key;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FBS NF · ${loja}</title>
<style>body{font-family:system-ui,Arial;margin:20px;max-width:820px;color:#111}
button{padding:10px 14px;border:1px solid #888;border-radius:8px;background:#f6f6f6;cursor:pointer;font-size:15px}
button:hover{background:#eee}.zip{border:1px solid #ddd;border-radius:8px;padding:10px 12px;margin:8px 0}
.t{color:#666;font-size:13px}pre{background:#f6f6f6;padding:10px;border-radius:8px;overflow:auto;font-size:12px}
a{color:#06c;text-decoration:none}code{background:#eee;padding:1px 5px;border-radius:4px}</style>
<h2>Notas Shopee Full — ${loja}</h2>
<p class="t">Busca os XMLs que a Shopee emitiu no Full e deixa prontos pra importar no Bling.<br>
Ao importar no Bling: <b>loja Shopee</b>, <b>unidade Shopee FULL</b>, <b>Lançar Contas SIM</b>, <b>Estoque NÃO</b>.</p>
<p><button onclick="rodar()">🔄 Buscar notas na Shopee (últimos 30 dias)</button>
   <button onclick="listar()">📂 Ver o que está pronto</button></p>
<div id="msg" class="t"></div>
<div id="lista"></div>
<script>
const K=encodeURIComponent(new URLSearchParams(location.search).get("k")||""), LOJA="${loja}";
async function rodar(){
  document.getElementById('msg').textContent='Buscando na Shopee… (pode levar ~1 min, a tarefa demora a ficar pronta)';
  try{ const r=await fetch('/'+LOJA+'/fbs/rodar?k='+K); const j=await r.json();
    document.getElementById('msg').innerHTML='<pre>'+JSON.stringify(j.resultado||j,null,2)+'</pre>'; listar(); }
  catch(e){ document.getElementById('msg').textContent='Erro: '+e.message; }
}
async function listar(){
  try{ const r=await fetch('/'+LOJA+'/fbs/pendentes?k='+K); const j=await r.json();
    /* Codex #38: a resposta de erro (registro ilegível, por ex.) não é "nada pronto" — mostra o erro e não mexe nas faixas */
    if(!r.ok || !j.ok){ document.getElementById('lista').innerHTML='<p style="color:#b3261e;font-weight:700"></p>'; document.getElementById('lista').firstChild.textContent='⚠️ Erro do servidor: '+(j.erro||('HTTP '+r.status)); return; }
    /* b-av5: o lembrete de 30/10 aparece AQUI — e o unico lugar que o dono
       ve ao abrir o painel sem clicar em "Buscar notas". Faixa no topo, que
       nao da pra nao ver. */
    /* b-av6 (Codex): se o aviso SUMIU (o dono resolveu), a faixa tem que
       sumir junto — senao ele resolve, recarrega, ve a faixa velha e acha
       que nao adiantou. */
    if (!j.aviso_prazo) {
      var velho = document.getElementById('avisoPrazo');
      if (velho && velho.parentNode) velho.parentNode.removeChild(velho);
    }
    if (j.aviso_prazo) {
      var av = document.getElementById('avisoPrazo');
      if (!av) {
        av = document.createElement('div');
        av.id = 'avisoPrazo';
        av.style.cssText = 'background:#fff3cd;border:2px solid #e0a800;color:#7a5c00;'
          + 'padding:12px 14px;border-radius:9px;margin:12px 0;font-weight:700;line-height:1.45;';
        var alvo = document.getElementById('lista');
        if (alvo && alvo.parentNode) alvo.parentNode.insertBefore(av, alvo);
      }
      av.textContent = j.aviso_prazo;
    }
    /* 16/12/2026 (Codex A246): a falha da última busca aparece aqui também, mesmo sem nota nova */
    var al = document.getElementById('alertaRodada');
    if (j.alerta) {
      if (!al) { al = document.createElement('div'); al.id = 'alertaRodada';
        al.style.cssText = 'background:#fde2e1;border:2px solid #d93025;color:#8a1c14;padding:10px 12px;border-radius:9px;margin:10px 0;font-weight:700;line-height:1.4;';
        var alvo2 = document.getElementById('lista'); if (alvo2 && alvo2.parentNode) alvo2.parentNode.insertBefore(al, alvo2); }
      al.textContent = j.alerta;
    } else if (al && al.parentNode) al.parentNode.removeChild(al);
    const arqs=j.arquivos||[]; const div=document.getElementById('lista');
    if(!arqs.length){ div.innerHTML='<p class="t">Nada pronto ainda. Clique em Buscar.</p>'; return; }
    div.innerHTML='<h3>Prontos pra importar</h3>'+arqs.map(a=>
      '<div class="zip"><b>'+a.tipo.toUpperCase()+'</b> — '+a.chaves+' nota(s) · '+a.bytes+' bytes<br>'+
      '<span class="t">'+a.arquivo+'</span><br>'+
      '<a href="/'+LOJA+'/fbs/zip/'+encodeURIComponent(a.arquivo)+'?k='+K+'">⬇️ baixar ZIP</a> &nbsp;·&nbsp; '+
      '<a href="#" onclick="confirmar(\\''+a.arquivo+'\\');return false">✅ marcar como importado</a></div>'
    ).join('')+'<p class="t">Importadas até agora — saída: '+(j.importadas?j.importadas.saida:0)+' · entrada: '+(j.importadas?j.importadas.entrada:0)+'</p>';
  }catch(e){ document.getElementById('lista').textContent='Erro: '+e.message; }
}
async function confirmar(arq){
  if(!confirm('Confirma que já subiu '+arq+' no Bling? Vou conferir nota por nota no Bling e marcar as que estão lá.'))return;
  try{ const u='/'+LOJA+'/fbs/confirmar/'+encodeURIComponent(arq)+'?k='+K; let r=await fetch(u), j=await r.json();
    /* 28/12 (Codex A250): o que o Bling não confirma continua pendente — só marca se a pessoa disser, sabendo quais são */
    if(!j.ok&&!j.expirado&&!j.ilegivel&&((j.nao_estao&&j.nao_estao.length)||j.sem_resposta)&&confirm('NÃO marquei todas: '+j.erro+'.\\n\\nMarcar mesmo assim? (só se você já viu essas notas no Bling)')){ r=await fetch(u+'&mesmo_assim=1'); j=await r.json(); }
    alert(j.ok ? ('Marcadas: '+(j.marcadas?j.marcadas.adicionadas:0)+(j.conferindo?' (conferindo mais '+j.conferindo+' no Bling)':'')) : ('NÃO marcado: '+(j.erro||('HTTP '+r.status)))); listar(); }
  catch(e){ alert('Erro: '+e.message); }
}
listar();
</script>`);
});


// 18/12/2026 — A CHAVE QUE ESTE SERVIÇO GUARDA DO MOVER-PEDIDOS AINDA BATE? (modules/conferir-chaves.js) O dono, depois de
// trocar as chaves entre os serviços: "Trm como ver se os totens q tem q ser iguais entre os serviços, estao corretos?
// Sem.mostrar senha sem exportar nem nada. Só fazer um teste e dizer se tao ok ou nao" … "E o dos outros 2 serviços?".
// Pergunta ao porteiro da cota do Bling (uma leitura; não pede vez, não chama o Bling) se a BLING_RITMO_KEY daqui é
// aceita lá e responde pelo NOME da variável — nunca o valor. Protegido: exige ?k=ADMIN_KEY.
app.get('/interno/conferir-chaves', async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found');
  try { res.json(await require('./modules/conferir-chaves').criar({ servico: 'girassol-shopee-sync-organizar-envio' }).conferir()); }
  catch (e) { res.status(500).json({ ok: false, erro: 'não consegui conferir' }); }
});

// DEBUG TEMPORARIO: mostra quais env vars o sistema esta lendo (sem expor valores).
app.get('/debug-env', (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found'); // protegido: exige ?k=ADMIN_KEY
  const prefixos = ['AMB_SYNC', 'GIRASSOL_SYNC', 'GOOD_SYNC'];
  const sufixos = ['_BLING_CLIENT_ID', '_BLING_CLIENT_SECRET', '_SHOPEE_PARTNER_ID', '_SHOPEE_PARTNER_KEY'];
  const out = {};
  for (const p of prefixos) {
    out[p] = {};
    for (const s of sufixos) {
      const nome = p + s;
      const val = process.env[nome];
      out[p][s] = val ? 'OK' : 'AUSENTE/VAZIO';   /* 17/12: sem o tamanho — nem o comprimento de um segredo sai em resposta */
    }
  }
  // Lista todas as chaves de env que contem SYNC, pra pegar nomes com erro de digitacao
  const todasSync = Object.keys(process.env).filter(k => k.includes('SYNC')).sort();
  res.json({ esperadas: out, todas_env_com_SYNC: todasSync });
});

// Status agregado de todas as lojas
// v2.2.2 - status do indice tracking (diagnostico rapido, NAO reconstroi).
// Mostra por loja: se ja esta quente, idade, total de cancelados e quantos
// tem rastreio. Serve pra medir o gargalo do pre-aquecimento.
// ════════════════════════════════════════════════════════════════════════════
//  06/08/2026 — FINANCEIRO COMPLETO DA SHOPEE, PELA API OFICIAL
//  Pedido do Diego: "1º tem que ser a fonte a Shopee, em último caso o Bling".
//  E com razao: ads, promocoes, armazenagem no Full, envio pro Full, custo de
//  devolucao — NADA disso passa pelo Bling. Custo que nao aparece vira lucro falso.
//
//  Estas rotas ficam AQUI porque este servico e o dono do token e ja atende as
//  TRES lojas (amb / girassol / good) pelo :loja da URL. Ou seja: quando o
//  dashboard for pra AMBTotal, o lado do servidor ja esta pronto — inclusive o
//  fbs_fee do escrow, que na AMB nao vem zero porque la tem Shopee Full.
//
//  TODAS devolvem a resposta CRUA da Shopee. Quem interpreta e o dashboard, e so
//  depois de olhar uma amostra de verdade.
// ════════════════════════════════════════════════════════════════════════════
function _shopeeAuthOk(req) {
  const chave = String(req.headers['x-internal-key'] || req.query.k || '').trim();
  const ok = [process.env.INTERNAL_KEY, process.env.ADMIN_KEY].filter(Boolean).map(s => String(s).trim());
  return ok.length && ok.some(cv => chave === cv || chave.replace(/ /g, '+') === cv);
}
// 06/08 — A SHOPEE SO ACEITA JANELA DE 15 DIAS nestes endpoints. A sonda de
// devolucoes com dias=30 voltou: "The period between create_time_from and
// created_time_of must not more than 15 days". Entao o teto passa a ser 15 aqui,
// e quem quiser mais periodo pagina por janelas (de/ate explicitos).
const MAX_DIAS_SHOPEE = 15;
const _epoch = (v, padraoDias) => {
  const n = Number(v);
  if (isFinite(n) && n > 1000000000) return Math.floor(n);            // ja veio em epoch
  return Math.floor((Date.now() - (padraoDias || 7) * 864e5) / 1000);  // reserva
};

// CARTEIRA — o equivalente ao billing do ML: ads, ajustes, reembolsos, saques.
// Uso: /girassol/interno/carteira?dias=7&k=CHAVE   (ou &de=&ate= em epoch)
app.get('/:loja/interno/carteira', resolverLoja, async (req, res) => {
  if (!_shopeeAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico' });
  const dias = Math.min(MAX_DIAS_SHOPEE, Math.max(1, Number(req.query.dias || 7)));
  const de = _epoch(req.query.de, dias);
  const ate = Number(req.query.ate) > 1000000000 ? Math.floor(Number(req.query.ate)) : Math.floor(Date.now() / 1000);
  const page = Math.max(1, Number(req.query.page || 1));
  const size = Math.min(100, Math.max(1, Number(req.query.size || 40)));
  try {
    const r = await shopee.shopeeApiCall(req.loja, '/api/v2/payment/get_wallet_transaction_list', 'GET', null,
      `page_no=${page}&page_size=${size}&create_time_from=${de}&create_time_to=${ate}`);
    return res.json({ ok: !!r.ok, loja: req.loja.key, de, ate, page, resposta: r.data || null });
  } catch (e) { return res.status(500).json({ ok: false, erro: String((e && e.message) || e) }); }
});

// ESCROW EM LOTE — ate 50 pedidos por chamada (a doc recomenda 1 a 20).
// Uso: /girassol/interno/escrow-lote?sns=260806K85EPVXY,260805JK61BNC8&k=CHAVE
app.get('/:loja/interno/escrow-lote', resolverLoja, async (req, res) => {
  if (!_shopeeAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico' });
  const sns = String(req.query.sns || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 50);
  if (!sns.length) return res.status(400).json({ ok: false, erro: 'passe ?sns=ORDER1,ORDER2 (ate 50)' });
  try {
    const r = await shopee.shopeeApiCall(req.loja, '/api/v2/payment/get_escrow_detail_batch', 'POST', { order_sn_list: sns });
    return res.json({ ok: !!r.ok, loja: req.loja.key, pedidos: sns.length, resposta: r.data || null });
  } catch (e) { return res.status(500).json({ ok: false, erro: String((e && e.message) || e) }); }
});

// DEVOLUCOES — a devolucao e o custo dela.
// ⚠️ Os parametros deste dominio eu NAO confirmei na doc; a rota devolve o cru
// justamente pra descobrirmos o formato sem chutar (foi assim que fechamos o escrow).
// ⚠️ ROTA DE DIAGNOSTICO — MESMO CAMINHO da rota principal, que fica mais
// abaixo neste arquivo. Ela nasceu em 06/08/2026 e foi declarada ACIMA da
// original: no Express a PRIMEIRA vence, entao ela passou a atender TODAS as
// chamadas de /{loja}/interno/devolucoes e a principal virou codigo morto.
//
// O estrago, medido em 28/08 na GOOD: esta rota devolve a resposta CRUA
// ({ok, loja, de, ate, resposta}) e NAO tem o campo `devolucoes`. O painel de
// Devolucoes le `d.devolucoes`, recebia undefined, e caia pra lista vazia SEM
// ERRO — a tela dizia "lista com 0 devolucoes" e nenhuma etiqueta Shopee
// casava. Falha silenciosa nas TRES empresas, nao so na GOOD.
// Tambem engolia ?procurar=, ?tracking= e ?pedido=, que sao da rota de baixo:
// os diagnosticos respondiam a lista crua da janela, ignorando o parametro.
//
// Conserto: so atende quando pedirem explicitamente ?cru=1. Sem isso, passa
// adiante e a rota principal responde, como era antes de 06/08. O caminho
// continua existindo pra quem usa o modo cru — agora sem sequestrar o resto.
// Anuncio do pedido (pedido do dono, 08/10): o Devolucoes mostra no card de devolucao com VARIOS produtos o titulo,
// o SKU e o preco do que foi vendido. Usa o mesmo get_order_detail (item_list) que o servico ja chama; protegido pela
// INTERNAL_KEY/ADMIN_KEY como as outras rotas internas. So leitura.
app.get('/:loja/interno/anuncio-do-pedido', resolverLoja, async (req, res) => {
  if (!_shopeeAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico' });
  const sn = String(req.query.sn || req.query.order_sn || '').trim();
  if (!sn) return res.status(400).json({ ok: false, erro: 'faltou ?sn=ORDER_SN' });
  try {
    const dets = await shopee.buscarDetalhesPedidos(req.loja, [sn]);
    const ped = (dets || []).find((o) => String(o.order_sn) === sn);
    if (!ped) return res.status(404).json({ ok: false, erro: 'pedido nao encontrado na Shopee', sn });
    const itens = (ped.item_list || []).map((i) => ({
      titulo: i.item_name || null,
      variacao: i.model_name || null,
      sku: i.model_sku || i.item_sku || null,
      // Codex #27: preco 0 (brinde de promocao) e preco de verdade — so 'sem preco' vira null
      preco: (i.model_discounted_price != null ? i.model_discounted_price : (i.model_original_price != null ? i.model_original_price : null)),
      qtd: i.model_quantity_purchased || null,
    }));
    return res.json({ ok: true, sn, itens });
  } catch (e) {
    return res.status(502).json({ ok: false, erro: String(e.message || e).slice(0, 200) });
  }
});

app.get('/:loja/interno/devolucoes', resolverLoja, async (req, res, next) => {
  if (req.query.cru !== '1') return next();
  if (!_shopeeAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico' });
  const dias = Math.min(MAX_DIAS_SHOPEE, Math.max(1, Number(req.query.dias || 15)));
  const de = _epoch(req.query.de, dias);
  let ate = Number(req.query.ate) > 1000000000 ? Math.floor(Number(req.query.ate)) : Math.floor(Date.now() / 1000);
  if (ate - de > MAX_DIAS_SHOPEE * 86400) ate = de + MAX_DIAS_SHOPEE * 86400;   // a Shopee recusa janela maior
  const page = Math.max(0, Number(req.query.page || 0));
  try {
    const r = await shopee.shopeeApiCall(req.loja, '/api/v2/returns/get_return_list', 'GET', null,
      `page_no=${page}&page_size=${Math.min(100, Number(req.query.size || 40))}&create_time_from=${de}&create_time_to=${ate}`);
    return res.json({ ok: !!r.ok, loja: req.loja.key, de, ate, resposta: r.data || null });
  } catch (e) { return res.status(500).json({ ok: false, erro: String((e && e.message) || e) }); }
});

// SONDA GENERICA (06/08) — chama QUALQUER endpoint GET da Shopee e devolve o cru.
// Existe por dois motivos praticos:
//  1) ADS: o dominio de anuncios exige permissao especial da Shopee. Em vez de eu
//     adivinhar se esta liberado, a sonda pergunta pra ela:
//     ?caminho=/api/v2/ads/get_total_balance
//  2) AMBTOTAL: o :loja da URL ja atende amb/girassol/good, entao da pra olhar o
//     financeiro da AMB (inclusive o fbs_fee do Shopee Full, que na Girassol vem
//     ZERO porque ela nao usa Full) SEM subir nada novo.
// So GET, so admin, e o caminho tem que comecar com /api/v2/ — nada de passagem livre.
app.get('/:loja/interno/shopee-raw', resolverLoja, async (req, res) => {
  if (!_shopeeAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico' });
  const caminho = String(req.query.caminho || '').trim();
  if (!/^\/api\/v2\/[a-z0-9_\/]+$/i.test(caminho)) {
    return res.status(400).json({ ok: false, erro: 'passe ?caminho=/api/v2/... (so GET, so caminho de API v2)' });
  }
  const q = String(req.query.q || '').replace(/^[?&]+/, '');
  try {
    const r = await shopee.shopeeApiCall(req.loja, caminho, 'GET', null, q || null);
    return res.json({ ok: !!r.ok, loja: req.loja.key, caminho, q: q || null, resposta: r.data || null });
  } catch (e) { return res.status(500).json({ ok: false, erro: String((e && e.message) || e) }); }
});

// 29/11 — NOTA DO VENDEDOR NO PEDIDO ("OK" nas observacoes). Pedido do dono: depois de tratar a NF de uma venda
// cancelada pelo checkout (Mover-Pedidos), escrever na venda da Shopee "OK - NF 131189 cancelada - via Checkout Offline",
// pra ele saber, olhando as canceladas no seller center, quais ja foram tratadas. O token da Shopee mora AQUI (um dono so),
// entao a escrita passa por aqui.
//   POST /:loja/interno/nota-pedido   corpo { sn, nota }   chave: header x-internal-key (ou ?k=)
//   -> { ok, sn, anotada, ja_tinha }  ou  { ok:false, etapa, erro }
// A Shopee guarda UMA nota por pedido e o set_note SUBSTITUI a que existe: a nota que ja estiver la e mantida e o OK
// vai no fim. Ja tendo o mesmo texto, nao repete. Sem conseguir LER a nota atual, nao escreve (apagaria a do vendedor).
const NOTA_MAX = 500;
// Codex #33: duas chamadas pro MESMO pedido ao mesmo tempo leriam a mesma nota e a ultima gravacao apagaria a outra.
// Le-altera-grava roda em fila por loja+pedido (as de pedidos diferentes seguem em paralelo).
const _notaFila = new Map();
function _naFilaDaNota(chave, fn) {
  const antes = _notaFila.get(chave) || Promise.resolve();
  const vez = antes.then(fn, fn);
  const fim = vez.then(() => {}, () => {});
  _notaFila.set(chave, fim);
  fim.then(() => { if (_notaFila.get(chave) === fim) _notaFila.delete(chave); });
  return vez;
}
app.post('/:loja/interno/nota-pedido', resolverLoja, async (req, res) => {
  if (!_shopeeAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico' });
  const corpo = req.body && typeof req.body === 'object' ? req.body : {};
  const sn = String(corpo.sn || '').trim().toUpperCase();
  const nota = String(corpo.nota == null ? '' : corpo.nota).replace(/\s+/g, ' ').trim();
  if (!/^[A-Z0-9]{10,20}$/.test(sn)) return res.status(400).json({ ok: false, etapa: 'sem_numero', erro: 'passe { sn: <numero do pedido na Shopee> }' });
  if (!nota || nota.length > 200) return res.status(400).json({ ok: false, etapa: 'sem_texto', erro: 'passe { nota } com ate 200 caracteres' });
  const r = await _naFilaDaNota(String((req.loja && req.loja.key) || '') + ':' + sn, () => _anotarNoPedido(req.loja, sn, nota));
  return res.json(r);
});
async function _anotarNoPedido(loja, sn, nota) {
  try {
    const rd = await shopee.shopeeApiCall(loja, '/api/v2/order/get_order_detail', 'GET', null,
      `order_sn_list=${encodeURIComponent(sn)}&response_optional_fields=note`);
    const lista = rd && rd.ok && rd.data && rd.data.response && Array.isArray(rd.data.response.order_list) ? rd.data.response.order_list : null;
    const ped = lista ? lista.find((o) => o && String(o.order_sn || '').toUpperCase() === sn) : null;
    if (!ped) return { ok: false, etapa: 'pedido', erro: rd && rd.ok ? 'a Shopee nao devolveu esse pedido' : 'a Shopee nao respondeu a leitura do pedido' + (rd && rd.data && rd.data.message ? ' (' + String(rd.data.message).slice(0, 120) + ')' : '') };
    const atual = String(ped.note == null ? '' : ped.note).replace(/\s+/g, ' ').trim();
    if (atual.includes(nota)) return { ok: true, sn, anotada: false, ja_tinha: true };
    const nova = atual ? atual + ' | ' + nota : nota;
    if (nova.length > NOTA_MAX) return { ok: false, etapa: 'nota_cheia', erro: 'a observacao do pedido na Shopee ja esta cheia - nao apaguei nada' };
    const rs = await shopee.shopeeApiCall(loja, '/api/v2/order/set_note', 'POST', { order_sn: sn, note: nova }, null);
    if (!rs || !rs.ok) return { ok: false, etapa: 'gravar', erro: 'a Shopee recusou a observacao' + (rs && rs.data && (rs.data.message || rs.data.error) ? ' (' + String(rs.data.message || rs.data.error).slice(0, 160) + ')' : '') };
    return { ok: true, sn, anotada: true, ja_tinha: false };
  } catch (e) { return { ok: false, etapa: 'erro', erro: 'nao consegui falar com a Shopee' }; }
}

// LISTA DE ESCROW LIBERADO no periodo — e a tela "Minha Renda / Pedidos Completos".
// Serve pra conciliar: o que a Shopee liberou x o que a gente tem gravado.
app.get('/:loja/interno/escrow-liberado', resolverLoja, async (req, res) => {
  if (!_shopeeAuthOk(req)) return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico' });
  const dias = Math.min(MAX_DIAS_SHOPEE, Math.max(1, Number(req.query.dias || 15)));
  const de = _epoch(req.query.de, dias);
  const ate = Number(req.query.ate) > 1000000000 ? Math.floor(Number(req.query.ate)) : Math.floor(Date.now() / 1000);
  try {
    const r = await shopee.shopeeApiCall(req.loja, '/api/v2/payment/get_escrow_list', 'GET', null,
      `release_time_from=${de}&release_time_to=${ate}&page_no=${Math.max(1, Number(req.query.page || 1))}&page_size=${Math.min(100, Number(req.query.size || 40))}`);
    return res.json({ ok: !!r.ok, loja: req.loja.key, de, ate, resposta: r.data || null });
  } catch (e) { return res.status(500).json({ ok: false, erro: String((e && e.message) || e) }); }
});

// ── 05/08/2026: ESCROW POR PEDIDO (pro dashboard de margem da Girassol) ──────
// O dashboard precisa da comissao e do frete REAIS da Shopee por pedido. A saida
// obvia seria o dashboard falar direto com a Shopee — MAS o refresh_token da
// Shopee ROTACIONA a cada renovacao: dois servicos renovando o mesmo par se
// invalidam, e isso derrubaria etiqueta e coleta, que e operacao critica diaria.
// Entao o token continua com UM DONO SO (este servico) e o dashboard pede aqui.
// Uso: GET /girassol/interno/escrow/260805H3QGT96R?k=INTERNAL_KEY
// Devolve a resposta CRUA da Shopee — quem interpreta e o dashboard.
app.get('/:loja/interno/escrow/:orderSn', resolverLoja, async (req, res) => {
  // 05/08 correcao: a 1a versao so aceitava INTERNAL_KEY e deu 401. A rota de
  // etiqueta (que o checkout ja usa ha meses) aceita INTERNAL_KEY OU ADMIN_KEY
  // deste servico, e ainda desfaz o troca-troca de "+" por espaco que acontece
  // quando a chave viaja na query string. Copiei a MESMA validacao pra ca.
  const chaveE = String(req.headers['x-internal-key'] || req.query.k || '').trim();
  const okE = [process.env.INTERNAL_KEY, process.env.ADMIN_KEY].filter(Boolean).map(s => String(s).trim());
  if (!okE.length || !okE.some(cv => chaveE === cv || chaveE.replace(/ /g, '+') === cv)) {
    return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico' });
  }
  const orderSn = String(req.params.orderSn || '').trim();
  if (!orderSn) return res.status(400).json({ ok: false, erro: 'passe o order_sn na URL' });
  try {
    const r = await shopee.shopeeApiCall(req.loja, '/api/v2/payment/get_escrow_detail', 'GET', null,
      `order_sn=${encodeURIComponent(orderSn)}`);
    /* 17/12/2026 (Codex A264, o contrato individual): resposta de OUTRA venda (ou sem a identidade) não sai como repasse
       deste pedido — ok:false com o motivo, e a resposta crua vai junto só pra conferência */
    if (r.ok) {
      const conf = shopee.conferirEscrow(orderSn, r.data && r.data.response);
      if (!conf.ok) return res.json({ ok: false, loja: req.loja.key, order_sn: orderSn, erro: conf.motivo, pendente: true, resposta_divergente: r.data || null });
    }
    return res.json({ ok: !!r.ok, loja: req.loja.key, order_sn: orderSn, resposta: r.data || null });
  } catch (e) {
    return res.status(500).json({ ok: false, erro: String((e && e.message) || e) });
  }
});

app.get('/:loja/interno/indice-status', resolverLoja, async (req, res) => {
  const chave = req.headers['x-internal-key'] || req.query.k || '';
  if (!process.env.INTERNAL_KEY || chave !== process.env.INTERNAL_KEY) {
    return res.status(401).json({ ok: false, erro: 'chave interna invalida' });
  }
  // v2.2.6 - ?rebuild=1 forca reconstrucao AGORA (pra testar sem esperar
  // o ciclo). ?amostra=1 testa get_tracking_number em 3 cancelados sem
  // tracking e mostra a resposta crua (revela se e rate limit).
  if (req.query.rebuild === '1') {
    const idxNovo = await construirIndiceTracking(req.loja, 60);
    return res.json({ ok: true, rebuild: true, total_cancelados: idxNovo.total, com_tracking: idxNovo.comTracking, sem_tracking: idxNovo.total - idxNovo.comTracking, detail_hidratou: idxNovo._hidratados, duracao_construcao_seg: idxNovo.duracaoSeg });
  }
  const idx = (global._idxTrackingCancelados || {})[req.loja.key];
  if (req.query.amostra === '1' && idx) {
    // v2.2.9 - pega direto do INDICE os pedidos que ficaram SEM tracking e
    // reconsulta get_tracking_number + detail de cada, mostrando a resposta
    // crua e a data (create_time) - revela se e questao de idade/arquivamento.
    // O indice guarda so os COM tracking no mapa; preciso dos SEM. Entao
    // reconstruo a lista de cancelados (60d) e separo quem nao esta no mapa.
    const noMapa = new Set(Object.values(idx.mapa).map(p => p.order_sn));
    const agora = Math.floor(Date.now() / 1000);
    const FATIA = 14 * 86400;
    const todosCancel = [];
    let fim = agora;
    while (fim > agora - 60 * 86400 && todosCancel.length < 400) {
      const ini = Math.max(agora - 60 * 86400, fim - FATIA);
      const rl = await shopee.shopeeApiCall(req.loja, '/api/v2/order/get_order_list', 'GET', null,
        `time_range_field=create_time&time_from=${ini}&time_to=${fim}&page_size=100&order_status=CANCELLED`);
      for (const o of (rl.ok ? (rl.data?.response?.order_list || []) : [])) todosCancel.push(o.order_sn);
      fim = ini - 1;
    }
    const semTrk = todosCancel.filter(sn => !noMapa.has(sn)).slice(0, 4);
    const testes = [];
    for (const osn of semTrk) {
      const rt = await shopee.shopeeApiCall(req.loja, '/api/v2/logistics/get_tracking_number', 'GET', null,
        `order_sn=${encodeURIComponent(osn)}`);
      const rd = await shopee.shopeeApiCall(req.loja, '/api/v2/order/get_order_detail', 'GET', null,
        `order_sn_list=${encodeURIComponent(osn)}&response_optional_fields=order_status,create_time,package_list`);
      const ped0 = rd.ok ? (rd.data?.response?.order_list || [])[0] : null;
      testes.push({
        order_sn: osn,
        criado_em: ped0?.create_time ? new Date(ped0.create_time * 1000).toISOString().slice(0, 10) : null,
        order_status: ped0?.order_status,
        get_tracking_number_resposta: rt.data?.response || rt.data,
        tem_package: (ped0?.package_list || []).length,
        logistics_status: (ped0?.package_list || [])[0]?.logistics_status || null,
      });
    }
    return res.json({
      ok: true, VERSAO_CODIGO: '2.2.9',
      total_cancel_60d: todosCancel.length,
      no_mapa_com_tracking: noMapa.size,
      sem_tracking: todosCancel.length - noMapa.size,
      amostra_dos_sem_tracking: testes,
    });
  }
  if (!idx) return res.json({ ok: true, VERSAO_CODIGO: '2.2.6', quente: false, motivo: 'indice ainda nao construido' });
  return res.json({
    ok: true,
    VERSAO_CODIGO: '2.3.0',
    quente: true,
    idade_min: Math.round((Date.now() - idx.ts) / 60000),
    total_cancelados: idx.total,
    com_remessa_real: idx.comRemessa,
    nunca_postaram: idx.nuncaPostaram,   // (A268) so os que a Shopee detalhou e disse que nao postaram
    sem_detalhe: idx.semDetalhe,         //        estes nao se sabe: o detalhe nao foi lido
    com_tracking: idx.comTracking,
    incompleto: (idx.incompleto || []).length ? idx.incompleto : undefined,
    ultimo_integro_em: idx.ultimo_integro_em ? new Date(idx.ultimo_integro_em).toISOString() : null,
    ultimo_integro_dias: idx.ultimo_integro_dias || null,
    vindos_do_anterior: idx.do_anterior || 0,
    cobertura: idx.cobertura,
    dias: idx.dias,
    duracao_construcao_seg: idx.duracaoSeg || null,
  });
});

app.get('/status', async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found'); // protegido: exige ?k=ADMIN_KEY
  try {
    const out = { shopee_base_url: SHOPEE_BASE, lojas: {} };
    for (const key of lojasValidas()) {
      const loja = getConfigLoja(key);
      const configurada = !!(loja.bling.clientId && loja.shopee.partnerId);
      let bling = { configurada }, shp = { configurada };
      if (configurada) {
        const bt = tokenManager.loadTokens(loja);
        const st = shopee.loadShopeeTokens(loja);
        bling = {
          configurada: true,
          tem_access_token: !!bt.access_token,
          tem_refresh_token: !!bt.refresh_token,
          expira_em: bt.expires_at ? new Date(bt.expires_at).toISOString() : null,
          expirou: bt.expires_at < Date.now()
        };
        shp = {
          configurada: true,
          tem_access_token: !!st.access_token,
          tem_refresh_token: !!st.refresh_token,
          shop_id: st.shop_id || null,
          expira_em: st.expires_at ? new Date(st.expires_at).toISOString() : null,
          expirou: st.expires_at < Date.now()
        };
      }
      out.lojas[key] = { nome: loja.nome, bling, shopee: shp };
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// =============================================================================
// SETUP / OAUTH (por loja)
// =============================================================================

app.post('/:loja/setup-bling', resolverLoja, async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found'); // protegido: exige ?k=ADMIN_KEY
  try {
    const { code } = req.body;
    if (!code) return res.status(400).json({ erro: 'code obrigatorio no body' });
    const tokens = await tokenManager.setupBlingWithCode(req.loja, code);
    res.json({ ok: true, loja: req.loja.key, message: 'Tokens Bling salvos', expira_em: new Date(tokens.expires_at).toISOString() });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

const _login = require('./modules/login-da-loja');
async function exchangeShopeeCode(loja, code, shopId) {
  const partnerId = parseInt(loja.shopee.partnerId);
  const partnerKey = loja.shopee.partnerKey;
  const apiPath = '/api/v2/auth/token/get';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = crypto.createHmac('sha256', partnerKey)
    .update(`${partnerId}${apiPath}${timestamp}`).digest('hex');

  const url = `${SHOPEE_BASE}${apiPath}?partner_id=${partnerId}&timestamp=${timestamp}&sign=${sign}`;
  const r = await shopee.fetchSemSegredoNoErro(url, {   /* 17/12: o erro de rede não leva a URL assinada */
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, shop_id: parseInt(shopId), partner_id: partnerId })
  });
  const data = await r.json().catch(() => null);
  if (!data || data.error) throw new Error(_login.motivoDaRecusa(data, r.status));
  const tokens = Object.assign({ shop_id: String(shopId) }, _login.conferirResposta(data, { prazo: 'expire_in', antigo: null, status: r.status }).tokens);   // (28/12, A281)
  shopee.saveShopeeTokens(loja, tokens);
  return tokens;
}

app.post('/:loja/setup-shopee', resolverLoja, async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found'); // protegido: exige ?k=ADMIN_KEY
  try {
    const { code, shop_id } = req.body;
    if (!code || !shop_id) return res.status(400).json({ erro: 'code e shop_id obrigatorios' });
    const tokens = await exchangeShopeeCode(req.loja, code, shop_id);
    res.json({ ok: true, loja: req.loja.key, shop_id, expira_em: new Date(tokens.expires_at).toISOString() });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// Gera o link de autorizacao Shopee (com sign) e redireciona o usuario pra la.
// Basta acessar /amb/autorizar-shopee no navegador.
app.get('/:loja/autorizar-shopee', resolverLoja, (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found'); // protegido: exige ?k=ADMIN_KEY
  try {
    const loja = req.loja;
    const partnerId = parseInt(loja.shopee.partnerId);
    const partnerKey = loja.shopee.partnerKey;
    const apiPath = '/api/v2/shop/auth_partner';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = crypto.createHmac('sha256', partnerKey)
      .update(`${partnerId}${apiPath}${timestamp}`).digest('hex');

    const host = `${req.protocol}://${req.get('host')}`;
    const redirect = `${host}/${loja.key}/oauth/callback-shopee`;

    const authUrl = `${SHOPEE_BASE}${apiPath}?partner_id=${partnerId}&timestamp=${timestamp}&sign=${sign}&redirect=${encodeURIComponent(redirect)}`;
    res.redirect(authUrl);
  } catch (e) {
    res.status(500).send(`<h2>Erro ao gerar link</h2><pre>${e.message}</pre>`);
  }
});

app.get('/:loja/oauth/callback-shopee', resolverLoja, async (req, res) => {
  try {
    const { code, shop_id } = req.query;
    if (!code || !shop_id) {
      return res.status(400).send('<h2>Erro</h2><p>code e shop_id obrigatorios na URL</p>');
    }
    const tokens = await exchangeShopeeCode(req.loja, code, shop_id);
    res.send(`
      <h2>✅ Shopee autorizada com sucesso! (${req.loja.nome})</h2>
      <p><b>Loja:</b> ${req.loja.key}</p>
      <p><b>Shop ID:</b> ${shop_id}</p>
      <p><b>Token expira em:</b> ${new Date(tokens.expires_at).toISOString()}</p>
      <p>Voce pode fechar esta janela.</p>
    `);
  } catch (e) {
    res.status(500).send(`<h2>Erro na autorizacao</h2><pre>${e.message}</pre>`);
  }
});

// =============================================================================
// OPERACAO
// =============================================================================

// =============================================================================
// v2.2.1 - INDICE tracking->pedido CANCELADO (pro bip do BR de "insucesso").
// Construcao pesada (lista + detail + get_tracking_number) roda AQUI, em
// background - pre-aquecida no boot e renovada a cada 25min. O bipe do
// estoquista sempre encontra indice quente (~2s).
// =============================================================================
// 23/12/2026 (Codex A267): a construcao foi pro modulo (testavel), com as marcas do que nao deu pra ler.
const _confNf = require('./modules/shopee-nf-conferencia');
const _consDev = require('./modules/shopee-consulta-devolucao');
const construirIndiceTracking = _consDev.construirIndiceTracking;

// Pre-aquecimento do indice: boot (45s) + a cada 25min. Lojas via env
// TRACKING_PREWARM_LOJAS (padrao: good). Silencioso e a prova de falha.
const _prewarmLojas = String(process.env.TRACKING_PREWARM_LOJAS || 'good')
  .split(',').map(s => s.trim()).filter(Boolean);
function _preAquecerIndices() {
  for (const key of _prewarmLojas) {
    try {
      const loja = getConfigLoja(key);
      if (!loja) continue;
      construirIndiceTracking(loja, 60).catch(e =>
        console.warn(`[indice-tracking][${key}] pre-aquecimento falhou:`, e.message || e));
    } catch (e) { /* loja invalida: ignora */ }
  }
}
/* 28/12/2026 (Codex A285): o servidor que um teste sobe (PULAR_CRON=1) nao agenda NADA que fale com a Shopee ou o Bling — o aquecimento do
   indice ficava de fora da regra, e um teste mais longo disparava a construcao inteira. */
const SEM_AGENDAS = process.env.PULAR_CRON === '1';
if (!SEM_AGENDAS) {
  setTimeout(_preAquecerIndices, 15 * 1000);
  setInterval(_preAquecerIndices, 25 * 60 * 1000);
}

// =============================================================================
// INTERNO (v1.6): lista as DEVOLUCOES/RETURNS da loja pro sistema
// GOOD Devolucoes casar a etiqueta bipada (tracking/return_sn/order_sn).
// Protegida por header x-internal-key (= env INTERNAL_KEY).
// Cache em memoria 10 min por loja. ?refresh=1 forca. ?bruto=1 devolve a
// resposta crua da Shopee (1a pagina) pra depurar nomes de campos.
// =============================================================================
const _cacheDevolucoesLoja = {};
// 29/10: transporte de cada devolucao aberta (vem do get_return_detail), por loja: return_sn -> { upd, ... }
const _cacheDetalheDevLoja = {};

// v2.4.2 - DIAGNOSTICO DE CHAVE: nao revela segredo nenhum (o tamanho das chaves so pra quem acertou — 01/12).
// Responde se a chave que chegou na URL bate com a INTERNAL_KEY ou a ADMIN_KEY
// deste servico - mata na hora a duvida de "copiei errado / espaco / simbolo".
// Uso: GET /interno/ping?k=CHAVE
// 01/12 (varredura de seguranca): a rota e publica e devolvia o TAMANHO das duas chaves pra qualquer um — meio caminho
// pra adivinhar. O tamanho da chave configurada so aparece agora pra quem mandou uma chave que BATE (essa pessoa ja a
// conhece); pra quem errou, so o tamanho do que ELE mandou (o que basta pra ver espaco/simbolo cortado).
app.get('/interno/ping', (req, res) => {
  const rec = String(req.query.k || '').trim();
  const ik = String(process.env.INTERNAL_KEY || '').trim();
  const ak = String(process.env.ADMIN_KEY || '').trim();
  const bateI = !!ik && (rec === ik || rec.replace(/ /g, '+') === ik);
  const bateA = !!ak && (rec === ak || rec.replace(/ /g, '+') === ak);
  res.json({
    ok: true,
    chave_recebida_tamanho: rec.length,
    internal_key_configurada: !!ik, internal_key_tamanho: bateI ? ik.length : undefined,
    admin_key_configurada: !!ak, admin_key_tamanho: bateA ? ak.length : undefined,
    bate_internal: bateI,
    bate_admin: bateA,
    dica: rec.length === 0 ? 'nenhuma chave chegou na URL - confira o ?k=' : null
  });
});

// v2.5.0 - ETIQUETA DIRETO DA SHOPEE (maquina-a-maquina): o checkout offline chama aqui
// quando o Bling nao tem etiqueta pro pedido (pedido importado depois do envio organizado,
// ou NF travando a edicao -> /logisticas/etiquetas 404 pra sempre).
// Uso normal: GET /:loja/interno/etiqueta?k=CHAVE&order_sn=XXXX      -> devolve o PDF
// Diagnostico: &diag=1 -> devolve JSON com os passos (parameter/create/result/download)
// Forcar tipo: &tipo=THERMAL_AIR_WAYBILL (padrao: o que a Shopee sugerir)
// Modo rapido: &rapido=1 -> so tenta baixar o documento que ja existe (uso do ciclo, ~3s) — e, quando a Shopee diz que ele
//   nunca foi gerado ("should print first"), gera UMA vez com espera curta e baixa (10/12/2026)
app.get('/:loja/interno/etiqueta', resolverLoja, async (req, res) => {
  const chaveE = String(req.headers['x-internal-key'] || req.query.k || '').trim();
  const okE = [process.env.INTERNAL_KEY, process.env.ADMIN_KEY].filter(Boolean).map(s => String(s).trim());
  if (!okE.length || !okE.some(cv => chaveE === cv || chaveE.replace(/ /g, '+') === cv)) {
    return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico' });
  }
  const sn = String(req.query.order_sn || '').trim();
  if (!sn) return res.status(400).json({ ok: false, erro: 'passe ?order_sn=XXXX' });
  try {
    const r = await shopee.etiquetaPedido(req.loja, sn, req.query.tipo || null, req.query.rapido === '1');
    if (req.query.diag === '1') {
      return res.json({ ok: true, loja: req.loja.key, order_sn: sn, tipo: r.tipo, formato: r.formato, arquivo: r.arquivo || null, bytes: r.conteudo.length, origem: r.origem, amostra: r.formato === 'zpl' ? r.conteudo.toString('utf8').slice(0, 160) : null, passos: r.passos });
    }
    // v2.6.0: ZPL (o padrao da conta, impressao termica) vai como texto; PDF vai como PDF.
    // O cabecalho X-Etiqueta-Formato diz ao checkout onde salvar (etiqueta.txt ZPL x etiqueta.pdf).
    res.setHeader('X-Etiqueta-Formato', r.formato);
    if (r.formato === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="etiqueta-${sn}.pdf"`);
    } else {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `inline; filename="etiqueta-${sn}.txt"`);
    }
    return res.end(r.conteudo);
  } catch (e) {
    /* 17/12 (Codex A255): pedido com vários volumes não é falha da Shopee — é 409, com quantos são (o checkout mostra o erro no card) */
    return res.status(e.volumes ? 409 : 502).json({ ok: false, loja: req.loja.key, order_sn: sn, erro: String(e.message || e).slice(0, 300), volumes: e.volumes || undefined, passos: e.passos || null });
  }
});

// v2.4.0 - MARGEM POR PEDIDO (maquina-a-maquina, INTERNAL_KEY): o dashboard da
// Girassol (mover-pedidos) chama esta rota pra buscar, por order_sn:
//   - create_time (hora REAL da venda) e order_status, via get_order_detail
//   - tarifas REAIS (comissao + taxas), via get_escrow_detail (order_income)
// Uso: GET /:loja/interno/margem-pedidos?k=INTERNAL_KEY&order_sns=A,B,C   (max 20)
// Debug: &raw=1 devolve tambem o detalhe CRU (max 2 pedidos) - serve pra
// descobrirmos o nome do campo do order_id interno do Seller Centre.
// =============================================================================
// SONDA FBS (temporária, diagnóstico) — descobrir como puxar o XML da NF-e que
// a SHOPEE emite no Full (FBS), em nome do seller, pra importar no Bling.
// Mesmo desenho do Magalu. Não constrói nada: só chama os endpoints do fluxo
// de 2 etapas (generate → result) e mostra o retorno CRU, pra ver o formato
// real, se o app tem acesso (whitelist) e o fluxo de status.
// Uso: GET /:loja/interno/sonda-fbs?k=ADMIN_KEY&order_sn=XXXX[&task_id=YYY]
// =============================================================================
app.get('/:loja/interno/sonda-fbs', resolverLoja, async (req, res) => {
  const chave = String(req.headers['x-internal-key'] || req.query.k || '').trim();
  const chavesOk = [process.env.INTERNAL_KEY, process.env.ADMIN_KEY].filter(Boolean).map(s => String(s).trim());
  const bate = chavesOk.some(cv => chave === cv || chave.replace(/ /g, '+') === cv);
  if (!chavesOk.length || !bate) {
    return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico' });
  }

  const orderSn = String(req.query.order_sn || '').trim();
  const taskId  = String(req.query.task_id || '').trim();
  const out = { ok: true, versao: 'sonda-fbs v6', loja: req.loja.key, order_sn: orderSn || null, task_id: taskId || null, testes: [] };

  // helper: chama um apiPath com extraQuery e captura o retorno cru (ou o erro)
  async function tenta(rotulo, apiPath, method, extraQuery, body) {
    const reg = { rotulo, apiPath, method, extraQuery: extraQuery || null };
    try {
      const r = await shopee.shopeeApiCall(req.loja, apiPath, method || 'GET', body || null, extraQuery || null);
      reg.http_ok = r.ok;
      reg.error = (r.data && r.data.error) || null;       // a Shopee põe o código de erro aqui
      reg.message = (r.data && (r.data.message || r.data.msg)) || null;
      reg.retorno = r.data;                                // o corpo cru inteiro
    } catch (e) { reg.excecao = String(e.message || e).slice(0, 300); }
    out.testes.push(reg);
    await new Promise(r => setTimeout(r, 400));
  }

  // ETAPA 1 — DESCOBERTA: o próprio shopee-api.js, pra documento de envio, usa
  // `order_list: [{ order_sn, shipping_document_type }]` (lista de OBJETOS, campo
  // "order_list"). É o padrão da Shopee pra listas. Eu vinha usando "order_sn_list"
  // — provavelmente o nome errado. Testo "order_list" com objetos.
  if (!taskId) {
    const bd = false;
    // N) order_list com objeto (o padrão da etiqueta)
    await tenta('N: batch_download=false + order_list=[{order_sn}]', '/api/v2/order/generate_fbs_invoices', 'POST', null, { batch_download: bd, order_list: [{ order_sn: orderSn }] });
    // O) order_list com order_sn + invoice_type
    await tenta('O: order_list=[{order_sn, invoice_type:1}]', '/api/v2/order/generate_fbs_invoices', 'POST', null, { batch_download: bd, order_list: [{ order_sn: orderSn, invoice_type: 1 }] });
    // P) sem batch_download, só order_list (talvez batch_download nem exista de verdade)
    await tenta('P: só order_list=[{order_sn}] (sem batch_download)', '/api/v2/order/generate_fbs_invoices', 'POST', null, { order_list: [{ order_sn: orderSn }] });
    // Q) order_list de STRINGS (não objetos)
    await tenta('Q: batch_download=false + order_list=[string]', '/api/v2/order/generate_fbs_invoices', 'POST', null, { batch_download: bd, order_list: [orderSn] });
    // R) request com "shipping_document_type"-equivalente: invoice_document_type
    await tenta('R: order_list=[{order_sn, invoice_document_type:"NFE"}]', '/api/v2/order/generate_fbs_invoices', 'POST', null, { batch_download: bd, order_list: [{ order_sn: orderSn, invoice_document_type: 'NFE' }] });
  }

  if (taskId) {
    await tenta('E2: get_fbs_invoices_result (request_id_list body)', '/api/v2/order/get_fbs_invoices_result', 'GET', null, { request_id_list: [taskId] });
    await tenta('E2-q: get_fbs_invoices_result (request_id_list query)', '/api/v2/order/get_fbs_invoices_result', 'GET', `request_id_list=${encodeURIComponent(taskId)}`, null);
  }

  out.como_ler = 'A aposta forte é o teste N/P: campo order_list (não order_sn_list) com objetos {order_sn}, que é o padrão que a Shopee usa pra etiqueta. Se algum trouxer request_id de tarefa SEM error dentro, achamos. Me mande o JSON.';
  res.json(out);
});

// =============================================================================
// 10/08/2026: PEDIDOS DO DIA (pro dashboard de margem — "marketplace primeiro,
// Bling é conferência"). Lista as vendas RECENTES direto da Shopee (create_time
// nas últimas N horas) com valor, comprador e itens — o Mover-Pedidos usa isso
// pra mostrar a venda NA HORA, antes de o XML do Full descer pro Bling.
// Uso: GET /:loja/interno/pedidos-do-dia?k=INTERNAL_KEY[&horas=36]
// =============================================================================
app.get('/:loja/interno/pedidos-do-dia', resolverLoja, async (req, res) => {
  const chaveD = String(req.headers['x-internal-key'] || req.query.k || '').trim();
  const chavesOkD = [process.env.INTERNAL_KEY, process.env.ADMIN_KEY].filter(Boolean).map(s => String(s).trim());
  const bateD = chavesOkD.some(cv => chaveD === cv || chaveD.replace(/ /g, '+') === cv);
  if (!chavesOkD.length || !bateD) {
    return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico (ambtotal-shopee-nf-sync)' });
  }
  try {
    // 11/08 (Codex PR#14): o teto era 96h, mas quem consome guarda provisórias por 6 DIAS —
    // um pedido cancelado no 5º dia não aparecia na lista e a venda morta seguia no dashboard.
    // 168h = 7 dias, cobre a retenção inteira com folga.
    const horas = Math.min(Math.max(parseInt(req.query.horas, 10) || 36, 1), 168);
    const agoraD = Math.floor(Date.now() / 1000);
    const iniD = agoraD - horas * 3600;
    // 1) lista por create_time (com cursor)
    // Codex PR#1: erro da Shopee (auth vencida, rate limit) NAO pode virar "janela sem
    // vendas" com ok:true — o consumidor trataria a mentira como verdade. Falhou a
    // 1a pagina: a resposta e ok:false. Falhou no meio: parcial:true. E o teto de
    // paginas subiu 6→20 (2.000 pedidos); se AINDA houver more, truncado:true.
    /* 17/12/2026 (auditoria do Codex A265: "lista incompleta de vendas chega como completa, com valores inventados"):
       · "tem mais" SEM cursor (ou o MESMO cursor de novo) encerrava a coleta calado → agora é truncado (parcial);
       · pedido listado que o detalhe não devolveu sumia → vai em `faltando` (parcial);
       · total ausente virava 0 e item sem quantidade virava 1 unidade a R$ 0 → agora fica null e o pedido vai com
         `incompleto: [campos]` (o brinde com valor ZERO explícito continua 0). */
    const sns = [];
    const cursoresVistos = new Set();
    let cursorD = '';
    let erroLista = null, truncado = false;
    for (let pg = 0; pg < 20; pg++) {
      const rl = await shopee.shopeeApiCall(req.loja, '/api/v2/order/get_order_list', 'GET', null,
        `time_range_field=create_time&time_from=${iniD}&time_to=${agoraD}&page_size=100${cursorD ? `&cursor=${encodeURIComponent(cursorD)}` : ''}`);
      if (!rl.ok) {
        erroLista = String((rl.data && (rl.data.error || rl.data.message)) || rl.erro || 'get_order_list falhou').slice(0, 160);
        break;
      }
      for (const o of (rl.data?.response?.order_list || [])) if (o && o.order_sn) sns.push(o.order_sn);
      if (!rl.data?.response?.more) break;
      cursorD = rl.data?.response?.next_cursor || '';
      if (!cursorD || cursoresVistos.has(cursorD)) { truncado = true; break; }   /* (A265) mais páginas sem como chegar nelas */
      cursoresVistos.add(cursorD);
      if (pg === 19 && rl.data?.response?.more) truncado = true;
      await new Promise(s => setTimeout(s, 250));
    }
    if (erroLista && !sns.length) {
      return res.status(502).json({ ok: false, erro: 'Shopee recusou a listagem: ' + erroLista, loja: req.loja.key });
    }
    // 2) detalhe em lotes de 50 — valor, comprador, hora e itens
    const pedidos = [];
    const faltando = [];
    let lotesFalhos = 0;
    const numOuNull = (x) => (x === undefined || x === null || x === '' || !isFinite(Number(x))) ? null : Number(x);
    for (let i = 0; i < sns.length; i += 50) {
      const lote = sns.slice(i, i + 50);
      const rd = await shopee.shopeeApiCall(req.loja, '/api/v2/order/get_order_detail', 'GET', null,
        `order_sn_list=${encodeURIComponent(lote.join(','))}&response_optional_fields=buyer_username,total_amount,item_list,create_time,order_status`);
      if (!rd.ok) lotesFalhos++;   // Codex PR#1: lote perdido não some calado — vira parcial:true
      const vieram = new Set();
      for (const ped of (rd.ok ? (rd.data?.response?.order_list || []) : [])) {
        if (!ped || !ped.order_sn) continue;
        vieram.add(String(ped.order_sn));
        const incompleto = [];
        const total = numOuNull(ped.total_amount);
        if (total == null) incompleto.push('total');
        if (!Array.isArray(ped.item_list) || !ped.item_list.length) incompleto.push('itens');
        const itens = (Array.isArray(ped.item_list) ? ped.item_list : []).map((it, ix) => {
          const qtd = numOuNull(it && (it.model_quantity_purchased != null ? it.model_quantity_purchased : it.quantity_purchased));
          const valor = numOuNull(it && (it.model_discounted_price != null ? it.model_discounted_price : it.model_original_price));
          if (qtd == null || qtd <= 0) incompleto.push('item' + (ix + 1) + '.qtd');
          if (valor == null) incompleto.push('item' + (ix + 1) + '.valor');
          return { sku: String((it && (it.model_sku || it.item_sku)) || '').trim(), qtd: (qtd != null && qtd > 0) ? qtd : null, valor };
        });
        pedidos.push(Object.assign({
          order_sn: ped.order_sn,
          create_time: ped.create_time || null,
          order_status: ped.order_status || null,
          total,
          buyer: ped.buyer_username || '',
          itens
        }, incompleto.length ? { incompleto } : {}));
      }
      if (rd.ok) for (const sn of lote) if (!vieram.has(String(sn))) faltando.push(sn);   /* (A265) listado e não detalhado */
      if (i + 50 < sns.length) await new Promise(s => setTimeout(s, 300));
    }
    const incompletos = pedidos.filter(p => p.incompleto).length;
    const parcial = Boolean(erroLista || lotesFalhos || truncado || faltando.length || incompletos);
    res.json({ ok: true, loja: req.loja.key, horas, listados: sns.length, devolvidos: pedidos.length, pedidos,
               parcial, ...(erroLista ? { erro_lista: erroLista } : {}),
               ...(lotesFalhos ? { lotes_falhos: lotesFalhos } : {}), ...(truncado ? { truncado: true } : {}),
               ...(faltando.length ? { faltando } : {}), ...(incompletos ? { incompletos } : {}) });
  } catch (e) {
    res.status(500).json({ ok: false, erro: String(e.message || e).slice(0, 200) });
  }
});

/* 13/09 — QUEM CANCELA É A SHOPEE, e o Bling é espelho: espelho pode não refletir. O
   dono pediu a fonte da verdade depois do caso do 4645 (cancelado por falta de pagamento).
   Esta rota pergunta à Shopee QUAIS pedidos foram cancelados no período — uma listagem
   paginada, barata, sem escrow — pra o checkout marcar no índice sem depender do Bling. */
app.get('/:loja/interno/cancelados', resolverLoja, async (req, res) => {
  /* Codex #19: aceitar as MESMAS formas de chave interna que as outras rotas de máquina —
     query, header x-internal-key e Authorization: Bearer — senão um chamador que segue o
     padrão da casa leva 404 e o motivo fica invisível. */
  const chavesOk = [process.env.INTERNAL_KEY, process.env.ADMIN_KEY].filter(Boolean).map(s => String(s).trim());
  const kHdr = String(req.headers['x-internal-key'] || '').trim();
  const kAuth = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
  const k = String(req.query.k || '').trim() || kHdr || kAuth;
  if (!chavesOk.length || !chavesOk.includes(k)) return res.status(404).send('Not found');
  try {
    /* 13/09 — o teto de 60 dias impedia a limpeza retroativa do ANO, que o dono precisa
       fazer uma vez (cancelado antigo seguiu contando faturamento e imposto). O trabalho
       pesado já está resolvido — janela fatiada de 15 em 15 dias, cada fatia paginada —,
       então 400 dias são ~27 fatias: minutos de execução, mesmo desenho. */
    const dias = Math.max(1, Math.min(400, Number(req.query.dias) || 30));
    /* 17/12/2026 (Codex A266): ?ini=&fim= (epoch s) refaz SÓ um trecho que veio incompleto; e a fatia que falhar vira trecho
       incompleto em `truncado` (com o motivo) — o que veio das outras fatias vale */
    const ini = Number(req.query.ini) > 0 ? Number(req.query.ini) : null, fim = Number(req.query.fim) > 0 ? Number(req.query.fim) : null;
    if ((ini || fim) && !(ini && fim && fim > ini && fim - ini <= 400 * 86400)) return res.status(400).json({ ok: false, erro: 'ini e fim (epoch em segundos) juntos, fim > ini, até 400 dias' });
    const lista = await shopee.listarPedidosPorStatus(req.loja, 'CANCELLED', dias, Object.assign({ tolerante: true }, ini ? { ini, fim } : {}));
    const sns = (lista || []).map(x => (typeof x === 'string' ? x : (x && (x.order_sn || x.orderSn)))).filter(Boolean);
    /* Codex #19 r2: se alguma fatia bateu no teto de páginas, a lista está INCOMPLETA —
       quem consome precisa saber, senão conclui "só isso de cancelado" e erra pra menos. */
    const truncado = (lista && lista.truncado) || null;
    res.json({ ok: true, loja: req.loja.key, dias, total: sns.length, order_sns: sns,
               truncado: truncado || undefined,
               completo: !truncado,
               aviso: truncado ? 'lista INCOMPLETA: ' + truncado.length + ' trecho(s) sem cobertura (' + truncado.map(t => t.de + '..' + t.ate + ' ' + (t.motivo || '')).join('; ').slice(0, 200) + ') — refaça os trechos com ?ini=&fim=' : undefined });
  } catch (e) {
    res.status(500).json({ ok: false, erro: String(e.message || e).slice(0, 300) });
  }
});

app.get('/:loja/interno/margem-pedidos', resolverLoja, async (req, res) => {
  // v2.4.1 - aceita INTERNAL_KEY ou ADMIN_KEY deste servico; tolera espaco copiado
  // nas pontas e o classico '+' da chave que o navegador transforma em espaco no ?k=
  const chaveM = String(req.headers['x-internal-key'] || req.query.k || '').trim();
  const chavesOk = [process.env.INTERNAL_KEY, process.env.ADMIN_KEY].filter(Boolean).map(s => String(s).trim());
  const bate = chavesOk.some(cv => chaveM === cv || chaveM.replace(/ /g, '+') === cv);
  if (!chavesOk.length || !bate) {
    return res.status(401).json({ ok: false, erro: 'chave invalida - use a INTERNAL_KEY ou a ADMIN_KEY DESTE servico (girassol-shopee-sync)' });
  }
  const raw = req.query.raw === '1';
  let sns = String(req.query.order_sns || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!sns.length) return res.status(400).json({ ok: false, erro: 'passe ?order_sns=A,B,C' });
  sns = sns.slice(0, raw ? 2 : 20);
  try {
    const detalhes = await shopee.buscarDetalhesPedidos(req.loja, sns);
    const porSn = {};
    for (const d of detalhes) { if (d && d.order_sn) porSn[d.order_sn] = d; }
    const saida = [];
    for (const sn of sns) {
      const d = porSn[sn] || null;
      const item = {
        order_sn: sn,
        achou_detalhe: !!d,
        create_time: (d && d.create_time) || null,      // epoch segundos - hora REAL da venda
        pay_time: (d && d.pay_time) || null,
        order_status: (d && d.order_status) || null,
        escrow: null, escrow_erro: null
      };
      if (raw && d) item.detalhe_cru = d;
      try {
        const esc = await shopee.escrowPedido(req.loja, sn);
        item.escrow = (esc && esc.order_income) || esc;   // order_income = comissao/taxas/frete reais
      } catch (e) { item.escrow_erro = String(e.message || e).slice(0, 200); }
      saida.push(item);
      await new Promise(r => setTimeout(r, 350));
    }
    res.json({ ok: true, loja: req.loja.key, total: saida.length, pedidos: saida });
  } catch (e) {
    res.status(500).json({ ok: false, erro: String(e.message || e).slice(0, 300) });
  }
});

app.get('/:loja/interno/devolucoes', resolverLoja, async (req, res) => {
  // v1.6.5 - esta rota e chamada MAQUINA-A-MAQUINA pelo GOOD-Devolucoes,
  // que nao conhece o ADMIN_KEY deste servico. A protecao aqui e o
  // INTERNAL_KEY (header x-internal-key) - forte e suficiente. O gate
  // adminOk foi removido (estava barrando a comunicacao com 404/403).
  const chaveRecebida = req.headers['x-internal-key'] || req.query.k || '';
  if (!process.env.INTERNAL_KEY || chaveRecebida !== process.env.INTERNAL_KEY) {
    return res.status(401).json({ ok: false, erro: 'chave interna invalida ou INTERNAL_KEY nao configurada' });
  }
  const loja = req.loja;
  try {
    // Regra da Shopee: janela maxima de 15 dias por consulta -> fatiamos
    const dias = Math.min(180, parseInt(req.query.dias, 10) || 120); // padrao 120d (devolucao atrasada existe!)
    const ate = Math.floor(Date.now() / 1000);
    const de = ate - dias * 86400;
    const FATIA = 14 * 86400; // 14d com folga (limite deles e 15)

    // Modo debug: resposta crua da 1a pagina (ground truth dos campos).
    // v2.2.3 - so dispara se NAO houver ?pedido (senao o pedido&bruto cairia
    // aqui por engano, retornando a lista em vez do detalhe do pedido).
    if (req.query.bruto === '1' && !req.query.pedido) {
      const rb = await shopee.shopeeApiCall(loja, '/api/v2/returns/get_return_list', 'GET', null,
        `page_no=1&page_size=20&create_time_from=${ate - FATIA}&create_time_to=${ate}`);
      return res.json({ ok: rb.ok, bruto: rb.data });
    }

    // Modo debug: get_return_detail CRU de uma solicitacao especifica
    // (ex: ?detalhe=26060201CAKXTNK) - revela onde mora o tracking
    if (req.query.detalhe) {
      const rd = await shopee.shopeeApiCall(loja, '/api/v2/returns/get_return_detail', 'GET', null,
        `return_sn=${encodeURIComponent(String(req.query.detalhe).trim())}`);
      return res.json({ ok: rd.ok, detalhe_bruto: rd.data });
    }

    // v1.7.0 - Busca por PEDIDO (ex: ?pedido=260623TX31XFMT). Cobre o
    // "SPX Insucesso": entrega falha -> Shopee CANCELA o pedido e reembolsa
    // SEM criar return (comprovado: get_return_list nao traz; get_order_detail
    // traz como CANCELLED). Se o pedido existe e esta cancelado (ou com
    // itens cancelados/devolvidos), devolve no MESMO formato da lista de
    // devolucoes - o Devoluces trata igual.
    const montarDevolucaoDePedido = (ped) => {
      const cancelados = (ped.item_list || []).filter(i => (i.cancelled_qty || 0) > 0 || (i.returned_qty || 0) > 0);
      const ehRetorno = ped.order_status === 'CANCELLED' || cancelados.length > 0;
      if (!ehRetorno) return null;
      const itensBase = cancelados.length > 0 ? cancelados : (ped.item_list || []);
      return {
        return_sn: null,
        order_sn: ped.order_sn,
        status: 'CANCELLED',
        reason: 'insucesso_entrega_ou_cancelamento',
        tracking_number: ped._tracking || null,
        create_time: ped.create_time || null,
        update_time: ped.update_time || null,
        itens: itensBase.map(i => ({
          nome: i.item_name || null,
          sku: i.item_sku || i.model_sku || null,
          qtd: i.cancelled_qty || i.returned_qty || i.model_quantity_purchased || 1,
        })),
      };
    };

    if (req.query.pedido) {
      const osn = String(req.query.pedido).trim();
      const ro = await shopee.shopeeApiCall(loja, '/api/v2/order/get_order_detail', 'GET', null,
        `order_sn_list=${encodeURIComponent(osn)}&response_optional_fields=item_list,total_amount,order_status,package_list`);
      // v2.2.3 - ?bruto=1 mostra tudo + a resposta CRUA do get_tracking_number
      // (revela ONDE a Shopee guarda o BR pros pedidos cancelados de insucesso)
      if (req.query.bruto === '1') {
        const rt = await shopee.shopeeApiCall(loja, '/api/v2/logistics/get_tracking_number', 'GET', null,
          `order_sn=${encodeURIComponent(osn)}`);
        const ped0 = ro.ok ? (ro.data?.response?.order_list || [])[0] : null;
        return res.json({
          ok: ro.ok,
          order_status: ped0?.order_status,
          package_list: ped0?.package_list || null,
          tracking_number_no_detail: ped0?.tracking_number || null,
          get_tracking_number_CRU: rt.ok ? rt.data : { erro: rt.data },
        });
      }
      // 23/12/2026 (Codex A267): a consulta RECUSADA (token, 403, erro no corpo, resposta sem a lista) respondia
      // "pedido nao existe nesta loja". So e "nao existe" o que a Shopee respondeu que nao existe.
      const lido = _consDev.lerPedido(ro, osn);
      if (lido.tipo === 'indisponivel') return res.status(502).json({ ok: false, indisponivel: true, etapa: lido.etapa, shopee_erro: lido.shopee_erro, erro: lido.erro });
      if (lido.tipo === 'ausente') return res.json({ ok: true, encontrado: false, motivo: lido.motivo });
      const ped = lido.ped;
      const dev = montarDevolucaoDePedido(ped);
      if (!dev) {
        return res.json({ ok: true, encontrado: false, motivo: `pedido existe mas status=${ped.order_status} sem itens cancelados/devolvidos - nao parece retorno` });
      }
      return res.json({ ok: true, encontrado: true, tipo: 'pedido_cancelado', devolucao: dev });
    }

    // v2.2.0 - Busca por TRACKING (ex: ?tracking=BR264193185445G). O BR
    // impresso na etiqueta de INSUCESSO e o rastreio do pedido original -
    // a Shopee nao tem busca reversa, entao construimos um INDICE dos
    // pedidos CANCELADOS recentes (tracking -> order_sn), cacheado 30min.
    // v2.2.1: o indice e PRE-AQUECIDO em background (boot + a cada 25min)
    // - o estoquista nunca paga a construcao; bipe cai em indice quente.
    if (req.query.tracking) {
      const alvoTrk = String(req.query.tracking).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!alvoTrk || alvoTrk.length < 8) {
        return res.json({ ok: true, encontrado: false, motivo: 'tracking invalido' });
      }
      // (28/12, Codex A268) nunca menos que os 60 dias de sempre: uma consulta de janela curta trocava o indice de 60 dias pelo dela
      const diasIdx = Math.max(60, Math.min(90, parseInt(req.query.dias, 10) || 60));
      let idx = (global._idxTrackingCancelados || {})[loja.key];
      // (A267) o indice que ficou INCOMPLETO vale 5 min, nao 30: e refeito logo, em vez de ficar meia hora com buraco
      const idxVelho = !idx || idx.dias < diasIdx || (Date.now() - idx.ts) > ((idx.incompleto || []).length ? 5 : 30) * 60 * 1000;
      if (idxVelho || req.query.refresh === '1') {
        idx = await construirIndiceTracking(loja, diasIdx);
      }

      let ped = idx.mapa[alvoTrk];
      if (!ped) {
        const resumoIdx = { cancelados: idx.total, com_tracking: idx.comTracking, dias: idx.dias, sem_rastreio_por_erro: idx.sem_rastreio_por_erro || {},
          sem_detalhe: idx.semDetalhe || 0, cobertura: idx.cobertura, ultimo_integro_em: idx.ultimo_integro_em ? new Date(idx.ultimo_integro_em).toISOString() : null, ultimo_integro_dias: idx.ultimo_integro_dias || null };
        // 23/12/2026 (Codex A267): "nao esta no indice" so e "nao existe" com o indice INTEIRO. Com trecho que a Shopee
        // nao deixou ler, o rastreio pode estar justamente no buraco: indisponivel, com a etapa.
        if ((idx.incompleto || []).length) {
          return res.status(502).json({ ok: false, indisponivel: true, etapa: 'indice-tracking', indice: resumoIdx,
            erro: 'o indice dos pedidos cancelados esta incompleto — nao li ' + idx.incompleto.join(' | ') });
        }
        return res.json({ ok: true, encontrado: false, indice: resumoIdx, motivo: 'tracking nao esta entre os pedidos cancelados recentes' });
      }
      /* (A268) achado pelo rastreio, mas o indice nao tinha o detalhe do pedido (os itens): le agora — sem isto a resposta seria "nao
         encontrado" pra um pacote que e da Shopee */
      if (!ped._detalhe) {
        const ro = await shopee.shopeeApiCall(loja, '/api/v2/order/get_order_detail', 'GET', null,
          `order_sn_list=${encodeURIComponent(ped.order_sn)}&response_optional_fields=item_list,order_status,package_list`);
        const lido = _consDev.lerPedido(ro, ped.order_sn);
        if (lido.tipo !== 'pedido') return res.status(502).json({ ok: false, indisponivel: true, etapa: 'get_order_detail', order_sn: ped.order_sn, erro: 'achei o pedido ' + ped.order_sn + ' por este rastreio, mas nao consegui ler os itens: ' + (lido.erro || lido.motivo) });
        ped = Object.assign(lido.ped, { _tracking: ped._tracking, _detalhe: true });
        idx.mapa[alvoTrk] = ped;
      }
      const dev = montarDevolucaoDePedido(ped);
      return res.json({ ok: true, encontrado: !!dev, tipo: 'pedido_cancelado_via_tracking', devolucao: dev });
    }

    // v1.6.6 - Modo debug: procura um codigo (order_sn/tracking) em TODA a
    // lista crua de devolucoes, varrendo N dias com refresh, e diz se achou
    // + em qual fatia. (ex: ?procurar=260623TX31XFMT&dias=180)
    if (req.query.procurar) {
      const alvo = String(req.query.procurar).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      const diasP = Math.min(180, parseInt(req.query.dias, 10) || 150);
      const ateP = Math.floor(Date.now() / 1000);
      const FATIA_P = 14 * 86400;
      const achados = [];
      let total = 0;
      let fim = ateP;
      let base = 0;
      const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      while (fim > ateP - diasP * 86400) {
        const ini = Math.max(ateP - diasP * 86400, fim - FATIA_P);
        for (let idx = 0; idx <= 6; idx++) {
          await new Promise(s => setTimeout(s, 250));
          const r = await shopee.shopeeApiCall(loja, '/api/v2/returns/get_return_list', 'GET', null,
            `page_no=${base + idx}&page_size=100&create_time_from=${ini}&create_time_to=${fim}`);
          if (!r.ok) {
            if (idx === 0 && base === 0 && /page/i.test(JSON.stringify(r.data || {}))) { base = 1; idx = -1; continue; }
            break;
          }
          const lista = r.data?.response?.return || [];
          total += lista.length;
          for (const d of lista) {
            if ([d.return_sn, d.order_sn, d.tracking_number].some(v => norm(v) === alvo || norm(v).includes(alvo))) {
              achados.push({ return_sn: d.return_sn, order_sn: d.order_sn, tracking_number: d.tracking_number, status: d.status, fatia: new Date(ini * 1000).toISOString().slice(0, 10) + '..' + new Date(fim * 1000).toISOString().slice(0, 10) });
            }
          }
          if (!r.data?.response?.more || lista.length === 0) break;
        }
        fim = ini - 1;
      }
      return res.json({ ok: true, alvo, dias: diasP, total_devolucoes_varridas: total, achados, encontrado: achados.length > 0 });
    }

    const cache = _cacheDevolucoesLoja[loja.key];
    if (req.query.refresh !== '1' && cache && (Date.now() - cache.ts) < 10 * 60 * 1000) {
      return res.json({ ok: true, cache: true, qtd: cache.dados.length, devolucoes: cache.dados });
    }

    const todos = [];
    let fimFatia = ate;
    let basePagina = 0; // v1.6.4: get_return_list pagina do 0 em varias contas; detecta sozinho
    let primeiraCrua = null; // amostra pro auto-diagnostico quando vier vazio
    while (fimFatia > de) {
      const iniFatia = Math.max(de, fimFatia - FATIA);
      for (let idx = 0; idx <= 6; idx++) {
        const pagina = basePagina + idx;
        await new Promise(s => setTimeout(s, 250));
        const r = await shopee.shopeeApiCall(loja, '/api/v2/returns/get_return_list', 'GET', null,
          `page_no=${pagina}&page_size=100&create_time_from=${iniFatia}&create_time_to=${fimFatia}`);
        if (!r.ok) {
          const msg = JSON.stringify(r.data || {});
          if (idx === 0 && basePagina === 0 && /page/i.test(msg)) {
            // API desta conta e 1-based: ajusta e repete a fatia
            basePagina = 1;
            idx = -1;
            continue;
          }
          return res.status(502).json({ ok: false, erro: 'Shopee get_return_list: ' + msg.slice(0, 400) });
        }
        if (!primeiraCrua) primeiraCrua = r.data;
        const lista = r.data?.response?.return || [];
        todos.push(...lista);
        if (!r.data?.response?.more || lista.length === 0) break;
      }
      fimFatia = iniFatia - 1; // proxima fatia (mais antiga), sem sobrepor
    }

    // dedup de fronteira (garantia)
    const _vistos = new Set();
    const unicos = todos.filter(d => {
      const k = d.return_sn || d.order_sn || JSON.stringify(d).slice(0, 60);
      if (_vistos.has(k)) return false;
      _vistos.add(k);
      return true;
    });

    // 29/10: a lista passa adiante a solucao (so reembolso x retorno) e os prazos, e as devolucoes ABERTAS ganham o
    // transporte pelo detalhe (a lista da Shopee nao traz) — modules/shopee-devolucoes-detalhe.js. Inclui a cacada do
    // rastreio que faltava (antes: ate 60 detalhes por atualizacao, so pra quem vinha sem rastreio).
    const _detDev = require('./modules/shopee-devolucoes-detalhe');
    const dados = unicos.map(_detDev.normalizarDaLista);
    if (!_cacheDetalheDevLoja[loja.key]) _cacheDetalheDevLoja[loja.key] = new Map();
    const _hid = await _detDev.hidratar(dados, {
      cache: _cacheDetalheDevLoja[loja.key],
      max: 40,
      buscarDetalhe: async (sn) => {
        const rd = await shopee.shopeeApiCall(loja, '/api/v2/returns/get_return_detail', 'GET', null,
          `return_sn=${encodeURIComponent(sn)}`);
        return rd.ok ? (rd.data && rd.data.response) || null : null;
      },
    });
    console.log(`[interno/devolucoes][${loja.key}] detalhe: ${_hid.chamadas} consultado(s), ${_hid.do_cache} do cache,`
      + ` ${_hid.sem_resposta} sem resposta, ${_hid.adiadas} pra proxima atualizacao`);
    _cacheDevolucoesLoja[loja.key] = { ts: Date.now(), dados };
    console.log(`[interno/devolucoes][${loja.key}] ${dados.length} devolucoes (${dias}d, base pag ${basePagina})`);
    const resposta = { ok: true, cache: false, qtd: dados.length, devolucoes: dados };
    if (dados.length === 0 && primeiraCrua) {
      // Auto-diagnostico: mostra a resposta CRUA da Shopee pra revelar
      // nomes de campos diferentes do esperado
      resposta.debug_amostra_crua = primeiraCrua;
    }
    res.json(resposta);
  } catch (e) {
    console.error(`[interno/devolucoes][${loja.key}] erro:`, e.message);
    res.status(500).json({ ok: false, erro: e.message || String(e) });
  }
});

// Pendentes de todas as lojas (dry run)
app.get('/pendentes', async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found'); // protegido: exige ?k=ADMIN_KEY
  try {
    const r = await engine.cicloTodasLojas({ dryRun: true });
    res.json(r);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// Sincroniza um pedido especifico de uma loja
/* 10/09: GET de propósito, como o re-sync acima — o Diego opera pelo NAVEGADOR e a
   versão POST não dispara de lá; esta responde o RESULTADO da sincronização na cara
   (etapas, sucesso/erro da Shopee), virando a ferramenta de diagnóstico de pedido
   único (nasceu na caça dos 2 Retirada pelo Comprador que não organizavam). */
app.get('/:loja/sincronizar/:orderSn', resolverLoja, async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found');
  const soltar = trava.pegar(req.loja.key, 'pedido único');   /* 28/12 (A275): a trava é desta loja, não do serviço inteiro */
  if (!soltar) return res.status(409).json({ erro: trava.recado(req.loja.key) });
  try {
    /* Codex #9: o wrapper convertia diagnóstico não-sucesso em exceção GENÉRICA e a
       rota perdia order_status/detalhe da Shopee — o diagnóstico devolve o objeto
       inteiro do processarPedido, com a janela funda do #10. */
    const r = await engine.processarPedido(req.loja, req.params.orderSn, { maxPaginas: 12 });
    res.json(r);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  } finally { soltar(); }
});

app.post('/:loja/sincronizar/:orderSn', resolverLoja, async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found'); // protegido: exige ?k=ADMIN_KEY
  // Codex PR#4: a trava vale pras entradas MANUAIS tambem — senao um sync avulso
  // durante o lote de re-sync sobe a mesma NF duas vezes e suja o relatorio
  const soltar = trava.pegar(req.loja.key, 'pedido único');   // Codex PR#4: SEGURA a trava, não só confere (senão o cron entra por baixo)
  if (!soltar) return res.status(409).json({ erro: trava.recado(req.loja.key) });
  try {
    const r = await engine.sincronizarPedido(req.loja.key, req.params.orderSn, { maxPaginas: 12 });
    res.json(r);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  } finally {
    soltar();
  }
});

// Roda ciclo completo de todas as lojas
app.post('/sincronizar-ciclo', async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found'); // protegido: exige ?k=ADMIN_KEY
  /* 28/12 (A275): cada loja tem a trava dela, dentro do ciclo; a ocupada volta marcada `ocupada` e as outras rodam */
  try {
    const dryRun = req.body?.dryRun === true;
    const r = await engine.cicloTodasLojas({ dryRun });
    res.json(r);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// =============================================================================
// RE-SYNC DA NF (12/08/2026) — conserto do estrago do bug do casamento:
// no periodo em que buscarPedidoPorNumeroLoja devolvia pedidos[0] as cegas, o
// upload_invoice subiu pra Shopee o XML de OUTRO cliente. Com o casamento exato
// no ar, reprocessar o pedido manda a NF certa.
//
// E um GET de proposito: o Diego opera pelo NAVEGADOR (nao usa terminal), e a
// rota irma /:loja/sincronizar/:orderSn so aceita POST. Roda em BACKGROUND
// (35 pedidos x ~35s estouraria qualquer timeout de request) e responde na hora;
// o progresso sai no mesmo endereco com &status=1.
// =============================================================================
// A trava da loja e compartilhada com o cron (Codex PR#4: sem isso o ciclo agendado de 5-10min processaria o
// mesmo pedido no meio do lote, gerando upload duplicado e resultado nao confiavel).

const _resync = { rodando: false, inicio: null, fim: null, total: 0, feitos: 0, trocadas: 0, recusadas: 0, falhas: 0, resultados: [] };

// Troca a NF de UM pedido na Shopee. Diferente do processarPedido do engine:
// (a) nao mexe em envio nenhum (os pedidos ja foram postados);
// (b) recusa da Shopee ("already/duplicate/arranged") NAO e sucesso — vira
//     'recusada_shopee', que e exatamente o caso que precisa de mao humana.
async function trocarNfNaShopee(loja, orderSn) {
  /* 28/12 (Codex A256): no Full a nota e da Shopee — nada nosso sobe, nem por aqui */
  const quem = await shopee.ehPedidoFull(loja, orderSn);
  if (quem.full || quem.desconhecido) return { order_sn: orderSn, status: quem.full ? 'full_shopee_ignorado' : 'logistica_a_conferir', detalhe: quem.full ? 'Shopee Full: a NF-e e da Shopee' : 'nao deu pra saber se o envio e nosso (' + quem.motivo + ') — tente de novo' };
  // pedidos ANTIGOS (o caso deste conserto) nao aparecem nas 10 primeiras da lista
  // que o Bling devolve — aqui vale varrer varias paginas ate achar o casamento exato
  const pedido = await bling.buscarPedidoPorNumeroLoja(loja, orderSn, { maxPaginas: 12 });
  if (!pedido) return { order_sn: orderSn, status: 'pedido_nao_encontrado_no_bling', detalhe: 'nao achei esse order_sn nas ultimas ~1200 vendas do Bling' };

  const nfeId = await bling.buscarNfPorPedido(loja, pedido.id);
  if (!nfeId) return { order_sn: orderSn, status: 'pedido_sem_nf_no_bling', pedido_bling_id: pedido.id };

  const nf = await bling.baixarXmlAutorizado(loja, nfeId);
  try {
    await shopee.uploadInvoice(loja, orderSn, nf.xmlConteudo, nf.chave, nf.numero);
  } catch (e) {
    const msg = String(e.message || '');
    if (/already|duplicat|arranged/i.test(msg)) {
      return { order_sn: orderSn, status: 'recusada_shopee', nf_correta: nf.numero, detalhe: 'Shopee nao aceitou substituir — trocar no painel', erro: msg.slice(0, 180) };
    }
    return { order_sn: orderSn, status: 'erro_upload', nf_correta: nf.numero, detalhe: msg.slice(0, 180) };
  }
  _confNf.anotarNotaEnviada(loja.key, orderSn, nf.chave);   // (28/12, A257)
  await log.logSync({ order_sn: orderSn, loja: loja.key, pedido_bling_id: pedido.id, nfe_id: nfeId, chave_acesso: nf.chave, status: 'sucesso', etapa: 'resync_nf' });
  return { order_sn: orderSn, status: 'nf_trocada', nf_correta: nf.numero, chave: nf.chave };
}

// GET de proposito: o operador usa o NAVEGADOR (a rota irma so aceita POST).
// Roda em BACKGROUND e responde na hora; progresso com &status=1.
app.get('/:loja/resync-nfs', resolverLoja, async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found');

  if (req.query.status) return res.json(_resync);
  if (_resync.rodando) return res.json({ ok: true, ja_rodando: true, ..._resync });

  // Codex PR#4: order_sn repetido faria o 2o upload voltar como 'already' e o
  // relatorio acusaria o MESMO pedido como trocado E precisando de mao humana
  const sns = [...new Set(String(req.query.sns || '').split(',').map(s => s.trim()).filter(Boolean))];
  if (!sns.length) return res.status(400).json({ ok: false, erro: 'use ?sns=ORDER_SN1,ORDER_SN2,...&k=ADMIN_KEY' });
  if (sns.length > 100) return res.status(400).json({ ok: false, erro: `maximo 100 por vez (recebi ${sns.length})` });

  const lojaKey = req.loja.key;
  const soltar = trava.pegar(lojaKey, 'troca de NF em lote');   // segura o cron DESTA loja enquanto o lote roda (28/12, A275)
  if (!soltar) return res.status(409).json({ ok: false, erro: trava.recado(lojaKey) });
  Object.assign(_resync, { rodando: true, inicio: new Date().toISOString(), fim: null, total: sns.length, feitos: 0, trocadas: 0, recusadas: 0, falhas: 0, resultados: [], loja: lojaKey });

  (async () => {
    for (const sn of sns) {
      let linha;
      try {
        linha = await trocarNfNaShopee(getConfigLoja(lojaKey), sn);
      } catch (e) {
        linha = { order_sn: sn, status: 'erro', detalhe: String(e.message || e).slice(0, 200) };
      }
      if (linha.status === 'nf_trocada') _resync.trocadas++;
      else if (linha.status === 'recusada_shopee') _resync.recusadas++;
      else _resync.falhas++;
      _resync.resultados.push(linha);
      _resync.feitos++;
      await new Promise(r => setTimeout(r, 1500));
    }
    console.log(`[resync-nfs][${lojaKey}] fim — ${_resync.trocadas} trocada(s), ${_resync.recusadas} recusada(s), ${_resync.falhas} falha(s) de ${_resync.total}`);
  })().catch(e => { _resync.erro_fatal = String(e.message || e).slice(0, 200); })
    .finally(() => { _resync.rodando = false; _resync.fim = new Date().toISOString(); soltar(); });

  res.json({ ok: true, iniciado: true, total: sns.length, loja: lojaKey, acompanhe: `/${lojaKey}/resync-nfs?status=1&k=SUA_ADMIN_KEY` });
});

/* 13/09 — CONSULTA DO VÍNCULO NF ↔ PEDIDO DA SHOPEE (Full). A nota do Full entra no
   Bling sem ligação com o pedido e, autorizada, não pode mais ser editada — o vínculo
   vive no nosso disco, lido do campo xPed do XML. Aceita os dois sentidos:
     ?pedido=260913V6QR393P  → devolve as NFs do pedido (a da venda e a da devolução, com o sentido). `chave_nfe` é a da venda, e
                               só vem quando não há dúvida de qual é; com mais de uma candidata, `ambiguo` (28/12, Codex A248)
     ?chave=3526...4594      → devolve o pedido da Shopee
   Sem parâmetro, os vínculos da loja (últimos primeiro), 200 por vez: `proximo` diz o &pular= da página seguinte. */
const sentidoDaNota = (t) => (t === 'saida' ? 'venda' : t === 'entrada' ? 'devolucao' : null);
app.get('/:loja/nf-pedido', resolverLoja, async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found');
  try {
    const pedido = String(req.query.pedido || '').trim();
    const chave = String(req.query.chave || '').trim();
    if (pedido) {
      const notas = fbsNf.notasDoPedido(req.loja.key, pedido), r = fbsNf.acharPorPedido(req.loja.key, pedido);
      return res.json(notas.length ? { ok: true, pedido_loja: pedido, chave_nfe: r ? r.chave : null, registrado_em: r ? r.em : null, ambiguo: r ? undefined : true, notas: notas.map(n => ({ chave_nfe: n.chave, tipo: sentidoDaNota(n.tipo), registrado_em: n.em })) }
                        : { ok: false, pedido_loja: pedido, erro: 'sem NF registrada para esse pedido (a importação do Full ainda não passou por ele)' });
    }
    if (chave) {
      const v = fbsNf.lerDePara(req.loja.key)[chave];
      return res.json(v ? { ok: true, chave_nfe: chave, pedido_loja: v.pedido_loja, registrado_em: v.em }
                        : { ok: false, chave_nfe: chave, erro: 'chave não registrada' });
    }
    /* ?reconstruir=1 varre os ZIPs já baixados e completa o mapa com o passado */
    if (String(req.query.reconstruir || '') === '1') {
      return res.json(fbsNf.reconstruirDePara(req.loja.key));
    }
    const p = fbsNf.listarDePara(req.loja.key, { pular: req.query.pular, limite: req.query.limite });
    res.json({ ok: true, loja: req.loja.key, total: p.total, proximo: p.proximo, registros: p.registros.map(n => ({ chave_nfe: n.chave, pedido_loja: n.pedido_loja, tipo: sentidoDaNota(n.tipo), em: n.em })) });
  } catch (e) { res.status(500).json({ erro: e.message }); }
});

app.get('/logs', async (req, res) => {
  if (!adminOk(req)) return res.status(404).send('Not found'); // protegido: exige ?k=ADMIN_KEY
  try {
    const limit = parseInt(req.query.limit) || 50;
    const r = await log.ultimasExecucoes(limit);
    /* 11/09: Supabase mudo (envs ausentes) devolvia [] e o dono ficava sem diagnóstico
       nenhum — agora o disco cobre, e a resposta diz de ONDE veio. */
    /* Codex #14: preferir o Supabase quando ele tem QUALQUER linha escondia o evento cujo
       insert falhou — que fica só no disco e é exatamente o que se quer ver numa pane
       parcial. As duas fontes são UNIDAS, sem duplicar. */
    const doDisco = log.lerLogDoDisco(limit * 2);
    const supa = Array.isArray(r) ? r : [];
    const soDoDisco = log.unirRegistros(supa, doDisco);   /* (28/12, A278) por loja, e sem juntar duas tentativas do mesmo minuto */
    const todos = supa.concat(soDoDisco)
      .sort((a, b) => String(b.criado_em || '').localeCompare(String(a.criado_em || '')))
      .slice(0, limit);
    res.json({
      fonte: supa.length && soDoDisco.length ? 'supabase+disco' : (supa.length ? 'supabase' : (doDisco.length ? 'disco' : 'vazio')),
      arquivo: log.LOG_ARQ, persistente: log.LOG_PERSISTENTE,
      total: todos.length, do_supabase: supa.length, so_no_disco: soDoDisco.length, registros: todos,
      dica: todos.length ? (log.LOG_PERSISTENTE ? undefined : 'o log em disco está em área EFÊMERA — sobrevive ao ciclo, não ao deploy; monte um disco em /data ou preencha SUPABASE_URL/SUPABASE_SERVICE_KEY')
                         : 'nenhum evento registrado ainda — o log começa a encher no próximo ciclo',
    });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// =============================================================================
// CRON
// =============================================================================

// Os dois agendamentos se sobrepoem em alguns minutos: a trava de cada loja (modules/trava-por-loja.js, 28/12, A275) evita dois ciclos
// na mesma loja — a que ainda esta no ciclo anterior e pulada, as outras rodam.
async function dispararCiclo(origem) {
  console.log(`[cron][${origem}] Disparando ciclo de todas as lojas`);
  try {
    await engine.cicloTodasLojas({ dryRun: false });
  } catch (e) {
    console.error(`[cron][${origem}] Erro no ciclo:`, e.message);
  }
}

// Janela CRITICA do motoboy: 11h-13h, a cada 5 min (cobre 12:00, 12:05, 12:10, 12:15)
const CRON_CRITICO = '*/5 11-12 * * *';
/* Codex #12: o boot real do verifica.js sobe este server num processo-filho com a
   env completa — sem o guard, os crons AGENDAVAM ali e um ciclo de produção podia
   disparar de dentro da bateria de teste. PULAR_CRON=1 desliga só o agendamento (SEM_AGENDAS). */
if (!SEM_AGENDAS) cron.schedule(CRON_CRITICO, () => dispararCiclo('critico-5min'), { timezone: 'America/Sao_Paulo' });

// Resto do dia: 24h, a cada 10 min.
// (Nos minutos multiplos de 10 dentro da janela critica, a trava evita execucao dupla.)
const CRON_NORMAL = '*/10 * * * *';
if (!SEM_AGENDAS) cron.schedule(CRON_NORMAL, () => dispararCiclo('normal-10min'), { timezone: 'America/Sao_Paulo' });

console.log(SEM_AGENDAS
  ? '[agendas] DESLIGADAS (PULAR_CRON=1): o ciclo de envio, as notas do Full e o indice de rastreio nao rodam neste processo'
  : `[agendas] ativas: ciclo de envio (${CRON_CRITICO} e ${CRON_NORMAL}), notas do Full (${process.env.FBS_NF_CRON || '0 6,12,18,23 * * *'}) e indice de rastreio (${_prewarmLojas.join(', ')}: ao subir e a cada 25 min) — America/Sao_Paulo`);

// ── CRON FBS: busca as NF do Shopee Full de tempos em tempos e deixa o ZIP
// pronto (igual o cron do Magalu: 6h/12h/18h/23h). NÃO importa no Bling —
// isso é a extensão, quando a aba do Bling está aberta. Só mantém o ZIP fresco,
// pra quando o Diego abrir o Bling as notas já estarem baixadas. Configurável
// por env FBS_NF_CRON. Roda pra cada loja configurada que tenha Shopee Full.
const FBS_CRON = process.env.FBS_NF_CRON || '0 6,12,18,23 * * *';
// Quais lojas buscar no cron. 18/12/2026 (Codex A336): sem FBS_NF_LOJAS, a AMB (o padrão histórico) + toda loja DECLARADA
// com Full (<PREFIXO>_FBS=1) — antes a declaração existia e o agendador não a lia. Com a lista, ela manda, e quem ficou fora é
// dito no log (modules/fbs-lojas.js). Lido na hora de cada rodada: env nova vale no próximo reinício, como as outras.
const { lojasDoCron } = require('./modules/fbs-lojas');
const _fbsInicio = lojasDoCron();
try {
  if (!SEM_AGENDAS) cron.schedule(FBS_CRON, async () => {
    const { lojas: FBS_LOJAS } = lojasDoCron();
    for (const key of FBS_LOJAS) {
      try {
        const loja = getConfigLoja(key);
        const r = await fbsNf.rotina(loja, {});
        const n = r.novas ? (r.novas.saida + r.novas.entrada) : 0;
        /* 13/09: loja sem Shopee Full sai do log como INFORMAÇÃO, não como falha — só a AMB
           tem Full hoje, e o ruído das outras escondia problema de verdade. */
        if (r.sem_full) console.log(`[fbs-cron] ${key}: sem Shopee Full — ${r.motivo}`);
        /* 16/12/2026 (Codex A246): zero novas com falha na rodada NÃO é "0 nova(s)" — o log diz o que faltou */
        else if (r.alerta) console.error(`[fbs-cron] ${key}: ${r.alerta} (${n} nova(s); período ${r.periodo ? r.periodo.de + '..' + r.periodo.ate : '?'})`);
        else console.log(`[fbs-cron] ${key}: ${r.ok ? (n + ' nova(s)') : ('sem notas — ' + (r.motivo || ''))} (período ${r.periodo ? r.periodo.de + '..' + r.periodo.ate : '?'})`);
      } catch (e) { console.error(`[fbs-cron] ${key} falhou:`, e.message); }
      await new Promise(r => setTimeout(r, 3000)); // respiro entre lojas
    }
  }, { timezone: 'America/Sao_Paulo' });
  if (!SEM_AGENDAS) console.log(`[fbs-cron] Agendado: ${FBS_CRON} | lojas: ${_fbsInicio.lojas.join(', ') || '(nenhuma)'} (${_fbsInicio.origem === 'explicita' ? 'FBS_NF_LOJAS' : 'padrão + declaradas com Full'}) (America/Sao_Paulo)`);
  for (const f of _fbsInicio.fora) console.warn(`[fbs-cron] FORA da coleta do Full: ${f.loja} — ${f.motivo}`);
} catch (e) {
  console.error('[fbs-cron] nao consegui agendar:', e.message);
}

// ============================================================================
// DEVOLUCOES pela API OFICIAL (v2.7.0) — pro bloco vermelho do Devolucoes AMB.
// Busca a devolucao de um pedido e diz se JA foi entregue de volta e QUANDO.
// Endpoint oficial: /api/v2/returns/get_return_list + get_return_detail.
// Como o formato exato dos campos varia, a rota tenta os caminhos provaveis e,
// com &diag=1, devolve o JSON CRU da Shopee pra confirmarmos os campos reais.
// Auth: ?k=ADMIN_KEY ou INTERNAL_KEY.  /:loja resolvido pelo resolverLoja.
// ============================================================================
app.get('/:loja/devolucao', resolverLoja, async (req, res) => {
  const chave = String(req.headers['x-internal-key'] || req.query.k || '').trim();
  const okK = [process.env.INTERNAL_KEY, process.env.ADMIN_KEY].filter(Boolean).map(x => String(x).trim()).includes(chave);
  if (!okK) return res.status(401).json({ ok: false, erro: 'chave invalida (ADMIN_KEY ou INTERNAL_KEY deste servico)' });

  const orderSn = String(req.query.order_sn || req.query.sn || '').trim();
  const diag = String(req.query.diag || '') === '1';
  const dias = Math.min(parseInt(req.query.dias || '60', 10) || 60, 120);
  if (!orderSn && !req.query.listar) {
    return res.status(400).json({ ok: false, erro: 'faltou ?order_sn= (ou ?listar=1 pra so listar a janela)' });
  }

  const passos = [];
  const agora = Math.floor(Date.now() / 1000);

  // helper: extrai a lista de devolucoes de qualquer formato que a Shopee use
  const extrairLista = (data) => {
    const r = (data && data.response) || {};
    return r.return || r.return_list || r.list || (Array.isArray(r) ? r : []) || [];
  };

  try {
    // 1) LISTAR devolucoes — a Shopee LIMITA a janela a 15 DIAS por chamada.
    //    Varremos pra tras em fatias de 15d ate cobrir ?dias (default 60, max 120),
    //    juntando tudo. Mesmo padrao que o servico ja usa pros cancelados.
    const FATIA = 15 * 86400;
    let lista = [], listErro = null, cruPrimeira = null;
    let fim = agora;
    let fatias = 0;
    while (fim > agora - dias * 86400 && fatias < 9) {
      const ini = Math.max(agora - dias * 86400, fim - FATIA + 1);
      try {
        const rl = await shopee.shopeeApiCall(req.loja, '/api/v2/returns/get_return_list', 'GET', null,
          `page_no=0&page_size=100&create_time_from=${ini}&create_time_to=${fim}`);
        if (fatias === 0) cruPrimeira = rl.data;
        const parte = extrairLista(rl.data);
        if (Array.isArray(parte)) lista = lista.concat(parte);
        if (rl.data && rl.data.error && !listErro) listErro = rl.data.error + ' / ' + (rl.data.message || '');
        // (A267) so a 1a pagina de cada fatia e lida: fatia cortada = a lista NAO foi lida inteira (a devolucao pode estar no resto)
        if (!listErro && _consDev.listaCortada(rl.data, parte)) listErro = 'a lista veio cortada (mais de 100 devolucoes num trecho de 15 dias; so a 1a pagina e lida)';
      } catch (e) { if (!listErro) listErro = String(e.message || e).slice(0, 160); }
      fim = ini - 1;
      fatias++;
    }
    passos.push({ passo: 'get_return_list', fatias, itens: Array.isArray(lista) ? lista.length : 0, erro: listErro, cru: diag ? cruPrimeira : undefined });

    if (req.query.listar) {
      return res.json({ ok: !listErro && lista.length >= 0, loja: req.loja.key, janela_dias: dias, fatias,
        total: Array.isArray(lista) ? lista.length : 0, amostra: (lista || []).slice(0, 8), passos });
    }

    // 2) achar o return desse pedido na lista (por order_sn)
    //    28/12/2026 (Codex A272): a devolucao PEDIDA (?return_sn=) manda, e tem que ser desta venda; com varias e nenhuma pedida,
    //    a resposta e "ambigua" com a lista delas — a ordem da Shopee nao escolhe mais (modules/shopee-consulta-devolucao.js)
    const qual = _consDev.escolherDevolucao(lista, orderSn, req.query.return_sn);
    const deOutraVenda = (de) => res.status(409).json({ ok: false, erro: 'essa devolucao e de outra venda' + (de ? ' (' + de + ')' : ''), outra_venda: true, loja: req.loja.key, order_sn: orderSn, return_sn: String(req.query.return_sn || '').trim() || null, passos });
    if (qual.tipo === 'outra_venda') return deOutraVenda(qual.order_sn);
    if (qual.tipo === 'ambigua') return res.status(409).json({ ok: false, ambigua: true, erro: 'a venda tem ' + qual.opcoes.length + ' devolucoes — diga qual (return_sn)', loja: req.loja.key, order_sn: orderSn, return_sn: null, devolucoes: qual.opcoes, passos });
    const achado = qual.achado || null;
    const returnSn = qual.returnSn || null;
    passos.push({ passo: 'match_pedido', achou_na_lista: !!achado, return_sn: returnSn, outras: (qual.outras || []).length });

    // 3) DETALHE da devolucao — get_return_detail (traz status e datas)
    let detalhe = null, detErro = null, detCru = null;
    if (returnSn) {
      try {
        const rd = await shopee.shopeeApiCall(req.loja, '/api/v2/returns/get_return_detail', 'GET', null,
          `return_sn=${encodeURIComponent(returnSn)}`);
        detCru = rd.data;
        detalhe = (rd.data && rd.data.response) || null;
        if (rd.data && rd.data.error) detErro = rd.data.error + ' / ' + (rd.data.message || '');
      } catch (e) { detErro = String(e.message || e).slice(0, 160); }
      passos.push({ passo: 'get_return_detail', ok: !detErro, erro: detErro, cru: diag ? detCru : undefined });
    }

    // 23/12/2026 (Codex A267): lista ou detalhe RECUSADOS respondiam "ainda nao consta chegada" (ok: true). Sem a
    // resposta da Shopee nao da pra afirmar nem que chegou nem que nao chegou: indisponivel, com a etapa.
    const falhaCh = _consDev.falhaDaChegada({ listErro, achado, returnSn, detErro, detalhe });
    if (falhaCh) return res.status(502).json({ ok: false, indisponivel: true, etapa: falhaCh.etapa, erro: falhaCh.erro, loja: req.loja.key, order_sn: orderSn, return_sn: returnSn, passos });
    const dono = returnSn ? _consDev.donaDoDetalhe(detalhe, returnSn, orderSn, !!achado) : null;   // (A272)
    if (dono && dono.outraVenda) return deOutraVenda(detalhe.order_sn);
    if (dono) return res.status(502).json({ ok: false, indisponivel: true, etapa: 'get_return_detail', erro: 'Shopee get_return_detail: ' + dono.erro, loja: req.loja.key, order_sn: orderSn, return_sn: returnSn, passos });
    // a lista foi lida inteira e o pedido nao tem devolucao na janela: ausencia CONFERIDA (nao e "em transito")
    if (!achado && !returnSn) return res.json({ ok: true, encontrado: false, loja: req.loja.key, order_sn: orderSn, return_sn: null, chegou_no_estoque: false, chegou_em: null,
      dica: 'nenhuma devolucao deste pedido nos ultimos ' + dias + ' dias', passos });

    // 4) ENTREGUE NO ESTOQUE = reverse_logistics_status/logistics_status
    //    == LOGISTICS_DELIVERY_DONE (sinal confiavel do get_return_detail).
    const fonte = detalhe || achado || {};
    const status = fonte.status || fonte.return_status || null;
    const revStatus = fonte.reverse_logistics_status || fonte.logistics_status || null;
    const chegouNoEstoque = _consDev.estadoDizQueChegou(revStatus) ||   // (A273: o estado inteiro, nao um pedaco dele)
                            fonte.is_arrived_at_warehouse === 1;

    // 5) DATA FISICA da chegada — mora no rastreio reverso. O get_return_detail NAO traz o horario exato (traz create/update/due).
    //    28/12/2026 (Codex A273): so o evento TERMINAL da volta vale (falha, "saiu pra entrega", centro de distribuicao e a entrega ao
    //    comprador, nao), e a busca segue ate achar um — antes parava na 1a consulta que respondesse. A ordem: primeiro o rastreio DESTA
    //    devolucao (pelo return_sn; o nome do endpoint varia: o que nao existir responde erro e a busca segue), depois o do pedido
    //    (get_tracking_info existe e exige order_sn) — este so com UMA devolucao na venda: com duas nao da pra saber de qual e o evento.
    //    Com &diag=1 devolvemos o cru, pra conferir os campos de verdade.
    let chegouEm = null;
    if (returnSn && (chegouNoEstoque || req.query.forcar_tracking)) {
      const daDevolucao = `return_sn=${encodeURIComponent(returnSn)}`, doPedido = `order_sn=${encodeURIComponent(orderSn)}`;
      const candidatos = [
        { ep: '/api/v2/returns/get_reverse_tracking_info', q: daDevolucao, ligada: true },
        { ep: '/api/v2/returns/get_return_tracking_info', q: daDevolucao, ligada: true },
        { ep: '/api/v2/logistics/get_tracking_info', q: doPedido, ligada: false }
      ];
      const abertaEm = (detalhe && detalhe.create_time) || (achado && achado.create_time) || null;
      for (const { ep, q, ligada } of candidatos) {
        if (!ligada && (qual.outras || []).length) { passos.push({ passo: 'tracking_reverso', endpoint: ep, ok: false, erro: 'nao consultado: a venda tem mais de uma devolucao, e este rastreio e do pedido inteiro' }); continue; }
        try {
          const rt = await shopee.shopeeApiCall(req.loja, ep, 'GET', null, q);
          const erro = (rt.data && rt.data.error) ? (rt.data.error + ' / ' + (rt.data.message || '')) : null;
          if (!erro && rt.data && rt.data.response) {
            const quando = _consDev.horaDaChegada(rt.data.response, { ligada, returnSn, abertaEm });
            passos.push({ passo: 'tracking_reverso', endpoint: ep, query: q, ok: true, chegou_em: quando ? new Date(quando * 1000).toISOString() : null, cru: diag ? rt.data : undefined });
            if (quando) { chegouEm = new Date(quando * 1000).toISOString(); break; }
          } else {
            passos.push({ passo: 'tracking_reverso', endpoint: ep, query: q, ok: false, erro: erro || 'sem response', cru: diag ? rt.data : undefined });
          }
        } catch (e) {
          passos.push({ passo: 'tracking_reverso', endpoint: ep, query: q, ok: false, erro: String(e.message || e).slice(0, 120) });
        }
      }
    }

    return res.json({
      ok: true, loja: req.loja.key, order_sn: orderSn, return_sn: returnSn,
      status, reverse_logistics_status: revStatus,
      chegou_no_estoque: chegouNoEstoque,
      chegou_em: chegouEm,   // data FISICA da entrada no estoque (do tracking reverso)
      // datas de referencia do get_return_detail, caso o tracking nao dê a exata:
      aberto_em: fonte.create_time ? new Date(fonte.create_time * 1000).toISOString() : null,
      atualizado_em: fonte.update_time ? new Date(fonte.update_time * 1000).toISOString() : null,
      canal_reverso: fonte.reverse_logistics_channel_name || null,
      outras_devolucoes: (qual.outras || []).length ? qual.outras : undefined,   // (A272) as outras desta venda (ex.: a que o comprador cancelou)
      // (A272) achei esta, mas um trecho da lista nao foi lido: pode haver outra desta venda que eu nao vi
      aviso: listErro && !req.query.return_sn ? 'a lista de devolucoes nao foi lida inteira (' + String(listErro).slice(0, 120) + ') — pode haver outra devolucao desta venda' : undefined,
      dica: chegouNoEstoque
        ? (chegouEm ? null : 'chegou no estoque, mas a data exata nao veio do tracking — rode com &diag=1 pra ver o cru dos endpoints tentados')
        : 'ainda nao consta chegada no estoque (reverse_logistics_status != DELIVERY_DONE)',
      passos
    });
  } catch (e) {
    return res.status(200).json({ ok: false, loja: req.loja.key, order_sn: orderSn, erro: String(e.message || e).slice(0, 200), passos });
  }
});

app.listen(PORT, () => {
  console.log(`[server] shopee-nf-sync multi-loja rodando na porta ${PORT}`);
  console.log(`[server] SHOPEE_SYNC_BASE_URL: ${SHOPEE_BASE}`);
  console.log(`[server] Lojas configuradas: ${lojasConfiguradas().map(l => l.key).join(', ') || 'NENHUMA'}`);
});
