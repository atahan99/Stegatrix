const { test } = require("node:test");
const assert = require("node:assert/strict");
const core = require("../core.js");

const keyedFixture = require("./fixtures/keyed-png.json");
const envelopeFixtures = require("./fixtures/envelopes.json");
const carrierFixtures = require("./fixtures/carriers.json");

const MESSAGE = "meet at dawn — 東京 </script><b>x</b> 🔐";
const FAST = 1000; // PBKDF2 iterations for tests; the app default is 600k

// Fake ImageData: an opaque w×h RGBA buffer with varied pixel values.
function imageData(w, h, alpha = 255) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37) & 0xff;
  for (let i = 3; i < data.length; i += 4) data[i] = alpha;
  return { width: w, height: h, data };
}

const fixtureImage = ({ width, height, rgba }) => ({ width, height, data: new Uint8ClampedArray(Buffer.from(rgba, "base64")) });

// What DOMParser hands back for a <script> element: its raw text, no entity decoding.
function scriptText(html) {
  const open = `id="${core.HTML_PAYLOAD_ID}">`;
  const start = html.indexOf(open) + open.length;
  return html.slice(start, html.indexOf("</script>", start));
}

test("every cipher round-trips", async () => {
  const fields = { caesarShift: 7, vigenereKey: "GHOST", xorKey: "k3y", aesPassword: "correct horse" };
  for (const mode of ["base64", "caesar", "atbash", "vigenere", "xor", "aes"]) {
    const payload = await core.applyCipher(mode, MESSAGE, fields, true);
    assert.equal(await core.applyCipher(mode, payload, fields, false), MESSAGE, mode);
  }
});

test("every payload is an envelope that names its mode and carries no app tag or timestamp", async () => {
  const fields = { caesarShift: 7, vigenereKey: "GHOST", xorKey: "k3y", aesPassword: "pw" };
  for (const mode of ["base64", "caesar", "atbash", "vigenere", "xor", "aes"]) {
    const payload = await core.applyCipher(mode, MESSAGE, fields, true);
    const env = JSON.parse(payload);
    assert.equal(env.mode, mode);
    assert.equal(env.v, 2);
    assert.equal(env.app, undefined);
    assert.equal(env.createdAt, undefined);
    assert.equal(core.payloadMode(payload), mode);
    // Recover may be left on the wrong mode; the envelope wins.
    assert.equal(await core.applyCipher("base64", payload, fields, false), MESSAGE, mode);
  }
});

test("decrypting rejects anything that isn't an envelope", async () => {
  await assert.rejects(core.applyCipher("caesar", "Uryyb", { caesarShift: 13 }, false), /Not a Stegatrix payload/);
  await assert.rejects(core.applyCipher("aes", JSON.stringify({ type: "aes-gcm" }), { aesPassword: "pw" }, false), /Not a Stegatrix payload/);
  assert.equal(core.payloadMode("Uryyb"), null);
});

test("AES uses a fresh salt and IV each time", async () => {
  const a = await core.aesEncrypt(MESSAGE, "pw", FAST);
  const b = await core.aesEncrypt(MESSAGE, "pw", FAST);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);
});

test("AES rejects a wrong password and a tampered ciphertext", async () => {
  const p = await core.aesEncrypt(MESSAGE, "right", FAST);
  await assert.rejects(core.aesDecrypt(p, "wrong"), /Wrong password/);
  const bytes = Buffer.from(p.ciphertext, "base64");
  bytes[0] ^= 1;
  await assert.rejects(core.aesDecrypt({ ...p, ciphertext: bytes.toString("base64") }, "right"), /Wrong password/);
});

test("AES refuses an imported iteration count above the cap", async () => {
  const p = await core.aesEncrypt(MESSAGE, "pw", FAST);
  await assert.rejects(core.aesDecrypt({ ...p, iterations: core.PBKDF2_MAX + 1 }, "pw"), /iteration count/);
  await assert.rejects(core.aesDecrypt({ ...p, iterations: "600000" }, "pw"), /iteration count/);
});

