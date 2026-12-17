'use strict';
/* (Peça IGUAL à do Mover-Pedidos — lib/http/saida-sem-segredo.js. Os quatro serviços do dono carregam a mesma: conserto
   aqui vale lá, e vice-versa. Os exemplos do texto abaixo são do Mover; neste serviço o que a sonda de 17/12 achou foi o
   token da Shopee — que vai NA URL de toda chamada — saindo em 52 rotas e no log a cada erro de rede.) */
/* ────────────────────────────────────────────────────────────────────────�
   NENHUM SEGREDO SAI DO SERVIÇO (17/12/2026)

   O caso: o dono colou numa conversa o JSON de /magalu/nf-full/ext/estado e a ADMIN_KEY dele estava lá dentro — a rota
   devolvia a própria chave no link do ZIP. Era a SEGUNDA vez (a 1ª foi o link de acompanhamento, PR #399, 13/09). As
   palavras dele: "Tem q ajustar essas configuracoes pra NUNCA LIBERAR A SENHA ADMIN KEY em nenhum acesso, teste, sonda,
   etc" … "Jamais pode entregar a admin key ou outras senhas."

   Consertar rota por rota não segura a próxima: a sonda de 17/12 (o servidor de verdade, com sentinelas no lugar das
   senhas e a rede cortada) achou a mesma classe em mais lugares — tela que escrevia a chave nos links, rota de
   diagnóstico que devolvia o token do Bling, e mensagem de erro de rede que carrega a URL inteira (o node-fetch escreve
   "request to https://…&k=CHAVE failed"), que vai parar em rota de status e no log.

   Esta peça é a REDE: fica na SAÍDA do processo — o corpo e os cabeçalhos de toda resposta HTTP e tudo que vai pro log —
   e troca por asteriscos, do MESMO TAMANHO (o Content-Length já calculado continua valendo):
     1. o VALOR de toda variável de ambiente com nome de segredo (KEY, SECRET, TOKEN, PASS, SENHA, COOKIE, PRIVKEY), e a
        senha de cada usuário das listas nome:senha (USERS, USUARIOS, OPERADORES) — puro, em URL, em JSON e em HTML;
     2. o que estiver guardado nos arquivos de token do disco (lidos a cada minuto) e o que alguém registrar;
     3. o valor de access_token / refresh_token / client_secret onde quer que apareça (URL, JSON, HTML, objeto no log);
     4. "Bearer …" e "Basic …", e chave privada em PEM;
     5. na RESPOSTA, a chave que a própria requisição trouxe (?k=, ?key= e os cabeçalhos de chave: x-admin-key,
        x-internal-key, x-token-leitura, x-api-key, x-ritmo-key, x-toolbox-key, x-mm-key, x-admin-token): não volta, seja
        ela qual for.

   SEM ORÁCULO (Codex, 17/12, no PR da Expedição). A resposta é vista por quem pediu — e quem pede escolhe parte do que
   volta (o 404 repete o caminho; rota de erro repete parâmetro). Se a rede cobrisse na resposta "o que é segredo", bastava
   mandar um palpite e ver se voltou com asterisco: a 1ª versão cobria até o COMEÇO de uma chave depois de `?k=`, e dava
   pra descobrir a chave letra por letra. Por isso, na RESPOSTA:
   - o que depende do VALOR do segredo (itens 1 e 2) só vale pra valor de 16+ caracteres — confirmar um palpite desses
     exige já ter o valor inteiro; senha de usuário (curta, escolhida por gente, e com freio no login) fica de fora;
   - o resto não olha segredo nenhum: os itens 3 e 4 olham a FORMA, e o item 5 olha de onde veio (cobre igual a chave
     certa, a errada e o palpite);
   - não existe mais cobertura de "começo de chave". A chave cortada nascia na mensagem de erro de rede fatiada: agora a
     mensagem do node-fetch é limpa quando NASCE (o valor de ?k=, key=, token=… vira ***, pelo NOME do parâmetro), e o
     que se corta depois já não tem chave.
   No LOG, que só o dono vê, vale tudo: 8+ caracteres e as senhas de usuário.

   O que ela NÃO faz, de propósito:
   - não mexe em valor curto ou sem letra (menos de 8 caracteres, só número): trocaria número de pedido e data em
     resposta legítima — "número errado é pior que número ausente". A variável fraca, e a que é curta demais pra
     resposta (8 a 15), são ditas PELO NOME no boot;
   - não mexe no que não achou: sem segredo no pedaço, os argumentos passam INTACTOS pra resposta original;
   - nunca derruba a resposta: qualquer erro aqui dentro deixa o pedaço passar como veio (e conta a falha);
   - o segredo partido entre dois pedaços de uma resposta em fluxo não é visto (cada pedaço é olhado sozinho).

   A rota que ENTREGA token de propósito (/interno/token, pro Devoluções, com a chave dedicada no header) pede a
   liberação dela — `liberarTokens(res)` — e mesmo assim os valores do item 1 não passam.

   Desligar numa emergência, sem deploy: SEGREDOS_SAIDA=desligado no Render.
   A rede não dispensa o conserto da fonte: quando ela pega alguma coisa numa resposta, avisa no log QUAL rota e QUAL
   variável (o nome, nunca o valor) — é o rastro pra consertar onde nasceu. */

