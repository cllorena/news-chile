import fs from 'node:fs';
import path from 'node:path';
import {
  descargarImagen,
  guardarNoticiasLocales,
  leerNoticiasLocales,
  MIN_IMAGE_BYTES,
  ROOT_DIR,
  sanitizarPromptImagen,
} from './generar-noticias.mjs';

function necesitaReparacion(noticia) {
  const url = noticia?.imagen_url;
  if (!url || url === '/img/placeholder-noticia.jpg') return true;
  if (!url.startsWith('/img/noticias/')) return true;

  const rutaArchivo = path.join(ROOT_DIR, 'public', url.replace(/^\/+/, ''));
  try {
    const stat = fs.statSync(rutaArchivo);
    return !stat.isFile() || stat.size < MIN_IMAGE_BYTES;
  } catch {
    return true;
  }
}

function construirPrompt(noticia) {
  if (noticia.prompt_imagen) {
    return sanitizarPromptImagen(noticia.prompt_imagen);
  }
  const base = `Realistic photojournalism editorial photograph in Santiago Chile about ${noticia.categoria || 'Chile'}, ${noticia.titulo || ''}, natural daylight`;
  return sanitizarPromptImagen(base);
}

async function reparar() {
  const noticias = leerNoticiasLocales();
  const pendientes = noticias.filter(necesitaReparacion);

  console.log(`🔍 Noticias revisadas: ${noticias.length} | Imágenes por reparar: ${pendientes.length}`);
  if (pendientes.length === 0) {
    console.log('✅ Todas las noticias tienen imágenes válidas.');
    return;
  }

  let reparadas = 0;
  for (const noticia of pendientes) {
    console.log(`\n🛠 Reparando imagen para: "${noticia.slug}"`);
    const prompt = construirPrompt(noticia);
    const nuevaUrl = await descargarImagen(prompt, noticia.slug);

    if (nuevaUrl) {
      noticia.imagen_url = nuevaUrl;
      guardarNoticiasLocales(noticias);
      reparadas++;
      console.log(`✅ Imagen reparada y guardada: ${nuevaUrl}`);
    } else {
      console.warn(`⚠ No se pudo reparar la imagen de "${noticia.slug}".`);
    }
  }

  console.log(`\n🎉 Reparación finalizada: ${reparadas}/${pendientes.length} imágenes recuperadas.`);
}

reparar();