test("ASCII block carrier round-trips", () => {
  const text = core.buildAsciiBlock("@@##..\n..##@@", MESSAGE);
  assert.equal(core.extractAsciiBlock(text), MESSAGE);
  assert.equal(core.extractAsciiBlock("no markers here"), null);
});

test("HTML carrier round-trips a payload that contains </script>", () => {
  const html = core.buildHtmlArtifact("@#", MESSAGE);
  assert.equal(html.split("</script>").length, 2, "payload must not close the script tag early");
  assert.equal(core.decodeHtmlPayloadText(scriptText(html)), MESSAGE);
});

test("HTML carrier rejects a script tag that isn't a JSON string", () => {
  assert.equal(core.decodeHtmlPayloadText("  aGVsbG8=  "), null);
  assert.equal(core.decodeHtmlPayloadText("{}"), null);
});

test("zero-width carrier round-trips inside cover text", () => {
  const hidden = "hello" + core.encodeZeroWidth(MESSAGE) + " there";
  assert.equal(core.decodeZeroWidth(hidden), MESSAGE);
  assert.equal(core.decodeZeroWidth("hello there"), null);
});

test("PNG LSB carrier round-trips and only touches low bits", () => {
  const img = imageData(64, 48);
  const before = Uint8ClampedArray.from(img.data);
  core.embedPayloadInImageData(img, MESSAGE);
  assert.equal(core.extractPayloadFromImageData(img), MESSAGE);
  for (let i = 0; i < img.data.length; i++) assert.ok(Math.abs(img.data[i] - before[i]) <= 1);
});

test("PNG embedding makes carrying pixels opaque", () => {
  const img = imageData(64, 48, 40);
  core.embedPayloadInImageData(img, "hi");
  assert.equal(img.data[3], 255, "first carrying pixel");
  assert.equal(img.data[img.data.length - 1], 40, "untouched pixel keeps its alpha");
  assert.equal(core.extractPayloadFromImageData(img), "hi");
});

test("PNG embedding rejects payloads over capacity", () => {
  assert.throws(() => core.embedPayloadInImageData(imageData(4, 4), MESSAGE), /too large/);
});

test("PNG extraction rejects images without a payload", () => {
  assert.throws(() => core.extractPayloadFromImageData(imageData(64, 48)), /No STEGATRIX payload/);
});

test("lsbAgreement tells a flat cover from a noisy one", () => {
  const flat = imageData(64, 48);
  for (let i = 0; i < flat.data.length; i++) if (i % 4 !== 3) flat.data[i] = 120;
  assert.equal(core.lsbAgreement(flat), 1);
  const noisy = imageData(64, 48);
  for (let i = 0; i < noisy.data.length; i++) if (i % 4 !== 3) noisy.data[i] = crypto.getRandomValues(new Uint8Array(1))[0];
  const a = core.lsbAgreement(noisy);
  assert.ok(a > 0.4 && a < 0.6, `noisy agreement ${a}`);
});

// ---- Keyed PNG (AES): runs real 600k-iteration PBKDF2, so a few seconds ----

const aesPayload = async (password) => JSON.stringify(await core.aesEncrypt(MESSAGE, password));

// Indices of RGB channels whose value changed.
function changedSlots(before, after) {
  const out = [];
  for (let i = 0; i < after.length; i++) if (i % 4 !== 3 && before[i] !== after[i]) out.push(i);
  return out;
}

test("keyed PNG round-trips with the password", async () => {
  const img = imageData(64, 48);
  const payload = await aesPayload("correct horse");
  await core.embedPayloadKeyed(img, payload, "correct horse");
  assert.equal(await core.openPayloadKeyed(img, "correct horse"), MESSAGE);
  assert.ok(core.pngBytesNeeded(payload) <= (64 * 48 * 3) / 8);
});

test("keyed PNG has no public marker and scatters its bits", async () => {
  const img = imageData(64, 48);
  const before = Uint8ClampedArray.from(img.data);
  await core.embedPayloadKeyed(img, await aesPayload("pw"), "pw");
  assert.throws(() => core.extractPayloadFromImageData(img), /No STEGATRIX payload/);
  const changed = changedSlots(before, img.data);
  // Sequential embedding would leave the bottom of the image untouched.
  assert.ok(changed[changed.length - 1] > img.data.length * 0.9, "changes reach the end of the image");
});

