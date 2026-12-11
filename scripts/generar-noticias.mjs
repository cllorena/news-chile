import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import Parser from 'rss-parser';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Cargar variables de entorno desde .env si existe
const ENV_PATH = path.join(ROOT_DIR, '.env');
if (fs.existsSync(ENV_PATH) && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile(ENV_PATH);
  } catch {
    // Ignorar si .env ya fue cargado o no es legible
  }
}

const DATA_DIR = path.join(ROOT_DIR, 'data');
const DATA_FILE = path.join(DATA_DIR, 'noticias.json');
const IMG_DIR = path.join(ROOT_DIR, 'public', 'img', 'noticias');
const PLACEHOLDER_IMG = '/img/placeholder-noticia.jpg';

const MAX_POR_MEDIO = 3;
const MAX_POR_EJECUCION = 5;
const MAX_NOTICIAS = 2000;
const PAUSA_IMAGEN_MS = 60000;
const PAUSA_REINTENTO_IMAGEN_MS = 30000;
const MAX_REINTENTOS_IMAGEN = 3;
const MIN_IMAGE_BYTES = 5000;
const FETCH_TIMEOUT_MS = 15000;
const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3-flash-preview'];
const GEMINI_RETRY_DELAYS_MS = [15000, 30000];
const CATEGORIAS_VALIDAS = ['Política Chilena', 'Economía'];

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BROWSER_HEADERS = {
  'User-Agent': USER_AGENT,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'es-CL,es;q=0.9,en;q=0.8',
};

const FUENTES_RSS = [
  { nombre: 'Ex-Ante', url: 'https://www.ex-ante.cl/feed/' },
];

const FUENTES_HTML = [
  {
    nombre: 'BioBioChile',
    url: 'https://www.biobiochile.cl/lista/categorias/nacional',
    selectores: ['article h2 a', '.article-title a', 'article a', 'h2 a', 'h3 a'],
  },
  {
    nombre: 'BioBioChile Economía',
    url: 'https://www.biobiochile.cl/lista/categorias/economia',
    selectores: ['article h2 a', '.article-title a', 'article a', 'h2 a', 'h3 a'],
  },
  {
    nombre: 'El Líbero',
    url: 'https://ellibero.cl',
    selectores: ['article h2 a', 'article h3 a', '.entry-title a', 'h2 a', 'h3 a'],
  },
  {
    nombre: 'FPP',
    url: 'https://fppchile.org',
    selectores: ['article h2 a', 'article h3 a', '.elementor-post__title a', '.entry-title a', 'h3 a'],
  },
  {
    nombre: 'LyD',
    url: 'https://lyd.org',
    selectores: ['article h2 a', 'article h3 a', '.entry-title a', 'h2 a', 'h3 a'],
  },
  {
    nombre: 'Diario Financiero',
    url: 'https://www.df.cl',
    selectores: ['article h2 a', 'article h3 a', '.card__title a', 'h2 a', 'h3 a'],
  },
  {
    nombre: 'CEP',
    url: 'https://www.cepchile.cl',
    selectores: ['article h2 a', 'article h3 a', '.post-title a', 'h2 a', 'h3 a'],
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sanitizarSlug(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function leerNoticiasLocales() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, '[]\n', 'utf-8');
    return [];
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf-8').trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Error leyendo data/noticias.json, iniciando lista vacía:', err.message);
    return [];
  }
}

function guardarNoticiasLocales(noticias) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const recortadas = noticias.slice(0, MAX_NOTICIAS);
  fs.writeFileSync(DATA_FILE, JSON.stringify(recortadas, null, 2) + '\n', 'utf-8');
}

export async function fetchConCabeceras(url, opciones = {}) {
  const { headers = {}, timeoutMs = FETCH_TIMEOUT_MS, ...rest } = opciones;
  return fetch(url, {
    ...rest,
    headers: { ...BROWSER_HEADERS, ...headers },
    signal: rest.signal ?? AbortSignal.timeout(timeoutMs),
  });
}

