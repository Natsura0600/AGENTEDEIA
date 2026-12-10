// Pedido directo desde el carrito de la web (sin chat ni IA).
// POST { items:[{id,cantidad,tamano,veggie,extras,nota}], entrega:"retiro"|"envio", direccion?, zona?, nombre, comentarios? }
// → { ok, id, seg, seguimiento, pagar }   "pagar" = link de Mercado Pago (null en modo demo: el pedido ya entró a cocina)
import { conRegistro, registrarError } from "../lib/errores.js";
import { randomBytes } from "node:crypto";
import { esBot } from "../lib/bots.js";
import { getMenu, calcular, abierto, LOCAL } from "../lib/menu.js";
import { detectarZona, zonaPorBarrio } from "../lib/geo.js";
import { nextId, saveOrder, jornada } from "../lib/orders.js";
import { sincronizarStock } from "../lib/stock.js";
import { mpActivo, crearPreferencia } from "../lib/mp.js";
import { ipDe, limite } from "../lib/auth.js";

export const config = { maxDuration: 30 };
const fail = (res, s, error) => res.status(s).json({ error });

async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).end();
  const org = req.headers.origin;
  if (org) { try { if (new URL(org).host !== req.headers.host) return fail(res, 403, "Origen no permitido"); } catch { return fail(res, 403, "Origen no permitido"); } }
  if (await esBot(req)) return fail(res, 403, "No pudimos verificar tu navegador. Recargá la página y probá de nuevo.");
  if (!(await limite(`pedido:${ipDe(req)}`, 12, 600))) return fail(res, 429, "Hiciste muchos pedidos seguidos. Esperá unos minutos.");
  const i = (req.body && typeof req.body === "object") ? req.body : {};
  const nombre = String(i.nombre || "").trim().slice(0, 40);
  if (nombre.length < 2) return fail(res, 400, "Falta tu nombre");
  if (!["retiro", "envio"].includes(i.entrega)) return fail(res, 400, "Elegí retiro o delivery");
  const menu = await getMenu();
  const abiertoAhora = process.env.RESPETAR_HORARIO === "1" ? abierto() : true; // demo: siempre abierto

  // Envío: la zona sale de la dirección (km al local); si no la encuentra, vale la que eligió el cliente
  let geo = null, zona = null, zonaAConfirmar = false;
  const direccion = String(i.direccion || "").trim().slice(0, 160);
  if (i.entrega === "envio") {
    if (direccion.length < 4) return fail(res, 400, "Falta la dirección");
    const priv = zonaPorBarrio(direccion, menu); // barrio privado: la zona la fijó el dueño
    if (priv) zona = priv.zona.id;
    else try { geo = await detectarZona(direccion, menu); } catch (e) { console.warn("geo", e.message); }
    if (zona) { /* barrio privado */ }
    else if (geo?.encontrada && geo.fuera) return fail(res, 400, `Esa dirección queda a ${String(geo.km).replace(".", ",")} km del local y el delivery llega hasta ${String(geo.maxKm).replace(".", ",")} km. Podés retirar en ${LOCAL.direccion}.`);
    if (zona) {}
    else if (geo?.encontrada && geo.zona) { zona = geo.zona.id; zonaAConfirmar = !geo.exacta; }
    else if (i.zona && menu.zonas.some((z) => z.id === i.zona)) { zona = i.zona; zonaAConfirmar = true; }
    else return fail(res, 400, "No encontramos esa dirección. Revisá calle y número o elegí tu zona.");
  }
  let calc;
  try {
    const items = (Array.isArray(i.items) ? i.items : []).map((x) => ({ id: String(x?.id || ""), cantidad: x?.cantidad, tamano: x?.tamano, veggie: !!x?.veggie, extras: Array.isArray(x?.extras) ? x.extras.map(String) : [], nota: x?.nota }));
    if (!items.length) return fail(res, 400, "El pedido está vacío");
    calc = calcular(items, i.entrega, zona, menu);
  } catch (e) { return fail(res, 400, e.message); }

  const demo = !mpActivo();
  const o = {
    id: await nextId(), chat: "local:web", canal: "web", createdAt: Date.now(), jornada: jornada(),
    nombre, entrega: i.entrega, zona, direccion: direccion || null,
    zonaNombre: i.entrega === "envio" ? menu.zonas.find((z) => z.id === zona)?.nombre || null : null,
    geo: geo?.encontrada ? { km: geo.km, lat: geo.lat, lng: geo.lng, texto: geo.texto, exacta: geo.exacta, fuente: geo.fuente } : null,
    zonaAConfirmar, lineas: calc.lineas, envio: calc.envio, total: calc.total, items: calc.items,
    comentarios: String(i.comentarios || "").slice(0, 300), paraMasTarde: !abiertoAhora, hist: [],
    seg: randomBytes(12).toString("base64url"), // link privado de seguimiento
  };
  if (demo) {
    // Modo demo: sin cobro. El pedido entra directo, igual que uno ya pagado.
    o.estado = abiertoAhora ? "en_preparacion" : "programado"; o.pago = "demo"; o.pagoVerificadoPor = "demo";
  } else {
    o.estado = "pago_pendiente"; o.pago = "mercadopago";
    try { const p = await crearPreferencia(o); o.mpPref = p.id; o.mpUrl = p.url; }
    catch (e) { console.error(e); await registrarError("Mercado Pago (crear pago)", e); return fail(res, 502, "No pudimos abrir Mercado Pago. Probá de nuevo en un momento."); }
  }
  await sincronizarStock(o);
  await saveOrder(o);
  res.json({ ok: true, id: o.id, seg: o.seg, seguimiento: `/pedido/${o.seg}`, pagar: demo ? null : o.mpUrl, demo });
}
export default conRegistro("pedido", handler);
