// Renouvelle la clé Instagram (valable 60 jours) et l'enregistre dans les secrets GitHub.
// Lancé chaque semaine par .github/workflows/refresh-token.yml.
import { execFileSync } from 'node:child_process';

const token = process.env.IG_TOKEN;
if (!token) {
  console.log('Pas encore de clé Instagram : rien à renouveler.');
  process.exit(0);
}
if (token.startsWith('EAA')) {
  console.log("Clé Meta permanente (n'expire jamais) : rien à renouveler.");
  process.exit(0);
}

const url = new URL('https://graph.instagram.com/refresh_access_token');
url.searchParams.set('grant_type', 'ig_refresh_token');
url.searchParams.set('access_token', token);

const res = await fetch(url);
const json = await res.json().catch(() => ({}));
if (!res.ok || !json.access_token) {
  console.error('Renouvellement impossible :', json.error?.message || res.status);
  process.exit(1);
}

execFileSync('gh', ['secret', 'set', 'IG_TOKEN', '--repo', process.env.GITHUB_REPOSITORY], {
  input: json.access_token,
  stdio: ['pipe', 'inherit', 'inherit'],
});
console.log(`Clé renouvelée, valable encore ${Math.round(json.expires_in / 86400)} jours.`);
