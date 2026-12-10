// Aviso de Mercado Pago (webhook). Cuando un pago se aprueba, el pedido pasa solo a cocina.
// Seguridad: el aviso solo dice "hay novedades del pago X". El pago se vuelve a pedir a Mercado Pago con nuestro token
// y se controla estado, monto y referencia; si MP_WEBHOOK_SECRET está configurado, además se exige la firma.
import { registrarError } from "../lib/errores.js";
import { leerPago, firmaValida } from "../lib/mp.js";
import { getOrder, saveOrder, conCandado } from "../lib/orders.js";
import { sincronizarStock } from "../lib/stock.js";
import { abierto } from "../lib/menu.js";

export default async function handler(req, res) {
  if (req.method === "GET") return res.status(200).send("Webhook de Flama activo");
  if (req.method !== "POST") return res.status(405).end();
  const b = (req.body && typeof req.body === "object") ? req.body : {};
  const tipo = String(req.query.type || req.query.topic || b.type || b.topic || "");
  const id = String(req.query["data.id"] || req.query.id || b.data?.id || "").replace(/[^0-9]/g, "").slice(0, 20);
  if (tipo !== "payment" || !id) return res.status(200).json({ ignorado: true });
  if (!firmaValida(req, id)) { await registrarError("Mercado Pago (firma)", "Llegó un aviso de pago con firma inválida", "aviso"); return res.status(401).json({ error: "Firma inválida" }); }
  try {
    const p = await leerPago(id);
    const oid = String(p.external_reference || "").replace(/\D/g, "").slice(0, 12);
    if (!oid) return res.status(200).json({ ignorado: true });
    await conCandado(oid, async () => {
      const o = await getOrder(oid);
      if (!o || !["pago_pendiente", "pago_a_verificar"].includes(o.estado)) return;
      o.mpPago = { id: String(p.id), estado: p.status, medio: p.payment_method_id || null };
      if (p.status === "approved" && p.currency_id === "ARS" && Number(p.transaction_amount) >= o.total) {
        o.estado = process.env.RESPETAR_HORARIO === "1" && !abierto() ? "programado" : "en_preparacion";
        o.pagoVerificadoPor = "mercadopago";
        await sincronizarStock(o);
      }
      if (p.status === "approved" && ["pago_pendiente", "pago_a_verificar"].includes(o.estado)) await registrarError("Mercado Pago (monto)", `Pago aprobado del pedido #${o.id} que no coincide (moneda o monto menor al total). Revisalo a mano.`, "aviso");
      await saveOrder(o);
    });
    res.status(200).json({ ok: true });
  } catch (e) { console.error(e); await registrarError("Mercado Pago (aviso de pago)", e); res.status(500).json({ error: "No se pudo procesar" }); } // MP reintenta
}