test("keyed PNG uses LSB matching: changes are ±1 and cross value pairs", async () => {
  const img = imageData(64, 48);
  const before = Uint8ClampedArray.from(img.data);
  await core.embedPayloadKeyed(img, await aesPayload("pw"), "pw");
  let up = 0, down = 0, crossPair = 0;
  for (const i of changedSlots(before, img.data)) {
    const d = img.data[i] - before[i];
    assert.ok(d === 1 || d === -1, `channel ${i} moved by ${d}`);
    if (d === 1) up++; else down++;
    // Replacement never leaves the pair {2k, 2k+1}; matching does about half the time.
    if (img.data[i] >> 1 !== before[i] >> 1) crossPair++;
  }
  assert.ok(up > 0 && down > 0, `both directions used (up ${up}, down ${down})`);
  assert.ok(crossPair > 0, "some changes cross value pairs");
});

test("keyed PNG matching stays in range on black and white images", async () => {
  for (const fill of [0, 255]) {
    const img = imageData(64, 48);
    for (let i = 0; i < img.data.length; i++) if (i % 4 !== 3) img.data[i] = fill;
    await core.embedPayloadKeyed(img, await aesPayload("pw"), "pw");
    for (let i = 0; i < img.data.length; i++) if (i % 4 !== 3) assert.ok(Math.abs(img.data[i] - fill) <= 1);
    assert.equal(await core.openPayloadKeyed(img, "pw"), MESSAGE, `fill ${fill}`);
  }
});

test("keyed PNG: wrong password and a plain image fail the same way", async () => {
  const img = imageData(64, 48);
  await core.embedPayloadKeyed(img, await aesPayload("right"), "right");
  await assert.rejects(core.openPayloadKeyed(img, "wrong"), /Wrong password, or this PNG has no hidden message/);
  await assert.rejects(core.openPayloadKeyed(imageData(64, 48), "right"), /Wrong password, or this PNG has no hidden message/);
});

