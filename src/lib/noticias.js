import fs from 'node:fs';
import path from 'node:path';

const DATA_FILE = path.resolve(process.cwd(), 'data', 'noticias.json');
const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const MIN_IMAGE_BYTES = 15 * 1024;

export const CATEGORIAS_MENU = [
  { nombre: 'Política Chilena', slug: 'politica-chilena', limite: 4 },
  { nombre: 'Economía', slug: 'economia', limite: 4 },
];

/**
 * Lee y parsea data/noticias.json desde disco de forma segura,
 * ordenando de más reciente a más antigua.
 * @returns {Array<Record<string, any>>}
 */
export function getNoticias() {
  try {
    if (!fs.existsSync(DATA_FILE)) {
      return [];
    }
    const raw = fs.readFileSync(DATA_FILE, 'utf-8').trim();
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...parsed].sort((a, b) => {
      const ta = a?.fecha_publicacion ? new Date(a.fecha_publicacion).getTime() : 0;
      const tb = b?.fecha_publicacion ? new Date(b.fecha_publicacion).getTime() : 0;
      return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
    });
  } catch (err) {
    console.error('Error al leer data/noticias.json:', err);
    return [];
  }
}

/**
 * Busca una noticia por su slug en data/noticias.json.
 * @param {string} slug
 * @returns {Record<string, any> | null}
 */
export function getNoticiaPorSlug(slug) {
  if (!slug) return null;
  const noticias = getNoticias();
  return noticias.find((n) => n.slug === slug) ?? null;
}

/**
 * Normaliza una categoría a slug sin tildes ni mayúsculas.
 * @param {string} valor
 * @returns {string}
 */
export function normalizarCategoria(valor) {
  return String(valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-');
}

/**
 * Mapea alias históricos ("Política") a la categoría canónica ("politica-chilena").
 * @param {string} valor
 * @returns {string}
 */
export function canonizarCategoria(valor) {
  const norm = normalizarCategoria(valor);
  if (norm === 'economia') {
    return 'economia';
  }
  if (['politica', 'politica-chilena', 'internacional', 'sociedad', 'opinion'].includes(norm)) {
    return 'politica-chilena';
  }
  return norm;
}

/**
 * Filtra las noticias por categoría (insensible a tildes, mayúsculas y alias de Política).
 * @param {string} categoria
 * @returns {Array<Record<string, any>>}
 */
export function getNoticiasPorCategoria(categoria) {
  const objetivo = canonizarCategoria(categoria);
  if (!objetivo) return [];
  return getNoticias().filter((n) => canonizarCategoria(n.categoria) === objetivo);
}

/**
 * Formatea una fecha ISO en español corto chileno (ej. "3 dic. 2026").
 * @param {string} fechaISO
 * @returns {string}
 */
export function formatearFecha(fechaISO) {
  if (!fechaISO) return '';
  const fecha = new Date(fechaISO);
  if (Number.isNaN(fecha.getTime())) return '';
  return fecha.toLocaleDateString('es-CL', {
    timeZone: 'America/Santiago',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Verifica que la noticia tenga una imagen local válida (>= 15 KB) o URL externa.
 * @param {Record<string, any>} noticia
 * @returns {boolean}
 */
export function tieneImagenValida(noticia) {
  const url = noticia?.imagen_url;
  if (!url || typeof url !== 'string') return false;
  if (url === '/img/placeholder-noticia.jpg') return false;
  if (url.startsWith('/img/')) {
    const rutaArchivo = path.join(PUBLIC_DIR, url.replace(/^\/+/, ''));
    try {
      const stat = fs.statSync(rutaArchivo);
      return stat.isFile() && stat.size >= MIN_IMAGE_BYTES;
    } catch {
      return false;
    }
  }
  return url.startsWith('http://') || url.startsWith('https://');
}
