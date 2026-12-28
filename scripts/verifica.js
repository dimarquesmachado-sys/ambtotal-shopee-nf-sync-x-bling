#!/usr/bin/env node
'use strict';
/* Bateria pré-push do shopee-nf-sync — nasceu em 10/09/2026, no dia em que um patch
   declarou `opts` numa função e o usou em outra: o node --check passa (sintaxe ok),
   os 2 testes unitários passam (não exercitam o fluxo), e produção quebrou no cron.
   O que teria pego: análise de VARIÁVEL NÃO DECLARADA (no-undef) + boot real.
   Rode SEMPRE antes de push: node scripts/verifica.js  →  ✅ PODE SUBIR | ❌ NAO SUBIR

   28/12/2026 (auditoria do Codex, ficha A284 "O verificador pode aprovar sem executar o analisador de variáveis"): a etapa 2 jogava fora o
   código de saída do eslint e procurava palavras no texto dele: um "npm error" passava como etapa boa. Agora só é boa a execução que saiu
   com 0 E disse que leu cada arquivo; a versão do eslint é fixa; e a pasta de testes vazia não aprova. Provado em test/verificador.test.js. */
const { execSync, spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const RAIZ = path.join(__dirname, '..');
let problemas = 0;
const ok = (m) => console.log('  ✓ ' + m);
const ruim = (m) => { problemas++; console.log('  ✗ ' + m); };

/* a versão fica fixa aqui (e não no package.json: o Render instalaria o analisador junto do serviço, sem usar) */
const ESLINT = 'eslint@9.39.5';
const GLOBAIS = ['require', 'module', 'process', 'console', '__dirname', 'Buffer', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'URLSearchParams', 'URL', 'fetch', 'AbortController', 'AbortSignal', 'structuredClone', 'queueMicrotask', 'setImmediate'];

function analisarVariaveis(js, comando = ['npx', '--yes', ESLINT]) {
  /* Codex #12: config em TMPDIR sempre regravada (não suja o checkout nem congela versão velha via existsSync). */
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'verifica-lint-')), cfg = path.join(pasta, 'no-undef.mjs');
  const globals = Object.assign(Object.fromEntries(GLOBAIS.map((g) => [g, 'readonly'])), { exports: 'writable' });
  fs.writeFileSync(cfg, 'export default ' + JSON.stringify([{ files: ['**/*.js'], languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals }, rules: { 'no-undef': 'error' } }]) + ';\n');
  try {
    /* Codex #12: cobertura de TODOS os .js que o --check viu (scripts e raiz inclusos). */
    const r = spawnSync(comando[0], [...comando.slice(1), '--no-config-lookup', '-c', cfg, '--format', 'json', ...js], { cwd: RAIZ, encoding: 'utf8', timeout: 180000, maxBuffer: 1 << 28 });
    let lidos = null; try { lidos = JSON.parse(r.stdout); } catch (e) { /* não é a resposta do eslint */ }
    if (!Array.isArray(lidos)) lidos = null;
    const msgs = (lidos || []).flatMap((a) => (a.messages || []).map((m) => Object.assign({ onde: path.relative(RAIZ, String(a.filePath)) + ':' + (m.line || 0) }, m)));
    const faltas = msgs.filter((m) => m.ruleId === 'no-undef');
    if (faltas.length) return { ok: false, msg: 'variável não declarada:\n' + faltas.slice(0, 10).map((m) => '      ' + m.onde + ' ' + m.message).join('\n') };
    const leu = new Set((lidos || []).filter((a) => !(a.messages || []).some((m) => !m.ruleId)).map((a) => path.resolve(String(a.filePath))));
    const semLer = js.filter((f) => !leu.has(path.resolve(f)));
    if (r.error || r.status !== 0 || !js.length || semLer.length) {
      const porque = r.error ? String(r.error.message) : 'saiu com ' + r.status + ', leu ' + (js.length - semLer.length) + ' de ' + js.length + ' arquivos';
      const disse = (String(r.stderr || '') + '\n' + msgs.filter((m) => !m.ruleId).map((m) => m.onde + ' ' + m.message).join('\n')).trim().split('\n')[0].slice(0, 160);
      return { ok: false, msg: 'o analisador de variáveis NÃO RODOU inteiro (' + porque + (disse ? ' — ' + disse : '') + '): etapa obrigatória' };
    }
    return { ok: true, msg: 'nenhuma variável usada sem declarar (' + js.length + ' arquivos)' };
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
}

