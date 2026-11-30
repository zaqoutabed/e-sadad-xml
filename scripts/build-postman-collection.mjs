// Builds postman/e-sadad-xml.postman_collection.json from the request list below
// and the signing helper in postman/src/esadad-lib.js.
//
//   node scripts/build-postman-collection.mjs          write the collection
//   node scripts/build-postman-collection.mjs --check  fail if the file is out of date
//
// Edit this file (or the helper), never the generated JSON. test/postman.test.ts
// runs every request against a real server, so a change that breaks the
// collection fails the test suite.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const COLLECTION_PATH = path.join(ROOT, 'postman', 'e-sadad-xml.postman_collection.json');
const LIB_PATH = path.join(ROOT, 'postman', 'src', 'esadad-lib.js');

const LOAD = "eval(pm.collectionVariables.get('esadadLib'));";
const QUERY_CREDENTIALS = 'username={{queryUsername}}&password={{queryPassword}}';

// ── Request bodies ──────────────────────────────────────────────────────────
// Readable (indented) XML: the helper removes the whitespace between tags
// before signing, exactly as E-SADAD's canonical form does.

const header = (reqType) => `  <MsgHeader>
    <TmStp>{{tmStp}}</TmStp>
    <GUID>{{guid}}</GUID>
    <TrsInf>
      <SdrCode>{{senderCode}}</SdrCode>
      <RcvCode>{{billerCode}}</RcvCode>
      <ReqTyp>${reqType}</ReqTyp>
    </TrsInf>
  </MsgHeader>`;

const footer = `  <MsgFooter>
    <Security>
      <Signature></Signature>
    </Security>
  </MsgFooter>`;

const mfep = (reqType, msgBody) => `<MFEP>\n${header(reqType)}\n${msgBody}\n${footer}\n</MFEP>`;

const prepaidXml = (o = {}) =>
  mfep(
    'BILRPREPADVALRQ',
    `  <MsgBody>
    <BillingInfo>
      <AcctInfo>
        <BillingNo>${o.billingNo ?? '{{prepaidBillingNo}}'}</BillingNo>
        <BillerCode>${o.billerCode ?? '{{billerCode}}'}</BillerCode>
      </AcctInfo>
      <DueAmt>${o.amount ?? '{{prepaidAmount}}'}</DueAmt>
      <Currency>${o.currency ?? '{{prepaidCurrency}}'}</Currency>
      <ValidationCode>{{validationCode}}</ValidationCode>
      <ServiceTypeDetails>
        <ServiceType>${o.serviceType ?? '{{prepaidServiceType}}'}</ServiceType>
      </ServiceTypeDetails>
    </BillingInfo>
  </MsgBody>`,
  );

const billPullXml = (o = {}) =>
  mfep(
    'BILPULRQ',
    `  <MsgBody>
    <AcctInfo>
      <BillingNo>${o.billingNo ?? '{{postpaidBillingNo}}'}</BillingNo>
    </AcctInfo>
    <ServiceType>${o.serviceType ?? '{{postpaidServiceType}}'}</ServiceType>
  </MsgBody>`,
  );

const trxInf = (trx, amount = '{{paymentAmount}}') => `      <TrxInf>
        <AcctInfo>
          <BillingNo>{{prepaidBillingNo}}</BillingNo>
        </AcctInfo>
        <JOEBPPSTrx>${trx}</JOEBPPSTrx>
        <BankTrxID>BANK-${trx}</BankTrxID>
        <BankCode>{{bankCode}}</BankCode>
        <PmtStatus>PmtNew</PmtStatus>
        <DueAmt>${amount}</DueAmt>
        <PaidAmt>${amount}</PaidAmt>
        <FeesAmt>0</FeesAmt>
        <FeesOnBiller>false</FeesOnBiller>
        <ProcessDate>{{processDate}}</ProcessDate>
        <STMTDate>{{stmtDate}}</STMTDate>
        <AccessChannel>Internet</AccessChannel>
        <PaymentMethod>ACTDEB</PaymentMethod>
        <PaymentType>Prepaid</PaymentType>
        <Currency>{{prepaidCurrency}}</Currency>
        <ServiceTypeDetails>
          <ServiceType>{{prepaidServiceType}}</ServiceType>
        </ServiceTypeDetails>
      </TrxInf>`;

const paymentXml = (...transactions) =>
  mfep('BLRPMTNTFRQ', `  <MsgBody>\n    <Transactions>\n${transactions.join('\n')}\n    </Transactions>\n  </MsgBody>`);

