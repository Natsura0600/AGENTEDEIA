// Ubica una dirección escrita dentro del partido de Luján, mide la distancia al local
// y elige la zona de envío según los km que el dueño carga en su panel.
// Busca en: Google (si hay GOOGLE_MAPS_KEY) → Georef (API oficial de direcciones del Estado) → OpenStreetMap.
import { redis } from "./redis.js";
import { LOCAL } from "./menu.js";
import { buscarBarrios, barrioDe } from "./barrios.js";

// Caja que cubre todo el partido de Luján (Luján, Jáuregui, Open Door, Olivera, Torres, Carlos Keen, Cortínez)
const CAJA = { latMin: -34.8, latMax: -34.35, lngMin: -59.45, lngMax: -58.9 };
const CENTRO_LUJAN = { lat: -34.5636, lng: -59.1208, aprox: true }; // si no se pudo ubicar el local
const LOCALIDADES = ["Jáuregui", "Open Door", "Olivera", "Torres", "Carlos Keen", "Cortínez"];
// Centro aproximado de cada localidad: Georef a veces marca sus calles como "Luján", así que también se mira la cercanía
const CENTROS = { "Jáuregui": [-34.602, -59.174], "Open Door": [-34.489, -59.079], "Olivera": [-34.629, -59.253], "Torres": [-34.432, -59.129], "Carlos Keen": [-34.487, -59.218], "Cortínez": [-34.553, -59.208] };
const dentro = (p) => p && p.lat >= CAJA.latMin && p.lat <= CAJA.latMax && p.lng >= CAJA.lngMin && p.lng <= CAJA.lngMax;
const sinTilde = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function distanciaKm(a, b) {
  const r = (x) => (x * Math.PI) / 180, R = 6371;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// "Belgrano al 1234 entre Mitre y Rivadavia, depto 3, Luján" → calle "Belgrano 1234", localidad null
export function limpiarDireccion(d) {
  const partes = String(d || "").replace(/\([^)]*\)?/g, " ").replace(/\s+/g, " ").trim().split(",");
  // La localidad solo se toma de lo que va después de una coma ("San Martín 120, Jáuregui")
  const resto = sinTilde(partes.slice(1).join(","));
  const loc = LOCALIDADES.find((l) => resto.includes(sinTilde(l))) || null;
  let s = partes[0]
    .replace(/\s+(entre|e\/)\s+.*$/i, "")
    .replace(/[,\s]+(piso|dpto\.?|depto\.?|departamento|dto\.?|timbre|of\.?|oficina|torre|bloque|lote|mz\.?|manzana|casa)\b.*$/i, "")
    .replace(/\bal\s+(\d+)/i, "$1")
    .replace(/\b(n[°º]|nro\.?|n[uú]mero)\s*/gi, "")
    .replace(/[,.;\s]+$/g, "")
    .trim();
  return { calle: s, localidad: loc };
}

const conTiempo = (ms) => AbortSignal.timeout(ms);

