import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import express from 'express';
import { afterAll, beforeAll, chai, describe, expect, it } from 'vitest';
import { createEsadadRouter } from '../src/adapters/express';
import { billerIdentity, createService, esadadIdentity } from './helpers';
// @ts-expect-error -- plain ES module script without type declarations
import { buildCollection, serialize, COLLECTION_PATH } from '../scripts/build-postman-collection.mjs';
import { readFileSync } from 'node:fs';

/**
 * Runs the Postman collection (postman/e-sadad-xml.postman_collection.json)
 * against a real server, with a small stand-in for Postman's `pm` API: the
 * pre-request scripts sign each request with node-forge, the server checks the
 * signatures, and the test scripts check the signed answers and result codes.
 * Every `pm.test` of every request must pass.
 */

const require = createRequire(import.meta.url);
const forge = require('node-forge');

interface PostmanScript {
  listen: 'prerequest' | 'test';
  script: { exec: string[] };
}
interface PostmanItem {
  name: string;
  item?: PostmanItem[];
  event?: PostmanScript[];
  request?: {
    method: string;
    url: string;
    header: Array<{ key: string; value: string }>;
    body?: { raw: string };
  };
}
interface TestResult {
  request: string;
  test: string;
  error?: string;
}

const AUTH = { user: 'dev-user', secret: 'dev-secret' };
const postings = new Map<string, number>();

function startServer(options: { requireAccessToken?: boolean } = {}) {
  const { service } = createService(
    {
      validatePrepaid: () => ({ valid: true }),
      getBills: (req) =>
        req.billingNo === 'CUST-1' ? { found: true, bills: [{ billNo: 'INV-1', dueAmount: 12.5 }] } : { found: false },
      postPayment: (trx) => {
        postings.set(trx.joebppsTrx, (postings.get(trx.joebppsTrx) ?? 0) + 1);
      },
    },
    { availabilityToken: 'dev-token', authentication: { ...AUTH, maxClockSkewMs: 5 * 60_000 } },
  );
  const app = express();
  app.use('/api/v1/esadad', createEsadadRouter(service, { requireAccessToken: options.requireAccessToken }));
  return new Promise<{ baseUrl: string; close: () => void }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ baseUrl: `http://127.0.0.1:${port}/api/v1/esadad`, close: () => server.close() });
    });
  });
}

/** Flattens folders into [folder name, request item] pairs, in collection order. */
function requestsOf(items: PostmanItem[], folder = ''): Array<[string, PostmanItem]> {
  return items.flatMap((i) => (i.item ? requestsOf(i.item, i.name) : [[folder, i] as [string, PostmanItem]]));
}

/** Runs the collection's requests with a minimal `pm` and returns every pm.test result. */
async function runCollection(
  collection: ReturnType<typeof buildCollection>,
  environment: Record<string, string>,
  only?: (folder: string) => boolean,
): Promise<TestResult[]> {
  const collectionVars = new Map<string, string>(
    (collection.variable as Array<{ key: string; value: string }>).map((v) => [v.key, v.value]),
  );
  const results: TestResult[] = [];

  for (const [folder, item] of requestsOf(collection.item as PostmanItem[])) {
    if (only && !only(folder)) continue;
    const label = `${folder} → ${item.name}`;
    const local = new Map<string, string>();
    const get = (name: string) => local.get(name) ?? environment[name] ?? collectionVars.get(name);
    const replaceIn = (text: string) =>
      text.replace(/\{\{([^{}]+)\}\}/g, (whole, name: string) => (name === '$guid' ? randomUUID() : (get(name) ?? whole)));

    const headers = new Map<string, string>((item.request!.header ?? []).map((h) => [h.key.toLowerCase(), h.value]));
    const request = {
      body: {
        raw: item.request!.body?.raw ?? '',
        update(text: string) {
          this.raw = text;
        },
      },
      headers: { upsert: (h: { key: string; value: string }) => headers.set(h.key.toLowerCase(), h.value) },
    };
    const last: { response?: { code: number; text: string } } = {};

    const pm = {
      require: (name: string) => {
        if (name !== 'npm:node-forge@1.4.3') throw new Error(`unexpected pm.require(${name})`);
        return forge;
      },
      variables: { get, set: (k: string, v: unknown) => local.set(k, String(v)), replaceIn },
      collectionVariables: {
        get: (k: string) => collectionVars.get(k),
        set: (k: string, v: unknown) => collectionVars.set(k, String(v)),
      },
      request,
      get response() {
        const r = last.response!;
        return {
          code: r.code,
          text: () => r.text,
          json: () => JSON.parse(r.text),
          to: { have: { status: (code: number) => chai.expect(r.code, 'HTTP status').to.equal(code) } },
        };
      },
      expect: chai.expect,
      test: (name: string, fn: () => void) => {
        try {
          fn();
          results.push({ request: label, test: name });
        } catch (err) {
          results.push({ request: label, test: name, error: (err as Error).message });
        }
      },
    };
    const run = (listen: 'prerequest' | 'test') => {
      for (const e of item.event ?? []) {
        if (e.listen === listen) vm.runInNewContext(e.script.exec.join('\n'), { pm, console });
      }
    };

    run('prerequest');
    const res = await fetch(replaceIn(item.request!.url), {
      method: item.request!.method,
      headers: Object.fromEntries([...headers].map(([k, v]) => [k, replaceIn(v)])),
      ...(item.request!.method === 'GET' ? {} : { body: replaceIn(request.body.raw) }),
    });
    last.response = { code: res.status, text: await res.text() };
    run('test');
  }
  return results;
}