const authJson = (o = {}) =>
  JSON.stringify(
    {
      data: {
        user: o.user ?? '{{authUser}}',
        secret: o.secret ?? '{{authSecret}}',
        tranTimestamp: '{{tranTimestamp}}',
      },
      signature: '',
    },
    null,
    2,
  );

// ── Requests ────────────────────────────────────────────────────────────────

const xmlRequest = ({
  name,
  description,
  path: urlPath,
  body,
  prepare = '{}',
  expect,
  query = `guid={{queryGuid}}&${QUERY_CREDENTIALS}`,
}) => ({
  name,
  description,
  method: 'POST',
  url: `{{baseUrl}}${urlPath}?${query}`,
  body,
  prerequest: [LOAD, `esadad.prepareXml(${prepare});`],
  test: [LOAD, `esadad.expectXml(${JSON.stringify(expect)});`],
});

const PREPAID = '/prepaid/PrepaidValidation';
const BILL_PULL = '/BillPull';
const PAYMENT = '/Payment/ReceivePaymentNotification';

const folders = [
  {
    name: '1. Authentication API',
    description:
      'E-SADAD exchanges the shared user and secret for a token (`POST /authentication`, JSON). The signed text is the `data` values joined with `|`, as UTF-8. Needs `authentication` configured on the server; otherwise it answers 404 (Express router) or 503.',
    items: [
      {
        name: 'Get a token',
        description: 'Valid request: 200 with a signed token. The token is saved as `accessToken` for the "Access token" folder.',
        method: 'POST',
        url: '{{baseUrl}}/authentication',
        body: authJson(),
        json: true,
        prerequest: [LOAD, 'esadad.prepareAuth();'],
        test: [LOAD, 'esadad.expectAuth({ status: 200 });'],
      },
      {
        name: 'Wrong secret → 401',
        description: 'Correctly signed, but the secret is wrong.',
        method: 'POST',
        url: '{{baseUrl}}/authentication',
        body: authJson({ secret: 'not-the-secret' }),
        json: true,
        prerequest: [LOAD, 'esadad.prepareAuth();'],
        test: [LOAD, "esadad.expectAuth({ status: 401, message: 'Invalid user credentials' });"],
      },
      {
        name: 'Tampered request → 401',
        description: 'The user is changed after signing, so the signature no longer matches.',
        method: 'POST',
        url: '{{baseUrl}}/authentication',
        body: authJson(),
        json: true,
        prerequest: [LOAD, "esadad.prepareAuth({ afterSign: function (b) { b.data.user = 'someone-else'; return b; } });"],
        test: [LOAD, "esadad.expectAuth({ status: 401, message: 'Invalid signature' });"],
      },
      {
        name: 'Old timestamp → 401',
        description: 'tranTimestamp one hour old: refused as a possible replay (default limit: 10 minutes).',
        method: 'POST',
        url: '{{baseUrl}}/authentication',
        body: authJson(),
        json: true,
        prerequest: [LOAD, 'esadad.prepareAuth({ timestampOffsetMs: -3600000 });'],
        test: [LOAD, "esadad.expectAuth({ status: 401, message: 'Request expired' });"],
      },
      {
        name: 'Not JSON → 400',
        description: 'A malformed body still gets a signed JSON answer.',
        method: 'POST',
        url: '{{baseUrl}}/authentication',
        body: '{ "data": ',
        json: true,
        prerequest: [],
        test: [LOAD, "esadad.expectAuth({ status: 400, message: 'Invalid request' });"],
      },
    ],
  },
  {
    name: '2. Availability',
    description: 'Health check (`GET /availability?token=…`), JSON. Needs `availabilityToken` configured on the server.',
    items: [
      {
        name: 'Available',
        method: 'GET',
        url: '{{baseUrl}}/availability?token={{availabilityToken}}',
        test: [
          "pm.test('HTTP 200, status success', function () {",
          '  pm.response.to.have.status(200);',
          "  pm.expect(pm.response.json().status).to.equal('success');",
          '  pm.expect(pm.response.json().availability.status_code).to.equal(200);',
          '});',
        ],
      },
      {
        name: 'Wrong token → 401',
        method: 'GET',
        url: '{{baseUrl}}/availability?token=wrong-token',
        test: [
          "pm.test('HTTP 401, Authentication failed', function () {",
          '  pm.response.to.have.status(401);',
          "  pm.expect(pm.response.json()).to.include({ status: 'error', error_code: 401 });",
          '});',
        ],
      },
    ],
  },
  {
    name: '3. PrepaidValidation',
    description:
      'Before a prepaid payment E-SADAD asks: can this billing number pay this amount? Header ErrorCode 0 means the message was processed; the body ErrorCode is the answer (0 = yes).',
    items: [
      xmlRequest({
        name: 'Valid number and amount',
        path: PREPAID,
        body: prepaidXml(),
        expect: { resType: 'BILRPREPADVALRS', header: 0, body: [0] },
      }),
      xmlRequest({
        name: 'Invalid billing number → 408',
        description: 'A billing number the biller does not know (or cannot be a mobile number).',
        path: PREPAID,
        body: prepaidXml({ billingNo: '{{invalidBillingNo}}' }),
        expect: { resType: 'BILRPREPADVALRS', header: 0, body: [408] },
      }),
      xmlRequest({
        name: 'Amount above the limit → 7',
        path: PREPAID,
        body: prepaidXml({ amount: '{{tooHighAmount}}' }),
        expect: { header: 0, body: [7] },
      }),
      xmlRequest({
        name: 'Wrong biller code → 4',
        path: PREPAID,
        body: prepaidXml({ billerCode: 'WRONG-BILLER' }),
        expect: { header: 0, body: [4] },
      }),
      xmlRequest({
        name: 'Unknown service type → 5',
        path: PREPAID,
        body: prepaidXml({ serviceType: 'UNKNOWN_SERVICE' }),
        expect: { header: 0, body: [5] },
      }),
      xmlRequest({
        name: 'Wrong currency → 6',
        path: PREPAID,
        body: prepaidXml({ currency: '{{wrongCurrency}}' }),
        expect: { header: 0, body: [6] },
      }),
    ],
  },
  {
    name: '4. BillPull (post-paid)',
    description:
      'E-SADAD asks for the open bills of a post-paid account. Needs a PostPaid service on the server (`postpaidServiceType`) and an adapter with `getBills`; a prepaid-only server answers 404 (no route) or body code 5.',
    items: [
      xmlRequest({
        name: 'Account with bills',
        path: BILL_PULL,
        body: billPullXml(),
        expect: { resType: 'BILPULRS', header: 0 },
      }),
      xmlRequest({
        name: 'Unknown account → 408',
        path: BILL_PULL,
        body: billPullXml({ billingNo: 'NO-SUCH-ACCOUNT' }),
        expect: { header: 0, body: [408] },
      }),
    ],
  },
  {
    name: '5. ReceivePaymentNotification',
    description:
      'The customer paid. The biller posts the payment once per JOEBPPSTrx: a retry of the same transaction answers Success again without posting twice.',
    items: [
      xmlRequest({
        name: 'New payment',
        description: 'A new JOEBPPSTrx is generated and saved as `trx`.',
        path: PAYMENT,
        body: paymentXml(trxInf('{{trx}}')),
        prepare: '{ newTrx: true }',
        expect: { resType: 'BLRPMTNTFRS', header: 0, body: [0] },
      }),
      xmlRequest({
        name: 'Same payment again (retry) → Success, not posted twice',
        description: 'Same JOEBPPSTrx as "New payment", new GUID. Check the server: only ONE posting for this trx.',
        path: PAYMENT,
        body: paymentXml(trxInf('{{trx}}')),
        expect: { resType: 'BLRPMTNTFRS', header: 0, body: [0] },
      }),
      xmlRequest({
        name: 'Two transactions in one message',
        path: PAYMENT,
        body: paymentXml(trxInf('{{trx}}-A'), trxInf('{{trx}}-B')),
        prepare: '{ newTrx: true }',
        expect: { resType: 'BLRPMTNTFRS', header: 0, body: [0, 0] },
      }),
    ],
  },
  {
    name: '6. Security checks',
    description: 'Requests the biller must refuse. None of them reaches the billing system.',
    items: [
      xmlRequest({
        name: 'Amount changed after signing → 2',
        description: 'Signed for one amount, sent with another: Invalid Signature.',
        path: PAYMENT,
        body: paymentXml(trxInf('{{trx}}')),
        prepare:
          "{ newTrx: true, afterSign: function (xml) { return xml.replace(/<PaidAmt>[^<]*<\\/PaidAmt>/, '<PaidAmt>99999</PaidAmt>'); } }",
        expect: { header: 2 },
      }),
      xmlRequest({
        name: 'No signature → 2',
        path: PREPAID,
        body: prepaidXml(),
        prepare: '{ sign: false }',
        expect: { header: 2 },
      }),
      xmlRequest({
        name: 'Amount changed after signing (validation) → 2',
        description: 'A validation request signed for one amount and sent with another.',
        path: PREPAID,
        body: prepaidXml(),
        prepare: "{ afterSign: function (xml) { return xml.replace(/<DueAmt>[^<]*<\\/DueAmt>/, '<DueAmt>2</DueAmt>'); } }",
        expect: { header: 2 },
      }),
      xmlRequest({
        name: 'GUID in the query differs from MsgHeader → 1',
        path: PREPAID,
        body: prepaidXml(),
        prepare: "{ queryGuid: 'not-the-message-guid' }",
        expect: { header: 1 },
      }),
      {
        name: 'Not XML → 1',
        description: 'A malformed body still gets a signed XML answer (Invalid Request).',
        method: 'POST',
        url: `{{baseUrl}}${PREPAID}?guid={{$guid}}&${QUERY_CREDENTIALS}`,
        body: '<MFEP><MsgHeader>',
        prerequest: [],
        test: [LOAD, 'esadad.expectXml({ header: 1 });'],
      },
    ],
  },
  {
    name: '7. Access token (optional)',
    description:
      'Only for servers that require the token from "Get a token" (`requireAccessToken`). Set `useAccessToken` to `true` and run "1. Authentication API → Get a token" first.',
    items: [
      xmlRequest({
        name: 'PrepaidValidation with the access token',
        description: 'Sends `Authorization: Bearer {{accessToken}}` when `useAccessToken` is `true`.',
        path: PREPAID,
        body: prepaidXml(),
        expect: { header: 0, body: [0] },
      }),
    ],
  },
];

