'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHA A284: "O verificador pode aprovar sem executar o analisador de variáveis".
   O scripts/verifica.js de produção, copiado pra um repositório de mentira, com o `npx` trocado por um que faz o que cada caso pede; e, no fim, o
   analisador de verdade. Roda com: node test/verificador.test.js */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verificador-')), repo = path.join(dir, 'repo'), bin = path.join(dir, 'bin');
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
for (const d of [bin, path.join(repo, 'scripts'), path.join(repo, 'test')]) fs.mkdirSync(d, { recursive: true });
fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'verifica.js'), path.join(repo, 'scripts', 'verifica.js'));
const por = (arq, txt) => fs.writeFileSync(path.join(repo, arq), txt);
const SERVE = "require('http').createServer((q, r) => r.end('ok')).listen(process.env.PORT);\n";
/* o npx de mentira: `js` recebe os arquivos que o verificador mandou ler */
const npx = (js) => { fs.writeFileSync(path.join(bin, 'npx'), '#!' + process.execPath + "\nconst arqs = process.argv.slice(2).filter((a) => a.endsWith('.js')); const L = (l, m) => console.log(JSON.stringify(l.map((filePath) => ({ filePath, messages: m || [] }))));\n" + js, { mode: 0o755 }); };
const rodar = (real) => { const r = spawnSync(process.execPath, ['scripts/verifica.js'], { cwd: repo, encoding: 'utf8', env: Object.assign({}, process.env, { PATH: (real ? '' : bin + ':') + process.env.PATH }), timeout: 170000 }); return { sai: r.status, txt: r.stdout + r.stderr }; };
const volta = () => { npx('L(arqs);'); por('server.js', SERVE); por('test/a.test.js', "'use strict';\n"); };

volta(); let r = rodar();
assert.deepStrictEqual([r.sai, /✅ PODE SUBIR/.test(r.txt), /nenhuma variável usada sem declarar \(3 arquivos\)/.test(r.txt)], [0, true, true], 'execução limpa:\n' + r.txt);
for (const [nome, js, diz] of [
  ['o caso da ficha: o npm falhou', "console.error('npm error unavailable'); process.exit(1);", /NÃO RODOU inteiro \(saiu com 1, leu 0 de 3 arquivos — npm error unavailable\)/],
  ['falhou calado', 'process.exit(2);', /saiu com 2/],
  ['saiu com 0 sem dizer nada', '', /leu 0 de 3/],
  ['saiu com 0 e um aviso no lugar da resposta', "console.log('nothing to do');", /leu 0 de 3/],
  ['leu só um pedaço', 'L(arqs.slice(1));', /leu 2 de 3/],
  ['ignorou os arquivos', "L(arqs, [{ ruleId: null, severity: 1, message: 'File ignored' }]);", /leu 0 de 3 arquivos — .*File ignored/],
  ['leu tudo e saiu com erro', 'L(arqs); process.exitCode = 2;', /saiu com 2, leu 3 de 3/],
  ['achou a variável', "L(arqs, [{ ruleId: 'no-undef', severity: 2, line: 7, message: \"'opts' is not defined.\" }]); process.exitCode = 1;", /variável não declarada:\n\s+\S+\.js:7 'opts' is not defined/],
]) { npx(js); r = rodar(); assert.deepStrictEqual([r.sai, /❌ NAO SUBIR — 1 problema/.test(r.txt), diz.test(r.txt)], [1, true, true], nome + ':\n' + r.txt); }
volta(); fs.unlinkSync(path.join(bin, 'npx')); r = spawnSync(process.execPath, ['scripts/verifica.js'], { cwd: repo, encoding: 'utf8', env: { PATH: path.dirname(process.execPath) === bin ? '' : bin, HOME: dir } });
assert.ok(r.status === 1 && /NÃO RODOU inteiro \(spawnSync npx ENOENT\)/.test(r.stdout), 'sem o npx na máquina:\n' + r.stdout);

/* as outras etapas também bloqueiam */
volta(); fs.unlinkSync(path.join(repo, 'test', 'a.test.js')); r = rodar(); assert.ok(r.sai === 1 && /bateria vazia não aprova/.test(r.txt), 'nenhum teste:\n' + r.txt);
volta(); por('test/a.test.js', "console.error('FALHOU: motivo-x'); process.exit(1);\n"); r = rodar(); assert.ok(r.sai === 1 && /test\/a\.test\.js — .*motivo-x/.test(r.txt), 'teste vermelho:\n' + r.txt);
volta(); por('server.js', "throw new Error('nao-sobe');\n"); r = rodar(); assert.ok(r.sai === 1 && /NÃO subiu/.test(r.txt), 'servidor que cai:\n' + r.txt);
volta(); por('server.js', 'const = 1;\n'); r = rodar(); assert.ok(r.sai === 1 && /sintaxe: /.test(r.txt), 'sintaxe:\n' + r.txt);

/* o analisador de verdade */
volta(); por('test/a.test.js', "'use strict';\nfunction um(opts) { return opts; }\nfunction dois() { return um(opts); }\nif (process.env.NUNCA) dois();\n"); r = rodar(true);
assert.ok(r.sai === 1 && /test\/a\.test\.js:3 'opts' is not defined/.test(r.txt), 'o bug de 10/09 (opts de outra função):\n' + r.txt);
volta(); r = rodar(true); assert.deepStrictEqual([r.sai, /\(3 arquivos\)/.test(r.txt)], [0, true], r.txt);
console.log('=== TODOS OS CASOS PASSARAM (o verificador exige o analisador)');
