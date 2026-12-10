// Cifrado de los datos de clientes guardados en Upstash (nombre, dirección, teléfono, chats y comprobantes).
// - AES-256-GCM con una clave que vive solo en Vercel (DATA_KEY, 32 bytes en base64).
// - Si alguien entra a la base ve texto ilegible; el sistema descifra al leer.
// - Lo guardado antes de activar el cifrado se sigue leyendo (no empieza con "v1:") y se cifra al volver a guardarse.
// - Las claves de Redis que llevaban el teléfono del cliente en el nombre ahora usan una huella (HMAC) del teléfono.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, createHash } from "node:crypto";

const produccion = process.env.VERCEL_ENV === "production";
let CLAVE = null;
const raw = process.env.DATA_KEY;
if (raw) {
  const b = Buffer.from(raw, "base64");
  CLAVE = b.length === 32 ? b : createHash("sha256").update(raw).digest();
} else if (!produccion) {
  CLAVE = createHash("sha256").update("flama-dev-solo-local").digest(); // en local y previews sin variable
}
export const cifradoActivo = () => !!CLAVE;

export function cifrar(texto) {
  if (texto == null) return texto;
  const s = String(texto);
  if (!CLAVE) return s;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", CLAVE, iv);
  const ct = Buffer.concat([c.update(s, "utf8"), c.final()]);
  return "v1:" + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

export function descifrar(v) {
  if (v == null) return v;
  const s = String(v);
  if (!s.startsWith("v1:")) return s; // dato viejo, sin cifrar
  if (!CLAVE) return null;
  try {
    const b = Buffer.from(s.slice(3), "base64");
    const d = createDecipheriv("aes-256-gcm", CLAVE, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
  } catch { return null; }
}

// Nombre de clave sin el teléfono a la vista (estable: el mismo chat da siempre la misma huella)
export function huella(chat) {
  const s = String(chat || "");
  if (!CLAVE) return s;
  return "h" + createHmac("sha256", CLAVE).update(s).digest("base64url").slice(0, 22);
}