function etapaSintaxe() {
  console.log('═ 1. Sintaxe (node --check) ═');
  const js = [];
  for (const dir of ['', 'modules', 'scripts', 'test']) {
    const d = path.join(RAIZ, dir);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) if (f.endsWith('.js')) js.push(path.join(d, f));
  }
  for (const f of js) {
    try { execSync('node --check ' + JSON.stringify(f), { stdio: 'pipe' }); }
    catch (e) { ruim('sintaxe: ' + f + ' — ' + String(e.stderr).slice(0, 160)); }
  }
  if (!problemas) ok(js.length + ' arquivos .js com sintaxe válida');
  return js;
}

function etapaVariaveis(js) {
  console.log('═ 2. Variáveis não declaradas (a classe do bug do opts) ═');
  const r = analisarVariaveis(js);
  (r.ok ? ok : ruim)(r.msg);
}

async function etapaBoot() {
  console.log('═ 3. Boot real do servidor ═');
  /* Codex #12: porta LIVRE (3891 fixa colidia e culpava o server pela falha do
     harness) e PULAR_CRON=1 — o filho de teste não agenda ciclos de produção. */
  const net = require('net');
  const porta = await new Promise((res) => { const sv = net.createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => res(p)); }); });
  const env = Object.assign({}, process.env, { PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1' });
  const filho = spawn('node', ['server.js'], { cwd: RAIZ, env, stdio: 'pipe' });
  let saiu = false; let logBoot = '';
  filho.stdout.on('data', d => logBoot += d);
  filho.stderr.on('data', d => logBoot += d);
  filho.on('exit', () => { saiu = true; });
  const fim = Date.now() + 9000;
  let subiu = false;
  while (Date.now() < fim) {
    await new Promise(r => setTimeout(r, 400));
    if (saiu) break;
    try {
      const r = await fetch('http://localhost:' + porta + '/');
      if (r.ok) { subiu = true; break; } /* Codex #12: 500 na raiz passava como saudável */
      if (r.status >= 400) { logBoot += '\n[probe] raiz respondeu HTTP ' + r.status; break; }
    } catch (e) { /* ainda subindo */ }
  }
  if (subiu) ok('server.js sobe e responde na raiz (boot real)');
  else ruim('server.js NÃO subiu em 9s — ' + logBoot.slice(-300));
  try { filho.kill('SIGKILL'); } catch (e) { /* já saiu */ }
}

function etapaTestes() {
  console.log('═ 4. Testes ═');
  const testes = fs.existsSync(path.join(RAIZ, 'test')) ? fs.readdirSync(path.join(RAIZ, 'test')).filter(f => f.endsWith('.test.js')) : [];
  if (!testes.length) ruim('nenhum teste em test/ — bateria vazia não aprova');
  for (const t of testes) {
    try { execSync('node ' + JSON.stringify(path.join('test', t)), { cwd: RAIZ, stdio: 'pipe', timeout: 60000 }); ok('test/' + t); }
    catch (e) { ruim('test/' + t + ' — ' + (String(e.stdout || '') + String(e.stderr || '')).slice(-300)); }
  }
}

(async () => {
  try { etapaVariaveis(etapaSintaxe()); await etapaBoot(); etapaTestes(); }
  catch (e) { ruim('a bateria parou no meio: ' + ((e && e.stack) || e)); }
  console.log(problemas ? '\n❌ NAO SUBIR — ' + problemas + ' problema(s)' : '\n✅ PODE SUBIR');
  process.exit(problemas ? 1 : 0);
})();