async function obtenerTitularesRSS(fuente) {
  const parser = new Parser({
    timeout: FETCH_TIMEOUT_MS,
    headers: BROWSER_HEADERS,
  });
  const feed = await parser.parseURL(fuente.url);
  const items = (feed.items || []).slice(0, MAX_POR_MEDIO);
  return items
    .filter((item) => item.title && item.link)
    .map((item) => {
      const rawDate = item.isoDate || item.pubDate;
      const parsedDate = rawDate ? new Date(rawDate) : null;
      const fechaISO =
        parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : null;
      return {
        titulo_original: item.title.trim(),
        resumen_original: (item.contentSnippet || item.content || '').replace(/\s+/g, ' ').trim().slice(0, 800),
        url_original: item.link.trim(),
        fuente_original: fuente.nombre,
        fecha_publicacion_original: fechaISO,
      };
    });
}

async function obtenerTitularesHTML(fuente) {
  const res = await fetchConCabeceras(fuente.url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} al consultar ${fuente.url}`);
  }
  const html = await res.text();
  const $ = cheerio.load(html);
  const baseHost = new URL(fuente.url).hostname.replace(/^www\./, '');
  const vistos = new Set();
  const resultados = [];

  for (const selector of fuente.selectores) {
    $(selector).each((_, el) => {
      if (resultados.length >= MAX_POR_MEDIO) return false;
      const titulo = $(el).text().replace(/\s+/g, ' ').trim();
      const href = $(el).attr('href');
      if (!titulo || titulo.length < 20 || !href) return;

      let urlAbsoluta;
      try {
        urlAbsoluta = new URL(href, fuente.url).href;
      } catch {
        return;
      }

      const parsed = new URL(urlAbsoluta);
      if (!parsed.hostname.includes(baseHost)) return;
      if (/\/(categoria|categorias|category|tag|autor|autores|author|etiqueta|page)\//i.test(parsed.pathname)) return;
      if (parsed.pathname === '/' || parsed.pathname.length < 6) return;
      if (vistos.has(urlAbsoluta)) return;

      vistos.add(urlAbsoluta);
      resultados.push({
        titulo_original: titulo,
        resumen_original: '',
        url_original: urlAbsoluta,
        fuente_original: fuente.nombre,
      });
    });
    if (resultados.length >= MAX_POR_MEDIO) break;
  }

  return resultados;
}

async function recolectarTitulares() {
  const tareas = [
    ...FUENTES_RSS.map((f) =>
      obtenerTitularesRSS(f).then((items) => ({ fuente: f.nombre, items }))
    ),
    ...FUENTES_HTML.map((f) =>
      obtenerTitularesHTML(f).then((items) => ({ fuente: f.nombre, items }))
    ),
  ];

  const resultados = await Promise.allSettled(tareas);
  const todos = [];

  for (const r of resultados) {
    if (r.status === 'fulfilled') {
      console.log(`✔ ${r.value.fuente}: ${r.value.items.length} titulares obtenidos`);
      todos.push(...r.value.items);
    } else {
      console.warn(`✖ Error en fuente: ${r.reason?.message || r.reason}`);
    }
  }

  return todos;
}

async function llamarGeminiModelo(modelo, prompt, apiKey) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${apiKey}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.7,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    const err = new Error(`Gemini API (${modelo}) HTTP ${res.status}: ${errText.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error(`Respuesta vacía de Gemini API (${modelo})`);
  }

  const limpio = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  const parsed = JSON.parse(limpio);
  const nota = Array.isArray(parsed) ? parsed[0] : parsed;

  if (!nota?.titulo || !nota?.contenido) {
    throw new Error(`JSON de Gemini incompleto (${modelo})`);
  }

  return nota;
}

