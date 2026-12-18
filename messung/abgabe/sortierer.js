/* Abgabe-Seite · Sortierer
 *
 * Reines Modul ohne DOM und ohne Netz: läuft in der Seite (globalThis.SdbSortierer) und in Node (module.exports).
 * Ordnet einen Stapel Fotos erst nach Einsatz, dann nach Kategorie.
 *
 * Die Regeln und Zahlen stammen aus den Messungen an echten Fotos (Runde 6 und 7, 17./18.12.2026):
 *   Einsätze:  Verfahren „Besuche und Sätze“ – an 196 Fotos von 14 Stellen kein Foto falsch, 7 Rückfragen.
 *   Kategorie: Bild, dazu „Schluss“ und Linse – rund ein falsches Foto je Einsatz. Deshalb zeigt die Seite
 *              immer ALLE Fotos eines Einsatzes; die Wahrscheinlichkeit ist kein Filter.
 * Das Verfahren ist an genau diesen Fotos gebaut. Wo es unsicher ist, fragt es, statt still zu entscheiden.
 *
 * Ein Foto: { id, t (ms), lat, lon (oder beides null), hpe (m, Genauigkeit der Position), weit (0,5-Linse), p (6 Zahlen oder null) }
 */
(function (root) {
  'use strict';

  var KAT = ['umfeld', 'vorher', 'tiefenlage', 'lageplan', 'nachher', 'firmierung'];   // Reihenfolge der Modell-Ausgänge
  var UMFELD = 0, VORHER = 1, TIEFENLAGE = 2, NACHHER = 4;

  var K = {
    PAUSE_S: 1200,        // ab so langer Pause beginnt ein neuer Besuch (20 Minuten)
    SPRUNG_M: 20,         // … oder ab so weitem Sprung, über die Genauigkeit beider Fotos hinaus
    GUT_HPE_M: 12,        // bis hierhin gilt eine Position als gut gemessen
    OHNE_HPE_M: 30,       // angenommene Genauigkeit, wenn das Foto keine nennt
    SATZ_FOTOS: 2,        // so viele Tiefenlage-Fotos machen einen Besuch zum „Satz“ (= ein Einsatz)
    SATZ_P: 0.5,          // so sicher muss „Tiefenlage“ dafür erkannt sein
    GLEICH_M: 15,         // zwei Sätze, deren Mitten näher liegen, gelten als dieselbe Stelle
    NAH_R0_M: 15,         // ein Besuch ohne Satz gehört zu einem Einsatz im Umkreis R0 + NAH_K × Genauigkeit
    NAH_K: 2,
    WEIT_AB_M: 20,        // angehängt, aber weiter weg als das: nachfragen
    REST_KETTE_M: 25,     // übrig gebliebene Fotos mit guter Position: Kette mit diesem Abstand
    REST_OFFEN_M: 60,     // … die ganz übrigen unter sich
    NACHBAR_M: 60,        // zwei Einsätze näher als das: Hinweis „nah beieinander“
    LINSE_UMFELD_P: 0.2   // 0,5-Linse und Umfeld mindestens so wahrscheinlich: Umfeld statt Schadensstelle
  };

  function meter(a, b) {  // Haversine
    var r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
    var s = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.pow(Math.sin(dLon / 2), 2);
    return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function median(v) {
    var s = v.slice().sort(function (a, b) { return a - b; }), n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }
  function hatOrt(f) { return typeof f.lat === 'number' && typeof f.lon === 'number' && isFinite(f.lat) && isFinite(f.lon); }
  function hpe(f) { return typeof f.hpe === 'number' && isFinite(f.hpe) && f.hpe >= 0 ? f.hpe : K.OHNE_HPE_M; }
  function ll(f) { return [f.lat, f.lon]; }
  function spitze(p) {
    if (!p || !p.length) return -1;
    var b = 0;
    for (var i = 1; i < p.length; i++) if (p[i] > p[b]) b = i;
    return b;
  }
  function nachZeit(a, b) { return a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); }

  // Mitte einer Fotogruppe: Median der gut gemessenen Positionen, sonst die beste einzelne. null, wenn keine Position da ist.
  function mitte(fotos) {
    var mit = fotos.filter(hatOrt);
    if (!mit.length) return null;
    var gut = mit.filter(function (f) { return hpe(f) <= K.GUT_HPE_M; });
    if (!gut.length) gut = [mit.reduce(function (a, b) { return hpe(b) < hpe(a) ? b : a; })];
    return [median(gut.map(function (f) { return f.lat; })), median(gut.map(function (f) { return f.lon; }))];
  }

  function istTiefenlage(f) { return spitze(f.p) === TIEFENLAGE && f.p[TIEFENLAGE] >= K.SATZ_P; }

  // Zeitlicher Abstand zweier Spannen
  function zeitAbstand(a0, a1, b0, b1) { return Math.min(Math.abs(b0 - a1), Math.abs(a0 - b1)); }   // wie in der Messung

  // Kette: Fotos, die näher als r beieinander liegen, gehören zusammen. Gibt Gruppen (Listen von Fotos) zurück.
  function kette(fotos, r) {
    var eltern = fotos.map(function (_, i) { return i; });
    function finde(a) { while (eltern[a] !== a) { eltern[a] = eltern[eltern[a]]; a = eltern[a]; } return a; }
    for (var i = 0; i < fotos.length; i++)
      for (var j = i + 1; j < fotos.length; j++)
        if (meter(ll(fotos[i]), ll(fotos[j])) <= r) eltern[finde(i)] = finde(j);
    var g = {};
    fotos.forEach(function (f, i) { var w = finde(i); (g[w] = g[w] || []).push(f); });
    return Object.keys(g).map(function (k) { return g[k]; });
  }

  // Schritt 5: was zu keinem Einsatz passt, unter sich gruppieren.
  function restGruppen(fotos) {
    var gut = fotos.filter(function (f) { return hpe(f) <= K.GUT_HPE_M; });
    var gruppen = kette(gut, K.REST_KETTE_M);
    var uebrig = fotos.filter(function (f) { return hpe(f) > K.GUT_HPE_M; }).sort(function (a, b) { return hpe(a) - hpe(b); });
    var mitten = gruppen.map(mitte), offen = [];
    uebrig.forEach(function (f) {
      var kand = [];
      mitten.forEach(function (z, i) { var d = meter(ll(f), z); if (d <= K.NAH_R0_M + K.NAH_K * hpe(f)) kand.push({ i: i, d: d }); });
      if (!kand.length) { offen.push(f); return; }
      var ziel = kand.reduce(function (a, b) { return b.d < a.d ? b : a; }).i;
      if (gut.length) {           // bevorzugt die Gruppe des zeitlich nächsten guten Fotos, wenn sie in Frage kommt
        var nah = gut.reduce(function (a, b) { return Math.abs(b.t - f.t) < Math.abs(a.t - f.t) ? b : a; });
        for (var i = 0; i < gruppen.length; i++)
          if (gruppen[i].indexOf(nah) >= 0 && kand.some(function (k) { return k.i === i; })) { ziel = i; break; }
      }
      gruppen[ziel].push(f);
    });
    return gruppen.concat(kette(offen, K.REST_OFFEN_M));
  }

  /* Einsätze trennen.
   * fotos: alle Fotos, die der Sortierer frei zuordnen darf.
   * feste: Einsätze, die schon feststehen (von Hand geteilt, zusammengelegt …): [{ id, fotos: [Foto, …] }].
   *        Ihre Fotos werden nie umsortiert; neue Besuche ohne Satz dürfen sich aber anhängen.
   * Ergebnis: { einsaetze: [{ id, fest, fotos: [id, …], mitte, t0, t1, satz, fragen: [{ art, fotos: [id, …] }], nah: [id, …] }], ohneOrt }
   */
  function trenne(fotos, feste) {
    feste = feste || [];
    var alle = fotos.slice().sort(nachZeit);
    var mitOrt = alle.filter(hatOrt), ohne = alle.filter(function (f) { return !hatOrt(f); });
    var besuche = [];

    if (mitOrt.length) {
      // 1. Besuche aus den Fotos mit Position
      besuche.push([mitOrt[0]]);
      for (var i = 1; i < mitOrt.length; i++) {
        var a = mitOrt[i - 1], b = mitOrt[i];
        var pause = (b.t - a.t) / 1000, sprung = meter(ll(a), ll(b)) - hpe(a) - hpe(b);
        if (pause >= K.PAUSE_S || sprung > K.SPRUNG_M) besuche.push([b]); else besuche[besuche.length - 1].push(b);
      }
      // 7. Fotos ohne Position: in den Besuch des zeitlich nächsten Fotos mit Position
      ohne.forEach(function (f) {
        var best = null, bd = Infinity;
        besuche.forEach(function (bes) {
          bes.forEach(function (g) { if (hatOrt(g)) { var d = Math.abs(g.t - f.t); if (d < bd) { bd = d; best = bes; } } });
        });
        best.push(f);
      });
      besuche.forEach(function (bes) { bes.sort(nachZeit); });
    } else if (ohne.length) {
      // Kein einziges Foto hat eine Position: nur die Pause trennt.
      besuche.push([ohne[0]]);
      for (var j = 1; j < ohne.length; j++) {
        if ((ohne[j].t - ohne[j - 1].t) / 1000 >= K.PAUSE_S) besuche.push([ohne[j]]); else besuche[besuche.length - 1].push(ohne[j]);
      }
    }

    var B = besuche.map(function (bes) {
      var mit = bes.filter(hatOrt);
      return {
        fotos: bes, z: mitte(bes), h: mit.length ? Math.min.apply(null, mit.map(hpe)) : K.OHNE_HPE_M,
        t0: bes[0].t, t1: bes[bes.length - 1].t,
        satz: bes.filter(istTiefenlage).length >= K.SATZ_FOTOS
      };
    });

    // Einsätze: erst die festen, dann je Satz einer
    var E = feste.map(function (e) {
      var fs = e.fotos.slice().sort(nachZeit);
      return { id: e.id, fest: true, fotos: fs.slice(), z: mitte(fs), t0: fs.length ? fs[0].t : 0, t1: fs.length ? fs[fs.length - 1].t : 0,
        satz: fs.filter(istTiefenlage).length >= K.SATZ_FOTOS, fragen: [], nah: [] };
    });
    function neuerEinsatz(b, satz) {
      var e = { id: null, fest: false, fotos: b.fotos.slice(), z: b.z, t0: b.t0, t1: b.t1, satz: satz, fragen: [], nah: [] };
      E.push(e); return e;
    }
    function haengeAn(e, b) {
      e.fotos = e.fotos.concat(b.fotos); e.t0 = Math.min(e.t0, b.t0); e.t1 = Math.max(e.t1, b.t1);
      if (!e.z) e.z = b.z;
    }
    function ids(fs) { return fs.map(function (f) { return f.id; }); }

    if (!mitOrt.length && !feste.some(function (e) { return mitte(e.fotos); })) {
      // Ganz ohne Ort: jeder Besuch ein Einsatz, mit Rückfrage
      B.forEach(function (b) { var e = neuerEinsatz(b, b.satz); e.fragen.push({ art: 'ohne-ort', fotos: ids(b.fotos) }); });
    } else {
      // 3. Sätze
      B.forEach(function (b) {
        if (!b.satz) return;
        var gleich = null;
        for (var i = 0; i < E.length; i++) if (E[i].z && b.z && meter(E[i].z, b.z) <= K.GLEICH_M) { gleich = E[i]; break; }
        if (gleich) {
          var hatteSatz = gleich.satz;
          haengeAn(gleich, b); gleich.satz = true;
          if (hatteSatz) gleich.fragen.push({ art: 'zwei-saetze', fotos: ids(b.fotos) });
        } else neuerEinsatz(b, true);
      });
      // 4. Besuche ohne Satz anhängen
      var rest = [];
      B.forEach(function (b) {
        if (b.satz) return;
        if (!b.z) { rest.push(b); return; }
        var kand = E.filter(function (e) { return e.z && meter(e.z, b.z) <= K.NAH_R0_M + K.NAH_K * b.h; });
        if (!kand.length) { rest.push(b); return; }
        var ziel = kand.reduce(function (x, y) {
          return zeitAbstand(y.t0, y.t1, b.t0, b.t1) < zeitAbstand(x.t0, x.t1, b.t0, b.t1) ? y : x;
        });
        var d = meter(ziel.z, b.z);
        haengeAn(ziel, b);
        if (kand.length > 1) ziel.fragen.push({ art: 'passt-zu-zwei', fotos: ids(b.fotos) });
        else if (d > K.WEIT_AB_M) ziel.fragen.push({ art: 'weit-ab', fotos: ids(b.fotos) });
      });
      // 5. Der Rest unter sich
      var restFotos = [];
      rest.forEach(function (b) { restFotos = restFotos.concat(b.fotos); });
      var restMit = restFotos.filter(hatOrt);
      if (restMit.length) {
        var gr = restGruppen(restMit);
        // Fotos ohne Position im Rest: zur Gruppe des zeitlich nächsten Rest-Fotos mit Position
        restFotos.filter(function (f) { return !hatOrt(f); }).forEach(function (f) {
          var best = gr[0], bd = Infinity;
          gr.forEach(function (g) { g.forEach(function (x) { var dd = Math.abs(x.t - f.t); if (dd < bd) { bd = dd; best = g; } }); });
          best.push(f);
        });
        gr.forEach(function (g) {
          g.sort(nachZeit);
          var e = neuerEinsatz({ fotos: g, z: mitte(g), t0: g[0].t, t1: g[g.length - 1].t }, false);
          e.fragen.push({ art: 'ohne-satz', fotos: ids(g) });
        });
      } else if (restFotos.length) {
        restFotos.sort(nachZeit);
        var eo = neuerEinsatz({ fotos: restFotos, z: null, t0: restFotos[0].t, t1: restFotos[restFotos.length - 1].t }, false);
        eo.fragen.push({ art: 'ohne-ort', fotos: ids(restFotos) });
      }
    }

    E = E.filter(function (e) { return e.fotos.length; });
    E.forEach(function (e) { e.fotos.sort(nachZeit); if (!e.id) e.id = 'e-' + e.fotos[0].id; });
    // 6. Nachbarn
    for (var x = 0; x < E.length; x++)
      for (var y = x + 1; y < E.length; y++)
        if (E[x].z && E[y].z && meter(E[x].z, E[y].z) < K.NACHBAR_M) { E[x].nah.push(E[y].id); E[y].nah.push(E[x].id); }

    return {
      ohneOrt: ohne.length,
      einsaetze: E.map(function (e) {
        return { id: e.id, fest: e.fest, fotos: ids(e.fotos), mitte: e.z, t0: e.t0, t1: e.t1, satz: e.satz, fragen: e.fragen, nah: e.nah };
      })
    };
  }

  /* Kategorie je Foto eines Einsatzes. fotos: die Fotos EINES Einsatzes.
   * Ergebnis: { id: { kat: 'umfeld' | … | null, bild: dasselbe nur aus dem Bild, p: Wahrscheinlichkeit der Bild-Klasse } }
   */
  function kategorien(fotos) {
    // „Schluss“ = nach der letzten langen Pause – aber nur, wenn diese Pause nach dem größten Block liegt.
    // Sonst machte ein fremdes Foto vom Vortag (z. B. das Foto des Melders aus dem Auftrag) alle eigenen
    // Vorher-Fotos zu „Nachher“ (Tims Test vom 18.12.2026). In allen 13 gemessenen Einsätzen mit langer
    // Pause lagen vor ihr mindestens 8 Fotos; dort ändert die Bedingung nichts.
    var fs = fotos.slice().sort(nachZeit), starts = [0];
    for (var i = 1; i < fs.length; i++) if ((fs[i].t - fs[i - 1].t) / 1000 >= K.PAUSE_S) starts.push(i);
    var groesster = 0;
    for (var b2 = 1; b2 < starts.length; b2++) {
      var lang = (starts[b2 + 1] || fs.length) - starts[b2], bisher = (starts[groesster + 1] || fs.length) - starts[groesster];
      if (lang > bisher) groesster = b2;
    }
    var letzte = starts.length > 1 && starts.length - 1 > groesster ? starts[starts.length - 1] : -1;
    var aus = {};
    fs.forEach(function (f, i) {
      var b = spitze(f.p);
      if (b < 0) { aus[f.id] = { kat: null, bild: null, p: null }; return; }
      var schluss = letzte >= 0 && i >= letzte, k = b;
      if (b === VORHER && schluss) k = NACHHER;                                   // „Schluss“
      if ((b === VORHER || b === NACHHER) && f.weit && !schluss && f.p[UMFELD] >= K.LINSE_UMFELD_P) k = UMFELD;   // Linse
      aus[f.id] = { kat: KAT[k], bild: KAT[b], p: f.p[b] };
    });
    return aus;
  }

  var api = { KAT: KAT, K: K, meter: meter, mitte: mitte, trenne: trenne, kategorien: kategorien };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SdbSortierer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
