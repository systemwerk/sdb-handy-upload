// Schädiger-Datenbank – Verschlüsselung für die Abgabe vom Handy (V8)
//
// Ein Modul für drei Orte: Handy-Seite, Service-Worker der Erweiterung, Tests in Node.
// Es benutzt nur WebCrypto (crypto.subtle), keine Fremdbibliothek.
//
// Ablauf (Design: docs/superpowers/specs/2026-12-18-abgabe-mit-konto-design.md, Abschnitt 4):
//   - Jeder Rechner hat ein Schlüsselpaar (ECDH P-256). Der private Teil ist nicht auslesbar
//     und verlässt den Rechner nie. Der öffentliche Teil steht beim Konto.
//   - Die Kennung eines Rechners ist der Abdruck seines öffentlichen Schlüssels. Kennung und
//     Schlüssel lassen sich deshalb nicht unabhängig voneinander austauschen.
//   - Das Handy würfelt je Abgabe einen Inhaltsschlüssel (AES-GCM 256) und ein einmaliges
//     Schlüsselpaar. Für jeden Rechner des Kontos wird der Inhaltsschlüssel verpackt:
//     ECDH → HKDF-SHA-256 → AES-GCM. In die Ableitung gehen Konto, Abgabe und Rechner ein.
//   - Jede Datei wird mit dem Inhaltsschlüssel verschlüsselt und ist an Abgabe und Dateinamen
//     gebunden (Zusatzdaten). Eine Datei lässt sich so weder umbenennen noch in eine andere
//     Abgabe schieben, ohne dass das Entschlüsseln scheitert.
//
// Der Server sieht: verschlüsselte Dateien, ihre Größe und Anzahl, die öffentlichen Schlüssel.
// Er sieht nie: Inhaltsschlüssel, private Schlüssel, Fotos, Orte, Kategorien.
(function (global) {
  'use strict';

  var VERSION = 1;
  var ZWECK = 'sdb-abgabe-v1';
  var KURVE = { name: 'ECDH', namedCurve: 'P-256' };
  var subtle = function () { return global.crypto.subtle; };
  var enc = new TextEncoder();

  function b64url(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var s = '';
    for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function vonB64url(text) {
    if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('Ungültige Kodierung');
    var s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    var u8 = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  }

  function zusammen() {
    var n = 0, i;
    for (i = 0; i < arguments.length; i++) n += arguments[i].length;
    var out = new Uint8Array(n), at = 0;
    for (i = 0; i < arguments.length; i++) { out.set(arguments[i], at); at += arguments[i].length; }
    return out;
  }

  // Kennung = die ersten 16 Bytes von SHA-256 über den öffentlichen Schlüssel (roh, 65 Bytes).
  async function kennungVon(oeffentlich) {
    var roh = vonB64url(oeffentlich);
    if (roh.length !== 65 || roh[0] !== 4) throw new Error('Öffentlicher Schlüssel hat die falsche Form');
    var hash = new Uint8Array(await subtle().digest('SHA-256', roh));
    return b64url(hash.subarray(0, 16));
  }

  // Schlüsselpaar eines Rechners. Der private Schlüssel ist nicht auslesbar (extractable: false);
  // er lässt sich als CryptoKey in IndexedDB ablegen, aber nie als Bytes lesen.
  async function erzeugeGeraet() {
    var paar = await subtle().generateKey(KURVE, false, ['deriveBits']);
    var oeffentlich = b64url(await subtle().exportKey('raw', paar.publicKey));
    return { privat: paar.privateKey, oeffentlich: oeffentlich, kennung: await kennungVon(oeffentlich) };
  }

  function bindung(konto, abgabe, kennung) {
    return enc.encode([ZWECK, konto, abgabe, kennung].join('|'));
  }

  async function packSchluessel(privat, fremdOeffentlichRoh, salz, info, nutzung) {
    var fremd = await subtle().importKey('raw', fremdOeffentlichRoh, KURVE, false, []);
    var geheim = await subtle().deriveBits({ name: 'ECDH', public: fremd }, privat, 256);
    var basis = await subtle().importKey('raw', geheim, 'HKDF', false, ['deriveKey']);
    return subtle().deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: salz, info: info },
      basis, { name: 'AES-GCM', length: 256 }, false, nutzung
    );
  }

  function pruefeNamen(konto, abgabe) {
    if (!/^[0-9a-f-]{36}$/.test(String(konto))) throw new Error('Konto-Kennung fehlt');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(abgabe))) throw new Error('Abgabe-Kennung fehlt');
  }

  // Handy: Inhaltsschlüssel würfeln und für jeden Rechner verpacken.
  // geraete: [{ kennung, oeffentlich }] – so, wie sie beim Konto stehen.
  // Ergebnis: { schluessel (CryptoKey für verschluessele), kopf (offen, kommt in die Liste) }
  async function versiegle(geraete, konto, abgabe) {
    pruefeNamen(konto, abgabe);
    if (!Array.isArray(geraete) || !geraete.length) throw new Error('Kein Rechner für dieses Konto angemeldet');
    var roh = global.crypto.getRandomValues(new Uint8Array(32));
    var einmal = await subtle().generateKey(KURVE, false, ['deriveBits']);
    var einmalRoh = new Uint8Array(await subtle().exportKey('raw', einmal.publicKey));
    var empf = [];
    for (var i = 0; i < geraete.length; i++) {
      var g = geraete[i];
      // Kennung und Schlüssel müssen zusammenpassen – sonst hätte jemand den Schlüssel getauscht.
      if (await kennungVon(g.oeffentlich) !== g.kennung) throw new Error('Rechner-Kennung passt nicht zum Schlüssel');
      var fremdRoh = vonB64url(g.oeffentlich);
      var info = bindung(konto, abgabe, g.kennung);
      var pack = await packSchluessel(einmal.privateKey, fremdRoh, zusammen(einmalRoh, fremdRoh), info, ['encrypt']);
      var iv = global.crypto.getRandomValues(new Uint8Array(12));
      var verpackt = await subtle().encrypt({ name: 'AES-GCM', iv: iv, additionalData: info }, pack, roh);
      empf.push({ k: g.kennung, iv: b64url(iv), w: b64url(verpackt) });
    }
    var schluessel = await subtle().importKey('raw', roh, 'AES-GCM', false, ['encrypt', 'decrypt']);
    roh.fill(0);
    return { schluessel: schluessel, kopf: { v: VERSION, eph: b64url(einmalRoh), empf: empf } };
  }

  // Rechner: Inhaltsschlüssel aus dem Kopf holen. Ergebnis: die 32 rohen Bytes.
  // Sie gehen vom Service-Worker an das Content-Script in der isolierten Welt, nie in die Seite.
  async function entsiegle(geraet, kopf, konto, abgabe) {
    pruefeNamen(konto, abgabe);
    if (!kopf || kopf.v !== VERSION) throw new Error('Unbekannte Fassung der Abgabe');
    var eintrag = (kopf.empf || []).find(function (e) { return e && e.k === geraet.kennung; });
    if (!eintrag) throw new Error('Diese Abgabe ist nicht für diesen Rechner verschlüsselt');
    var einmalRoh = vonB64url(kopf.eph);
    var info = bindung(konto, abgabe, geraet.kennung);
    var pack = await packSchluessel(geraet.privat, einmalRoh, zusammen(einmalRoh, vonB64url(geraet.oeffentlich)), info, ['decrypt']);
    var roh = await subtle().decrypt({ name: 'AES-GCM', iv: vonB64url(eintrag.iv), additionalData: info }, pack, vonB64url(eintrag.w));
    if (roh.byteLength !== 32) throw new Error('Inhaltsschlüssel hat die falsche Länge');
    return new Uint8Array(roh);
  }

  function inhaltsSchluessel(roh) {
    return subtle().importKey('raw', roh, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }

  function zusatz(abgabe, datei) { return enc.encode(ZWECK + '|' + abgabe + '|' + datei); }

  // Eine Datei verschlüsseln. Ergebnis: 12 Bytes Startwert + Chiffrat (mit Prüfsumme).
  async function verschluessele(schluessel, abgabe, datei, bytes) {
    var iv = global.crypto.getRandomValues(new Uint8Array(12));
    var c = await subtle().encrypt({ name: 'AES-GCM', iv: iv, additionalData: zusatz(abgabe, datei) }, schluessel, bytes);
    return zusammen(iv, new Uint8Array(c));
  }

  async function entschluessele(schluessel, abgabe, datei, bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (u8.length < 12 + 16) throw new Error('Datei ist zu kurz');
    var klar = await subtle().decrypt(
      { name: 'AES-GCM', iv: u8.subarray(0, 12), additionalData: zusatz(abgabe, datei) }, schluessel, u8.subarray(12)
    );
    return new Uint8Array(klar);
  }

  function neueAbgabeKennung() {
    return b64url(global.crypto.getRandomValues(new Uint8Array(16)));
  }

  var api = {
    VERSION: VERSION,
    b64url: b64url,
    vonB64url: vonB64url,
    kennungVon: kennungVon,
    erzeugeGeraet: erzeugeGeraet,
    versiegle: versiegle,
    entsiegle: entsiegle,
    inhaltsSchluessel: inhaltsSchluessel,
    verschluessele: verschluessele,
    entschluessele: entschluessele,
    neueAbgabeKennung: neueAbgabeKennung
  };

  global.SdbAbgabeKrypto = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