export async function llamarGeminiConRespaldo(prompt, apiKey = process.env.GEMINI_API_KEY?.trim()) {
  if (!apiKey) {
    throw new Error('Falta GEMINI_API_KEY para llamar a Gemini');
  }

  let ultimoError;

  for (let i = 0; i < GEMINI_MODELS.length; i++) {
    const modelo = GEMINI_MODELS[i];
    const maxIntentos = i === 0 ? GEMINI_RETRY_DELAYS_MS.length + 1 : 1;

    for (let intento = 1; intento <= maxIntentos; intento++) {
      try {
        return await llamarGeminiModelo(modelo, prompt, apiKey);
      } catch (err) {
        ultimoError = err;
        const esReintentable = err.status === 503 || err.status === 429;
        const esFallbackPermitido = esReintentable || err.status === 404;

        if (!esFallbackPermitido) {
          throw err;
        }

        if (esReintentable && intento < maxIntentos) {
          const esperaMs = GEMINI_RETRY_DELAYS_MS[intento - 1];
          console.warn(
            `⚠ Gemini (${modelo}) devolvió HTTP ${err.status}. Reintento ${intento + 1}/${maxIntentos} en ${esperaMs / 1000}s...`
          );
          await sleep(esperaMs);
          continue;
        }

        break;
      }
    }

    if (i < GEMINI_MODELS.length - 1) {
      console.warn(
        `⚠ ${modelo} no disponible (${ultimoError?.message}). Probando respaldo con ${GEMINI_MODELS[i + 1]}...`
      );
    }
  }

  throw ultimoError;
}

async function redactarConGemini(titular, apiKey) {
  const prompt = `Eres editor jefe de un medio digital chileno de línea editorial liberal clásica (defensa del libre mercado, propiedad privada, responsabilidad fiscal, Estado limitado y libertades individuales).

A partir del siguiente titular y contexto de prensa chilena:
- Fuente original: ${titular.fuente_original}
- Titular original: ${titular.titulo_original}
- Contexto disponible: ${titular.resumen_original || 'Sin resumen adicional'}
- URL original: ${titular.url_original}

Redacta una nota periodística original en español de Chile (sin copiar textualmente) y devuelve ÚNICAMENTE un objeto JSON válido con exactamente estas claves:
- "titulo": titular periodístico atractivo y preciso en español.
- "slug": identificador URL en minúsculas, sin tildes ni caracteres especiales, separado por guiones.
- "bajada": resumen informativo de 1 o 2 oraciones.
- "contenido": cuerpo de la noticia de 4 párrafos extensos y bien desarrollados (mínimo 350 palabras en total), separados por doble salto de línea, citando de forma natural a la fuente original (${titular.fuente_original}) y aportando contexto institucional o económico chileno.
- "analisis_editorial": párrafo breve (2 a 3 oraciones) con perspectiva editorial liberal clásica sobre el impacto económico, institucional o fiscal del hecho.
- "categoria": estrictamente una de estas dos únicas opciones: "Política Chilena" o "Economía".
- "prompt_imagen": descripción en inglés para generar una fotografía de fotoperiodismo realista relacionada con la noticia, sin texto, sin letras ni marcas de agua.`;

  return await llamarGeminiConRespaldo(prompt, apiKey);
}

export function sanitizarPromptImagen(prompt) {
  const limpio = String(prompt || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9, ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 250)
    .trim();

  return (
    limpio ||
    'Realistic photojournalism editorial photograph of Santiago Chile financial and political district, natural daylight'
  );
}