test("keyed PNG refuses a password that doesn't match the payload", async () => {
  await assert.rejects(core.embedPayloadKeyed(imageData(64, 48), await aesPayload("one"), "two"), /doesn't match/);
});

test("keyed PNG rejects payloads over capacity", async () => {
  await assert.rejects(core.embedPayloadKeyed(imageData(8, 8), await aesPayload("pw"), "pw"), /too large/);
});

// ---- Durability: files made by earlier releases. Never regenerate these fixtures to make a test pass:
// a failure here means existing files no longer open. ----

test("fixture: envelopes from every mode still decrypt", async () => {
  assert.deepEqual(envelopeFixtures.map((f) => f.mode), ["aes", "base64", "caesar", "atbash", "vigenere", "xor"]);
  for (const f of envelopeFixtures) assert.equal(await core.applyCipher(null, f.envelope, f.fields, false), f.message, f.mode);
});

test("fixture: marker PNG, ASCII, HTML and zero-width carriers still extract", () => {
  const { payload, markerPng, ascii, html, zeroWidth } = carrierFixtures;
  assert.equal(core.extractPayloadFromImageData(fixtureImage(markerPng)), payload);
  assert.equal(core.extractAsciiBlock(ascii), payload);
  assert.equal(core.decodeHtmlPayloadText(scriptText(html)), payload);
  assert.equal(core.decodeZeroWidth(zeroWidth), payload);
});

test("fixture: keyed PNG still opens, even though it is over today's embedding cap", async () => {
  const { width, height, password, message } = keyedFixture;
  assert.ok(core.stringToUtf8Bytes(message).length + 16 > core.keyedMaxBytes(width * height));
  assert.equal(await core.openPayloadKeyed(fixtureImage(keyedFixture), password), message);
});

test("keyed PNG: flipped bits and a truncated image fail like a wrong password", async () => {
  const notFound = { message: "Wrong password, or this PNG has no hidden message." };
  const { width, password } = keyedFixture;
  const flip = (from, to) => {
    const img = fixtureImage(keyedFixture);
    for (let i = from; i < to; i++) if (i % 4 !== 3) img.data[i] ^= 1;
    return img;
  };
  await assert.rejects(core.openPayloadKeyed(flip(0, 1), password), notFound, "salt bit");
  // Rows 16-17 hold ciphertext bits but none of the length, so this one gets as far as the AES-GCM tag check.
  await assert.rejects(core.openPayloadKeyed(flip(16 * width * 4, 18 * width * 4), password), notFound, "body bits");
  await assert.rejects(core.openPayloadKeyed(flip(0, width * width * 4), password), notFound, "every bit");
  const cut = fixtureImage(keyedFixture);
  await assert.rejects(core.openPayloadKeyed({ width, height: 16, data: cut.data.slice(0, 16 * width * 4) }, password), notFound, "truncated");
});

test("malformed envelopes are rejected before any decoding", async () => {
  const aes = JSON.parse(envelopeFixtures[0].envelope);
  const fields = { ...envelopeFixtures[0].fields, caesarShift: 7, vigenereKey: "GHOST", xorKey: "k" };
  const bad = [
    null, 5, "text", [],
    { ...aes, v: 1 }, { ...aes, v: "2" }, { ...aes, v: undefined }, { ...aes, mode: "rot13" },
    { ...aes, salt: undefined }, { ...aes, iv: 12 }, { ...aes, ciphertext: null },
    { ...aes, salt: "é" }, { ...aes, iv: "***" }, { ...aes, ciphertext: "abcde" },
    { ...aes, iterations: "600000" }, { ...aes, iterations: 1.5 }, { ...aes, iterations: undefined },
    { v: 1, mode: "caesar", data: "x" }, { mode: "caesar", data: "x" },
    ...["base64", "caesar", "atbash", "vigenere", "xor"].flatMap((mode) => [{ v: 2, mode }, { v: 2, mode, data: 7 }]),
    { v: 2, mode: "base64", data: "***" }, { v: 2, mode: "xor", data: "***" }
  ];
  for (const env of bad) {
    const text = JSON.stringify(env);
    assert.equal(core.payloadMode(text), null, text);
    await assert.rejects(core.applyCipher(null, text, fields, false), { name: "Error", message: "Not a Stegatrix payload." }, text);
  }
});

test("keyedMaxBytes is the smallest of 256 KiB, 10% of the slots and what fits", () => {
  assert.equal(core.keyedMaxBytes(12e6), 256 * 1024);
  assert.equal(core.keyedMaxBytes(64 * 48), 115);
  assert.equal(core.keyedMaxBytes(90), 1); // (270 slots - 128 salt) / 8 - 16 header bytes
  assert.equal(core.keyedMaxBytes(1), 0);
});

test("keyed PNG accepts a message at the cap and rejects one byte more", async () => {
  const cap = core.keyedMaxBytes(64 * 48);
  const embed = async (ctBytes) => {
    const img = imageData(64, 48);
    const text = "x".repeat(ctBytes - 16); // AES-GCM adds a 16-byte tag
    await core.embedPayloadKeyed(img, JSON.stringify(await core.aesEncrypt(text, "pw")), "pw");
    return (await core.openPayloadKeyed(img, "pw")) === text;
  };
  assert.ok(await embed(cap));
  await assert.rejects(embed(cap + 1), /too large.* 116 bytes.* 115\./);
});

test("saltRunAgreement looks only at the salt pixels", () => {
  const img = fixtureImage(keyedFixture); // noise
  const a = core.saltRunAgreement(img);
  assert.ok(a > 0.35 && a < 0.65, `noise agreement ${a}`);
  // A flat colour whose channels have different low bits is still flat.
  for (let i = 0; i < 43 * 4; i++) img.data[i] = [200, 101, 50, 255][i % 4];
  assert.equal(core.saltRunAgreement(img), 1);
  assert.equal(core.saltRunAgreement(imageData(1, 1)), 1);
  assert.equal(core.saltRunAgreement({ width: 0, height: 0, data: new Uint8ClampedArray(0) }), 1);
});
