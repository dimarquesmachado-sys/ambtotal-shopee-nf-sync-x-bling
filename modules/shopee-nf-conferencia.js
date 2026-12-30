'use strict';
/* modules/shopee-nf-conferencia.js — 28/12/2026, auditoria do Codex, fichas A256, A257 e A259: O QUE SE CONFERE ANTES DE ESCREVER NA SHOPEE.
   O motor (sync-engine) sobe a NF e organiza o envio de cada pedido. Três coisas eram aceitas sem prova:
     A256 "A NF de um pedido Full com vínculo no Bling segue o fluxo de envio próprio": só se perguntava se é Full quando o Bling não
          tinha nota — e a consulta nem pedia à Shopee os campos que o classificador lê;
     A257 "Texto de duplicidade é aceito como prova de que a nota certa está no pedido": bastava a recusa dizer "already";
     A259 "XML divergente dos dados da NF é encaminhado à Shopee": qualquer coisa que começasse com "<" subia.
   Aqui ficam as decisões, sem rede: quem chama busca e age. */
const fs = require('fs');
const path = require('path');
const { gravarInteiro } = require('./gravar-inteiro');

const soDigitos = (v) => String(v == null ? '' : v).replace(/\D/g, '');

/* ═══ A259 — O XML É O DESTA NOTA, INTEIRO? ═══ */
/* a estrutura: toda marca que abre fecha, uma raiz só. → { raiz } | { erro, cortado } */
function estruturaDoXml(texto) {
  const s = String(texto || '').replace(/^\uFEFF/, '').trim();
  if (!s) return { erro: 'veio vazio', cortado: true };
  if (/<!doctype\s+html|<html[\s>]/i.test(s.slice(0, 2000))) return { erro: 'veio uma página de internet (HTML) no lugar do XML' };
  if (s[0] !== '<') return { erro: 'não é um XML' };
  const limpo = s.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const re = /<(\/?)([A-Za-z_][\w.:-]*)([^<>]*)>/g, pilha = [];
  let m, raiz = null, marcas = 0, fim = 0;
  while ((m = re.exec(limpo))) {
    marcas++; fim = re.lastIndex;
    if (m[1]) { if (pilha.pop() !== m[2]) return { erro: 'está malformado (</' + m[2] + '> fora de lugar)' }; continue; }
    if (!pilha.length) { if (raiz) return { erro: 'tem mais de um documento' }; raiz = m[2]; }
    if (!/\/\s*$/.test(m[3])) pilha.push(m[2]);
  }
  if (!raiz || pilha.length || marcas !== (limpo.match(/</g) || []).length || limpo.slice(fim).trim()) return { erro: 'veio cortado (não termina)', cortado: true };
  return { raiz: raiz.replace(/^.*:/, '') };
}
const bloco = (x, tag) => { const m = new RegExp('<(?:\\w+:)?' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?' + tag + '>').exec(x); return m ? m[1] : null; };
const valor = (x, tag) => { const b = x == null ? null : bloco(x, tag); return b == null ? null : b.trim(); };
/* o XML baixado × o cadastro da NF no Bling (`chave`, `numero`, `serie`) e o CNPJ da loja, quando se sabe.
   → { ok: true, chave, semProtocolo, presenca } | { ok: false, motivo, cortado } */
function conferirXmlDaNf(xml, { chave, numero, serie, cnpjLoja } = {}) {
  const nao = (motivo, cortado) => ({ ok: false, motivo, cortado: !!cortado });
  const e = estruturaDoXml(xml);
  if (e.erro) return nao('o XML da NF ' + e.erro, e.cortado);
  if (e.raiz !== 'nfeProc' && e.raiz !== 'NFe') return nao('o arquivo não é uma NF-e (é "' + e.raiz + '")');
  const x = String(xml), id = /<(?:\w+:)?infNFe\s[^>]*\bId\s*=\s*["']NFe(\d{44})["']/.exec(x), doXml = id ? id[1] : null;
  if (!doXml) return nao('o XML não traz a chave de acesso da nota');
  const doCadastro = soDigitos(chave);
  if (doCadastro && doCadastro !== doXml) return nao('o XML é de outra nota: a chave dele termina em ' + doXml.slice(-8) + ', e a do cadastro no Bling em ' + doCadastro.slice(-8));
  const ide = bloco(x, 'ide');
  const nXml = soDigitos(valor(ide, 'nNF')), sXml = soDigitos(valor(ide, 'serie'));
  if (numero != null && soDigitos(numero) && nXml && Number(nXml) !== Number(soDigitos(numero))) return nao('o XML é da NF ' + Number(nXml) + ', e o cadastro no Bling diz NF ' + Number(soDigitos(numero)));
  if (serie != null && soDigitos(serie) && sXml && Number(sXml) !== Number(soDigitos(serie))) return nao('o XML é da série ' + Number(sXml) + ', e o cadastro no Bling diz série ' + Number(soDigitos(serie)));
  if (!doCadastro && !(soDigitos(numero) && nXml)) return nao('o cadastro no Bling não diz qual é a nota (sem chave e sem número)');
  const emit = soDigitos(valor(bloco(x, 'emit'), 'CNPJ'));
  if (emit !== doXml.slice(6, 20)) return nao('o emitente do XML não é o da chave de acesso');
  const daLoja = soDigitos(cnpjLoja);
  if (daLoja.length === 14 && daLoja.slice(0, 8) !== emit.slice(0, 8)) return nao('a nota foi emitida por outra empresa (CNPJ ' + emit + ')');
  const prot = bloco(x, 'infProt');
  if (prot != null) {
    const ch = soDigitos(valor(prot, 'chNFe')), st = valor(prot, 'cStat');
    if (ch && ch !== doXml) return nao('o protocolo da SEFAZ é de outra nota');
    if (st !== '100' && st !== '150') return nao('a SEFAZ não autorizou esta nota (situação ' + (st || '?') + ')');
  }
  return { ok: true, chave: doXml, semProtocolo: prot == null, presenca: valor(ide, 'indPres') || null };
}
/* 29/12/2026 — O INDICADOR DE PRESENÇA (avisos da Shopee de 24 e 26/11): a partir de 18/01/2027 ela recusa a nota com indPres diferente de 2 (internet) ou 9 (a distância, outros meios);
   a nota sem o campo passa. Já adiou uma vez, então quem recusa é ela: aqui a nota segue, e o dono fica sabendo antes da data */
const presencaErrada = (v) => v != null && !['', '2', '9'].includes(String(v).trim());

/* ═══ A257 — "JÁ TEM NOTA": É A NOTA CERTA? ═══ */
/* a recusa da Shopee ao receber a NF. → 'presenca' (o indicador de presença, acima) | 'ja_tem' (já tem nota, ou o envio já foi organizado e ela não troca mais) | null (outra falha) */
function lerRecusaDaNota(e) {
  const r = (e && e.recusa) || null;
  const t = r ? String(r.error || '') + ' ' + String(r.message || '') : String((e && e.message) || '');
  if (/indpres|buyer presence/i.test(t)) return 'presenca';
  return /already|duplicat|arranged/i.test(t) ? 'ja_tem' : null;
}
/* a nota que a Shopee tem no pedido (invoice_data) × a NF autorizada. → 'confere' | 'diverge' | 'sem_nota' (a Shopee não disse qual é) */
function compararNota(naShopee, nf) {
  const c = soDigitos(naShopee && naShopee.access_key), nossa = soDigitos(nf && nf.chave);
  if (c.length === 44 && nossa) return c === nossa ? 'confere' : 'diverge';
  const n = soDigitos(naShopee && naShopee.number), s = soDigitos(naShopee && naShopee.series_number);
  if (n && s && nf && soDigitos(nf.numero) && soDigitos(nf.serie)) return Number(n) === Number(soDigitos(nf.numero)) && Number(s) === Number(soDigitos(nf.serie)) ? 'confere' : 'diverge';
  return 'sem_nota';
}
/* a prova da casa: a chave que ESTE serviço subiu e a Shopee aceitou, por pedido (30 dias) */
const PROVA_MS = 30 * 864e5;
const arqProva = (lojaKey) => path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), String(lojaKey), 'nf-enviadas-shopee.json');
function lerProva(lojaKey) { try { const j = JSON.parse(fs.readFileSync(arqProva(lojaKey), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch (e) { return {}; } }
function anotarNotaEnviada(lojaKey, orderSn, chave) {
  if (!orderSn || soDigitos(chave).length !== 44) return false;
  const reg = lerProva(lojaKey), agora = Date.now();
  for (const k of Object.keys(reg)) if (!(reg[k] && agora - Number(reg[k].em) < PROVA_MS)) delete reg[k];
  reg[orderSn] = { chave: soDigitos(chave), em: agora };
  try { fs.mkdirSync(path.dirname(arqProva(lojaKey)), { recursive: true }); gravarInteiro(arqProva(lojaKey), JSON.stringify(reg)); return true; }
  catch (e) { console.error('[nf-conferencia][' + lojaKey + '] nao gravei a nota enviada: ' + e.message); return false; }
}
function notaQueEnviamos(lojaKey, orderSn) { const x = lerProva(lojaKey)[orderSn]; return x && x.chave ? x.chave : null; }
/* 28/12 (A275): quando ESTA nota subiu (ms), ou null — pro motor retomar da validação sem mandar o XML de novo */
function quandoEnviamos(lojaKey, orderSn, chave) { const x = lerProva(lojaKey)[orderSn]; return x && x.chave && x.chave === soDigitos(chave) ? Number(x.em) || null : null; }

/* ═══ A256 — QUEM ENVIA ESTE PEDIDO? ═══ */
/* o detalhe do pedido na Shopee → { full: true | false, motivo } ou { full: false, desconhecido: true, motivo } (veio sem marcador nenhum) */
function quemEnvia(d) {
  if (!d) return { full: false, desconhecido: true, motivo: 'a Shopee nao devolveu o pedido' };
  const pkgs = Array.isArray(d.package_list) ? d.package_list.filter(Boolean) : [];   /* 17/12 (A255): todos os pacotes, não só o 1º */
  const marcas = [d.fulfillment_flag, d.shipping_carrier, ...pkgs.flatMap((p) => [p.fulfillment_flag, p.shipping_carrier])].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean);
  if (!marcas.length) return { full: false, desconhecido: true, motivo: 'sem marcador' };
  return { full: marcas.some((t) => t.includes('fulfilled_by_shopee') || t.startsWith('full')), motivo: [...new Set(marcas)].join(' | ') };
}

module.exports = { estruturaDoXml, conferirXmlDaNf, presencaErrada, lerRecusaDaNota, compararNota, anotarNotaEnviada, notaQueEnviamos, quandoEnviamos, quemEnvia };
