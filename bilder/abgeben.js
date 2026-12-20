/* Abgabe-Seite · Anmelden, Verschlüsseln, Hochladen (ohne Oberfläche)
 *
 * Das Handy meldet sich mit dem Konto der Erweiterung an, holt die öffentlichen Schlüssel der Rechner dieses Kontos,
 * verschlüsselt jedes Foto noch am Handy (abgabe-krypto.js) und lädt es in den Ordner des Kontos:
 *   k/<Konto>/<Abgabe>/f001 … und zuletzt k/<Konto>/<Abgabe>/m (die Liste – erst mit ihr gilt die Abgabe als vollständig).
 *
 * Auf dem Handy liegt nichts Geheimes außer der Anmeldung selbst. Fotos, Orte und Kategorien verlassen das Handy
 * nur verschlüsselt. Design: docs/superpowers/specs/2026-12-18-abgabe-mit-konto-design.md
 */
(function () {
  'use strict';

  var SUPABASE_URL = 'https://cyrkntkjsjjwpdwqsgln.supabase.co';
  var KEY = 'sb_publishable_c5lGZdTqYvmC4TcecfjF2Q_NbjfPZnu';      // öffentlich, ohne Anmeldung ohne Rechte
  var BUCKET = 'photo-relay';
  var MERK = 'sdb_abgabe_sitzung';
  var MAX_KANTE = 2560;                                              // wie die bisherige Handy-Seite
  var K = window.SdbAbgabeKrypto;

  function fehler(text, art) { var e = new Error(text); e.art = art || 'fehler'; return e; }

  // ---------- Anmeldung ----------
  function lies() { try { return JSON.parse(localStorage.getItem(MERK) || 'null'); } catch (e) { return null; } }
  function schreibe(s) { try { if (s) localStorage.setItem(MERK, JSON.stringify(s)); else localStorage.removeItem(MERK); } catch (e) { /* privater Modus */ } }
  var sitzungJetzt = lies();

  function ausAntwort(d) {
    var u = d.user || {};
    return { access_token: d.access_token, refresh_token: d.refresh_token,
      expires_at: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
      email: u.email || '', konto: u.id || '', pw_gesetzt: !!(u.user_metadata && u.user_metadata.pw_gesetzt === true) };
  }
  function auth(pfad, body) {
    return fetch(SUPABASE_URL + '/auth/v1/' + pfad, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, d: d }; }); });
  }
  function anmelden(email, passwort) {
    return auth('token?grant_type=password', { email: String(email).trim(), password: passwort }).then(function (a) {
      if (!a.ok || !a.d.access_token) throw fehler(a.status === 400 ? 'E-Mail oder Passwort stimmt nicht.' : 'Anmelden hat nicht geklappt (' + a.status + ').', 'anmeldung');
      var s = ausAntwort(a.d);
      if (!s.pw_gesetzt) throw fehler('Vergib zuerst am Rechner in der Erweiterung ein eigenes Passwort. Danach kannst du dich hier anmelden.', 'passwort');
      sitzungJetzt = s; schreibe(s);
      return { email: s.email };
    }, function () { throw fehler('Keine Verbindung. Bitte Netz prüfen und noch einmal versuchen.', 'netz'); });
  }
  function abmelden() {
    var s = sitzungJetzt; sitzungJetzt = null; schreibe(null);
    if (s) fetch(SUPABASE_URL + '/auth/v1/logout', { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + s.access_token } }).catch(function () {});
  }
  var erneuern = null;
  function token() {
    var s = sitzungJetzt;
    if (!s) return Promise.reject(fehler('Bitte anmelden.', 'anmeldung'));
    if ((s.expires_at - 60) * 1000 > Date.now()) return Promise.resolve(s.access_token);
    if (!erneuern) {
      erneuern = auth('token?grant_type=refresh_token', { refresh_token: s.refresh_token }).then(function (a) {
        erneuern = null;
        if (!a.ok || !a.d.access_token) { sitzungJetzt = null; schreibe(null); throw fehler('Die Anmeldung ist abgelaufen. Bitte neu anmelden.', 'anmeldung'); }
        sitzungJetzt = ausAntwort(a.d); schreibe(sitzungJetzt);
        return sitzungJetzt.access_token;
      }, function () { erneuern = null; throw fehler('Keine Verbindung. Bitte Netz prüfen.', 'netz'); });
    }
    return erneuern;
  }
  function kopf(t, mehr) { var h = { apikey: KEY, Authorization: 'Bearer ' + t }; for (var k in mehr || {}) h[k] = mehr[k]; return h; }

  // ---------- Rechner des Kontos ----------
  function geraete() {
    return token().then(function (t) {
      return fetch(SUPABASE_URL + '/rest/v1/sdb_geraete?select=geraet,oeffentlicher_schluessel,name,angelegt&order=angelegt.asc', { headers: kopf(t) });
    }).then(function (r) {
      if (r.status === 404) throw fehler('Die Abgabe ist noch nicht freigeschaltet.', 'datenbank');
      if (r.status === 401) { sitzungJetzt = null; schreibe(null); throw fehler('Die Anmeldung ist abgelaufen. Bitte neu anmelden.', 'anmeldung'); }
      if (!r.ok) throw fehler('Die Rechner deines Kontos ließen sich nicht lesen (' + r.status + ').', 'netz');
      return r.json();
    }).then(function (zeilen) {
      if (!Array.isArray(zeilen) || !zeilen.length) throw fehler('Für dein Konto ist noch kein Rechner angemeldet. Öffne am Rechner einmal die Erweiterung (ab Version 8) und melde dich dort an.', 'rechner');
      return zeilen.map(function (z) { return { kennung: z.geraet, oeffentlich: z.oeffentlicher_schluessel, name: z.name || 'Rechner', angelegt: z.angelegt }; });
    });
  }
  // Für die Fotos zählen nur Rechner: Handys (auch dieses) brauchen sie nicht zu lesen.
  function rechner() {
    return geraete().then(function (alle) {
      var nur = alle.filter(function (g) { return !/^Handy/.test(g.name); });
      if (!nur.length) throw fehler('Für dein Konto ist noch kein Rechner angemeldet. Öffne am Rechner einmal die Erweiterung (ab Version 8) und melde dich dort an.', 'rechner');
      return nur;
    });
  }

  // ---------- Dieses Handy als Gerät des Kontos (für die Hinweise vom Rechner) ----------
  // Der Rechner meldet verschlüsselt, was im offenen Vorgang gesucht ist. Damit das Handy das lesen kann, hat es ein
  // eigenes Schlüsselpaar. Der private Teil ist nicht auslesbar und bleibt im Browser dieses Handys.
  var HANDY_DB = 'sdb-abgabe-handy';
  function handyDb(mode, fn) {
    return new Promise(function (ok, nein) {
      var auf; try { auf = indexedDB.open(HANDY_DB, 1); } catch (e) { return nein(e); }
      auf.onupgradeneeded = function () { auf.result.createObjectStore('schluessel'); };
      auf.onerror = function () { nein(auf.error); };
      auf.onsuccess = function () {
        var db = auf.result, tx = db.transaction('schluessel', mode), req = fn(tx.objectStore('schluessel'));
        tx.oncomplete = function () { db.close(); ok(req ? req.result : undefined); };
        tx.onerror = tx.onabort = function () { db.close(); nein(tx.error); };
      };
    });
  }
  var handyLauf = null;
  function handyGeraet() {
    if (!handyLauf) handyLauf = handyDb('readonly', function (st) { return st.get('eigen'); }).then(function (da) {
      if (da && da.privat && da.kennung) return da;
      return K.erzeugeGeraet().then(function (neu) { return handyDb('readwrite', function (st) { return st.put(neu, 'eigen'); }).then(function () { return neu; }); });
    }).catch(function (e) { handyLauf = null; throw e; });
    return handyLauf;
  }
  function handyName() {
    var ua = navigator.userAgent || '';
    return 'Handy (' + (/iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : 'Browser') + ')';
  }
  // Meldet dieses Handy beim Konto an, falls es dort noch fehlt. Ergebnis: das eigene Gerät.
  function meldeHandyAn() {
    return handyGeraet().then(function (eigen) {
      return token().then(function (t) {
        return fetch(SUPABASE_URL + '/rest/v1/sdb_geraete?select=geraet&geraet=eq.' + encodeURIComponent(eigen.kennung), { headers: kopf(t) }).then(function (r) {
          if (!r.ok) throw fehler('Geräte ließen sich nicht lesen (' + r.status + ').', r.status === 404 ? 'datenbank' : 'netz');
          return r.json();
        }).then(function (zeilen) {
          if (Array.isArray(zeilen) && zeilen.length) return eigen;
          return fetch(SUPABASE_URL + '/rest/v1/sdb_geraete', { method: 'POST', headers: kopf(t, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
            body: JSON.stringify({ geraet: eigen.kennung, oeffentlicher_schluessel: eigen.oeffentlich, name: handyName() }) }).then(function (r) {
            if (!r.ok && r.status !== 409) throw fehler('Handy ließ sich nicht anmelden (' + r.status + ').', 'netz');
            return eigen;
          });
        });
      });
    });
  }
  // Liest die Hinweise des Rechners: [{ id, sm, ort, strasse, hausnr, datum, art, lat, lon, pflicht, zeit }], neuester zuerst.
  // Scheitert etwas (kein Netz, privater Modus ohne Speicher), ist die Liste leer – die Seite geht dann wie bisher.
  function vorgaenge() {
    var s = sitzungJetzt;
    if (!s) return Promise.resolve([]);
    return meldeHandyAn().then(function (eigen) {
      return token().then(function (t) {
        return fetch(SUPABASE_URL + '/storage/v1/object/list/' + BUCKET, { method: 'POST', headers: kopf(t, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ prefix: 'k/' + s.konto, limit: 200, sortBy: { column: 'name', order: 'asc' } }) }).then(function (r) { return r.ok ? r.json() : []; })
          .then(function (ordner) {
            var namen = (Array.isArray(ordner) ? ordner : []).filter(function (o) { return o && !o.id && /^vorgang_\d{1,20}$/.test(o.name); }).map(function (o) { return o.name; });
            return Promise.all(namen.map(function (name) {
              return fetch(SUPABASE_URL + '/storage/v1/object/' + BUCKET + '/k/' + s.konto + '/' + name + '/v', { headers: kopf(t), cache: 'no-store' })
                .then(function (r) { if (!r.ok) throw new Error('fehlt'); return r.json(); })
                .then(function (roh) {
                  return K.entsiegle(eigen, roh.kopf, s.konto, name).then(K.inhaltsSchluessel)
                    .then(function (schl) { return K.entschluessele(schl, name, 'v', K.vonB64url(roh.daten)); })
                    .then(function (klar) { var v = JSON.parse(new TextDecoder().decode(klar)); return v && v.v === 1 && 'vorgang_' + v.id === name ? v : null; });
                }).catch(function () { return null; });     // nicht für dieses Handy verschlüsselt oder gerade ersetzt
            }));
          });
      });
    }).then(function (liste) {
      return liste.filter(Boolean).sort(function (a, b) { return (b.zeit || 0) - (a.zeit || 0); });
    }, function () { return []; });
  }

  // ---------- Bild aufbereiten: lange Kante 2560, EXIF bleibt, Drehung eingebrannt ----------
  function verkleinere(datei) {
    return new Promise(function (ok, nein) {
      var u = URL.createObjectURL(datei), img = new Image();
      img.onload = function () {
        try {
          var f = Math.min(1, MAX_KANTE / Math.max(img.naturalWidth, img.naturalHeight));
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.naturalWidth * f)); c.height = Math.max(1, Math.round(img.naturalHeight * f));
          var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
          URL.revokeObjectURL(u); img.onload = img.onerror = null; img.src = '';
          c.toBlob(function (b) { c.width = c.height = 1; if (b) ok(b); else nein(fehler('Das Foto ließ sich nicht umwandeln.')); }, 'image/jpeg', 0.85);
        } catch (e) { URL.revokeObjectURL(u); nein(e); }
      };
      img.onerror = function () { URL.revokeObjectURL(u); nein(fehler('Das Foto ließ sich nicht lesen.')); };
      img.src = u;
    });
  }
  function drehungAufEins(seg) {                         // Orientation = 1, weil die Drehung im Bild steckt
    try {
      var v = new DataView(seg.buffer, seg.byteOffset, seg.byteLength), t = 10, bo = v.getUint16(t), le = bo === 0x4949;
      if (!le && bo !== 0x4D4D) return;
      if (v.getUint16(t + 2, le) !== 42) return;
      var ifd = t + v.getUint32(t + 4, le);
      if (ifd < t || ifd + 2 > seg.byteLength) return;
      var n = v.getUint16(ifd, le);
      if (n > 300) return;
      for (var i = 0; i < n; i++) { var e = ifd + 2 + i * 12; if (e + 12 > seg.byteLength) return; if (v.getUint16(e, le) === 0x0112) { v.setUint16(e + 8, 1, le); return; } }
    } catch (e) { /* ohne EXIF weiter */ }
  }
  function exifSegment(datei) {
    var heic = window.sdbHeicExif;
    if (heic && heic.isHeicFile(datei)) return heic.extractAppSegment(datei).then(function (s) { if (s) drehungAufEins(s); return s; }, function () { return null; });
    if (!/^image\/jpe?g$/i.test(datei.type || '') && !/\.jpe?g$/i.test(datei.name || '')) return Promise.resolve(null);
    return datei.slice(0, 262144).arrayBuffer().then(function (buf) {
      try {
        var v = new DataView(buf);
        if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return null;
        var o = 2;
        while (o + 4 <= v.byteLength) {
          var m = v.getUint16(o);
          if ((m & 0xFF00) !== 0xFF00 || m === 0xFFDA) break;
          var n = v.getUint16(o + 2);
          if (n < 2) break;
          if (m === 0xFFE1 && o + 10 <= v.byteLength && v.getUint32(o + 4) === 0x45786966) {
            if (o + 2 + n > v.byteLength) return null;
            var seg = new Uint8Array(buf.slice(o, o + 2 + n)); drehungAufEins(seg); return seg;
          }
          o += 2 + n;
        }
      } catch (e) { /* ohne EXIF weiter */ }
      return null;
    }, function () { return null; });
  }
  function bereite(datei) {
    return Promise.all([verkleinere(datei), exifSegment(datei)]).then(function (r) {
      var b = r[1] ? new Blob([r[0].slice(0, 2), r[1], r[0].slice(2)], { type: 'image/jpeg' }) : r[0];
      return b.arrayBuffer();
    }).then(function (buf) { return new Uint8Array(buf); });
  }
  function kleinesBild(bild) {                           // Vorschau für die Liste am Rechner, rund 5 KB
    if (!bild) return Promise.resolve('');
    return new Promise(function (ok) {
      var u = URL.createObjectURL(bild), img = new Image();
      img.onload = function () {
        var c = document.createElement('canvas'), s = Math.min(img.naturalWidth, img.naturalHeight); c.width = c.height = 160;
        c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, 160, 160);
        URL.revokeObjectURL(u);
        ok(c.toDataURL('image/jpeg', 0.6).split(',')[1] || '');
      };
      img.onerror = function () { URL.revokeObjectURL(u); ok(''); };
      img.src = u;
    });
  }

  // ---------- Hochladen ----------
  function wennNetz() {
    if (navigator.onLine !== false) return Promise.resolve();
    return new Promise(function (ok) {
      var z = setTimeout(fertig, 60000);
      function fertig() { clearTimeout(z); window.removeEventListener('online', fertig); ok(); }
      window.addEventListener('online', fertig);
    });
  }
  function ladeHoch(pfad, bytes, rest) {
    rest = rest === undefined ? 3 : rest;
    return wennNetz().then(token).then(function (t) {
      return fetch(SUPABASE_URL + '/storage/v1/object/' + BUCKET + '/' + pfad, { method: 'POST',
        headers: kopf(t, { 'Content-Type': 'application/octet-stream', 'x-upsert': 'false' }), body: bytes });
    }).then(function (r) {
      if (r.ok) return;
      return r.text().then(function (text) {
        var d = {}; try { d = JSON.parse(text) || {}; } catch (e) { /* kein JSON */ }
        // „Gibt es schon“: Ein früherer Versuch ist angekommen, nur die Antwort ging verloren.
        if (r.status === 409 || String(d.statusCode) === '409' || d.error === 'Duplicate') return;
        if (r.status === 401 || r.status === 403) throw fehler('Hochladen abgelehnt (' + r.status + '). Bitte neu anmelden.', 'anmeldung');
        throw fehler('Hochladen fehlgeschlagen (' + r.status + ').', 'netz');
      });
    }).catch(function (e) {
      if (e.art === 'anmeldung' || rest <= 1) throw e.art ? e : fehler('Keine Verbindung beim Hochladen.', 'netz');
      return new Promise(function (ok) { setTimeout(ok, 1500); }).then(function () { return ladeHoch(pfad, bytes, rest - 1); });
    });
  }

  var wach = null;
  function bleibWach() { if (!wach && navigator.wakeLock && document.visibilityState === 'visible') navigator.wakeLock.request('screen').then(function (l) { wach = l; l.addEventListener('release', function () { if (wach === l) wach = null; }); }, function () {}); }
  function darfSchlafen() { if (wach) { var l = wach; wach = null; l.release().catch(function () {}); } }

  /* Gibt einen Einsatz ab.
   *   fotos: [{ datei (File), bild (Vorschau-Blob), name, t, lat, lon, hpe, kat }] – in der gewünschten Reihenfolge
   *   lauf:  Zwischenstand eines abgebrochenen Versuchs (wird weitergeführt) oder null
   *   melde: function ({ i, n, schritt }) – Fortschritt
   * Ergebnis: { abgabe, n, rechner }. Bei einem Fehler trägt der Fehler .lauf zum Weitermachen. */
  var ZUGLEICH = 3;
  function gibAb(einsatz, fotos, lauf, melde) {
    var s = sitzungJetzt;
    if (!s) return Promise.reject(fehler('Bitte anmelden.', 'anmeldung'));
    if (!fotos.length) return Promise.reject(fehler('In diesem Einsatz liegt kein Foto.'));
    melde = melde || function () {};
    var start = lauf ? Promise.resolve(lauf) : rechner().then(function (g) {
      var abgabe = K.neueAbgabeKennung();
      return K.versiegle(g, s.konto, abgabe).then(function (v) {
        return { abgabe: abgabe, schluessel: v.schluessel, kopf: v.kopf, konto: s.konto, fertig: 0, rechner: g.length, eintraege: [] };
      });
    });
    bleibWach();
    return start.then(function (l) {
      // Drei Fotos zugleich: verkleinern, verschlüsseln, hochladen. Nach einem Abbruch geht es bei den
      // Fotos weiter, die noch nicht oben sind (was schon oben liegt, meldet der Server als vorhanden).
      var basis = 'k/' + l.konto + '/' + l.abgabe + '/', naechstes = 0, abbruch = null;
      var oben = function () { return l.eintraege.filter(Boolean).length; };
      l.fertig = oben();
      function eins() {
        if (abbruch) return Promise.resolve();
        while (naechstes < fotos.length && l.eintraege[naechstes]) naechstes++;
        if (naechstes >= fotos.length) return Promise.resolve();
        var i = naechstes++, f = fotos[i], d = 'f' + ('00' + (i + 1)).slice(-3);
        return Promise.all([bereite(f.datei), kleinesBild(f.bild)]).then(function (r) {
          return K.verschluessele(l.schluessel, l.abgabe, d, r[0]).then(function (c) { return ladeHoch(basis + d, c); }).then(function () {
            l.eintraege[i] = { d: d, name: String(f.name || 'foto').replace(/\.[^.]+$/, '') + '.jpg', t: f.t,
              lat: typeof f.lat === 'number' ? f.lat : null, lon: typeof f.lon === 'number' ? f.lon : null,
              hpe: typeof f.hpe === 'number' ? f.hpe : null, kat: f.kat, klein: r[1] };
            l.fertig = oben();
            melde({ i: l.fertig, n: fotos.length, schritt: 'foto' });
          });
        }).then(eins);
      }
      melde({ i: l.fertig, n: fotos.length, schritt: 'foto' });
      var laeufer = [];
      for (var z = 0; z < Math.min(ZUGLEICH, fotos.length); z++) laeufer.push(eins().catch(function (e) { abbruch = abbruch || e; }));
      var kette = Promise.all(laeufer).then(function () { if (abbruch) throw abbruch; });
      return kette.then(function () {
        melde({ i: fotos.length, n: fotos.length, schritt: 'liste' });
        var liste = { v: 1, erstellt: Date.now(), vorgang: einsatz.vorgang || null, einsatz: { t0: einsatz.t0, t1: einsatz.t1, lat: einsatz.lat, lon: einsatz.lon }, fotos: l.eintraege };
        return K.verschluessele(l.schluessel, l.abgabe, 'm', new TextEncoder().encode(JSON.stringify(liste)));
      }).then(function (c) {
        var datei = new TextEncoder().encode(JSON.stringify({ v: 1, kopf: l.kopf, daten: K.b64url(c) }));
        return ladeHoch(basis + 'm', datei);
      }).then(function () { darfSchlafen(); return { abgabe: l.abgabe, n: fotos.length, rechner: l.rechner }; },
        function (e) { darfSchlafen(); e.lauf = l; throw e; });
    }, function (e) { darfSchlafen(); throw e; });
  }

  window.SdbAbgeben = {
    sitzung: function () { return sitzungJetzt ? { email: sitzungJetzt.email } : null; },
    anmelden: anmelden, abmelden: abmelden, geraete: rechner, gibAb: gibAb, vorgaenge: vorgaenge
  };
})();