async function porGoogle({ calle, localidad }, diag) {
  const key = process.env.GOOGLE_MAPS_KEY;
  if (!key) return null;
  const q = new URLSearchParams({
    address: `${calle}, ${localidad || "Luján"}, Buenos Aires, Argentina`,
    components: "country:AR", region: "ar", language: "es",
    bounds: `${CAJA.latMin},${CAJA.lngMin}|${CAJA.latMax},${CAJA.lngMax}`, key,
  });
  const j = await (await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${q}`, { signal: conTiempo(4000) })).json();
  const r = (j.results || []).find((x) => dentro({ lat: x.geometry.location.lat, lng: x.geometry.location.lng }));
  if (!r) return null;
  const exacta = ["ROOFTOP", "RANGE_INTERPOLATED"].includes(r.geometry.location_type) && !r.partial_match;
  return { lat: r.geometry.location.lat, lng: r.geometry.location.lng, texto: r.formatted_address.replace(/, Argentina$/, ""), exacta, fuente: "google" };
}

async function porGeoref({ calle, localidad }, diag) {
  if (!/\d/.test(calle)) return null; // Georef necesita la altura
  const q = new URLSearchParams({ direccion: calle, departamento: "Luján", provincia: "06", max: "5" });
  const j = await (await fetch(`https://apis.datos.gob.ar/georef/api/direcciones?${q}`, { signal: conTiempo(4000) })).json();
  const ds = (j.direcciones || []).filter((d) => d.ubicacion && d.ubicacion.lat != null && dentro({ lat: d.ubicacion.lat, lng: d.ubicacion.lon }));
  if (!ds.length) return null;
  if (diag) diag.georef = ds.map((x) => ({ calle: x.calle?.nombre, altura: x.altura?.valor, localidad: x.localidad_censal?.nombre, lat: x.ubicacion.lat, lng: x.ubicacion.lon }));
  // Si el cliente dijo la localidad, solo vale una calle de esa localidad (San Martín existe en Luján y en Jáuregui)
  const quiero = sinTilde(localidad || "lujan");
  const cerca = (x) => { const c = CENTROS[localidad]; return c && distanciaKm({ lat: c[0], lng: c[1] }, { lat: x.ubicacion.lat, lng: x.ubicacion.lon }) < 3; };
  const d = ds.find((x) => sinTilde(x.localidad_censal?.nombre).includes(quiero)) || (localidad ? ds.find(cerca) : ds[0]);
  if (!d) return null;
  const nombre = d.calle?.nombre ? d.calle.nombre.replace(/^\d+\s*-\s*/, "").toLowerCase().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase()) : calle;
  const alt = d.altura?.valor ? ` ${d.altura.valor}` : "";
  return { lat: d.ubicacion.lat, lng: d.ubicacion.lon, texto: `${nombre}${alt}, ${d.localidad_censal?.nombre || "Luján"}`, exacta: !!alt, fuente: "georef" };
}

async function porOSM({ calle, localidad }, diag) {
  const q = new URLSearchParams({
    format: "jsonv2", limit: "3", countrycodes: "ar", bounded: "1", addressdetails: "1",
    viewbox: `${CAJA.lngMin},${CAJA.latMax},${CAJA.lngMax},${CAJA.latMin}`,
    q: `${calle}, ${localidad || "Luján"}, Buenos Aires`,
  });
  const j = await (await fetch(`https://nominatim.openstreetmap.org/search?${q}`, {
    signal: conTiempo(4000), headers: { "User-Agent": "FlamaPedidos/1.0 (+https://flama-demo.vercel.app)", "Accept-Language": "es" },
  })).json();
  const todos = (j || []).map((x) => ({ ...x, lat: Number(x.lat), lng: Number(x.lon) }));
  if (diag) diag.osm = todos.map((x) => ({ nombre: x.display_name, tipo: x.addresstype || x.type, lat: x.lat, lng: x.lng }));
  const quiero = localidad ? sinTilde(localidad) : null;
  const r = todos.filter(dentro).find((x) => !quiero || sinTilde(x.display_name).includes(quiero));
  if (!r) return null;
  const a = r.address || {};
  const exacta = !!a.house_number;
  const calleOSM = a.road ? a.road.replace(/^\d+\s*-\s*/, "") : r.name;
  const texto = [calleOSM ? `${calleOSM}${a.house_number ? " " + a.house_number : ""}` : null, a.city || a.town || a.village || "Luján"].filter(Boolean).join(", ");
  return { lat: r.lat, lng: r.lng, texto, exacta, fuente: "osm" };
}

// Devuelve { lat, lng, texto, exacta, fuente } o null si no se encontró en Luján.
// Con diag = {} no usa la caché y deja ahí lo que devolvió cada buscador (para el panel del dueño).
export async function ubicar(direccion, diag) {
  const d = limpiarDireccion(direccion);
  if (diag) diag.limpia = d;
  if (d.calle.length < 3) return null;
  const ck = `flama:geo:${sinTilde(d.calle + " " + (d.localidad || "")).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 90)}`;
  if (!diag) try { const c = await redis.get(ck); if (c) return c === "-" ? null : JSON.parse(c); } catch {}
  let mejor = null;
  for (const f of [porGoogle, porGeoref, porOSM]) {
    try {
      const r = await f(d, diag);
      if (r?.exacta) { mejor = r; break; }
      if (r && !mejor) mejor = r;
    } catch (e) { console.warn("geo", f.name, e.message); }
  }
  await redis.set(ck, mejor ? JSON.stringify(mejor) : "-", { ex: mejor ? 60 * 60 * 24 * 60 : 60 * 60 * 6 }).catch(() => {});
  return mejor;
}

