// Barrios privados, countries y clubes de campo del partido de Luján.
// No hay un buscador público que los tenga bien, así que se guardan como lista propia:
// cada barrio tiene la zona de envío que le corresponde (la cambia el dueño en su panel).

export const sinTilde = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Palabras que no ayudan a reconocer un barrio ("Barrio Arroyo Dulce Country Club" = "Arroyo Dulce")
const RELLENO = new Set(["barrio", "country", "club", "campo", "privado", "cerrado", "lote", "lot", "mza", "manzana", "casa", "calle", "de", "del", "la", "las", "los", "el", "y", "en"]);
export const palabras = (s) => sinTilde(s).replace(/[^a-z0-9ñ]+/g, " ").trim().split(" ").filter(Boolean);
const claves = (s) => palabras(s).filter((w) => !RELLENO.has(w) && !/^\d+$/.test(w));

export const BARRIOS_BASE = [
  { nombre: "Arroyo Dulce", alias: "arroyo dulce country" },
  { nombre: "La Concepción de Luján", alias: "la concepcion, concepcion" },
  { nombre: "La Elina (Comarcas de Luján)", alias: "santa elina, la elina, elina" },
  { nombre: "Santa Irene (Comarcas de Luján)", alias: "comarcas santa irene" },
  { nombre: "Santa Inés (Comarcas de Luján)", alias: "comarcas santa ines" },
  { nombre: "Santa Matilde (Comarcas de Luján)", alias: "comarcas santa matilde" },
  { nombre: "San Roque (Comarcas de Luján)", alias: "comarcas san roque" },
  { nombre: "Comarcas de Luján", alias: "comarcas" },
  { nombre: "Los Juncos", alias: "" },
  { nombre: "Los Puentes", alias: "" },
  { nombre: "Everlinks", alias: "ever links" },
  { nombre: "Las Praderas", alias: "praderas de lujan" },
  { nombre: "Villa de Campo Los Tres Pinos", alias: "tres pinos" },
  { nombre: "La Cañada Polo Club", alias: "la canada, canada polo" },
  { nombre: "Chacras de Open Door", alias: "chacras open door" },
  { nombre: "Santa Catalina", alias: "chacras la catalina" },
];

export const slugBarrio = (s) => sinTilde(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "barrio";

// Nombres con los que se puede escribir un barrio
const nombresDe = (b) => [b.nombre.replace(/\([^)]*\)/g, " "), ...String(b.alias || "").split(",")].map((x) => x.trim()).filter(Boolean);

// Barrios que coinciden con lo que va escribiendo el cliente ("arroyo du", "santa elina", "concepcion")
export function buscarBarrios(texto, barrios, max = 4) {
  const q = claves(texto);
  if (!q.length || q.every((w) => w.length < 3)) return [];
  const hallados = [];
  for (const b of barrios || []) {
    let mejor = 0;
    for (const n of nombresDe(b)) {
      const k = claves(n);
      const todas = q.every((w) => k.some((x) => x.startsWith(w)));
      if (todas) mejor = Math.max(mejor, q.length + (k.length === q.length ? 1 : 0));
    }
    if (mejor) hallados.push({ b, mejor });
  }
  return hallados.sort((x, y) => y.mejor - x.mejor).slice(0, max).map((x) => x.b);
}

// Barrio nombrado dentro de una dirección ya elegida ("Arroyo Dulce, lote 12"): se usa al hacer el pedido
export function barrioDe(direccion, barrios) {
  const dir = ` ${palabras(direccion).join(" ")} `;
  let mejor = null, largo = 0;
  for (const b of barrios || []) {
    for (const n of nombresDe(b)) {
      const frase = palabras(n).filter((w) => !RELLENO.has(w)).join(" ");
      if (frase.length >= 4 && frase.length > largo && dir.includes(` ${frase} `)) { mejor = b; largo = frase.length; }
    }
  }
  return mejor;
}
