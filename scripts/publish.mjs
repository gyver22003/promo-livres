// Publie sur Instagram les posts arrivés à échéance.
// Lancé par GitHub Actions (.github/workflows/publish.yml). Node 20+, aucune dépendance.
import { readFile, writeFile } from 'node:fs/promises';

const TOKEN = process.env.IG_TOKEN;
const IG_USER_ID = process.env.IG_USER_ID || 'me';
const [OWNER, REPO] = (process.env.GITHUB_REPOSITORY || '/').split('/');
const SITE_URL = (process.env.SITE_URL || `https://${OWNER}.github.io/${REPO}`).replace(/\/$/, '');
// Clé « EAA… » (connexion unifiée Meta) → graph.facebook.com ; clé « IG… » → graph.instagram.com.
const API_HOST = (TOKEN || '').startsWith('EAA') ? 'https://graph.facebook.com' : 'https://graph.instagram.com';
const API = API_HOST + '/' + (process.env.IG_API_VERSION || 'v25.0');
const POSTS_FILE = 'data/posts.json';
const DRY_RUN = process.env.DRY_RUN === '1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ig(method, path, params = {}) {
  const url = new URL(API + path);
  const body = new URLSearchParams({ ...params, access_token: TOKEN });
  let res;
  if (method === 'GET') {
    for (const [k, v] of body) url.searchParams.set(k, v);
    res = await fetch(url);
  } else {
    res = await fetch(url, { method, body });
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    throw new Error(json.error?.message || `HTTP ${res.status} sur ${path}`);
  }
  return json;
}

const mediaUrl = (p) => (/^https?:\/\//.test(p) ? p : `${SITE_URL}/${p.replace(/^\//, '')}`);
const isVideo = (p) => /\.(mp4|mov)$/i.test(p);

async function checkReachable(url) {
  const res = await fetch(url, { method: 'HEAD' });
  if (!res.ok) throw new Error(`Fichier pas encore en ligne (${res.status}) : ${url}`);
}

async function waitReady(containerId) {
  for (let i = 0; i < 40; i++) {
    const { status_code } = await ig('GET', `/${containerId}`, { fields: 'status_code' });
    if (status_code === 'FINISHED') return;
    if (status_code === 'ERROR' || status_code === 'EXPIRED') {
      throw new Error(`Instagram a refusé le média (statut ${status_code})`);
    }
    await sleep(15000);
  }
  throw new Error('Instagram met trop de temps à traiter la vidéo');
}

function fullCaption(post) {
  const tags = (post.hashtags || '').trim();
  return tags ? `${post.caption || ''}\n\n${tags}` : post.caption || '';
}

async function publishInstagram(post) {
  const media = post.media || [];
  if (!media.length) throw new Error('Aucun média dans ce post');
  const urls = media.map(mediaUrl);
  for (const u of urls) await checkReachable(u);
  const caption = fullCaption(post);
  let creationId;

  if (media.length === 1) {
    const params = isVideo(media[0])
      ? { media_type: 'REELS', video_url: urls[0], caption, share_to_feed: 'true' }
      : { image_url: urls[0], caption };
    const { id } = await ig('POST', `/${IG_USER_ID}/media`, params);
    creationId = id;
  } else {
    const children = [];
    for (let i = 0; i < urls.length; i++) {
      const params = isVideo(media[i])
        ? { media_type: 'VIDEO', video_url: urls[i], is_carousel_item: 'true' }
        : { image_url: urls[i], is_carousel_item: 'true' };
      const { id } = await ig('POST', `/${IG_USER_ID}/media`, params);
      await waitReady(id);
      children.push(id);
    }
    const { id } = await ig('POST', `/${IG_USER_ID}/media`, {
      media_type: 'CAROUSEL',
      children: children.join(','),
      caption,
    });
    creationId = id;
  }

  await waitReady(creationId);
  const { id } = await ig('POST', `/${IG_USER_ID}/media_publish`, { creation_id: creationId });
  return id;
}

// Story automatique : reprend le premier média du post (vidéo ou image) en story Instagram.
async function publishStory(post) {
  const first = (post.media || [])[0];
  if (!first) throw new Error('Aucun média pour la story');
  const url = mediaUrl(first);
  await checkReachable(url);
  const params = isVideo(first)
    ? { media_type: 'STORIES', video_url: url }
    : { media_type: 'STORIES', image_url: url };
  const { id: creationId } = await ig('POST', `/${IG_USER_ID}/media`, params);
  await waitReady(creationId);
  const { id } = await ig('POST', `/${IG_USER_ID}/media_publish`, { creation_id: creationId });
  return id;
}

// Stories des posts publiés depuis moins de 2 h qui n'en ont pas encore (2 essais max).
async function doStories(data) {
  const limit = Date.now() - 2 * 3600 * 1000;
  const todo = data.posts.filter(
    (p) => p.network === 'instagram' && p.status === 'published' && !p.storyId &&
      (p.storyAttempts || 0) < 2 && p.publishedAt && Date.parse(p.publishedAt) >= limit &&
      (p.media || []).length
  );
  let changed = false;
  for (const post of todo) {
    try {
      post.storyId = await publishStory(post);
      delete post.storyError;
      console.log(`Story publiée : ${post.id} → ${post.storyId}`);
    } catch (e) {
      post.storyAttempts = (post.storyAttempts || 0) + 1;
      post.storyError = String(e.message || e);
      console.error(`Story en échec : ${post.id} — ${post.storyError}`);
    }
    changed = true;
  }
  return changed;
}

async function main() {
  const data = JSON.parse(await readFile(POSTS_FILE, 'utf8'));
  const now = Date.now();
  const due = data.posts.filter(
    (p) => p.network === 'instagram' && p.status === 'planned' && Date.parse(p.scheduledAt) <= now
  );
  console.log(`${due.length} post(s) Instagram à publier.`);
  if (!TOKEN && !DRY_RUN) throw new Error('Secret IG_TOKEN manquant');
  if (!due.length) {
    if (!DRY_RUN && (await doStories(data))) await writeFile(POSTS_FILE, JSON.stringify(data, null, 2) + '\n');
    return;
  }

  for (const post of due) {
    try {
      if (DRY_RUN) {
        console.log('[test] publierait :', post.id, post.media);
        continue;
      }
      const igId = await publishInstagram(post);
      post.status = 'published';
      post.publishedAt = new Date().toISOString();
      post.igMediaId = igId;
      delete post.error;
      console.log(`Publié : ${post.id} → ${igId}`);
    } catch (e) {
      post.attempts = (post.attempts || 0) + 1;
      post.error = String(e.message || e);
      // Après 3 échecs, on arrête de réessayer et on signale l'erreur dans l'appli.
      if (post.attempts >= 3) post.status = 'error';
      console.error(`Échec : ${post.id} — ${post.error}`);
    }
  }
  if (!DRY_RUN) await doStories(data);
  if (!DRY_RUN) await writeFile(POSTS_FILE, JSON.stringify(data, null, 2) + '\n');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