const fs = require('fs');
const path = require('path');

const ASTERISCO = 0x2a;
const TAM_MIN = 8;
const TAM_RESPOSTA = 16;   /* na RESPOSTA, o valor do segredo só é procurado se tiver 16+ caracteres (ver SEM ORÁCULO) */
const RE_NOME_SEGREDO = /(KEY|SECRET|TOKEN|SENHA|PASSWORD|PASSWD|(^|_)PASS(_|$)|COOKIE|PRIVKEY|APIKEY)/;
/* parecem, mas não são: caminho, endereço, prazo, o NOME de outra variável (…_VAR), e os identificadores PÚBLICOS (client id,
   app key do TikTok, id do parceiro) */
const RE_NOME_NAO_E = /(_FILE$|_ARQ$|_DIR$|_PATH$|_URL$|_HOST$|_PORT$|_TTL|_MS$|_SEG$|_MIN$|_DIAS$|_HEADER$|_VAR$|VENCE|_KEY_ID$|APP_KEY$|PARTNER_ID|CLIENT_ID|LOJA_KEY$|^TOKEN_POLITICA_|TIMEOUT|^npm_|^NODE_)/;
const RE_NOME_LISTA = /(USERS|USUARIOS|OPERADORES)(_[A-Z0-9]+)?$/;
const RE_CAMPO_DE_ARQUIVO = /(token|secret|cookie|senha|password|cipher)$/i;

const estado = {
  instalado: false, desligado: false,
  fixos: new Map(),        /* valor → rótulo (o NOME da variável) */
  moveis: new Map(),       /* valor → rótulo (arquivo de token, registro) — os mais novos por último */
  daResposta: new Set(),   /* os valores que também são procurados na RESPOSTA (16+, e não é senha de usuário) */
  fracas: new Set(),       /* nomes de variável com valor que não dá pra proteger */
  curtas: new Set(),       /* nomes de variável com valor de 8 a 15: coberto no log, não na resposta */
  compilado: null, sujo: true,
  pastas: [], arquivosVistos: 0,
  contagem: { respostas: 0, log: 0, falhas: 0 },
  avisados: new Map(), minutoDosAvisos: 0, avisosNoMinuto: 0,
  escreverLog: null,
};
const MAX_MOVEIS = 600;

/* forte = dá pra trocar na saída sem risco de acertar dado legítimo: 8+ caracteres, com letra, e (16+ ou duas classes) */
function forte(v) {
  if (typeof v !== 'string') return false;
  const s = v.trim();
  if (s.length < TAM_MIN || !/[A-Za-z]/.test(s)) return false;
  if (s.length >= 16) return true;
  let classes = 0;
  if (/[a-z]/.test(s)) classes++;
  if (/[A-Z]/.test(s)) classes++;
  if (/[0-9]/.test(s)) classes++;
  if (/[^A-Za-z0-9]/.test(s)) classes++;
  return classes >= 2;
}
function ehNomeDeSegredo(nome) { return RE_NOME_SEGREDO.test(nome) && !RE_NOME_NAO_E.test(nome); }