// ── Postman format ──────────────────────────────────────────────────────────

const script = (listen, lines) => (lines?.length ? [{ listen, script: { type: 'text/javascript', exec: lines } }] : []);

const toItem = (r) => ({
  name: r.name,
  event: [...script('prerequest', r.prerequest), ...script('test', r.test)],
  request: {
    method: r.method,
    header: r.body ? [{ key: 'Content-Type', value: r.json ? 'application/json' : 'text/xml; charset=utf-8' }] : [],
    ...(r.body ? { body: { mode: 'raw', raw: r.body, options: { raw: { language: r.json ? 'json' : 'xml' } } } } : {}),
    url: r.url,
    ...(r.description ? { description: r.description } : {}),
  },
  response: [],
});

const variables = {
  baseUrl: 'http://localhost:3000/api/v1/esadad',
  billerCode: '999',
  senderCode: 'EBPP',
  bankCode: '99',
  prepaidServiceType: 'MOBILE_TOPUP',
  prepaidCurrency: 'ILS',
  prepaidBillingNo: '0599123456',
  prepaidAmount: '20',
  invalidBillingNo: '12345',
  tooHighAmount: '1000000',
  wrongCurrency: 'USD',
  paymentAmount: '20',
  postpaidServiceType: 'Invoices',
  postpaidBillingNo: 'CUST-1',
  queryUsername: '',
  queryPassword: '',
  useAccessToken: 'false',
  trx: '',
  accessToken: '',
};

