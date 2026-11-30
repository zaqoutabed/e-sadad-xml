// Writes a Postman environment for local testing from the dev keys made by
// examples/dev-keys.sh, so nobody has to paste PEM files by hand.
//
//   node scripts/postman-environment.mjs [keysDir] [baseUrl]
//
// Defaults: keysDir = dev-keys, baseUrl = http://localhost:3000/api/v1/esadad.
// The file is written INSIDE keysDir (git-ignored), because it holds the
// E-SADAD dev private key. Never commit it, and never use production keys.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const keysDir = path.resolve(process.argv[2] ?? 'dev-keys');
const baseUrl = process.argv[3] ?? 'http://localhost:3000/api/v1/esadad';
const read = (file) => {
  const full = path.join(keysDir, file);
  if (!existsSync(full)) {
    console.error(`Missing ${full}. Run: bash examples/dev-keys.sh ${path.relative(process.cwd(), keysDir) || '.'}`);
    process.exit(1);
  }
  return readFileSync(full, 'utf8');
};

const values = {
  baseUrl,
  // E-SADAD's side: signs requests. The server verifies them with esadad-dev.cer.
  esadadPrivateKeyPem: read('esadad-dev.key'),
  // The biller's certificate: checks the server's signed answers (biller-dev.pfx signs them).
  billerCertificatePem: read('biller-dev.cer'),
  // Must match the server: availabilityToken / authentication { user, secret }.
  availabilityToken: process.env.AVAILABILITY_TOKEN ?? 'dev-token',
  authUser: process.env.ESADAD_AUTH_USER ?? 'dev-user',
  authSecret: process.env.ESADAD_AUTH_SECRET ?? 'dev-secret',
};
const secret = new Set(['esadadPrivateKeyPem', 'authSecret']);

const environment = {
  name: 'E-SADAD local (dev keys)',
  values: Object.entries(values).map(([key, value]) => ({
    key,
    value,
    type: secret.has(key) ? 'secret' : 'default',
    enabled: true,
  })),
  _postman_variable_scope: 'environment',
};

const target = path.join(keysDir, 'e-sadad-local.postman_environment.json');
writeFileSync(target, `${JSON.stringify(environment, null, 2)}\n`, { mode: 0o600 });
console.log(
  `Wrote ${path.relative(process.cwd(), target)} — import it in Postman (it holds a dev private key: do not commit or share it).`,
);