function escaparHtml(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
/* as formas em que o mesmo valor aparece numa saída: puro, em URL, dentro de JSON, dentro de HTML */
function formasDe(v) {
  const f = new Set([v]);
  try { f.add(encodeURIComponent(v)); } catch (e) { /* valor que não codifica: fica só o puro */ }
  try { f.add(JSON.stringify(v).slice(1, -1)); } catch (e) { /* idem */ }
  f.add(escaparHtml(v));
  return [...f].filter((x) => x.length >= TAM_MIN);
}

/* `soNoLog`: senha de usuário — nunca é procurada na resposta, tenha o tamanho que tiver */
function guardar(mapa, valor, rotulo, soNoLog) {
  const v = String(valor == null ? '' : valor).trim();
  if (!forte(v)) return false;
  if (!soNoLog && v.length >= TAM_RESPOSTA && !estado.daResposta.has(v)) { estado.daResposta.add(v); estado.sujo = true; }
  if (estado.fixos.has(v) || mapa.get(v) === rotulo) return true;
  mapa.delete(v); mapa.set(v, rotulo);
  estado.sujo = true;
  return true;
}

function lerAmbiente(env) {
  const amb = env || process.env;
  for (const nome of Object.keys(amb)) {
    const valor = amb[nome];
    if (typeof valor !== 'string' || !valor) continue;
    if (RE_NOME_LISTA.test(nome)) {
      /* nome:senha,nome2:senha2 — a senha é o que vem depois do PRIMEIRO dois-pontos de cada entrada */
      for (const par of valor.split(/[,;]/)) {
        const i = par.indexOf(':');
        if (i > 0) guardar(estado.fixos, par.slice(i + 1), nome, true);
      }
      continue;
    }
    if (!ehNomeDeSegredo(nome)) continue;
    if (guardar(estado.fixos, valor, nome)) {
      estado.fracas.delete(nome);
      if (valor.trim().length < TAM_RESPOSTA) estado.curtas.add(nome); else estado.curtas.delete(nome);
    } else if (/[A-Za-z]/.test(valor) && !/^(true|false|sim|nao|não|on|off|auto|ligado|desligado)$/i.test(valor.trim())) { estado.fracas.add(nome); estado.curtas.delete(nome); }
    /* chave privada colada com \n escrito: a forma com a quebra de verdade também é ela */
    if (valor.indexOf('\\n') >= 0) guardar(estado.fixos, valor.replace(/\\n/g, '\n'), nome);
  }
}

/* registra um valor que nasceu depois do boot (token renovado, por exemplo). O rótulo é o que aparece no aviso. */
function registrar(valor, rotulo) {
  const ok = guardar(estado.moveis, valor, rotulo || 'valor registrado');
  while (estado.moveis.size > MAX_MOVEIS) {
    const velho = estado.moveis.keys().next().value;
    estado.moveis.delete(velho);
    if (!estado.fixos.has(velho)) estado.daResposta.delete(velho);
  }
  return ok;
}

/* ── arquivos de token do disco ─────────────────────────────────────────── */
function colherDoObjeto(obj, rotulo, fundo) {
  if (!obj || typeof obj !== 'object' || fundo > 4) return;
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (typeof v === 'string') { if (RE_CAMPO_DE_ARQUIVO.test(k)) registrar(v, rotulo + ' › ' + k); }
    else if (v && typeof v === 'object') colherDoObjeto(v, rotulo, fundo + 1);
  }
}
function lerArquivoDeToken(arq) {
  try {
    const st = fs.statSync(arq);
    if (!st.isFile() || st.size > 262144) return;
    colherDoObjeto(JSON.parse(fs.readFileSync(arq, 'utf8')), path.basename(path.dirname(arq)) + '/' + path.basename(arq), 0);
    estado.arquivosVistos++;
  } catch (e) { /* arquivo sumiu, cortado ou não é JSON: na próxima volta */ }
}
function varrerPastas() {
  estado.arquivosVistos = 0;
  for (const p of estado.pastas) {
    const nome = p.nome || /(token|cookie)/i;
    const andar = (dir, fundo) => {
      let itens = [];
      try { itens = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
      for (const it of itens) {
        const cheio = path.join(dir, it.name);
        if (it.isDirectory()) { if (fundo < (p.fundo == null ? 1 : p.fundo)) andar(cheio, fundo + 1); }
        else if (/\.json$/i.test(it.name) && nome.test(it.name)) lerArquivoDeToken(cheio);
      }
    };
    andar(p.pasta, 0);
  }
}

/* ── o buscador: um mapa dos 2 primeiros bytes de cada forma, pra olhar megabytes sem pesar ──────────────── */
function compilarDe(mapas, soDaResposta) {
  const mapa = new Uint8Array(65536);
  const porPrefixo = new Map();
  const todas = [];
  for (const m of mapas) for (const [valor, rotulo] of m) {
    if (soDaResposta && !estado.daResposta.has(valor)) continue;
    for (const f of formasDe(valor)) todas.push({ b: Buffer.from(f, 'utf8'), rotulo });
  }
  todas.sort((a, b) => b.b.length - a.b.length);   /* a mais comprida primeiro: uma senha que começa com outra */
  for (const t of todas) {
    const chave = (t.b[0] << 8) | t.b[1];
    mapa[chave] = 1;
    if (!porPrefixo.has(chave)) porPrefixo.set(chave, []);
    porPrefixo.get(chave).push(t);
  }
  return { mapa, porPrefixo, total: todas.length };
}
/* três buscadores: o do LOG (tudo), o da RESPOSTA (só os valores de 16+ — ver SEM ORÁCULO) e o da resposta que entrega
   token de propósito (só os valores de variável) */
const MODOS = { log: 1, resposta: 1, respostaComToken: 1 };
function compilar() {
  estado.compilado = {
    log: compilarDe([estado.fixos, estado.moveis], false),
    resposta: compilarDe([estado.fixos, estado.moveis], true),
    respostaComToken: compilarDe([estado.fixos], true),
  };
  estado.sujo = false;
  return estado.compilado;
}

const MARCAS_DE_CAMPO = ['_token', 'client_secret', 'Bearer ', 'Basic ', 'PRIVATE KEY'].map((s) => Buffer.from(s));
const C = '(?:access_token|refresh_token|client_secret)';
const REGRAS = [
  { nome: 'campo de token em URL', re: new RegExp('(' + C + '=)([^&\\s"\'<>\\\\)]{1,})', 'g'), grupo: 2, token: true },
  { nome: 'campo de token em JSON', re: new RegExp('("' + C + '"\\s*:\\s*")((?:[^"\\\\]|\\\\.){6,})(")', 'g'), grupo: 2, token: true },
  { nome: 'campo de token em HTML', re: new RegExp('(&quot;' + C + '&quot;\\s*:\\s*&quot;)((?:(?!&quot;)[^<]){6,})(&quot;)', 'g'), grupo: 2, token: true },
  { nome: 'campo de token em objeto', re: new RegExp('(\\b' + C + '[\'"]?\\s*:\\s*[\'"`])([^\'"`]{6,})([\'"`])', 'g'), grupo: 2, token: true },
  { nome: 'Bearer', re: /(\bBearer\s+)([A-Za-z0-9._~+\/=-]{16,})/g, grupo: 2, token: true },
  { nome: 'Basic', re: /(\bBasic\s+)([A-Za-z0-9+\/=]{16,})/g, grupo: 2, token: true },
  { nome: 'chave privada', re: /(-----BEGIN [A-Z ]*PRIVATE KEY-----)([\s\S]{16,}?)(-----END [A-Z ]*PRIVATE KEY-----)/g, grupo: 2, token: false },
];

/* devolve os trechos [início, fim, rótulo] a cobrir num Buffer. `modo`: 'log', 'resposta' ou 'respostaComToken' (a
   resposta que entrega token de propósito); `soValores` = conteúdo binário (ZIP, PDF, imagem): só o valor exato entra,
   as regras de campo não leem binário; `daRequisicao` = as formas da chave que a própria requisição trouxe. */
function trechosDe(buf, modo, soValores, daRequisicao) {
  const qual = MODOS[modo] ? modo : 'log';
  const semTokens = qual === 'respostaComToken';
  const comp = ((estado.sujo || !estado.compilado) ? compilar() : estado.compilado)[qual];
  const achados = [];
  const n = buf.length;
  if (comp.total && n >= TAM_MIN) {
    const mapa = comp.mapa;
    for (let i = 0; i < n - 1; i++) {
      const chave = (buf[i] << 8) | buf[i + 1];
      if (!mapa[chave]) continue;
      const lista = comp.porPrefixo.get(chave);
      for (let j = 0; j < lista.length; j++) {
        const f = lista[j].b;
        if (i + f.length <= n && buf.compare(f, 0, f.length, i, i + f.length) === 0) {
          achados.push([i, i + f.length, lista[j].rotulo]);
          i += f.length - 1;
          break;
        }
      }
    }
  }
  if (daRequisicao) {
    for (const f of daRequisicao) {
      let i = 0;
      while ((i = buf.indexOf(f, i)) >= 0) {
        const fim = i + f.length;
        /* o que a busca de cima já cobriu (e nomeou) não entra de novo no aviso */
        if (!achados.some((a) => a[0] <= i && a[1] >= fim)) achados.push([i, fim, 'a chave que veio na requisição']);
        i = fim;
      }
    }
  }
  let temMarca = false;
  for (let m = 0; !soValores && m < MARCAS_DE_CAMPO.length && !temMarca; m++) temMarca = buf.indexOf(MARCAS_DE_CAMPO[m]) >= 0;
  if (temMarca) {
    const s = buf.toString('latin1');   /* 1 caractere = 1 byte: a posição no texto é a posição no Buffer */
    for (const r of REGRAS) {
      if (semTokens && r.token) continue;
      r.re.lastIndex = 0;
      let m;
      while ((m = r.re.exec(s))) {
        const ini = m.index + m[1].length;
        achados.push([ini, ini + m[r.grupo].length, r.nome]);
        if (m.index === r.re.lastIndex) r.re.lastIndex++;
      }
    }
  }
  return achados;
}

/* cobre os trechos numa CÓPIA (quem mandou o Buffer pode guardá-lo). Sem trecho: devolve null — nada a trocar. */
function cobrir(buf, modo, soValores, daRequisicao) {
  const trechos = trechosDe(buf, modo, soValores, daRequisicao);
  if (!trechos.length) return null;
  const copia = Buffer.from(buf);
  const rotulos = new Set();
  for (const [ini, fim, rot] of trechos) { copia.fill(ASTERISCO, ini, fim); rotulos.add(rot); }
  return { buf: copia, rotulos: [...rotulos] };
}

/* `modo`: 'log' (o padrão: tudo que é conhecido) ou 'resposta' (o que uma resposta HTTP cobriria) */
function mascararBuffer(buf, modo) { if (estado.desligado) return buf; const r = cobrir(buf, modo || 'log'); return r ? r.buf : buf; }
function mascararTexto(texto, modo) {
  if (estado.desligado || typeof texto !== 'string' || texto.length < TAM_MIN) return texto;
  const r = cobrir(Buffer.from(texto, 'utf8'), modo || 'log');
  return r ? r.buf.toString('utf8') : texto;
}

/* ── a resposta HTTP ────────────────────────────────────────────────────── */
const MARCA = Symbol('saida-sem-segredo');
const RE_BINARIO = /^(image|audio|video|font)\/|^application\/(zip|pdf|gzip|octet-stream|x-zip-compressed|x-7z-compressed|vnd\.openxmlformats|vnd\.ms-excel|msword)/i;

const MAX_AVISOS_POR_MINUTO = 30;   /* o caminho da requisição entra no aviso, e quem pede escolhe o caminho: o log não vira alvo */
function avisar(st, rotulos) {
  estado.contagem.respostas++;
  const chave = st.rota + ' ‹ ' + rotulos.join(', ');
  const agora = Date.now();
  if ((estado.avisados.get(chave) || 0) > agora - 3600000) return;
  const minuto = Math.floor(agora / 60000);
  if (estado.minutoDosAvisos !== minuto) { estado.minutoDosAvisos = minuto; estado.avisosNoMinuto = 0; }
  if (++estado.avisosNoMinuto > MAX_AVISOS_POR_MINUTO) return;
  estado.avisados.set(chave, agora);
  if (estado.avisados.size > 500) estado.avisados.clear();
  let linha = '[segredos] ⚠ ' + st.rota + ' ia devolver ' + rotulos.join(', ') + ' — troquei por asteriscos. Conserte a origem: resposta não leva segredo.\n';
  try {
    /* o aviso vai pelo escritor CRU do log (não conta como troca, não entra em laço) — então é coberto aqui: o caminho da
       requisição pode ser, ele mesmo, uma chave colada no lugar errado */
    const r = cobrir(Buffer.from(linha, 'utf8'), 'log');
    if (r) linha = r.buf.toString('utf8');
    (estado.escreverLog || process.stderr.write.bind(process.stderr))(linha);
  } catch (e) { /* sem log: a resposta segue */ }
}

function notarCabecalho(st, nome, valor) {
  const n = String(nome || '').toLowerCase();
  if (n === 'content-type') st.binario = RE_BINARIO.test(String(valor || ''));
  else if (n === 'content-encoding') st.codificada = !!valor && String(valor).toLowerCase() !== 'identity';
}
function valorDeCabecalho(st, valor) {
  if (typeof valor === 'string') {
    const r = cobrir(Buffer.from(valor, 'utf8'), st.semTokens ? 'respostaComToken' : 'resposta', false, st.daRequisicao);
    if (!r) return valor;
    avisar(st, r.rotulos.map((x) => x + ' (no cabeçalho)'));
    return r.buf.toString('utf8');
  }
  if (Array.isArray(valor)) return valor.map((v) => valorDeCabecalho(st, v));
  return valor;
}
function pedaco(st, chunk, enc) {
  if (st.codificada || chunk == null || chunk.length === 0) return null;   /* comprimida: não dá pra ler por dentro */
  let buf;
  if (typeof chunk === 'string') buf = Buffer.from(chunk, typeof enc === 'string' ? enc : 'utf8');
  else if (Buffer.isBuffer(chunk)) buf = chunk;
  else if (chunk instanceof Uint8Array) buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  else return null;
  const r = cobrir(buf, st.semTokens ? 'respostaComToken' : 'resposta', st.binario, st.daRequisicao);
  if (!r) return null;
  avisar(st, r.rotulos);
  return r.buf;
}

/* A CHAVE QUE A REQUISIÇÃO TROUXE não volta na resposta (o item 5 do cabeçalho): foi assim que a ADMIN_KEY do dono foi
   parar no JSON — a rota repetia o `?k=` de quem chamou dentro de um link. Não olha se a chave é a certa: cobre do mesmo
   jeito a certa, a errada e o palpite (sem oráculo). Só os lugares que são SEMPRE chave nestes serviços; o token de
   sessão (Authorization, cookie) fica de fora — tela que devolve a própria sessão continua funcionando. */
const RE_PARAMETRO_DE_CHAVE = /^(k|key)$/i;
const CABECALHOS_DE_CHAVE = ['x-admin-key', 'x-internal-key', 'x-token-leitura', 'x-api-key', 'x-ritmo-key', 'x-toolbox-key', 'x-mm-key', 'x-admin-token'];
/* requisição de verdade traz UMA chave. O teto existe porque cada chave é procurada em cada pedaço da resposta: sem ele,
   uma URL com mil `k=` faria o servidor varrer mil vezes uma resposta grande */
const MAX_CHAVES_DA_REQUISICAO = 4;
function chavesDaRequisicao(req) {
  const valores = new Set();
  const cab = (req && req.headers) || {};
  for (const nome of CABECALHOS_DE_CHAVE) if (typeof cab[nome] === 'string' && valores.size < MAX_CHAVES_DA_REQUISICAO) valores.add(cab[nome].trim());
  const url = String((req && (req.originalUrl || req.url)) || '');
  const q = url.indexOf('?');
  if (q >= 0) {
    let vistas = 0;
    for (const par of url.slice(q + 1).split('#')[0].split('&')) {
      const i = par.indexOf('=');
      if (i <= 0) continue;
      let nome = par.slice(0, i);
      try { nome = decodeURIComponent(nome); } catch (e) { /* nome mal codificado: vale como veio */ }
      if (!RE_PARAMETRO_DE_CHAVE.test(nome)) continue;
      if (++vistas > MAX_CHAVES_DA_REQUISICAO) break;
      const cru = par.slice(i + 1);
      valores.add(cru);
      try { valores.add(decodeURIComponent(cru)); } catch (e) { /* valor mal codificado: fica só o cru */ }
      try { valores.add(decodeURIComponent(cru.replace(/\+/g, ' '))); } catch (e) { /* idem */ }
    }
  }
  const formas = new Set();
  for (const v of valores) if (forte(v)) for (const f of formasDe(v)) formas.add(f);
  if (!formas.size) return null;
  return [...formas].map((f) => Buffer.from(f, 'utf8')).sort((a, b) => b.length - a.length);
}

function protegerResposta(res, req) {
  if (estado.desligado || !res || res[MARCA]) return res;
  let rota = '?';
  try { rota = (req && req.method ? req.method + ' ' : '') + String((req && (req.originalUrl || req.url)) || '').split('?')[0]; } catch (e) { /* sem rota no aviso */ }
  const st = { rota, binario: false, codificada: false, semTokens: false, daRequisicao: null };
  try { st.daRequisicao = chavesDaRequisicao(req); } catch (e) { estado.contagem.falhas++; }
  res[MARCA] = st;
  const _setHeader = res.setHeader, _writeHead = res.writeHead, _write = res.write, _end = res.end;

  res.setHeader = function (nome, valor) {
    try { notarCabecalho(st, nome, valor); valor = valorDeCabecalho(st, valor); } catch (e) { estado.contagem.falhas++; }
    return _setHeader.call(this, nome, valor);
  };
  res.writeHead = function () {
    const args = Array.prototype.slice.call(arguments);
    try {
      for (let i = 1; i < args.length; i++) {
        const h = args[i];
        if (Array.isArray(h)) {
          if (h.length && Array.isArray(h[0])) args[i] = h.map((par) => { notarCabecalho(st, par[0], par[1]); return [par[0], valorDeCabecalho(st, par[1])]; });
          else { const novo = h.slice(); for (let k = 0; k + 1 < novo.length; k += 2) { notarCabecalho(st, novo[k], novo[k + 1]); novo[k + 1] = valorDeCabecalho(st, novo[k + 1]); } args[i] = novo; }
        } else if (h && typeof h === 'object') {
          const novo = {};
          for (const k of Object.keys(h)) { notarCabecalho(st, k, h[k]); novo[k] = valorDeCabecalho(st, h[k]); }
          args[i] = novo;
        }
      }
    } catch (e) { estado.contagem.falhas++; return _writeHead.apply(this, arguments); }
    return _writeHead.apply(this, args);
  };
  /* a resposta que teve algo coberto não leva a impressão digital do conteúdo ORIGINAL: o ETag (o Express calcula um do
     corpo antes de mandar) e o Content-MD5 são um resumo do texto com o segredo dentro — dava pra testar palpites contra
     ele, fora do servidor */
  const semResumoDoOriginal = (r) => { try { if (!r.headersSent && typeof r.removeHeader === 'function') { r.removeHeader('ETag'); r.removeHeader('Content-MD5'); } } catch (e) { estado.contagem.falhas++; } };
  res.write = function (chunk, enc, cb) {
    let novo = null;
    try { novo = pedaco(st, chunk, enc); } catch (e) { estado.contagem.falhas++; }
    if (!novo) return _write.apply(this, arguments);
    semResumoDoOriginal(this);
    return typeof enc === 'function' ? _write.call(this, novo, enc) : _write.call(this, novo, cb);
  };
  res.end = function (chunk, enc, cb) {
    if (typeof chunk === 'function' || chunk == null) return _end.apply(this, arguments);
    let novo = null;
    try { novo = pedaco(st, chunk, enc); } catch (e) { estado.contagem.falhas++; }
    if (!novo) return _end.apply(this, arguments);
    semResumoDoOriginal(this);
    return typeof enc === 'function' ? _end.call(this, novo, enc) : _end.call(this, novo, cb);
  };
  return res;
}

/* a rota que ENTREGA token de propósito (/interno/token): o token do disco e os campos de token passam; o valor de
   variável (a ADMIN_KEY, o client secret…) continua não passando. */
function liberarTokens(res) { if (res && res[MARCA]) res[MARCA].semTokens = true; return res; }

/* ── o log ──────────────────────────────────────────────────────────────── */
function protegerLog(fluxo) {
  if (!fluxo || typeof fluxo.write !== 'function' || fluxo[MARCA]) return null;
  const original = fluxo.write;
  fluxo[MARCA] = true;
  fluxo.write = function (chunk, enc, cb) {
    try {
      if (!estado.desligado && chunk != null && chunk.length) {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk, typeof enc === 'string' ? enc : 'utf8') : (Buffer.isBuffer(chunk) ? chunk : null);
        const r = buf ? cobrir(buf, 'log') : null;
        if (r) {
          estado.contagem.log++;
          return typeof enc === 'function' ? original.call(this, r.buf, enc) : original.call(this, r.buf, cb);
        }
      }
    } catch (e) { estado.contagem.falhas++; }
    return original.apply(this, arguments);
  };
  return original.bind(fluxo);
}