// Ubicación del local: la que fija el dueño en su panel, o la que se calcula una vez con la dirección del local
export async function origenLocal(c) {
  if (c?.ubicacion?.lat && c?.ubicacion?.lng) return { lat: c.ubicacion.lat, lng: c.ubicacion.lng, fuente: "dueño" };
  try { const v = await redis.get("flama:geo:origen"); if (v) return JSON.parse(v); } catch {}
  const p = await ubicar(LOCAL.direccion);
  const o = p ? { lat: p.lat, lng: p.lng, fuente: p.fuente, texto: p.texto, aprox: !p.exacta } : CENTRO_LUJAN;
  if (p) await redis.set("flama:geo:origen", JSON.stringify(o)).catch(() => {});
  return o;
}

export const linkMapa = (p) => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;

// Zona para una dirección. Zonas con "hasta km" se eligen solas; las que no tienen km quedan para elegir a mano.
export async function detectarZona(direccion, c, diag) {
  const zonasKm = (c.zonas || []).filter((z) => Number(z.hastaKm) > 0).sort((a, b) => a.hastaKm - b.hastaKm);
  const lugar = await ubicar(direccion, diag);
  if (!lugar) return { encontrada: false, maxKm: zonasKm.at(-1)?.hastaKm || 0 };
  const origen = await origenLocal(c);
  const km = Math.round(distanciaKm(origen, lugar) * 10) / 10;
  const z = zonasKm.find((x) => km <= Number(x.hastaKm));
  return {
    encontrada: true, km, exacta: lugar.exacta, texto: lugar.texto, fuente: lugar.fuente,
    lat: lugar.lat, lng: lugar.lng, mapa: linkMapa(lugar),
    zona: z ? { id: z.id, nombre: z.nombre, precio: z.precio, hastaKm: z.hastaKm } : null,
    fuera: !z && zonasKm.length > 0,
    maxKm: zonasKm.at(-1)?.hastaKm || 0,
    origenAprox: !!origen.aprox,
  };
}

// ---------------- Sugerencias para que el cliente elija ----------------
const leerZona = (km, zonasKm) => { const z = zonasKm.find((x) => km <= Number(x.hastaKm)); return z ? { id: z.id, nombre: z.nombre, precio: z.precio, hastaKm: z.hastaKm } : null; };
const titulo = (t) => String(t || "").toLowerCase().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());