const environmentFor = (baseUrl: string, extra: Record<string, string> = {}) => ({
  baseUrl,
  esadadPrivateKeyPem: esadadIdentity.keyPem,
  billerCertificatePem: billerIdentity.certPem,
  availabilityToken: 'dev-token',
  authUser: AUTH.user,
  authSecret: AUTH.secret,
  ...extra,
});

const failuresOf = (results: TestResult[]) => results.filter((r) => r.error).map((r) => `${r.request} | ${r.test}: ${r.error}`);

describe('Postman collection', () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let strictServer: Awaited<ReturnType<typeof startServer>>;

  beforeAll(async () => {
    server = await startServer();
    strictServer = await startServer({ requireAccessToken: true });
  });
  afterAll(() => {
    server?.close();
    strictServer?.close();
  });

  it('is up to date with scripts/build-postman-collection.mjs', () => {
    expect(readFileSync(COLLECTION_PATH, 'utf8')).toBe(serialize(buildCollection()));
  });

  it('passes every request test against a real server', async () => {
    postings.clear();
    const results = await runCollection(buildCollection(), environmentFor(server.baseUrl));
    expect(failuresOf(results)).toEqual([]);
    // Every request ran at least one check, and the signatures were really checked.
    const requests = requestsOf(buildCollection().item as PostmanItem[]).length;
    expect(new Set(results.map((r) => r.request)).size).toBe(requests);
    expect(results.filter((r) => r.test === 'Response is signed by the biller').length).toBeGreaterThan(10);
    expect(results.some((r) => /skipped/.test(r.test))).toBe(false);
    // "Same payment again" did not post a second time; the tampered payment never posted.
    expect([...postings.values()].every((n) => n === 1)).toBe(true);
    expect(postings.size).toBe(3);
  });

  it('works with a server that requires the access token', async () => {
    const results = await runCollection(
      buildCollection(),
      environmentFor(strictServer.baseUrl, { useAccessToken: 'true' }),
      (folder) => folder.startsWith('1.') || folder.startsWith('7.'),
    );
    expect(failuresOf(results)).toEqual([]);
    expect(results.some((r) => r.request.startsWith('7.') && r.test === 'Header ErrorCode 0')).toBe(true);
  });

  it('reports a wrong signing key as a failure instead of passing', async () => {
    const other = forge.pki.rsa.generateKeyPair({ bits: 1024 });
    const results = await runCollection(
      buildCollection(),
      environmentFor(server.baseUrl, { esadadPrivateKeyPem: forge.pki.privateKeyToPem(other.privateKey) }),
      (folder) => folder.startsWith('3.'),
    );
    expect(failuresOf(results).length).toBeGreaterThan(0);
  });
});
