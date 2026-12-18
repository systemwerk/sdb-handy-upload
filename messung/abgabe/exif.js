/* Abgabe-Seite · EXIF lesen
 *
 * Liest aus einem Foto, was der Sortierer braucht: Aufnahmezeit, Position mit Genauigkeit, Brennweite, Drehung.
 * JPEG direkt; HEIC über heic-exif.js (dieselbe Datei wie auf der heutigen Handy-Seite).
 * Jeder Fehler ergibt ein leeres Ergebnis – das Foto geht nie verloren, es steht dann nur „ohne Ort“ da.
 */
(function (root) {
  'use strict';

  var LESE_BYTES = 512 * 1024;

  // Sucht im Anfang eines JPEG das APP1-Segment „Exif“ und gibt den TIFF-Teil zurück (oder null).
  function tiffAusJpeg(bytes) {
    if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
    var pos = 2;
    while (pos + 4 <= bytes.length) {
      if (bytes[pos] !== 0xFF) return null;
      var marke = bytes[pos + 1], laenge = (bytes[pos + 2] << 8) | bytes[pos + 3];
      if (marke === 0xDA || marke === 0xD9) return null;                 // Bilddaten beginnen: kein EXIF
      if (marke === 0xE1 && laenge >= 8 && pos + 10 <= bytes.length &&
          bytes[pos + 4] === 0x45 && bytes[pos + 5] === 0x78 && bytes[pos + 6] === 0x69 && bytes[pos + 7] === 0x66) {
        return bytes.subarray(pos + 10, Math.min(bytes.length, pos + 2 + laenge));
      }
      pos += 2 + laenge;
    }
    return null;
  }

  function liesTiff(tiff) {
    var aus = { t: null, zone: null, lat: null, lon: null, hpe: null, brenn35: null, drehung: 1 };
    if (!tiff || tiff.length < 8) return aus;
    var v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    var le = v.getUint16(0) === 0x4949;
    if (!le && v.getUint16(0) !== 0x4D4D) return aus;
    if (v.getUint16(2, le) !== 42) return aus;
    var GROESSE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

    function ifd(start) {              // → { tag: { typ, anzahl, ort } }
      var e = {};
      if (!start || start + 2 > v.byteLength) return e;
      var n = v.getUint16(start, le);
      for (var i = 0; i < n; i++) {
        var p = start + 2 + i * 12;
        if (p + 12 > v.byteLength) break;
        var typ = v.getUint16(p + 2, le), anzahl = v.getUint32(p + 4, le), g = (GROESSE[typ] || 0) * anzahl;
        if (!g) continue;
        var ort = g <= 4 ? p + 8 : v.getUint32(p + 8, le);
        if (ort + g > v.byteLength) continue;
        e[v.getUint16(p, le)] = { typ: typ, anzahl: anzahl, ort: ort };
      }
      return e;
    }
    function zahl(e, i) {
      if (!e) return null;
      var o = e.ort + (i || 0) * GROESSE[e.typ];
      if (e.typ === 3) return v.getUint16(o, le);
      if (e.typ === 4) return v.getUint32(o, le);
      if (e.typ === 1 || e.typ === 7) return v.getUint8(o);
      if (e.typ === 5) { var n = v.getUint32(o + 4, le); return n ? v.getUint32(o, le) / n : null; }
      if (e.typ === 10) { var m = v.getInt32(o + 4, le); return m ? v.getInt32(o, le) / m : null; }
      return null;
    }
    function text(e) {
      if (!e || e.typ !== 2) return null;
      var s = '';
      for (var i = 0; i < e.anzahl; i++) { var c = v.getUint8(e.ort + i); if (!c) break; s += String.fromCharCode(c); }
      return s.trim();
    }
    function grad(e, ref) {
      if (!e || e.anzahl < 3) return null;
      var g = zahl(e, 0), m = zahl(e, 1), s = zahl(e, 2);
      if (g === null || m === null || s === null) return null;
      var w = g + m / 60 + s / 3600;
      return (ref === 'S' || ref === 'W') ? -w : w;
    }

    try {
      var haupt = ifd(v.getUint32(4, le));
      if (haupt[0x0112]) aus.drehung = zahl(haupt[0x0112]) || 1;
      var exif = haupt[0x8769] ? ifd(zahl(haupt[0x8769])) : {};
      var gps = haupt[0x8825] ? ifd(zahl(haupt[0x8825])) : {};

      var wann = text(exif[0x9003]) || text(exif[0x9004]) || text(haupt[0x0132]);
      var m = wann && /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(wann);
      if (m) {
        var zone = text(exif[0x9011]) || text(exif[0x9010]);              // „+02:00“
        var z = zone && /^([+-])(\d{2}):(\d{2})$/.exec(zone);
        if (z) {
          aus.zone = zone;
          aus.t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - (z[1] === '-' ? -1 : 1) * (+z[2] * 60 + +z[3]) * 60000;
        } else {
          aus.t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();   // ohne Zone: Ortszeit des Geräts
        }
      }
      if (exif[0xA405]) aus.brenn35 = zahl(exif[0xA405]) || null;

      var lat = grad(gps[2], text(gps[1])), lon = grad(gps[4], text(gps[3]));
      if (lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)) {
        aus.lat = lat; aus.lon = lon;
        var h = zahl(gps[0x1F]);
        if (h !== null && isFinite(h) && h >= 0) aus.hpe = h;
      }
    } catch (e) { /* unvollständiges EXIF: was bis hier gelesen ist, bleibt */ }
    return aus;
  }

  // file: File oder Blob. → Promise mit { t, zone, lat, lon, hpe, brenn35, drehung }
  function lies(file) {
    var heic = root.sdbHeicExif;
    if (heic && heic.isHeicFile(file)) {
      return heic.extractAppSegment(file).then(function (seg) {
        return liesTiff(seg ? seg.subarray(10) : null);
      }, function () { return liesTiff(null); });
    }
    return file.slice(0, LESE_BYTES).arrayBuffer().then(function (buf) {
      return liesTiff(tiffAusJpeg(new Uint8Array(buf)));
    }, function () { return liesTiff(null); });
  }

  var api = { lies: lies, liesTiff: liesTiff, tiffAusJpeg: tiffAusJpeg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SdbExif = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
