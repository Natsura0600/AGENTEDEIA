// Mercado Pago Checkout Pro (por API REST, sin librerías).
// Se activa solo cuando existe MP_ACCESS_TOKEN. Sin token (o con MODO_DEMO=1) el sistema funciona en modo demo: los pedidos entran sin pagar.
import { createHmac, timingSafeEqual } from "node:crypto";
import { URL_PUBLICA } from "./notify.js";

export const mpActivo = () => !!process.env.MP_ACCESS_TOKEN && process.env.MODO_DEMO !== "1";
const API = "https://api.mercadopago.com";
const auth = () => ({ Authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}`, "Content-Type": "application/json" });

// Crea el link de pago de un pedido. El monto sale del pedido (calculado en el servidor), nunca del navegador.
export async function crearPreferencia(o) {
  const volver = `${URL_PUBLICA}/pedido/${o.seg}`;
  const r = await fetch(`${API}/checkout/preferences`, {
    method: "POST", headers: { ...auth(), "X-Idempotency-Key": `flama-${o.id}-${o.seg}` }, signal: AbortSignal.timeout(12000),
    body: JSON.stringify({
      items: [{ id: `pedido-${o.id}`, title: `Pedido Flama #${o.id}`, quantity: 1, currency_id: "ARS", unit_price: o.total }],
      external_reference: String(o.id),
      payer: o.nombre ? { name: String(o.nombre).slice(0, 40) } : undefined,
      back_urls: { success: volver, pending: volver, failure: volver },
      auto_return: "approved",
      notification_url: `${URL_PUBLICA}/api/mp`,
      statement_descriptor: "FLAMA",
      binary_mode: true, // aprobado o rechazado: sin estados intermedios
      expires: true, expiration_date_to: new Date(Date.now() + 2 * 3600e3).toISOString(),
    }),
  });
  if (!r.ok) throw new Error("Mercado Pago respondió " + r.status + ": " + (await r.text()).slice(0, 200));
  const p = await r.json();
  const url = process.env.MP_SANDBOX === "1" ? p.sandbox_init_point : p.init_point;
  return { id: p.id, url };
}

export async function leerPago(id) {
  const r = await fetch(`${API}/v1/payments/${encodeURIComponent(id)}`, { headers: auth(), signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error("No se pudo leer el pago " + r.status);
  return r.json();
}

// Firma del aviso (x-signature). Se exige solo si está configurado MP_WEBHOOK_SECRET; igual, el pago siempre se vuelve a consultar a Mercado Pago.
export function firmaValida(req, dataId) {
  const secret = process.env.MP_WEBHOOK_SECRET;
  if (!secret) return true;
  const sig = String(req.headers["x-signature"] || ""), reqId = String(req.headers["x-request-id"] || "");
  const ts = (sig.match(/ts=([^,]+)/) || [])[1], v1 = (sig.match(/v1=([a-f0-9]+)/) || [])[1];
  if (!ts || !v1) return false;
  const esperado = createHmac("sha256", secret).update(`id:${String(dataId).toLowerCase()};request-id:${reqId};ts:${ts};`).digest("hex");
  const a = Buffer.from(esperado), b = Buffer.from(v1);
  return a.length === b.length && timingSafeEqual(a, b);
}
