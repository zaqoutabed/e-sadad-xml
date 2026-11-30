/*
 * E-SADAD helper for the Postman collection. Stored in the collection variable
 * `esadadLib` (by scripts/build-postman-collection.mjs) and loaded by each
 * request with:   eval(pm.collectionVariables.get('esadadLib'));
 *
 * It plays E-SADAD's side: signs requests with E-SADAD's private key and checks
 * the biller's answers with the biller's certificate.
 *
 *   XML APIs        RSA PKCS#1 v1.5 + SHA-256 over the canonical <MsgBody>, as UTF-16LE
 *   Authentication  RSA PKCS#1 v1.5 + SHA-256 over the `data` values joined with "|", as UTF-8
 *
 * Variables (environment or collection):
 *   esadadPrivateKeyPem    signs requests (E-SADAD's key: a dev/UAT key, never a production one)
 *   billerCertificatePem   checks answers (optional: without it, signature checks are skipped)
 */
var esadad = (function () {
  var forge = pm.require('npm:node-forge@1.4.3');

  function pad(n) {
    return (n < 10 ? '0' : '') + n;
  }

  /** Local time as YYYY-MM-DDTHH:mm:ss (the MsgHeader/TmStp format). */
  function localTimestamp(date) {
    var d = date || new Date();
    return (
      d.getFullYear() +
      '-' +
      pad(d.getMonth() + 1) +
      '-' +
      pad(d.getDate()) +
      'T' +
      pad(d.getHours()) +
      ':' +
      pad(d.getMinutes()) +
      ':' +
      pad(d.getSeconds())
    );
  }

  /** UTC as YYYY-MM-DDTHH:mm:ssZ (the Authentication API tranTimestamp format). */
  function utcTimestamp(offsetMs) {
    return new Date(Date.now() + (offsetMs || 0)).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  function uuid() {
    var hex = forge.util.bytesToHex(forge.random.getBytesSync(16));
    var variant = ((parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
    return (
      hex.substr(0, 8) +
      '-' +
      hex.substr(8, 4) +
      '-4' +
      hex.substr(13, 3) +
      '-' +
      variant +
      hex.substr(17, 3) +
      '-' +
      hex.substr(20, 12)
    );
  }

  function variable(name) {
    var value = pm.variables.get(name);
    return value === undefined || value === null ? '' : String(value);
  }

  function privateKey() {
    var pem = variable('esadadPrivateKeyPem').trim();
    if (!pem) throw new Error('Set esadadPrivateKeyPem (E-SADAD private key, PEM) in the environment.');
    return forge.pki.privateKeyFromPem(pem);
  }

  /** Biller public key from a certificate or a public key PEM; null when not set. */
  function billerPublicKey() {
    var pem = variable('billerCertificatePem').trim();
    if (!pem) return null;
    return /BEGIN CERTIFICATE/.test(pem) ? forge.pki.certificateFromPem(pem).publicKey : forge.pki.publicKeyFromPem(pem);
  }

  /** Each UTF-16 code unit as two little-endian bytes (a forge binary string). */
  function utf16le(text) {
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      out += String.fromCharCode(c & 0xff, c >>> 8);
    }
    return out;
  }

  function digest(text, encoding) {
    var md = forge.md.sha256.create();
    if (encoding === 'utf8') md.update(text, 'utf8');
    else md.update(utf16le(text));
    return md;
  }

  function sign(text, encoding) {
    return forge.util.encode64(privateKey().sign(digest(text, encoding)));
  }

  function verify(text, signatureBase64, encoding) {
    var key = billerPublicKey();
    if (!key) return null;
    try {
      return key.verify(
        digest(text, encoding).digest().bytes(),
        forge.util.decode64(String(signatureBase64 || '').replace(/\s+/g, '')),
      );
    } catch {
      return false;
    }
  }

  /**
   * The exact text E-SADAD signs: the <MsgBody> element in canonical form. The
   * collection's bodies have no attributes, comments or namespaces, so
   * canonical form is the element with whitespace between tags removed and
   * empty elements written as <A></A>.
   */
  function canonicalMsgBody(xml) {
    var match = /<MsgBody>[\s\S]*<\/MsgBody>/.exec(xml);
    if (!match) throw new Error('No <MsgBody> in the XML.');
    return match[0].replace(/>\s+</g, '><').replace(/<([A-Za-z_][\w.-]*)\s*\/>/g, '<$1></$1>');
  }

  function setBody(text) {
    pm.request.body.update(text);
  }

  function resolvedBody() {
    return pm.variables.replaceIn(pm.request.body.raw);
  }

  /**
   * Prepares an XML request:
   *  - new GUID (query and MsgHeader) and TmStp
   *  - optional new JOEBPPSTrx (`newTrx`), kept for the retry request
   *  - signs the MsgBody, unless `sign: false`
   *  - `afterSign(xml)` can change the XML after signing (tampering tests)
   *  - `queryGuid` sends a different GUID in the query string
   *  - sends `Authorization: Bearer {{accessToken}}` when useAccessToken is "true"
   */
  function prepareXml(options) {
    var o = options || {};
    var guid = uuid();
    var now = new Date();
    pm.variables.set('guid', guid);
    pm.variables.set('queryGuid', o.queryGuid || guid);
    pm.variables.set('tmStp', localTimestamp(now));
    pm.variables.set('processDate', localTimestamp(now));
    pm.variables.set('stmtDate', localTimestamp(now).slice(0, 10));
    pm.variables.set('validationCode', 'VC-' + now.getTime());
    if (o.newTrx) pm.collectionVariables.set('trx', String(now.getTime()));

    var xml = resolvedBody();
    if (o.sign !== false) {
      var signature = sign(canonicalMsgBody(xml), 'utf16le');
      xml = xml.replace(/<Signature>[\s\S]*?<\/Signature>/, '<Signature>' + signature + '</Signature>');
    }
    if (o.afterSign) xml = o.afterSign(xml);
    setBody(xml);
    pm.request.headers.upsert({ key: 'Content-Type', value: 'text/xml; charset=utf-8' });
    if (variable('useAccessToken') === 'true' && variable('accessToken')) {
      pm.request.headers.upsert({ key: 'Authorization', value: 'Bearer ' + variable('accessToken') });
    }
  }

  /** The text signed for an Authentication API `data` object: its values in order, joined with "|". */
  function pipeString(data) {
    return Object.keys(data)
      .map(function (k) {
        return data[k] === null || data[k] === undefined ? '' : String(data[k]);
      })
      .join('|');
  }

  /**
   * Prepares an Authentication API request: fresh tranTimestamp (shifted by
   * `timestampOffsetMs`), signature over the data, then `afterSign(body)`.
   */
  function prepareAuth(options) {
    var o = options || {};
    pm.variables.set('tranTimestamp', utcTimestamp(o.timestampOffsetMs));
    var body = JSON.parse(resolvedBody());
    body.signature = sign(pipeString(body.data), 'utf8');
    if (o.afterSign) body = o.afterSign(body) || body;
    setBody(JSON.stringify(body, null, 2));
    pm.request.headers.upsert({ key: 'Content-Type', value: 'application/json' });
  }

  /** ErrorCode values in document order: the header's first, then one per body record. */
  function errorCodes(xml) {
    var codes = [];
    var re = /<ErrorCode>(-?\d+)<\/ErrorCode>/g;
    var m;
    while ((m = re.exec(xml))) codes.push(Number(m[1]));
    return codes;
  }

  function checkXmlSignature(xml) {
    var key = billerPublicKey();
    if (!key) {
      pm.test('Response signature (skipped: set billerCertificatePem to check it)', function () {});
      return;
    }
    pm.test('Response is signed by the biller', function () {
      var signature = (/<Signature>([\s\S]*?)<\/Signature>/.exec(xml) || [])[1];
      pm.expect(signature, 'signature').to.be.a('string').with.length.above(0);
      pm.expect(verify(canonicalMsgBody(xml), signature, 'utf16le')).to.equal(true);
    });
  }

  /**
   * Checks an XML answer: HTTP 200, the response type, the signature, the
   * header ErrorCode and, when given, the body ErrorCodes.
   */
  function expectXml(expected) {
    var xml = pm.response.text();
    pm.test('HTTP 200 with XML', function () {
      pm.response.to.have.status(200);
      pm.expect(xml).to.contain('<MFEP');
    });
    if (expected.resType) {
      pm.test('Response type ' + expected.resType, function () {
        pm.expect(xml).to.contain('<ResTyp>' + expected.resType + '</ResTyp>');
      });
    }
    checkXmlSignature(xml);
    var codes = errorCodes(xml);
    pm.test('Header ErrorCode ' + expected.header, function () {
      pm.expect(codes[0]).to.equal(expected.header);
    });
    if (expected.body) {
      pm.test('Body ErrorCode(s) ' + expected.body.join(', '), function () {
        pm.expect(codes.slice(1)).to.eql(expected.body);
      });
    }
    return xml;
  }

  /** Checks an Authentication API answer: status, signed data, and the token or error message. */
  function expectAuth(expected) {
    var body = pm.response.json();
    pm.test('HTTP ' + expected.status, function () {
      pm.response.to.have.status(expected.status);
    });
    if (billerPublicKey()) {
      pm.test('Response is signed by the biller', function () {
        pm.expect(verify(pipeString(body.data), body.signature, 'utf8')).to.equal(true);
      });
    } else {
      pm.test('Response signature (skipped: set billerCertificatePem to check it)', function () {});
    }
    if (expected.status === 200) {
      pm.test('Token, expiryDate and tranTimestamp', function () {
        pm.expect(body.data.token).to.match(/^[0-9a-f]{64}$/);
        pm.expect(body.data.expiryDate).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        pm.expect(body.data.tranTimestamp).to.be.a('string');
      });
      pm.collectionVariables.set('accessToken', body.data.token);
    } else {
      pm.test('Error "' + expected.message + '"', function () {
        pm.expect(body.data.status).to.equal('error');
        pm.expect(body.data.error_code).to.equal(expected.status);
        pm.expect(body.data.message).to.equal(expected.message);
      });
    }
    return body;
  }

  return {
    prepareXml: prepareXml,
    prepareAuth: prepareAuth,
    expectXml: expectXml,
    expectAuth: expectAuth,
    errorCodes: errorCodes,
    canonicalMsgBody: canonicalMsgBody,
  };
})();