/* ── a mensagem de erro de rede, limpa ao NASCER ─────────────────────────
   O node-fetch escreve a URL inteira na mensagem do erro ("request to https://…&k=CHAVE failed", "invalid json response
   body at https://…?token=…"), e quem trata o erro costuma fatiar o texto (`.slice(0, 120)`) antes de responder ou
   logar — sobrava o COMEÇO da chave, que busca nenhuma reconhece sem virar oráculo. Aqui a mensagem já nasce sem o valor
   dos parâmetros que são chave (pelo NOME do parâmetro, seja o valor qual for) e sem os valores conhecidos de 16+.
   Todo erro do node-fetch é um FetchError, e o construtor dele faz `this.message = …`: é esse o ponto único. */
const RE_CHAVE_EM_URL = /([?&;](?:k|key|chave|token|apikey|api_key|access_token|refresh_token|client_secret|partner_key|sign|senha|password|secret)=)[^&\s"'<>)]+/gi;
function limparMensagemDeRede(mensagem) {
  if (estado.desligado || typeof mensagem !== 'string' || mensagem.length < TAM_MIN) return mensagem;
  const s = mensagem.replace(RE_CHAVE_EM_URL, '$1***');
  const r = cobrir(Buffer.from(s, 'utf8'), 'resposta');
  return r ? r.buf.toString('utf8') : s;
}
function protegerErroDeRede(FetchError) {
  const proto = FetchError && FetchError.prototype;
  if (!proto || Object.prototype.hasOwnProperty.call(proto, MARCA)) return false;
  Object.defineProperty(proto, MARCA, { value: true });
  Object.defineProperty(proto, 'message', {
    configurable: true, enumerable: false,
    get() { return ''; },
    set(valor) {
      let limpa = valor;
      try { limpa = limparMensagemDeRede(valor); } catch (e) { estado.contagem.falhas++; }
      /* a mensagem volta a ser uma propriedade comum do erro (como o node-fetch a cria): quem lê, troca ou serializa
         o erro não percebe diferença */
      Object.defineProperty(this, 'message', { value: limpa, writable: true, configurable: true, enumerable: true });
    },
  });
  return true;
}

/* instalar({ pastasDeToken: [{ pasta, fundo, nome }], env, semLog, aoAvisar }) — uma vez, no começo do processo.
   pastasDeToken: onde moram os arquivos de token (.json com "token" ou "cookie" no nome), relidos a cada minuto.
   semLog / aoAvisar: só pros testes (não mexer no stdout de quem testa; receber o aviso em vez de escrevê-lo). */
function instalar(opcoes) {
  const o = opcoes || {};
  const amb = o.env || process.env;
  estado.desligado = /^(desligado|0|nao|não|off)$/i.test(String(amb.SEGREDOS_SAIDA || '').trim());
  if (estado.instalado) return resumo();
  estado.instalado = true;
  estado.pastas = (o.pastasDeToken || []).filter((p) => p && p.pasta);
  lerAmbiente(amb);
  if (estado.desligado) { console.warn('[segredos] ⚠ a proteção da saída está DESLIGADA (SEGREDOS_SAIDA) — resposta e log saem como estão'); return resumo(); }
  varrerPastas();
  try { protegerErroDeRede(require('node-fetch').FetchError); } catch (e) { /* serviço sem node-fetch: não há essa mensagem */ }
  if (!o.semLog) {
    const cru = protegerLog(process.stderr);
    protegerLog(process.stdout);
    estado.escreverLog = cru;
  }
  if (typeof o.aoAvisar === 'function') estado.escreverLog = o.aoAvisar;
  const volta = setInterval(() => { try { lerAmbiente(amb); varrerPastas(); } catch (e) { estado.contagem.falhas++; } }, o.intervaloMs || 60000);
  if (volta.unref) volta.unref();
  const r = resumo();
  console.log('[segredos] saída protegida: ' + r.valores + ' valor(es) de variável e ' + r.de_arquivo + ' de arquivo de token (' + r.arquivos + ' arquivo(s)) não saem em resposta nem em log');
  if (r.fracas.length) console.warn('[segredos] ⚠ curto ou simples demais pra proteger na saída (troque por uma chave de 20+ caracteres, com letras e números): ' + r.fracas.join(', '));
  if (r.curtas.length) console.warn('[segredos] ⚠ com menos de ' + TAM_RESPOSTA + ' caracteres — coberto no log, mas não em resposta (troque por uma chave de 20+ caracteres): ' + r.curtas.join(', '));
  return r;
}

function resumo() {
  return { ativo: estado.instalado && !estado.desligado, valores: estado.fixos.size, de_arquivo: estado.moveis.size, arquivos: estado.arquivosVistos, fracas: [...estado.fracas].sort(), curtas: [...estado.curtas].sort(), mascaradas: Object.assign({}, estado.contagem) };
}

/* só pros testes: volta ao zero (o processo de produção instala uma vez e nunca desfaz) */
function _zerar() {
  estado.instalado = false; estado.desligado = false; estado.fixos.clear(); estado.moveis.clear(); estado.fracas.clear(); estado.curtas.clear(); estado.daResposta.clear();
  estado.compilado = null; estado.sujo = true; estado.pastas = []; estado.arquivosVistos = 0; estado.avisados.clear();
  estado.contagem = { respostas: 0, log: 0, falhas: 0 }; estado.escreverLog = null; estado.minutoDosAvisos = 0; estado.avisosNoMinuto = 0;
}

module.exports = { instalar, protegerResposta, liberarTokens, registrar, mascararTexto, mascararBuffer, limparMensagemDeRede, protegerErroDeRede, resumo, forte, ehNomeDeSegredo, lerAmbiente, varrerPastas, _zerar };
