// Vercel BotID: verifica (sin captcha) que quien manda el pedido o el ingreso sea un navegador real.
// El navegador carga /js/botid.js, que agrega la prueba a POST /api/chat y POST /api/sesion.
// Si BotID no responde (por ejemplo, corriendo fuera de Vercel) deja pasar: los límites por conexión siguen activos.
import { checkBotId } from "botid/server";

export async function esBot(req) {
  if (!process.env.VERCEL) return false;
  try {
    const r = await checkBotId({ advancedOptions: { headers: req.headers } });
    return r.isBot && !r.isVerifiedBot;
  } catch (e) { console.warn("BotID no disponible", e?.message); return false; }
}
