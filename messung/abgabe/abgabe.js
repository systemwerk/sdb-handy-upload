/* Abgabe-Seite
 *
 * Fotos mit der normalen iPhone-Kamera aufnehmen, hier auswählen – die Seite sortiert sie nach Einsatz und Kategorie.
 * Die Seite merkt sich keine Fotos: Nach dem Neuladen ist sie leer. Hochgeladen wird erst mit „Abgeben“, verschlüsselt
 * für die Rechner des eigenen Kontos (abgeben.js, abgabe-krypto.js).
 */
(function () {
  'use strict';

  var S = window.SdbSortierer, X = window.SdbExif, A = window.SdbAbgeben;
  var app = document.getElementById('app'), blatt = document.getElementById('blatt'), wahl = document.getElementById('wahl');

  // Reihenfolge und Namen in der Prüf-Ansicht. Pflicht wie in der Qualitätsprüfung am Rechner (checklist-validator.js,
  // Q-foto-…): nur bei unterirdischen Schäden, Firmierung nie. Ob ein Schaden unterirdisch ist, weiß erst das Formular;
  // hier gilt ein Einsatz mit Tiefenlage-Fotos als unterirdisch, einer ohne (z. B. ein APL) nicht.
  var KATS = [
    // Nicht unterirdische Schäden: Mighty verlangt dann nur „Situation vor Ort“ (Tims Praxisfall vom 19.12.2026).
    { id: 'situation', name: 'Situation vor Ort', pflicht: false },
    { id: 'umfeld', name: 'Umfeld', pflicht: true },
    { id: 'vorher', name: 'Vorher + Beweis', pflicht: true },
    { id: 'tiefenlage', name: 'Tiefenlage', pflicht: true },
    { id: 'firmierung', name: 'Firmierung', pflicht: false },
    { id: 'nachher', name: 'Nachher', pflicht: false },
    { id: 'lageplan', name: 'Lageplan', pflicht: false }
  ];
  var KAT_NAME = {}; KATS.forEach(function (k) { KAT_NAME[k.id] = k.name; });
  // Jede Rückfrage hat zwei Antworten, die sagen, was passiert – kein „Passt so“, das man zweierlei lesen kann.
  var FRAGE = {
    'zwei-saetze': { text: function () { return 'Hier liegen zweimal Tiefenlage-Fotos. Sind das zwei Einsätze?'; }, ja: ['teilen', 'Ja, teilen'], nein: 'Nein, einer' },
    'passt-zu-zwei': { text: function (n) { return anz(n, 'Foto könnte', 'Fotos könnten') + ' auch zum Einsatz nebenan gehören.'; }, ja: ['zeigen', 'Ansehen'], nein: 'Liegen richtig' },
    'weit-ab': { text: function (n) { return anz(n, 'Foto liegt', 'Fotos liegen') + ' etwas abseits, der Ort ist ungenau.'; }, ja: ['zeigen', 'Ansehen'], nein: 'Gehören dazu' },
    'ohne-satz': { text: function () { return 'Gehören diese Fotos zu einem anderen Einsatz?'; }, ja: ['legen', 'Ja, zusammenlegen'], nein: 'Nein, eigener Einsatz' },
    'ohne-ort': { text: function (n) { return anz(n, 'Foto hat', 'Fotos haben') + ' keinen Ort. Sortiert ist nur nach der Zeit.'; }, nein: 'Verstanden' }
  };
  function anz(n, eins, viele) { return n === 1 ? '1 ' + eins : n + ' ' + viele; }

  var st = {
    fotos: {},            // id → Foto
    einsaetze: [],        // [{ id, fest, fotos:[id], fragen, nah, t0, t1 }]
    erledigt: {},         // beantwortete Rückfragen (Schlüssel)
    protokoll: [],        // Test-Protokoll
    sicht: { name: 'start' },
    lauf: null,           // { n, i } während des Einlesens
    modell: 'aus',        // aus · laedt · bereit · fehlt
    abgabe: null,         // läuft gerade: { id, i, n, schritt, fehler, lauf }
    vorgaenge: [],        // Hinweise vom Rechner: was im offenen Vorgang gesucht ist
    abgabeFertig: null    // Einsatz, der gerade abgegeben wurde (bis das Blatt zu ist)
  };
  var urls = {};          // id → Objekt-URL des Vorschaubilds

  // ---------- kleine Helfer ----------
  function h(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function ic(n, kl) { return '<svg class="ic ' + (kl || '') + '" aria-hidden="true"><use href="#i-' + n + '"/></svg>'; }
  function zwei(n) { return (n < 10 ? '0' : '') + n; }
  function datum(t) { var d = new Date(t); return zwei(d.getDate()) + '.' + zwei(d.getMonth() + 1) + '.' + zwei(d.getFullYear() % 100); }
  function uhr(t) { var d = new Date(t); return zwei(d.getHours()) + ':' + zwei(d.getMinutes()); }
  function spanne(e) {
    var a = datum(e.t0), b = datum(e.t1);
    return a === b ? { tag: a, zeit: uhr(e.t0) + (uhr(e.t0) === uhr(e.t1) ? '' : ' bis ' + uhr(e.t1)) } : { tag: a + ' bis ' + b, zeit: '' };
  }
  function fotosVon(e) { return e.fotos.map(function (id) { return st.fotos[id]; }).filter(Boolean); }
  function einsatz(id) { for (var i = 0; i < st.einsaetze.length; i++) if (st.einsaetze[i].id === id) return st.einsaetze[i]; return null; }
  function url(f) { if (!urls[f.id] && f.bild) urls[f.id] = URL.createObjectURL(f.bild); return urls[f.id] || ''; }
  // f.sit: Der Vorgang am Rechner verlangt „Situation vor Ort“ – dann gehört alles dorthin, außer einem erkannten Lageplan.
  function kat(f) { return f.raus ? 'raus' : (f.katHand || (f.sit && f.katAuto !== 'lageplan' ? 'situation' : f.katAuto) || 'offen'); }
  function frageKey(eid, q) { return q.art + '|' + q.fotos.slice().sort().join(','); }

  // ---------- Hinweise vom Rechner: was gesucht ist ----------
  // Die Erweiterung meldet verschlüsselt, welcher Vorgang am Rechner offen ist (Straße, Ort, Tag der Feststellung,
  // Schadensart, verlangte Kategorien). Die Seite zeigt das als „Gesucht“ und ordnet die Einsätze danach zu.
  var TAG = 24 * 3600 * 1000;
  function tagVon(text) {
    var m = /(\d{1,2})\.(\d{1,2})\.(\d{2,4})/.exec(String(text || ''));
    if (m) return new Date(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[2] - 1, +m[1]).getTime();
    m = /(\d{4})-(\d{2})-(\d{2})/.exec(String(text || ''));
    return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null;
  }
  function tagesAnfang(t) { var d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }
  function meter(a, b) {
    var R = 6371000, r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
    var x = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.pow(Math.sin(dLon / 2), 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function adresse(v) { return [[v.strasse, v.hausnr].filter(Boolean).join(' '), v.ort].filter(Boolean).join(', '); }
  function tagText(v) { var t = tagVon(v.datum); return t ? datum(t) : ''; }
  // Wie gut passt ein Einsatz zu einem Vorgang? 3 = am Schadensort, 2 = am Tag der Feststellung, 1 = einen Tag daneben
  function passung(e, v) {
    var fs = fotosVon(e), m = mitteVon(fs);
    if (typeof v.lat === 'number' && typeof v.lon === 'number' && m.lat !== null && meter(m, v) <= 150) return 3;
    var t = tagVon(v.datum); if (!t || !fs.length) return 0;
    var a = tagesAnfang(e.t0), b = tagesAnfang(e.t1);
    return t >= a && t <= b ? 2 : (t >= a - TAG && t <= b + TAG ? 1 : 0);
  }
  function ordneZu() {
    st.einsaetze.forEach(function (e) {
      var beste = null, wert = 0;
      st.vorgaenge.forEach(function (v) { var p = passung(e, v); if (p > wert) { wert = p; beste = v; } });
      e.vorgang = beste;
      var sit = !!(beste && Array.isArray(beste.pflicht) && beste.pflicht.indexOf('situation') >= 0);
      e.fotos.forEach(function (id) { var f = st.fotos[id]; if (f) f.sit = sit; });
    });
  }
  var vorgangZeit = 0;
  function ladeVorgaenge() {
    if (!A.sitzung() || !A.vorgaenge) return Promise.resolve();
    vorgangZeit = Date.now();
    return A.vorgaenge().then(function (liste) {
      var vorher = JSON.stringify(st.vorgaenge);
      st.vorgaenge = liste || [];
      if (JSON.stringify(st.vorgaenge) === vorher) return;
      ordneZu();
      if (!blatt.open && !st.lauf) { var y = window.scrollY; st.sicht.y = y; zeichne(); st.sicht.y = 0; }
    });
  }
  function htmlGesucht(v, klein) {
    var adr = adresse(v), tag = tagText(v), pfl = Array.isArray(v.pflicht) ? v.pflicht.map(function (id) { return KAT_NAME[id]; }).filter(Boolean) : null;
    return '<section class="gesucht' + (klein ? ' klein' : '') + '"><span class="gesucht-zeichen">' + ic('ort') + '</span><div>' +
      '<span class="gesucht-kopf">Am Rechner offen</span>' +
      '<b>' + h(adr || (v.sm ? 'SM ' + v.sm : 'Vorgang ' + v.id)) + '</b>' +
      (tag || v.art ? '<span>' + [tag ? 'Festgestellt am ' + tag : '', h(v.art || '')].filter(Boolean).join(' · ') + '</span>' : '') +
      (klein ? '' : (pfl ? '<span>' + (pfl.length ? 'Nötig: ' + h(pfl.join(', ')) : 'Keine Pflicht-Fotos') + '</span>' : '') +
        (adr && v.sm ? '<span class="leise">SM ' + h(v.sm) + '</span>' : '')) +
      '</div></section>';
  }
  // Als App aufs Handy: Wer den Link wieder suchen muss, nutzt die Seite nicht mehr (Tims Einwand vom 19.12.2026).
  // Deshalb drei Bilder statt Text – am Start und noch einmal direkt nach der ersten gelungenen Abgabe.
  // Der Weg ist am 19.12.2026 im iPhone-Simulator nachgegangen und am 19.12.2026 nach Tims Bildschirmfotos vom echten iPhone gesetzt: Menü der Adresszeile → Teilen → Mehr anzeigen → Zum Home-Bildschirm → Hinzufügen.
  // Android bietet einen echten Installieren-Knopf (beforeinstallprompt); am iPhone führt der Weg immer über „Teilen“.
  var installFrage = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installFrage = e; if (!blatt.open && !st.lauf) zeichne(); });
  window.addEventListener('appinstalled', function () { installFrage = null; try { localStorage.setItem('sdb_abgabe_home_weg', '1'); } catch (e) { /* privater Modus */ } if (!blatt.open) zeichne(); });
  function alsApp() { return navigator.standalone === true || !!(window.matchMedia && matchMedia('(display-mode: standalone)').matches); }
  function htmlHome(imBlatt) {
    var weg = false;
    try { weg = localStorage.getItem('sdb_abgabe_home_weg') === '1'; } catch (e) { /* privater Modus */ }
    if (alsApp() || (weg && !imBlatt)) return '';
    var kopf = '<strong>' + (imBlatt ? 'Beim nächsten Mal ohne Link suchen' : 'Als App aufs Handy legen') + '</strong>';
    if (installFrage) {
      return '<div class="home"' + (imBlatt ? ' data-im-blatt' : '') + '>' + kopf +
        '<button class="knopf haupt breit" data-tu="installieren">' + ic('plus') + '<span>Als App installieren</span></button>' +
        (imBlatt ? '' : '<button class="knopf klein" data-tu="home-weg">Nicht mehr zeigen</button>') + '</div>';
    }
    return '<div class="home"' + (imBlatt ? ' data-im-blatt' : '') + '>' + kopf +
      '<ol class="home-schritte">' +
        '<li><span class="home-bild">' + ic('safari-menu') + '</span><span>Unten in der Adresszeile auf das <b>Menü</b> tippen</span></li>' +
        '<li><span class="home-bild">' + ic('ios-teilen') + '</span><span><b>Teilen</b></span></li>' +
        '<li><span class="home-bild">' + ic('mehr-unten') + '</span><span><b>Mehr anzeigen</b></span></li>' +
        '<li><span class="home-bild">' + ic('home-plus') + '</span><span><b>Zum Home-Bildschirm</b></span></li>' +
        '<li><span class="home-bild app">' + ic('fotos') + '</span><span>Oben rechts <b>Hinzufügen</b> – fertig</span></li>' +
      '</ol>' +
      (imBlatt ? '' : '<button class="knopf klein" data-tu="home-weg">Nicht mehr zeigen</button>') + '</div>';
  }

  // ---------- Kein Speicher ----------
  // Tims Entscheidung vom 18.12.2026: Die Seite merkt sich nichts. Was ausgewählt ist, wird jetzt geprüft;
  // nach dem Neuladen ist die Seite leer. Die Fotos selbst liegen in der Galerie.
  function merkeFoto() {}
  function merkeStand() {}
  try { if (window.indexedDB) indexedDB.deleteDatabase('sdb-abgabe-test'); } catch (e) { /* Rest einer früheren Testfassung */ }

  // ---------- Test-Protokoll (nur Testphase; dieser Block und seine Aufrufe lassen sich entfernen) ----------
  function notiere(art, daten) {
    var z = { zeit: new Date().toISOString(), art: art };
    for (var k in daten) z[k] = daten[k];
    st.protokoll.push(z);
  }
  function protokollDatei() {
    var fotos = Object.keys(st.fotos).map(function (id) {
      var f = st.fotos[id], e = st.einsaetze.filter(function (x) { return x.fotos.indexOf(id) >= 0; })[0];
      return { id: id, t: f.t, lat: f.lat, lon: f.lon, hpe: f.hpe, brenn35: f.brenn35, p: f.p, vorschlag: f.katAuto || null,
        hand: f.katHand || null, raus: !!f.raus, einsatz: e ? e.id : null };
    });
    var inhalt = { was: 'Test-Protokoll der Abgabe-Seite. Enthält Zeiten, Positionen und Korrekturen, keine Bilder.',
      erstellt: new Date().toISOString(), modell: st.modell,
      einsaetze: st.einsaetze.map(function (e) { return { id: e.id, fest: e.fest, fotos: e.fotos, fragen: e.fragen }; }),
      fotos: fotos, ereignisse: st.protokoll };
    // Als Text-Datei: Das Teilen-Blatt am iPhone nimmt sie sicher an (AirDrop, Mail, „In Dateien sichern“).
    var name = 'abgabe-protokoll-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.txt';
    var text = JSON.stringify(inhalt, null, 1), datei = new File([text], name, { type: 'text/plain' });
    function laden() {
      var a = document.createElement('a'); a.href = URL.createObjectURL(datei); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 30000);
      melde('Protokoll geladen');
    }
    var kannTeilen = false;
    try { kannTeilen = !!(navigator.share && navigator.canShare && navigator.canShare({ files: [datei] })); } catch (e) { kannTeilen = false; }
    if (kannTeilen) {
      navigator.share({ files: [datei], title: name }).then(function () { melde('Protokoll geteilt'); }, function (err) {
        if (err && err.name === 'AbortError') return;          // selbst abgebrochen
        laden();
      });
    } else laden();
  }
  // ---------- Ende Test-Protokoll ----------

  function melde(text) {
    var el = document.getElementById('meldung');
    if (!el) { el = document.createElement('div'); el.id = 'meldung'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.innerHTML = ic('haken') + '<span>' + h(text) + '</span>'; el.className = 'an';
    clearTimeout(melde.t); melde.t = setTimeout(function () { el.className = ''; }, 2600);
  }

  // ---------- Erkennung (eigener Faden; fehlt das Modell, läuft alles ohne) ----------
  var ERK_N = 448, erkW = null, erkWarte = null, erkBereit = null;
  function erkFaden() {
    var sitzung = null;
    self.onmessage = function (e) {
      var d = e.data;
      if (d.was === 'laden') {
        var basis = null;
        for (var i = 0; i < d.basen.length && !basis; i++) { try { importScripts(d.basen[i] + 'ort.wasm.min.js'); basis = d.basen[i]; } catch (err) { /* nächster Ort */ } }
        if (!basis) { self.postMessage({ was: 'fehler' }); return; }
        ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = basis;
        fetch(basis + 'kategorie.onnx').then(function (r) { if (!r.ok) throw new Error('fehlt'); return r.arrayBuffer(); })
          .then(function (buf) { return ort.InferenceSession.create(new Uint8Array(buf), { executionProviders: ['wasm'] }); })
          .then(function (s) { return s.run({ bild: new ort.Tensor('uint8', new Uint8Array(d.n * d.n * 4), [1, d.n, d.n, 4]) }).then(function () { sitzung = s; }); })
          .then(function () { self.postMessage({ was: 'bereit' }); }, function () { self.postMessage({ was: 'fehler' }); });
      } else if (d.was === 'bild') {
        if (!sitzung) { self.postMessage({ was: 'p', p: null }); return; }
        sitzung.run({ bild: new ort.Tensor('uint8', new Uint8Array(d.buf), [1, d.n, d.n, 4]) })
          .then(function (aus) { self.postMessage({ was: 'p', p: Array.prototype.slice.call(aus.p.data) }); },
            function () { self.postMessage({ was: 'p', p: null }); });
      }
    };
  }
  function erkLaden() {
    if (erkBereit) return erkBereit;
    erkBereit = new Promise(function (ok) {
      if (!window.Worker || !window.WebAssembly) { st.modell = 'fehlt'; return ok(false); }
      try {
        var u = URL.createObjectURL(new Blob(['(' + erkFaden.toString() + ')()'], { type: 'text/javascript' }));
        erkW = new Worker(u);
      } catch (e) { st.modell = 'fehlt'; return ok(false); }
      st.modell = 'laedt';
      var zeit = setTimeout(function () { st.modell = 'fehlt'; ok(false); }, 60000);
      erkW.onmessage = function (e) {
        var d = e.data;
        if (d.was === 'bereit') { clearTimeout(zeit); st.modell = 'bereit'; ok(true); }
        else if (d.was === 'fehler') { clearTimeout(zeit); st.modell = 'fehlt'; ok(false); }
        else if (d.was === 'p' && erkWarte) { var w = erkWarte; erkWarte = null; w(d.p); }
      };
      erkW.onerror = function (e) { if (e && e.preventDefault) e.preventDefault(); clearTimeout(zeit); st.modell = 'fehlt'; ok(false); if (erkWarte) { var w = erkWarte; erkWarte = null; w(null); } };
      erkW.postMessage({ was: 'laden', basen: [new URL('../kamera-entwurf/modell/', location.href).href, new URL('../modell/', location.href).href], n: ERK_N });
    });
    return erkBereit;
  }
  function erkenne(buf) {
    return erkLaden().then(function (da) {
      if (!da || st.modell !== 'bereit') return null;
      return new Promise(function (ok) {
        var zeit = setTimeout(function () { erkWarte = null; ok(null); }, 20000);
        erkWarte = function (p) { clearTimeout(zeit); ok(p); };
        erkW.postMessage({ was: 'bild', buf: buf, n: ERK_N }, [buf]);
      });
    });
  }

  // ---------- Einlesen ----------
  var cvKlein = document.createElement('canvas'), cvErk = document.createElement('canvas');
  cvErk.width = cvErk.height = ERK_N;

  function ladeBild(datei) {
    return new Promise(function (ok) {
      var u = URL.createObjectURL(datei), img = new Image();
      img.onload = function () { ok({ img: img, frei: function () { URL.revokeObjectURL(u); img.src = ''; } }); };
      img.onerror = function () { URL.revokeObjectURL(u); ok(null); };
      img.src = u;
    });
  }
  // Vorschaubild (kurze Seite 512) und das Quadrat fürs Modell (mittlere 87,5 %, wie beim Lernen)
  function rechne(img) {
    var w = img.naturalWidth, hh = img.naturalHeight, f = 512 / Math.min(w, hh);
    if (f > 1) f = 1;
    cvKlein.width = Math.round(w * f); cvKlein.height = Math.round(hh * f);
    var c = cvKlein.getContext('2d'); c.imageSmoothingQuality = 'high'; c.drawImage(img, 0, 0, cvKlein.width, cvKlein.height);
    var s = Math.round(Math.min(cvKlein.width, cvKlein.height) * 0.875), e = cvErk.getContext('2d', { willReadFrequently: true });
    e.imageSmoothingQuality = 'high';
    e.drawImage(cvKlein, (cvKlein.width - s) / 2, (cvKlein.height - s) / 2, s, s, 0, 0, ERK_N, ERK_N);
    var buf = e.getImageData(0, 0, ERK_N, ERK_N).data.buffer, quer = cvKlein.width / cvKlein.height;
    return new Promise(function (ok) { cvKlein.toBlob(function (b) { ok({ bild: b, buf: buf, quer: quer }); }, 'image/jpeg', 0.8); });
  }

  function lies(dateien) {
    var liste = Array.prototype.slice.call(dateien);
    if (!liste.length) return;
    st.lauf = { n: liste.length, i: 0, neu: [], doppelt: 0 };
    if (st.sicht.name === 'start') st.sicht = { name: 'liste' };
    zeichne();
    erkLaden();
    var kette = Promise.resolve();
    liste.forEach(function (datei) {
      kette = kette.then(function () { return liesEins(datei); }).then(function () { st.lauf.i++; zeichneLauf(); });
    });
    kette.then(function () {
      var neuListe = st.lauf.neu.slice(), neu = neuListe.length, dop = st.lauf.doppelt;
      st.lauf = null;
      sortiere();
      notiere('auswahl', { gewaehlt: liste.length, neu: neu, doppelt: dop, modell: st.modell });
      // Direkt in den Einsatz mit den neuen Fotos – nicht in der Liste stehen bleiben und suchen (Tims Wunsch).
      var neueIds = {}; neuListe.forEach(function (id) { neueIds[id] = true; });
      var ziel = st.einsaetze.map(function (e) { return { e: e, n: e.fotos.filter(function (id) { return neueIds[id]; }).length }; })
        .filter(function (x) { return x.n; }).sort(function (a, b) { return (b.e.vorgang ? 1 : 0) - (a.e.vorgang ? 1 : 0) || b.n - a.n || b.e.t0 - a.e.t0; })[0];
      if (ziel) st.sicht = { name: 'einsatz', id: ziel.e.id, art: 'kat' };
      merkeStand(); zeichne();
    });
  }
  function liesEins(datei) {
    return X.lies(datei).then(function (x) {
      var t = x.t || datei.lastModified || Date.now();
      var id = 'f' + t + '-' + datei.size;
      if (st.fotos[id]) { st.lauf.doppelt++; return; }
      var f = { id: id, name: datei.name, datei: datei, t: t, zeitAusFoto: !!x.t, lat: x.lat, lon: x.lon, hpe: x.hpe, brenn35: x.brenn35,
        weit: !!(x.brenn35 && x.brenn35 < 20), p: null, bild: null, quer: 4 / 3, katAuto: null, katHand: null, raus: false };
      return ladeBild(datei).then(function (b) {
        if (!b) return null;
        return rechne(b.img).then(function (r) { b.frei(); f.bild = r.bild; f.quer = r.quer; return erkenne(r.buf); }, function () { b.frei(); return null; });
      }).then(function (p) {
        f.p = p; st.fotos[id] = f; st.lauf.neu.push(id);
        return merkeFoto(f);
      });
    }).catch(function () { /* ein Foto, das sich nicht lesen lässt, hält die anderen nicht auf */ });
  }

  // ---------- Sortieren ----------
  function sortiere() {
    var fest = st.einsaetze.filter(function (e) { return e.fest; });
    var inFest = {};
    fest.forEach(function (e) { e.fotos.forEach(function (id) { inFest[id] = true; }); });
    var frei = Object.keys(st.fotos).filter(function (id) { return !inFest[id]; }).map(function (id) { return st.fotos[id]; });
    var r = S.trenne(frei, fest.map(function (e) { return { id: e.id, fotos: fotosVon(e) }; }));
    st.einsaetze = r.einsaetze.map(function (e) {
      return { id: e.id, fest: e.fest, fotos: e.fotos, fragen: e.fragen, nah: e.nah, t0: e.t0, t1: e.t1, ort: !!e.mitte };
    });
    st.einsaetze.forEach(kategorisiere);
    ordneZu();
  }
  function kategorisiere(e) {
    var k = S.kategorien(fotosVon(e));
    e.fotos.forEach(function (id) {
      var f = st.fotos[id];
      if (f && f.katAuto !== k[id].kat) { f.katAuto = k[id].kat; merkeFoto(f); }
    });
  }
  function frischeAuf(e) {             // nach einer Änderung von Hand: Zeiten und Kategorien neu
    var fs = fotosVon(e).sort(function (a, b) { return a.t - b.t; });
    e.fotos = fs.map(function (f) { return f.id; });
    if (fs.length) { e.t0 = fs[0].t; e.t1 = fs[fs.length - 1].t; }
    kategorisiere(e);
  }
  function raeumeAuf() { st.einsaetze = st.einsaetze.filter(function (e) { return e.fotos.length; }); }

  // Was in einem Einsatz noch offen ist
  function stand(e) {
    var fs = fotosVon(e), da = {};
    fs.forEach(function (f) { da[kat(f)] = (da[kat(f)] || 0) + 1; });
    var unterirdisch = !!da.tiefenlage;
    // Kennt die Seite den Vorgang vom Rechner, gilt dessen Liste (z. B. totes Kabel: weniger Kategorien).
    var vom = e.vorgang && Array.isArray(e.vorgang.pflicht) ? e.vorgang.pflicht : null, braucht = {};
    KATS.forEach(function (k) { braucht[k.id] = vom ? vom.indexOf(k.id) >= 0 : (k.pflicht && unterirdisch); });
    var fehlt = KATS.filter(function (k) { return braucht[k.id] && !da[k.id]; }).map(function (k) { return k.name; });
    var fragen = e.fragen.filter(function (q) {
      if (st.erledigt[frageKey(e.id, q)]) return false;
      return q.art !== 'ohne-satz' || st.einsaetze.length > 1;     // nur fragen, wenn es etwas zum Zusammenlegen gibt
    });
    var drin = fs.filter(function (f) { return !f.raus; }), zuGeben = drin.filter(function (f) { return !f.abgegeben; });
    return { fehlt: fehlt, fragen: fragen, offen: da.offen || 0, n: drin.length, da: da, unterirdisch: unterirdisch, braucht: braucht, vom: !!vom,
      zuGeben: zuGeben, abgegeben: drin.length > 0 && !zuGeben.length };
  }

  // ---------- Abgeben ----------
  var KAT_REIHE = { umfeld: 0, vorher: 1, tiefenlage: 2, firmierung: 3, nachher: 4, lageplan: 5, offen: 6 };
  function mitteVon(fs) {
    var mit = fs.filter(function (f) { return typeof f.lat === 'number' && typeof f.lon === 'number'; });
    if (!mit.length) return { lat: null, lon: null };
    return { lat: mit.reduce(function (a, f) { return a + f.lat; }, 0) / mit.length, lon: mit.reduce(function (a, f) { return a + f.lon; }, 0) / mit.length };
  }
  function blattAnmelden(danach, hinweis) {
    // Oben statt unten: So schiebt sich die Tastatur nicht über die Felder (Tims Befund vom 19.12.2026).
    zeigeBlatt('<form class="blatt-koerper" data-form="anmelden" data-danach="' + h(danach || '') + '"><h2>Anmelden</h2>' +
      '<p>Mit E-Mail und Passwort der Erweiterung.</p>' +
      (hinweis ? '<div class="hinweis pruefen">' + ic('frage') + '<div><strong>' + h(hinweis) + '</strong></div></div>' : '') +
      '<label class="feld"><span>E-Mail</span><input type="email" name="email" autocomplete="username" inputmode="email" autocapitalize="off" autocorrect="off" spellcheck="false" required></label>' +
      '<label class="feld"><span>Passwort</span><input type="password" name="passwort" autocomplete="current-password" required></label>' +
      '<div class="blatt-reihe"><button type="button" class="knopf still" data-tu="zu">Abbrechen</button><button type="submit" class="knopf haupt">Anmelden</button></div></form>', true);
    var erstes = blatt.querySelector('input[name=email]'); if (erstes) erstes.focus();
  }
  function blattAbgeben(e) {
    var s = stand(e), n = s.zuGeben.length;
    if (!A.sitzung()) return blattAnmelden(e.id);
    zeigeBlatt('<div class="blatt-koerper"><h2>' + anz(n, 'Foto', 'Fotos') + ' abgeben?</h2><p class="warte">Suche deinen Rechner …</p></div>');
    A.geraete().then(function (g) {
      if (st.sicht.name !== 'einsatz' || st.sicht.id !== e.id || !blatt.open) return;
      var hinweise = '';
      if (s.fehlt.length) hinweise += '<div class="hinweis pruefen">' + ic('fehlt') + '<div><strong>Es fehlt: ' + h(s.fehlt.join(', ')) + '</strong><span>Du kannst trotzdem abgeben und später nachliefern.</span></div></div>';
      if (s.offen) hinweise += '<div class="hinweis pruefen">' + ic('frage') + '<div><strong>' + anz(s.offen, 'Foto ist', 'Fotos sind') + ' noch keiner Kategorie zugeordnet.</strong><span>Am Rechner ordnest du sie im Foto-Assistenten zu.</span></div></div>';
      var rechner = g.length === 1 ? 'Verschlüsselt für deinen Rechner (' + h(g[0].name) + ').' :
        'Verschlüsselt für ' + g.length + ' Rechner deines Kontos: ' + g.map(function (x) { return h(x.name); }).join(', ') + '.';
      zeigeBlatt('<div class="blatt-koerper"><h2>' + anz(n, 'Foto', 'Fotos') + ' abgeben?</h2><p>' + rechner + ' Lass die Seite offen, bis alles oben ist.</p>' + hinweise +
        '<div class="blatt-reihe"><button class="knopf still" data-tu="zu">Abbrechen</button><button class="knopf haupt" data-tu="abgeben-ja">Abgeben</button></div></div>');
    }, function (err) { zeigeFehler(e, err); });
  }
  function zeigeFehler(e, err) {
    if (err && err.art === 'anmeldung') return blattAnmelden(e.id, err.message);
    var nochmal = st.abgabe && st.abgabe.lauf;
    zeigeBlatt('<div class="blatt-koerper"><h2>' + (nochmal ? 'Nicht alles ist oben' : 'Abgeben geht gerade nicht') + '</h2><p>' + h((err && err.message) || 'Unbekannter Fehler') +
      (nochmal ? ' ' + st.abgabe.lauf.fertig + ' von ' + st.abgabe.n + ' Fotos sind schon oben, sie werden nicht noch einmal geladen.' : '') + '</p>' +
      '<div class="blatt-reihe"><button class="knopf still" data-tu="abgabe-zu">Schließen</button><button class="knopf haupt" data-tu="abgeben-ja">Noch einmal versuchen</button></div></div>');
  }
  function zeichneAbgabe() {
    var a = st.abgabe; if (!a) return;
    var el = blatt.querySelector('.abgabe-lauf');
    if (!el) {
      zeigeBlatt('<div class="blatt-koerper abgabe-lauf"><h2>Gebe ab …</h2><p class="lauf-text"></p><span class="lauf-balken"><i></i></span><p class="leise">Seite offen lassen. Das iPhone lädt nicht weiter, wenn Safari im Hintergrund ist.</p></div>');
      el = blatt.querySelector('.abgabe-lauf');
    }
    el.querySelector('.lauf-text').textContent = a.schritt === 'liste' ? 'Schließe ab …' : a.i + ' von ' + a.n + ' oben';
    el.querySelector('.lauf-balken i').style.width = Math.round(100 * a.i / a.n) + '%';
  }
  function gibAb(e) {
    var vorher = st.abgabe && st.abgabe.id === e.id ? st.abgabe : null;
    var fs = vorher ? vorher.fotos : stand(e).zuGeben.slice().sort(function (a, b) { return (KAT_REIHE[kat(a)] - KAT_REIHE[kat(b)]) || (a.t - b.t); });
    if (!fs.length) return;
    var m = mitteVon(fs);
    st.abgabe = { id: e.id, i: vorher && vorher.lauf ? vorher.lauf.fertig : 0, n: fs.length, schritt: 'foto', fotos: fs, lauf: vorher ? vorher.lauf : null };
    zeichneAbgabe();
    var daten = fs.map(function (f) { return { datei: f.datei, bild: f.bild, name: f.name, t: f.t, lat: f.lat, lon: f.lon, hpe: f.hpe, kat: kat(f) }; });
    A.gibAb({ t0: e.t0, t1: e.t1, lat: m.lat, lon: m.lon, vorgang: e.vorgang ? e.vorgang.id : null }, daten, st.abgabe.lauf, function (x) {
      if (!st.abgabe) return; st.abgabe.i = x.i; st.abgabe.schritt = x.schritt; zeichneAbgabe();
    }).then(function (r) {
      fs.forEach(function (f) { f.abgegeben = true; });
      st.abgabe = null; st.abgabeFertig = e.id;
      notiere('abgegeben', { einsatz: e.id, fotos: r.n, rechner: r.rechner });
      zeigeBlatt('<div class="blatt-koerper fertig"><div class="fertig-zeichen">' + ic('haken') + '</div><h2>Abgegeben</h2>' +
        '<p>' + anz(r.n, 'Foto taucht', 'Fotos tauchen') + ' am Rechner von selbst im Foto-Assistenten auf.</p>' +
        htmlHome(true) + '<button class="knopf haupt breit" data-tu="abgabe-zu">Fertig</button></div>');
      zeichneHinten();
    }, function (err) {
      if (st.abgabe) st.abgabe.lauf = err.lauf || st.abgabe.lauf;
      zeigeFehler(e, err);
    });
  }
  function zeichneHinten() { var offen = blatt.open; zeichne(); if (offen && !blatt.open) blatt.showModal(); }

  // ---------- Handgriffe ----------
  function setzeKat(f, ziel) {
    var vorher = kat(f);
    if (ziel === 'raus') f.raus = true; else { f.raus = false; f.katHand = ziel; }
    notiere(ziel === 'raus' ? 'raus' : 'kategorie', { foto: f.id, von: vorher, nach: ziel, vorschlag: f.katAuto, p: f.p });
    merkeFoto(f); merkeStand();
  }
  function teile(e, abId) {
    var i = e.fotos.indexOf(abId);
    if (i <= 0) return null;
    var neu = { id: 'h-' + abId + '-' + Date.now(), fest: true, fotos: e.fotos.slice(i), fragen: [], nah: [e.id], t0: 0, t1: 0, ort: e.ort };
    e.fotos = e.fotos.slice(0, i); e.fest = true; e.fragen = [];
    st.einsaetze.push(neu); frischeAuf(e); frischeAuf(neu);
    notiere('geteilt', { einsatz: e.id, ab: abId, neu: neu.id, vorn: e.fotos.length, hinten: neu.fotos.length });
    merkeStand();
    return neu;
  }
  function legeZusammen(e, anderer) {
    e.fotos = e.fotos.concat(anderer.fotos); e.fest = true; e.fragen = []; anderer.fotos = [];
    raeumeAuf(); frischeAuf(e);
    notiere('zusammengelegt', { einsatz: e.id, mit: anderer.id, fotos: e.fotos.length });
    merkeStand();
  }
  function verschiebe(f, von, nach) {
    von.fotos = von.fotos.filter(function (id) { return id !== f.id; }); nach.fotos.push(f.id);
    von.fest = nach.fest = true;
    raeumeAuf(); if (von.fotos.length) frischeAuf(von); frischeAuf(nach);
    notiere('verschoben', { foto: f.id, von: von.id, nach: nach.id });
    merkeStand();
  }

  // ---------- Zeichnen ----------
  function zeichne() {
    var s = st.sicht;
    document.body.dataset.sicht = s.name;
    if (s.name === 'einsatz' && !einsatz(s.id)) s = st.sicht = { name: 'liste' };
    if (s.name === 'start' && Object.keys(st.fotos).length) s = st.sicht = { name: 'liste' };
    if (s.name === 'liste' && !Object.keys(st.fotos).length && !st.lauf) s = st.sicht = { name: 'start' };
    app.innerHTML = s.name === 'start' ? htmlStart() : s.name === 'einsatz' ? htmlEinsatz(einsatz(s.id)) : htmlListe();
    window.scrollTo(0, s.y || 0);
  }
  function zeichneLauf() {
    var el = document.getElementById('lauf');
    if (!el || !st.lauf) return;
    el.querySelector('.lauf-text').textContent = 'Lese Foto ' + Math.min(st.lauf.i + 1, st.lauf.n) + ' von ' + st.lauf.n;
    el.querySelector('.lauf-balken i').style.width = Math.round(100 * st.lauf.i / st.lauf.n) + '%';
    var raster = document.getElementById('eingang'), id = st.lauf.neu[st.lauf.neu.length - 1];
    if (raster && id && !raster.querySelector('[data-foto="' + id + '"]')) raster.insertAdjacentHTML('beforeend', kachel(st.fotos[id], 'klein'));
  }

  function htmlStart() {
    var gesucht = st.vorgaenge.slice(0, 3).map(function (v) { return htmlGesucht(v); }).join('');
    var konto = A.sitzung() ? '' : '<button class="knopf still" data-tu="anmelden">Anmelden und sehen, was gesucht ist</button>';
    return '<section class="start">' +
      '<div class="start-zeichen">' + ic('fotos') + '</div>' +
      '<h1>Fotos abgeben</h1>' +
      (gesucht || '<p>Wähle alle Fotos aus, auch von mehreren Baustellen. Die Seite ordnet sie nach Einsatz und Kategorie.</p>') +
      '<button class="knopf haupt gross" data-tu="waehlen">' + ic('fotos') + '<span>Fotos auswählen</span></button>' + konto +
      htmlHome() +
      '</section>';
  }

  function ortHinweis() {
    var alle = Object.keys(st.fotos).map(function (id) { return st.fotos[id]; });
    var ohne = alle.filter(function (f) { return typeof f.lat !== 'number'; }).length;
    if (!ohne || !alle.length) return '';
    return '<div class="hinweis pruefen">' + ic('ort') + '<div><strong>' + (ohne === alle.length ? 'Kein Foto hat einen Ort.' : ohne + ' von ' + alle.length + ' Fotos haben keinen Ort.') +
      '</strong><span>In der Fotoauswahl unter „Optionen“ den Standort mitgeben und die Fotos noch einmal auswählen.</span></div></div>';
  }

  function htmlListe() {
    var e = st.einsaetze.slice().sort(function (a, b) { return (b.vorgang ? 1 : 0) - (a.vorgang ? 1 : 0) || b.t0 - a.t0; });
    var kopf = '<header class="kopf"><h1>Einsätze</h1><button class="rund" data-tu="menue" aria-label="Mehr">' + ic('mehr') + '</button></header>';
    var lauf = st.lauf ? '<div class="lauf" id="lauf"><span class="lauf-text">Lese Foto 1 von ' + st.lauf.n + '</span><span class="lauf-balken"><i></i></span></div>' +
      '<div class="raster klein" id="eingang"></div>' : '';
    var modell = !st.lauf && st.modell === 'fehlt' ? '<div class="hinweis pruefen">' + ic('frage') + '<div><strong>Die Erkennung ließ sich nicht laden.</strong><span>Sortiert ist nur nach Ort und Zeit. Die Kategorien ordnest du von Hand zu.</span></div></div>' : '';
    var karten = e.map(function (x) {
      var s = stand(x), sp = spanne(x), fs = fotosVon(x).filter(function (f) { return !f.raus; });
      var marke = s.abgegeben ? '<span class="marke fertig">' + ic('haken') + 'Abgegeben</span>' :
        s.fehlt.length ? '<span class="marke fehlt">' + ic('fehlt') + s.fehlt.length + ' fehlt</span>' :
        (s.fragen.length || s.offen) ? '<span class="marke pruefen">' + ic('frage') + 'prüfen</span>' :
          '<span class="marke gut">' + ic('haken') + 'Nichts offen</span>';
      var streifen = fs.slice(0, 5).map(function (f) { return '<i style="background-image:url(' + url(f) + ')"></i>'; }).join('');
      return '<button class="karte" data-tu="oeffnen" data-id="' + h(x.id) + '">' +
        '<span class="karte-kopf"><span class="karte-tag">' + sp.tag + '</span>' + marke + '</span>' +
        '<span class="karte-zeile">' + (sp.zeit ? sp.zeit + ' · ' : '') + anz(s.n, 'Foto', 'Fotos') + '</span>' +
        (x.vorgang ? '<span class="karte-vorgang">' + ic('ort') + h(adresse(x.vorgang) || 'SM ' + x.vorgang.sm) + '</span>' : '') +
        '<span class="streifen">' + streifen + (fs.length > 5 ? '<b>+' + (fs.length - 5) + '</b>' : '') + '</span>' +
        '</button>';
    }).join('');
    var fuss = st.lauf ? '' : '<div class="fuss"><button class="knopf haupt" data-tu="waehlen">' + ic('plus') + '<span>Weitere Fotos auswählen</span></button></div>';
    return kopf + lauf + (st.lauf ? '' : ortHinweis() + modell) + '<div class="karten">' + karten + '</div>' + fuss;
  }

  function kachel(f, art) {
    return '<button class="kachel' + (art ? ' ' + art : '') + '" data-tu="foto" data-foto="' + h(f.id) + '" aria-label="Foto ' + uhr(f.t) + '">' +
      (f.bild ? '<img src="' + url(f) + '" alt="" loading="lazy" decoding="async">' : '<span class="kachel-leer">' + ic('fotos') + '</span>') + '</button>';
  }

  function htmlEinsatz(e) {
    var s = stand(e), sp = spanne(e), fs = fotosVon(e), nachZeit = st.sicht.art === 'zeit';
    var kopf = '<header class="kopf mit-zurueck"><button class="rund" data-tu="zurueck" aria-label="Zurück">' + ic('zurueck') + '</button>' +
      '<div class="kopf-titel"><h1>' + sp.tag + '</h1><span>' + (sp.zeit ? sp.zeit + ' · ' : '') + anz(s.n, 'Foto', 'Fotos') + '</span></div>' +
      '<button class="rund" data-tu="einsatz-menue" aria-label="Mehr">' + ic('mehr') + '</button></header>';
    var schalter = '<div class="schalter" role="tablist"><button role="tab" aria-selected="' + !nachZeit + '" data-tu="art" data-art="kat">Nach Kategorie</button>' +
      '<button role="tab" aria-selected="' + nachZeit + '" data-tu="art" data-art="zeit">Nach Zeit</button></div>';
    var fragen = s.fragen.map(function (q, i) {
      var d = FRAGE[q.art]; if (!d) return '';
      var ja = !d.ja ? '' : d.ja[0] === 'legen' ? '<button class="knopf klein" data-tu="zusammenlegen">' + d.ja[1] + '</button>' :
        '<button class="knopf klein" data-tu="frage-' + d.ja[0] + '" data-i="' + i + '">' + d.ja[1] + '</button>';
      return '<div class="hinweis pruefen">' + ic('frage') + '<div><strong>' + h(d.text(q.fotos.length)) + '</strong><span class="hinweis-knoepfe">' + ja +
        '<button class="knopf klein" data-tu="frage-gut" data-i="' + i + '">' + d.nein + '</button></span></div></div>';
    }).join('');
    var nah = e.nah && e.nah.length && !s.fragen.length ? '' : '';
    var koerper;
    if (nachZeit) {
      var mark = st.sicht.mark || [], teil = st.sicht.teil, sort = fs.slice().sort(function (a, b) { return a.t - b.t; }), out = '';
      sort.forEach(function (f, i) {
        if (i) {
          var pause = Math.round((f.t - sort[i - 1].t) / 60000);
          if (pause >= 2) out += '<div class="pause">' + (pause >= 120 ? Math.round(pause / 60) + ' Std.' : pause + ' Min.') + ' Pause</div>';
        }
        out += '<button class="kachel zeit' + (mark.indexOf(f.id) >= 0 ? ' markiert' : '') + (teil === f.id ? ' schnitt' : '') + (f.raus ? ' raus' : '') + '" data-tu="' + (st.sicht.schneiden ? 'schnitt' : 'foto') + '" data-foto="' + h(f.id) + '">' +
          (f.bild ? '<img src="' + url(f) + '" alt="" loading="lazy" decoding="async">' : '<span class="kachel-leer">' + ic('fotos') + '</span>') +
          '<span class="kachel-zeit">' + uhr(f.t) + '</span></button>';
      });
      var leiste = st.sicht.schneiden ?
        '<div class="fuss"><div class="fuss-text">' + (teil ? 'Ab ' + uhr(st.fotos[teil].t) + ' Uhr beginnt ein neuer Einsatz.' : 'Tippe auf das erste Foto des zweiten Einsatzes.') + '</div>' +
        '<div class="fuss-reihe"><button class="knopf still" data-tu="schneiden-aus">Abbrechen</button><button class="knopf haupt" data-tu="schneiden-ja"' + (teil ? '' : ' disabled') + '>' + ic('teilen') + '<span>Teilen</span></button></div></div>' :
        '<div class="fuss"><button class="knopf" data-tu="schneiden">' + ic('teilen') + '<span>Einsatz teilen</span></button></div>';
      koerper = '<div class="raster zeit">' + out + '</div>' + leiste;
    } else {
      var gruppen = KATS.map(function (k) {
        var g = fs.filter(function (f) { return kat(f) === k.id; });
        if (!g.length && !s.braucht[k.id]) {
          if (k.id !== 'tiefenlage' || s.vom) return '';
          // ohne Tiefenlage-Fotos: ruhiger Hinweis statt „fehlt“ – bei einem APL braucht es keine
          return '<section class="block ruhig">' + ic('k-tiefenlage') + '<div><b>Tiefenlage</b><span>Keine. Nötig nur bei Schäden unter der Erde.</span></div></section>';
        }
        // „Wand“ (Tims Wahl vom 18.12.2026): Jede Kategorie ist ein eigener Block, die Fotos füllen ihn ganz,
        // der Name liegt als Schild auf dem ersten Bild. Kein Foto wird versteckt. Fehlt ein Pflicht-Foto,
        // steht an seiner Stelle ein eigener Block, der die Fotoauswahl öffnet.
        if (!g.length) return '<button class="block luecke" data-tu="waehlen" aria-label="' + h(k.name) + ' fehlt. Foto hinzufügen">' +
          '<span class="luecke-zeichen">' + ic('k-' + k.id) + '</span><span class="luecke-text"><b>' + ic('fehlt') + h(k.name) + ' fehlt</b><span>Foto hinzufügen</span></span>' +
          '<span class="luecke-plus">' + ic('plus') + '</span></button>';
        return '<section class="block"><h2 class="schild">' + ic('k-' + k.id) + h(k.name) + '<i class="zahl">' + g.length + '</i></h2>' +
          '<div class="raster">' + g.map(function (f) { return kachel(f); }).join('') + '</div></section>';
      }).join('');
      var offen = fs.filter(function (f) { return kat(f) === 'offen'; }), raus = fs.filter(function (f) { return f.raus; });
      var offenHtml = offen.length ? '<section class="block"><h2 class="schild pruefen">' + ic('frage') + 'Noch zuordnen<i class="zahl">' + offen.length + '</i></h2><div class="raster">' + offen.map(function (f) { return kachel(f); }).join('') + '</div></section>' : '';
      var rausHtml = raus.length ? '<details class="gruppe raus"><summary>Aussortiert (' + raus.length + ')</summary><div class="raster">' + raus.map(function (f) { return kachel(f); }).join('') + '</div></details>' : '';
      var offenText = s.fehlt.length ? '<span class="warn">' + ic('fehlt') + (s.fehlt.length === 1 ? '1 Kategorie fehlt' : s.fehlt.length + ' Kategorien fehlen') + '</span>' :
        offen.length ? '<span class="warn">' + ic('frage') + anz(offen.length, 'Foto', 'Fotos') + ' ohne Kategorie</span>' : '<span class="gut">' + ic('haken') + 'Nichts offen</span>';
      var fuss = s.abgegeben ? '<div class="fuss schwebt fertig"><div class="fuss-text gut">' + ic('haken') + '<span>Abgegeben. Die Fotos tauchen am Rechner von selbst auf.</span></div></div>' :
        '<div class="fuss schwebt"><div class="fuss-stand"><b>' + (s.zuGeben.length < s.n ? anz(s.zuGeben.length, 'neues Foto', 'neue Fotos') : anz(s.n, 'Foto', 'Fotos')) + '</b>' + offenText + '</div>' +
        '<button class="knopf haupt" data-tu="abgeben"' + (s.zuGeben.length ? '' : ' disabled') + '><span>Abgeben</span></button></div>';
      koerper = offenHtml + gruppen + rausHtml + fuss;
    }
    return kopf + (e.vorgang ? htmlGesucht(e.vorgang, true) : '') + fragen + nah + schalter + koerper;
  }

  // ---------- Blätter ----------
  function zeigeBlatt(html, oben) {
    blatt.classList.toggle('oben', !!oben);
    blatt.innerHTML = html;
    if (!blatt.open) blatt.showModal();
  }
  function schliesseBlatt() { if (blatt.open) blatt.close(); blatt.innerHTML = ''; }

  function blattFoto(f) {
    var e = st.einsaetze.filter(function (x) { return x.fotos.indexOf(f.id) >= 0; })[0], jetzt = kat(f);
    var knoepfe = KATS.map(function (k) {
      return '<button class="wahl' + (jetzt === k.id ? ' an' : '') + '" data-tu="kat" data-kat="' + k.id + '" data-foto="' + h(f.id) + '">' + (jetzt === k.id ? ic('haken') : '') + '<span>' + h(k.name) + '</span></button>';
    }).join('');
    var andere = st.einsaetze.filter(function (x) { return x !== e; }).sort(function (a, b) { return Math.abs(a.t0 - f.t) - Math.abs(b.t0 - f.t); });
    zeigeBlatt('<div class="blatt-bild">' + (f.bild ? '<img src="' + url(f) + '" alt="">' : '') + '<button class="rund hell" data-tu="zu" aria-label="Schließen">' + ic('raus') + '</button></div>' +
      '<div class="blatt-koerper"><div class="wahlen">' + knoepfe + '</div>' +
      '<div class="blatt-reihe"><button class="knopf' + (f.raus ? ' an' : '') + '" data-tu="kat" data-kat="raus" data-foto="' + h(f.id) + '">' + ic('raus') + '<span>' + (f.raus ? 'Ist aussortiert' : 'Raus') + '</span></button>' +
      (andere.length ? '<button class="knopf still" data-tu="foto-verschieben" data-foto="' + h(f.id) + '">Anderer Einsatz</button>' : '') + '</div></div>');
  }
  function blattListe(titel, eintraege) {
    zeigeBlatt('<div class="blatt-koerper"><h2>' + h(titel) + '</h2><div class="liste">' + eintraege.join('') + '</div>' +
      '<button class="knopf still breit" data-tu="zu">Abbrechen</button></div>');
  }
  function zeileEinsatz(x, tu, extra) {
    var sp = spanne(x);
    return '<button class="zeile" data-tu="' + tu + '" data-id="' + h(x.id) + '"' + (extra || '') + '><strong>' + sp.tag + '</strong><span>' + (sp.zeit ? sp.zeit + ' · ' : '') + anz(x.fotos.length, 'Foto', 'Fotos') + '</span></button>';
  }

  // ---------- Bedienung ----------
  document.addEventListener('click', function (ev) {
    var k = ev.target.closest('[data-tu]');
    if (!k) { if (ev.target === blatt && !blatt.querySelector('.abgabe-lauf')) schliesseBlatt(); return; }
    var tu = k.dataset.tu, s = st.sicht, e = s.name === 'einsatz' ? einsatz(s.id) : null, f = k.dataset.foto ? st.fotos[k.dataset.foto] : null;

    if (tu === 'waehlen') { schliesseBlatt(); wahl.value = ''; wahl.click(); }
    else if (tu === 'zu') schliesseBlatt();
    else if (tu === 'oeffnen') { st.sicht = { name: 'einsatz', id: k.dataset.id, art: 'kat' }; zeichne(); }
    else if (tu === 'zurueck') { st.sicht = { name: 'liste' }; zeichne(); }
    else if (tu === 'art') { st.sicht = { name: 'einsatz', id: s.id, art: k.dataset.art }; zeichne(); }
    else if (tu === 'foto' && f) blattFoto(f);
    else if (tu === 'kat' && f) {
      var y = window.scrollY;
      setzeKat(f, k.dataset.kat); schliesseBlatt(); st.sicht.y = y; zeichne(); st.sicht.y = 0;
    }
    else if (tu === 'menue') {
      blattListe('Mehr', [
        '<button class="zeile" data-tu="waehlen"><strong>Weitere Fotos auswählen</strong></button>',
        A.sitzung() ? '<button class="zeile" data-tu="abmelden"><strong>Abmelden</strong><span>' + h(A.sitzung().email) + '</span></button>' :
          '<button class="zeile" data-tu="anmelden"><strong>Anmelden</strong><span>Zum Abgeben an deinen Rechner</span></button>',
        '<button class="zeile" data-tu="protokoll"><strong>Protokoll sichern</strong><span>Für die Auswertung des Tests, ohne Bilder</span></button>',
        '<button class="zeile warn" data-tu="leeren"><strong>Alles leeren</strong><span>Die Fotos in der Galerie bleiben</span></button>'
      ]);
    }
    else if (tu === 'protokoll') { schliesseBlatt(); protokollDatei(); }
    else if (tu === 'anmelden') blattAnmelden('');
    else if (tu === 'abmelden') { A.abmelden(); schliesseBlatt(); melde('Abgemeldet'); }
    else if (tu === 'abgeben' && e) blattAbgeben(e);
    else if (tu === 'abgeben-ja' && e) gibAb(e);
    else if (tu === 'abgabe-zu') {
      if (st.abgabe && !st.abgabe.lauf) st.abgabe = null;
      // Nach dem Abgeben zurück dorthin, wo man Neues auswählt: Was oben ist, verlässt die Seite.
      var fertig = st.abgabeFertig ? einsatz(st.abgabeFertig) : null; st.abgabeFertig = null;
      if (fertig) {
        fertig.fotos = fertig.fotos.filter(function (id) {
          var x = st.fotos[id]; if (!x || !x.abgegeben) return true;
          if (urls[id]) { URL.revokeObjectURL(urls[id]); delete urls[id]; }
          delete st.fotos[id]; return false;
        });
        raeumeAuf();
        st.sicht = { name: Object.keys(st.fotos).length ? 'liste' : 'start' };
      }
      schliesseBlatt(); zeichne();
    }
    else if (tu === 'installieren') {
      var f = installFrage; installFrage = null;
      if (f) { try { f.prompt(); } catch (err) { /* schon gezeigt */ } }
      if (!blatt.open) zeichne();
    }
    else if (tu === 'home-weg') { try { localStorage.setItem('sdb_abgabe_home_weg', '1'); } catch (err) { /* privater Modus */ } zeichne(); }
    else if (tu === 'leeren') {
      zeigeBlatt('<div class="blatt-koerper"><h2>Alles leeren?</h2><p>Die Seite vergisst alle Fotos und deine Zuordnungen. In deiner Galerie bleibt alles, wie es ist.</p>' +
        '<div class="blatt-reihe"><button class="knopf still" data-tu="zu">Abbrechen</button><button class="knopf haupt" data-tu="leeren-ja">Leeren</button></div></div>');
    }
    else if (tu === 'leeren-ja') {
      Object.keys(urls).forEach(function (id) { URL.revokeObjectURL(urls[id]); }); urls = {};
      st.fotos = {}; st.einsaetze = []; st.erledigt = {}; st.protokoll = []; st.sicht = { name: 'start' };
      schliesseBlatt(); zeichne();
    }
    else if (tu === 'einsatz-menue' && e) {
      blattListe('Einsatz', [
        '<button class="zeile" data-tu="schneiden"><strong>Einsatz teilen</strong><span>Wenn hier zwei Baustellen zusammen liegen</span></button>',
        st.einsaetze.length > 1 ? '<button class="zeile" data-tu="zusammenlegen"><strong>Mit einem anderen zusammenlegen</strong></button>' : '',
        '<button class="zeile" data-tu="protokoll"><strong>Protokoll sichern</strong><span>Für die Auswertung des Tests, ohne Bilder</span></button>'
      ]);
    }
    else if (tu === 'schneiden' && e) { schliesseBlatt(); st.sicht = { name: 'einsatz', id: e.id, art: 'zeit', schneiden: true }; zeichne(); }
    else if (tu === 'schneiden-aus' && e) { st.sicht = { name: 'einsatz', id: e.id, art: 'zeit' }; zeichne(); }
    else if (tu === 'schnitt' && f && e) {
      var sort = e.fotos.slice().sort(function (a, b) { return st.fotos[a].t - st.fotos[b].t; });
      if (sort[0] === f.id) return;
      s.teil = f.id; s.y = window.scrollY; zeichne(); s.y = 0;
    }
    else if (tu === 'schneiden-ja' && e && s.teil) {
      frischeAuf(e); teile(e, s.teil);
      st.sicht = { name: 'liste' }; zeichne();
    }
    else if (tu === 'zusammenlegen' && e) {
      var andere = st.einsaetze.filter(function (x) { return x !== e; }).sort(function (a, b) {
        var an = e.nah.indexOf(a.id) >= 0 ? 0 : 1, bn = e.nah.indexOf(b.id) >= 0 ? 0 : 1;
        return an - bn || Math.abs(a.t0 - e.t0) - Math.abs(b.t0 - e.t0);
      });
      blattListe('Zusammenlegen mit', andere.map(function (x) { return zeileEinsatz(x, 'zusammen-ja'); }));
    }
    else if (tu === 'zusammen-ja' && e) { var a = einsatz(k.dataset.id); if (a) legeZusammen(e, a); schliesseBlatt(); zeichne(); }
    else if (tu === 'foto-verschieben' && f) {
      var von = st.einsaetze.filter(function (x) { return x.fotos.indexOf(f.id) >= 0; })[0];
      var ziele = st.einsaetze.filter(function (x) { return x !== von; }).sort(function (a, b) { return Math.abs(a.t0 - f.t) - Math.abs(b.t0 - f.t); });
      blattListe('In welchen Einsatz?', ziele.map(function (x) { return zeileEinsatz(x, 'verschieben-ja', ' data-foto="' + h(f.id) + '"'); }));
    }
    else if (tu === 'verschieben-ja' && f) {
      var v = st.einsaetze.filter(function (x) { return x.fotos.indexOf(f.id) >= 0; })[0], n = einsatz(k.dataset.id);
      if (v && n) verschiebe(f, v, n);
      schliesseBlatt(); zeichne();
    }
    else if (tu.indexOf('frage-') === 0 && e) {
      var q = stand(e).fragen[+k.dataset.i];
      if (!q) return;
      if (tu === 'frage-gut') { st.erledigt[frageKey(e.id, q)] = true; notiere('frage', { einsatz: e.id, frage: q.art, antwort: FRAGE[q.art].nein, fotos: q.fotos }); merkeStand(); zeichne(); }
      else if (tu === 'frage-zeigen') { st.sicht = { name: 'einsatz', id: e.id, art: 'zeit', mark: q.fotos }; zeichne(); }
      else if (tu === 'frage-teilen') { st.sicht = { name: 'einsatz', id: e.id, art: 'zeit', schneiden: true, mark: q.fotos, teil: q.fotos[0] }; zeichne(); }
    }
  });
  // Während des Hochladens bleibt das Blatt zu (kein Wegwischen mit Esc), sonst sieht man den Stand nicht mehr.
  blatt.addEventListener('cancel', function (ev) { if (blatt.querySelector('.abgabe-lauf')) { ev.preventDefault(); return; } blatt.innerHTML = ''; });
  document.addEventListener('submit', function (ev) {
    var form = ev.target.closest('[data-form=anmelden]');
    if (!form) return;
    ev.preventDefault();
    var knopf = form.querySelector('[type=submit]'), danach = form.dataset.danach;
    knopf.disabled = true; knopf.textContent = 'Melde an …';
    A.anmelden(form.email.value, form.passwort.value).then(function () {
      form.passwort.value = '';
      ladeVorgaenge();
      var e = danach ? einsatz(danach) : null;
      if (e && st.sicht.name === 'einsatz' && st.sicht.id === e.id) blattAbgeben(e); else { schliesseBlatt(); melde('Angemeldet'); }
    }, function (err) {
      knopf.disabled = false; knopf.textContent = 'Anmelden';
      var alt = form.querySelector('.hinweis'); if (alt) alt.remove();
      form.querySelector('p').insertAdjacentHTML('afterend', '<div class="hinweis pruefen" role="alert">' + ic('fehlt') + '<div><strong>' + h(err.message) + '</strong></div></div>');
    });
  });
  wahl.addEventListener('change', function () { lies(wahl.files); });

  // ---------- Prüf-Haken (für den Test im Browser; erfundene Fotos ohne Dateien) ----------
  window.__abgabe = {
    stand: function () { return st; },
    ladeVorgaenge: ladeVorgaenge,
    ordneZu: ordneZu,
    kat: kat,
    zeichne: zeichne,
    lade: function (liste) {            // [{ t, lat, lon, hpe, weit, p, farbe }]
      var kette = Promise.resolve();
      liste.forEach(function (d, i) {
        kette = kette.then(function () {
          var c = document.createElement('canvas'); c.width = d.hoch ? 384 : 512; c.height = d.hoch ? 512 : 384;
          var x = c.getContext('2d'); x.fillStyle = d.farbe || '#94a3b8'; x.fillRect(0, 0, c.width, c.height);
          x.fillStyle = 'rgba(255,255,255,.35)'; x.fillRect(c.width * .2, c.height * .55, c.width * .6, c.height * .25);
          x.fillStyle = 'rgba(15,23,42,.6)'; x.font = '600 40px system-ui'; x.fillText(String(i + 1), 24, 56);
          return new Promise(function (ok) { c.toBlob(ok, 'image/jpeg', 0.8); }).then(function (b) {
            var id = 'f' + d.t + '-' + i;
            st.fotos[id] = { id: id, name: 'demo', t: d.t, zeitAusFoto: true, lat: d.lat, lon: d.lon, hpe: d.hpe, brenn35: d.weit ? 14 : 24, weit: !!d.weit,
              p: d.p || null, bild: b, datei: new File([b], 'demo-' + (i + 1) + '.jpg', { type: 'image/jpeg', lastModified: d.t }), quer: c.width / c.height, katAuto: null, katHand: null, raus: false };
          });
        });
      });
      return kette.then(function () { sortiere(); st.sicht = { name: 'liste' }; zeichne(); return st.einsaetze.length; });
    }
  };

  // Solange Fotos in der Seite liegen, vor dem Verlassen warnen (am iPhone greift das nicht immer).
  window.addEventListener('beforeunload', function (ev) { if (Object.keys(st.fotos).length) { ev.preventDefault(); ev.returnValue = ''; } });
  zeichne();
  ladeVorgaenge();
  // Zurück in der Seite (z. B. nach dem Fotografieren): nachsehen, ob am Rechner ein anderer Vorgang offen ist.
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && Date.now() - vorgangZeit > 15000) ladeVorgaenge(); });
})();
