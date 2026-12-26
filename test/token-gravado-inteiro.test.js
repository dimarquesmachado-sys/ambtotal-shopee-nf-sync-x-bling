'use strict';
/* 26/12/2026 — uma queda no meio da gravação não estraga o login da loja (Shopee e Bling): o arquivo de antes fica inteiro e nada sobra pela metade.
   Os módulos de produção, com o disco de verdade que para no meio da escrita. */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'token-')); process.env.DATA_DIR = dir;
const S = require('../modules/shopee-api'), T = require('../modules/token-manager');
const sh = path.join(dir, 'good', 'tokens-shopee.json'), bl = path.join(dir, 'good', 'tokens-bling.json');
const loja = { key: 'good', shopee: { tokenFile: sh }, bling: { tokenFile: bl, clientId: 'c', clientSecret: 's' } };
S.saveShopeeTokens(loja, { access_token: 'A1', refresh_token: 'R1', shop_id: '9', expires_at: 1 }); T.loadTokens(loja);
assert.strictEqual(JSON.parse(fs.readFileSync(sh, 'utf8')).refresh_token, 'R1'); assert.strictEqual(JSON.parse(fs.readFileSync(bl, 'utf8')).refresh_token, '');
assert.strictEqual(fs.statSync(sh).mode & 0o077, 0, 'só o serviço lê o arquivo');
const grava = fs.writeFileSync, antes = fs.readFileSync(sh, 'utf8');
fs.writeFileSync = (f, t) => { grava(f, String(t).slice(0, 12)); throw new Error('ENOSPC'); };
try { assert.throws(() => S.saveShopeeTokens(loja, { access_token: 'A2', refresh_token: 'R2' }), /ENOSPC/); } finally { fs.writeFileSync = grava; }
assert.strictEqual(fs.readFileSync(sh, 'utf8'), antes, 'o login de antes fica inteiro');
fs.unlinkSync(bl); fs.writeFileSync = (f, t) => { grava(f, String(t).slice(0, 12)); throw new Error('ENOSPC'); };
try { assert.throws(() => T.loadTokens(loja), /ENOSPC/); } finally { fs.writeFileSync = grava; }
assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'good')), ['tokens-shopee.json'], 'nada pela metade fica no disco');
fs.rmSync(dir, { recursive: true, force: true });
console.log('ok — o login da Shopee e o do Bling são gravados inteiros');