export async function descargarImagen(promptImagen, slug) {
  const promptSanitizado = sanitizarPromptImagen(promptImagen);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(
    promptSanitizado
  )}?width=1200&height=675&model=flux&nologo=true`;

  console.log(`⏳ Esperando 60s antes de solicitar imagen para "${slug}"...`);
  await sleep(PAUSA_IMAGEN_MS);

  for (let intento = 1; intento <= MAX_REINTENTOS_IMAGEN; intento++) {
    if (intento > 1) {
      console.log(`🔄 Reintento ${intento}/${MAX_REINTENTOS_IMAGEN} para "${slug}" en 30s...`);
      await sleep(PAUSA_REINTENTO_IMAGEN_MS);
    }

    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(45000),
      });

      if (!res.ok) {
        if (res.status === 402) {
          console.warn(`⚠ Pollinations devolvió HTTP 402 para "${slug}". Usando imagen de respaldo.`);
          return null;
        }
        throw new Error(`HTTP ${res.status}`);
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const arrayBuf = await res.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);

      if (!contentType.startsWith('image/')) {
        throw new Error(`Content-Type inválido (${contentType || 'desconocido'})`);
      }

      if (buffer.length <= MIN_IMAGE_BYTES) {
        throw new Error(`Imagen demasiado pequeña (${buffer.length} bytes <= ${MIN_IMAGE_BYTES})`);
      }

      fs.mkdirSync(IMG_DIR, { recursive: true });
      const rutaArchivo = path.join(IMG_DIR, `${slug}.jpg`);
      fs.writeFileSync(rutaArchivo, buffer);
      fs.chmodSync(rutaArchivo, 0o644);
      return `/img/noticias/${slug}.jpg`;
    } catch (err) {
      console.warn(
        `⚠ Intento ${intento}/${MAX_REINTENTOS_IMAGEN} falló para "${slug}": ${err.message}`
      );
    }
  }

  console.error(`❌ Se agotaron los ${MAX_REINTENTOS_IMAGEN} reintentos para "${slug}".`);
  return null;
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error('❌ Falta GEMINI_API_KEY en el entorno o en .env');
    process.exit(1);
  }

  console.log('📡 Recolectando titulares de medios chilenos...');
  const titulares = await recolectarTitulares();

  const noticiasGuardadas = leerNoticiasLocales();
  const urlsExistentes = new Set(noticiasGuardadas.map((n) => n.url_original).filter(Boolean));
  const slugsExistentes = new Set(noticiasGuardadas.map((n) => n.slug).filter(Boolean));

  const nuevos = titulares.filter((t) => !urlsExistentes.has(t.url_original)).slice(0, MAX_POR_EJECUCION);
  console.log(`📰 Titulares totales: ${titulares.length} | Nuevos a procesar (máx ${MAX_POR_EJECUCION}): ${nuevos.length}`);

  if (nuevos.length === 0) {
    console.log('✅ No hay noticias nuevas para procesar.');
    return;
  }

  for (const titular of nuevos) {
    try {
      console.log(`\n✍ Procesando: "${titular.titulo_original}" (${titular.fuente_original})`);
      const redactada = await redactarConGemini(titular, apiKey);

      let slug = sanitizarSlug(redactada.slug || redactada.titulo) || `noticia-${Date.now()}`;
      if (slugsExistentes.has(slug)) {
        slug = `${slug}-${Date.now().toString().slice(-5)}`;
      }
      slugsExistentes.add(slug);

      const categoria =
        redactada.categoria === 'Economía' ? 'Economía' : 'Política Chilena';

      const promptImagen =
        redactada.prompt_imagen ||
        'Realistic photojournalism editorial photograph of Santiago Chile financial and political district, natural daylight, no text';

      const imagenFallback =
        categoria === 'Economía'
          ? '/img/fallback-economia.jpg'
          : '/img/fallback-politica.jpg';
      const imagen_url = (await descargarImagen(promptImagen, slug)) ?? imagenFallback;

      const registro = {
        id: crypto.randomUUID(),
        titulo: redactada.titulo,
        slug,
        bajada: redactada.bajada || '',
        contenido: redactada.contenido,
        analisis_editorial: redactada.analisis_editorial || '',
        categoria,
        imagen_url,
        fecha_publicacion: titular.fecha_publicacion_original || new Date().toISOString(),
        fuente_original: titular.fuente_original,
        url_original: titular.url_original,
      };

      noticiasGuardadas.unshift(registro);
      guardarNoticiasLocales(noticiasGuardadas);
      console.log(`💾 Guardada: /noticia/${slug} (${imagen_url})`);
    } catch (err) {
      console.error(`❌ Error procesando "${titular.titulo_original}":`, err.message);
    }
  }

  console.log(`\n🎉 Proceso finalizado. Total almacenado: ${Math.min(noticiasGuardadas.length, MAX_NOTICIAS)} noticias.`);
}

export { leerNoticiasLocales, guardarNoticiasLocales, MIN_IMAGE_BYTES, ROOT_DIR };

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
