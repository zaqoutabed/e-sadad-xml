# 📮 Postman collection

> **TL;DR:** `e-sadad-xml.postman_collection.json` calls your biller server exactly as E-SADAD does: every request is **signed**, every answer's **signature is checked**, and every result code is **tested**. 24 requests, one click to run them all.

⏱ 5 min to set up

---

## ✅ Run it in 4 steps

**1. Make dev keys** (once)

```bash
bash examples/dev-keys.sh
```

**2. Start a server with those keys**, for example the example server with the Authentication API on:

```bash
ESADAD_CERT=dev-keys/esadad-dev.cer BILLER_PFX=dev-keys/biller-dev.pfx BILLER_PFX_PASSWORD=dev-password \
AVAILABILITY_TOKEN=dev-token ESADAD_AUTH_USER=dev-user ESADAD_AUTH_SECRET=dev-secret \
node examples/prepaid-javascript.cjs
```

**3. Make the Postman environment** from the keys (no copy-pasting PEM files):

```bash
node scripts/postman-environment.mjs
```

**4. In Postman:** Import → `postman/e-sadad-xml.postman_collection.json` and `dev-keys/e-sadad-local.postman_environment.json` → select the environment → open the collection → **Run**.

> ⚠️ The environment file holds a **private key**. It is written inside `dev-keys/`, which git ignores. Never commit it, never share it, and never put a production key in Postman.

---

## 🗂️ What's inside

| Folder                        | Requests | What it proves                                                                                  |
| ----------------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| 1. Authentication API         | 5        | A token for the right user/secret; 401 for a wrong secret, a tampered request, an old timestamp |
| 2. Availability               | 2        | 200 with the token, 401 without                                                                 |
| 3. PrepaidValidation          | 6        | 0 = OK, 408 billing number, 7 amount, 4 biller code, 5 service type, 6 currency                 |
| 4. BillPull (post-paid)       | 2        | Bills for an account, 408 for an unknown one                                                    |
| 5. ReceivePaymentNotification | 3        | A payment, **the same payment again** (Success, not posted twice), two payments in one message  |
| 6. Security checks            | 5        | Changed after signing → 2, no signature → 2, GUID mismatch → 1, not XML → 1                     |
| 7. Access token (optional)    | 1        | Sends `Authorization: Bearer` when the server requires the token                                |

💡 **Header vs body code:** the header `ErrorCode` says whether the message was processed (0 = yes). The body `ErrorCode` is the answer to the question (0 = yes, 408 = unknown number, …).

---

## ⚙️ Variables

The **environment** holds what is secret or per-server. The **collection** holds the test data; edit it to match your server.

| Variable                                   | Where       | Default                               | Must match on the server                             |
| ------------------------------------------ | ----------- | ------------------------------------- | ---------------------------------------------------- |
| `baseUrl`                                  | environment | `http://localhost:3000/api/v1/esadad` | where the router is mounted                          |
| `esadadPrivateKeyPem`                      | environment | `dev-keys/esadad-dev.key`             | `esadadCertificate` (its certificate)                |
| `billerCertificatePem`                     | environment | `dev-keys/biller-dev.cer`             | `billerPfx` (its key). Empty = signature not checked |
| `availabilityToken`                        | environment | `dev-token`                           | `availabilityToken`                                  |
| `authUser`, `authSecret`                   | environment | `dev-user`, `dev-secret`              | `authentication: { user, secret }`                   |
| `billerCode`                               | collection  | `999` (dummy)                         | `biller.code`                                        |
| `prepaidServiceType`, `prepaidCurrency`    | collection  | `MOBILE_TOPUP`, `ILS` (dummy)         | a PrePaid service                                    |
| `prepaidBillingNo`, `prepaidAmount`        | collection  | `0599123456`, `20`                    | a number your adapter accepts, inside the limits     |
| `invalidBillingNo`, `tooHighAmount`        | collection  | `12345`, `1000000`                    | a number it refuses, an amount above `upperValue`    |
| `postpaidServiceType`, `postpaidBillingNo` | collection  | `Invoices`, `CUST-1`                  | a PostPaid service, an account with bills            |
| `bankCode`, `paymentAmount`                | collection  | `99`, `20`                            | —                                                    |
| `queryUsername`, `queryPassword`           | collection  | empty                                 | `credentials` (leave empty when not used)            |
| `useAccessToken`                           | collection  | `false`                               | `true` when the router has `requireAccessToken`      |

A prepaid-only server (like `examples/prepaid-javascript.cjs`) has no BillPull: folder 4 then fails, which is expected.

---

## 🔐 How the signing works

Each request's **Pre-request** script runs:

```js
eval(pm.collectionVariables.get('esadadLib'));
esadad.prepareXml(); // or esadad.prepareAuth()
```

`esadadLib` (source: `postman/src/esadad-lib.js`) loads `node-forge` from Postman's package library (`pm.require('npm:node-forge@1.4.3')`) and:

- fills a new GUID, `TmStp` and dates,
- signs the canonical `<MsgBody>` as UTF-16LE (XML APIs), or the `data` values joined with `|` as UTF-8 (Authentication API), with RSA SHA-256 PKCS#1 v1.5,
- puts the signature in the body Postman sends.

The **Tests** script checks the HTTP status, the response type, the biller's signature and the result codes.

📌 Needs a Postman version with the package library (`pm.require('npm:…')`), Postman 11 or later. Newman cannot load npm packages, so run it from the Postman app or the Postman CLI.

---

## 🛠️ Changing the collection

Edit `scripts/build-postman-collection.mjs` (requests) or `postman/src/esadad-lib.js` (signing and checks), never the JSON, then:

```bash
node scripts/build-postman-collection.mjs
```

`test/postman.test.ts` runs every request of the collection against a real server, so `npm test` fails if a request, a signature or an expected code is wrong, or if the JSON was not rebuilt.