async function listaGoogle({ calle, localidad }) {
  const key = process.env.GOOGLE_MAPS_KEY;
  if (!key) return [];
  const q = new URLSearchParams({ address: `${calle}, ${localidad || "Luján"}, Buenos Aires, Argentina`, components: "country:AR", region: "ar", language: "es", bounds: `${CAJA.latMin},${CAJA.lngMin}|${CAJA.latMax},${CAJA.lngMax}`, key });
  const j = await (await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${q}`, { signal: conTiempo(4000) })).json();
  return (j.results || []).map((x) => ({ lat: x.geometry.location.lat, lng: x.geometry.location.lng, texto: x.formatted_address.replace(/, Argentina$/, "").replace(/, Provincia de Buenos Aires/, ""), exacta: ["ROOFTOP", "RANGE_INTERPOLATED"].includes(x.geometry.location_type) && !x.partial_match, fuente: "google" }));
}
async function listaGeoref({ calle }) {
  if (!/\d/.test(calle)) return [];
  const q = new URLSearchParams({ direccion: calle, departamento: "Luján", provincia: "06", max: "6" });
  const j = await (await fetch(`https://apis.datos.gob.ar/georef/api/direcciones?${q}`, { signal: conTiempo(4000) })).json();
  return (j.direcciones || []).filter((d) => d.ubicacion?.lat != null).map((d) => {
    const nombre = d.calle?.nombre ? titulo(d.calle.nombre.replace(/^\d+\s*-\s*/, "")) : calle;
    const alt = d.altura?.valor ? ` ${d.altura.valor}` : "";
    return { lat: d.ubicacion.lat, lng: d.ubicacion.lon, texto: `${nombre}${alt}, ${d.localidad_censal?.nombre || "Luján"}`, exacta: !!alt, fuente: "georef" };
  });
}
async function listaOSM({ calle, localidad }) {
  const q = new URLSearchParams({ format: "jsonv2", limit: "5", countrycodes: "ar", bounded: "1", addressdetails: "1", viewbox: `${CAJA.lngMin},${CAJA.latMax},${CAJA.lngMax},${CAJA.latMin}`, q: `${calle}, ${localidad || "Luján"}, Buenos Aires` });
  const j = await (await fetch(`https://nominatim.openstreetmap.org/search?${q}`, { signal: conTiempo(4000), headers: { "User-Agent": "FlamaPedidos/1.0 (+https://flama-demo.vercel.app)", "Accept-Language": "es" } })).json();
  return (j || []).map((x) => {
    const a = x.address || {}, road = a.road ? a.road.replace(/^\d+\s*-\s*/, "") : x.name;
    return { lat: Number(x.lat), lng: Number(x.lon), texto: [road ? `${road}${a.house_number ? " " + a.house_number : ""}` : null, a.city || a.town || a.village || a.suburb || "Luján"].filter(Boolean).join(", "), exacta: !!a.house_number, fuente: "osm" };
  });
}

// Lo que escribió el cliente → opciones para elegir: barrios privados (lista propia) y direcciones (Google / Georef / OSM).
export async function sugerir(direccion, c) {
  const zonasKm = (c.zonas || []).filter((z) => Number(z.hastaKm) > 0).sort((a, b) => a.hastaKm - b.hastaKm);
  const out = [];
  for (const b of buscarBarrios(direccion, c.barrios, 4)) {
    const z = (c.zonas || []).find((x) => x.id === b.zona);
    if (z) out.push({ tipo: "barrio", id: b.id, texto: b.nombre, zona: { id: z.id, nombre: z.nombre, precio: z.precio } });
  }
  const d = limpiarDireccion(direccion);
  if (d.calle.length >= 3 && /\d/.test(d.calle) && out.length < 4) {
    const ck = `flama:sug:${sinTilde(d.calle + " " + (d.localidad || "")).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 90)}`;
    let calles = null;
    try { const v = await redis.get(ck); if (v) calles = JSON.parse(v); } catch {}
    if (!calles) {
      const rs = await Promise.allSettled([listaGoogle(d), listaGeoref(d), listaOSM(d)]);
      const todos = rs.flatMap((r) => (r.status === "fulfilled" ? r.value : [])).filter(dentro);
      if (d.localidad) { const q = sinTilde(d.localidad); const c2 = todos.filter((x) => sinTilde(x.texto).includes(q) || (CENTROS[d.localidad] && distanciaKm({ lat: CENTROS[d.localidad][0], lng: CENTROS[d.localidad][1] }, x) < 3)); if (c2.length) todos.splice(0, todos.length, ...c2); }
      calles = [];
      for (const x of todos.sort((a, b) => Number(b.exacta) - Number(a.exacta))) {
        if (calles.some((y) => sinTilde(y.texto) === sinTilde(x.texto) || distanciaKm(y, x) < 0.06)) continue;
        calles.push(x);
        if (calles.length >= 4) break;
      }
      await redis.set(ck, JSON.stringify(calles), { ex: calles.length ? 60 * 60 * 24 : 60 * 60 }).catch(() => {});
    }
    const origen = calles.length ? await origenLocal(c) : null;
    for (const x of calles) {
      const km = Math.round(distanciaKm(origen, x) * 10) / 10, zona = leerZona(km, zonasKm);
      out.push({ tipo: "calle", texto: x.texto, km, exacta: x.exacta, zona, fuera: !zona && zonasKm.length > 0, lat: x.lat, lng: x.lng, fuente: x.fuente });
    }
  }
  return { sugerencias: out.slice(0, 6), maxKm: zonasKm.at(-1)?.hastaKm || 0 };
}

// ¿La dirección con la que se hace el pedido nombra un barrio privado? Entonces vale la zona que el dueño le asignó.
export function zonaPorBarrio(direccion, c) {
  const b = barrioDe(direccion, c.barrios);
  const z = b && (c.zonas || []).find((x) => x.id === b.zona);
  return z ? { barrio: b.nombre, zona: { id: z.id, nombre: z.nombre, precio: z.precio } } : null;
}
