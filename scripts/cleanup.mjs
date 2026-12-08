// Supprime de l'appli les fichiers (vidéos, images) des posts dont la date de publication
// remonte à plus de 14 jours. La ligne du post reste dans l'historique.
// Ne touche jamais aux publications sur Instagram ou TikTok.
import { readFile, writeFile, rm } from 'node:fs/promises';

const DAYS = Number(process.env.KEEP_DAYS || 14);
const POSTS_FILE = 'data/posts.json';
const limit = Date.now() - DAYS * 86400000;

const data = JSON.parse(await readFile(POSTS_FILE, 'utf8'));
const isOld = (p) => Date.parse(p.scheduledAt) < limit;

// Un fichier n'est supprimé que si tous les posts qui l'utilisent sont anciens.
const stillUsed = new Set(data.posts.filter((p) => !isOld(p)).flatMap((p) => p.media || []));
const toDelete = new Set();
for (const p of data.posts) {
  if (!isOld(p) || !(p.media || []).length) continue;
  for (const m of p.media) if (!/^https?:/.test(m) && !stillUsed.has(m)) toDelete.add(m);
  p.media = [];
  p.mediaRemoved = true;
}

for (const f of toDelete) await rm(f, { force: true });
await writeFile(POSTS_FILE, JSON.stringify(data, null, 2) + '\n');
console.log(`${toDelete.size} fichier(s) supprimé(s) (posts de plus de ${DAYS} jours).`);