const DESCRIPTION = `Every E-SADAD API of a biller built with **e-sadad-xml**, as E-SADAD calls them: signed requests, signed answers checked, result codes tested.

**Start here**
1. \`bash examples/dev-keys.sh\`, then start a server with those keys (see \`postman/README.md\`).
2. \`node scripts/postman-environment.mjs\` → import \`dev-keys/e-sadad-local.postman_environment.json\` and select it.
3. Run the collection (Runner) or any request.

**Variables**: \`baseUrl\` and the values below must match the server's configuration. The keys come from the environment: \`esadadPrivateKeyPem\` (signs requests, as E-SADAD) and \`billerCertificatePem\` (checks answers). Use dev or UAT keys only.

**Signing** happens in each request's pre-request script through the \`esadadLib\` helper (node-forge from the Postman package library). The sent body is the exact signed XML/JSON.`;

export function buildCollection() {
  const lib = readFileSync(LIB_PATH, 'utf8');
  return {
    info: {
      name: 'E-SADAD biller APIs (e-sadad-xml)',
      description: DESCRIPTION,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: folders.map((f) => ({ name: f.name, description: f.description, item: f.items.map(toItem) })),
    variable: [
      ...Object.entries(variables).map(([key, value]) => ({ key, value, type: 'string' })),
      { key: 'esadadLib', value: lib, type: 'string' },
    ],
  };
}

export const serialize = (collection) => `${JSON.stringify(collection, null, 2)}\n`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = serialize(buildCollection());
  if (process.argv.includes('--check')) {
    const current = readFileSync(COLLECTION_PATH, 'utf8');
    if (current !== text) {
      console.error('postman collection is out of date: run node scripts/build-postman-collection.mjs');
      process.exit(1);
    }
    console.log('postman collection is up to date');
  } else {
    writeFileSync(COLLECTION_PATH, text);
    console.log(`wrote ${path.relative(ROOT, COLLECTION_PATH)}`);
  }
}
