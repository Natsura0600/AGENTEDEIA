// Lector de los archivos que baja el reloj de fichaje (pendrive o exportación del programa de la PC).
// No depende de un formato fijo: de cada línea toma la fecha y hora y el número de empleado (legajo).
// Soporta: .dat / .txt / .csv separados por tabulación, coma, punto y coma o espacios, y tablas HTML guardadas como .xls.
// Las horas del reloj son de Argentina (UTC-3, sin horario de verano).

const OFFSET_AR = 3 * 3600e3;
export const MAX_TURNO = 16 * 3600e3; // más que esto entre dos marcas = se olvidó fichar
const MAX_LINEAS = 20000;

// "2026-12-09 08:03:12", "2026/12/09 08:03", "09/12/2026 08:03:12" (día primero), con fecha y hora en columnas separadas
const RE_ISO = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[^\d]{1,3}(\d{1,2}):(\d{2})(?::(\d{2}))?/;
const RE_DMY = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})[^\d]{1,3}(\d{1,2}):(\d{2})(?::(\d{2}))?/;

function aEpoch(y, m, d, h, mi, s) {
  y = +y; m = +m; d = +d; h = +h; mi = +mi; s = +(s || 0);
  if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const t = Date.UTC(y, m - 1, d, h, mi, s) + OFFSET_AR;
  const c = new Date(t - OFFSET_AR);
  if (c.getUTCMonth() !== m - 1) return null; // 31/02 y similares
  return t;
}

export const normalizarLegajo = (v) => String(v ?? "").replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 10);

// Si el archivo es una tabla HTML (algunos programas guardan así los .xls) la pasa a texto con tabulaciones
function aTexto(txt) {
  txt = String(txt || "").replace(/^﻿/, "");
  if (/^\s*<(!doctype|html|table|\?xml|meta)/i.test(txt)) {
    txt = txt.replace(/<\/tr>/gi, "\n").replace(/<\/t[dh]>/gi, "\t").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&");
  }
  return txt;
}

// Devuelve las marcas (legajo + momento) que encontró. Las líneas sin fecha (títulos, vacías) se ignoran.
export function leerArchivo(texto) {
  const lineas = aTexto(texto).split(/\r?\n/);
  if (lineas.length > MAX_LINEAS) throw new Error(`El archivo tiene demasiadas líneas (máximo ${MAX_LINEAS}). Exportá un mes por vez.`);
  const marcas = []; let ignoradas = 0, invalidas = 0;
  for (const raw of lineas) {
    const linea = raw.trim(); if (!linea) continue;
    let m = linea.match(RE_ISO), t = null;
    if (m) t = aEpoch(m[1], m[2], m[3], m[4], m[5], m[6]);
    else if ((m = linea.match(RE_DMY))) t = aEpoch(m[3], m[2], m[1], m[4], m[5], m[6]);
    if (!m) { ignoradas++; continue; }
    if (t === null) { invalidas++; continue; }
    // el legajo es el primer número entero suelto que queda al sacar la fecha y la hora
    const resto = linea.replace(m[0], " ").replace(/["']/g, "");
    const tok = resto.split(/[\t,;|]+|\s{2,}|\s+/).map((x) => x.trim()).find((x) => /^\d{1,10}$/.test(x));
    if (!tok) { invalidas++; continue; }
    marcas.push({ legajo: normalizarLegajo(tok), t });
  }
  return { marcas, ignoradas, invalidas };
}

// Pasa las marcas de un empleado (entrada, salida, entrada, salida…) a turnos.
// - Dos marcas a menos de un minuto son una sola (el empleado apoyó el dedo dos veces).
// - Si entre una marca y la siguiente pasan más de 16 horas, a la primera se le olvidó la salida: turno incompleto.
export function armarTurnos(tiempos, ahora = Date.now()) {
  const ts = [...new Set(tiempos)].sort((a, b) => a - b);
  const limpias = [];
  for (const t of ts) if (!limpias.length || t - limpias[limpias.length - 1] >= 60e3) limpias.push(t);
  const turnos = []; let abierta = null;
  for (const t of limpias) {
    if (abierta === null) { abierta = t; continue; }
    if (t - abierta > MAX_TURNO) { turnos.push({ in: abierta, out: null, incompleto: true }); abierta = t; }
    else { turnos.push({ in: abierta, out: t }); abierta = null; }
  }
  if (abierta !== null) turnos.push(ahora - abierta < MAX_TURNO ? { in: abierta, out: null } : { in: abierta, out: null, incompleto: true });
  return turnos;
}
