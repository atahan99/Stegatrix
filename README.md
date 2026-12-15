# Stegatrix

Hide an encrypted message inside an ordinary-looking image, text file or web page, entirely in your browser.

[![test](https://github.com/atahan99/Stegatrix/actions/workflows/test.yml/badge.svg)](https://github.com/atahan99/Stegatrix/actions/workflows/test.yml)

**[Live demo](https://stegatrix.cybrsmr.xyz)** · plain HTML, CSS and JavaScript · no build step · no dependencies

![Stegatrix home page. The Changes view marks the pixels that carry a hidden message in magenta, next to the message revealed with the demo password](docs/screenshots/hero.jpg)

The home page hides a real message in a picture every time it loads. You can look at the picture, its lowest bits and the exact values that changed, then reveal the message with the password on the page.

I built it to show applied cryptography and steganography honestly, which includes saying where they fail:

- It protects what an AES message says, as long as the password is strong.
- In a PNG it also hides that there is a message, but only from casual and classic checks. Modern statistical analysis can still find one.
- The text and web page carriers hide nothing. They are containers for an encrypted message.

The [threat model](#threat-model) has the details.

## How it works

```
hide      message ──▶ encrypt ──▶ payload ──▶ carrier ──▶ file you share
recover   file    ──▶ payload ──▶ decrypt ──▶ message
```

| Carrier | Where the payload goes | Survives |
|---|---|---|
| PNG | The lowest bits of the red, green and blue values | Lossless copies. Re-encoding, resizing, screenshots and most chat apps destroy it. |
| ASCII text | A base64 block under ASCII art of your image | Anything that keeps plain text intact |
| HTML page | A script tag in a standalone page | Anything that keeps the file intact |
| Zero-width text | Invisible characters after the first word of a sentence | Experimental. Many editors, websites and messengers strip them. |

![Hiding a message in a PNG. The Changes view marks every colour value that moved by 1](docs/screenshots/hide.jpg)

## Encryption

AES-256-GCM is the only mode that protects a message.

- PBKDF2-HMAC-SHA256 with 600,000 iterations, the count OWASP recommends, turns your password into a 256-bit key.
- Every message gets a random 16-byte salt and a random 12-byte IV.
- GCM authenticates the message, so a wrong password or a tampered payload fails instead of returning garbage.
- All of it runs on the browser's Web Crypto API.

Base64, Caesar, Atbash, Vigenère and XOR are there for CTF-style puzzles, behind a checkbox. Recover warns that such a message isn't encrypted and asks before showing it, because anyone who can edit the file could have written it.

## Formats

Integers are big-endian, and bytes are written most significant bit first. [Saved samples](tests/fixtures) of every format must keep decoding to the same text, so a change that would break existing files fails the tests.

### Payload

Every carrier holds a JSON envelope. Anything else is rejected.

```jsonc
// AES. Binary fields are base64; ciphertext ends with the 16-byte GCM tag.
{"v":2,"mode":"aes","kdf":"PBKDF2","hash":"SHA-256","iterations":600000,"salt":"…","iv":"…","ciphertext":"…"}

// Puzzle modes: base64, caesar, atbash, vigenere, xor
{"v":2,"mode":"caesar","data":"…"}
```

Envelopes that ask for more than 2,000,000 PBKDF2 iterations are refused, so a crafted file can't freeze the tab.

### PNG with AES

There is no marker and no readable header. A *slot* is the lowest bit of one R, G or B value, counted in pixel order; alpha is never used.

```
slots 0–127   salt (16 bytes), in order
other slots   [length XOR mask (4)] [IV (12)] [ciphertext + tag]
              in an order only the password reproduces
```

1. `PBKDF2(password, salt)` gives the 256-bit AES-GCM key.
2. HKDF-SHA-256 over that key, with the same salt and the label `stegatrix png order v2`, gives an AES-128-CTR key.
3. The CTR keystream, from a zero counter, supplies 4 bytes that mask the length, then 4 bytes per bit that drive a sparse Fisher-Yates shuffle of the remaining slots.
4. When a slot holds the wrong bit, its value moves up or down by 1 at random.

The iteration count is fixed at 600,000 because there is nowhere to store it. The encrypted message can fill at most 10% of the slots and 256 KiB, which keeps the changes sparse and the memory use reasonable.

### Other carriers

- PNG with a puzzle mode: `STGTRX1`, a 4-byte length, then the envelope, in slots from the first pixel on. Anyone with Stegatrix can read it.
- ASCII text: the base64 of the envelope between `---BEGIN STEGATRIX PAYLOAD---` and `---END STEGATRIX PAYLOAD---`.
- HTML page: the envelope as a JSON string in `<script type="application/json" id="stegatrix-payload">`, with every `<` written as `<`.
- Zero-width text: U+2063 twice, then one character per bit, U+200B for 0 and U+200C for 1.

## Threat model

Stegatrix protects the content of an AES message. Someone who has the file but not the password can't read it, if the password is strong.

It does not protect against:

- **Detection by modern analysis.** Moving values by 1 avoids the pair patterns that chi-square, RS and sample-pairs analysis look for. Histogram and machine-learning methods can still detect it, more easily the more you hide, so keep messages small next to the image. I haven't run these tools against Stegatrix output.
- **Smooth images.** In a noisy photo the lowest bits already look random. In a flat graphic, a gradient or a screenshot they form clean patterns, and the changes stand out. The app measures this, and checks the top-left corner separately because the salt always goes there.
- **Images that were JPEGs.** Most photos are. Compression leaves a block pattern in the pixels, and changes that don't fit it can be detected even when there are few of them. The app warns about JPEG and WebP sources. An image that was never compressed, or one you scaled down first, is a better cover.
- **Someone who has the original image.** Comparing the two shows every change.
- **Message length in text carriers.** The payload's size gives it away. Keyed PNGs mask it.
- **Weak passwords.** There is no strength check, and PBKDF2 only slows guessing down.
- **A compromised browser or device.** The message and password are in the page's memory while you use it.

## Design decisions

- **No build step, no dependencies.** Two classic scripts and a stylesheet. ES modules don't load from `file://`, and the app has to work offline from a folder.
- **Crypto and steganography live in `core.js`, without the DOM,** so Node's test runner covers them without a browser.
- **PBKDF2 instead of Argon2.** Argon2 resists guessing better, but Web Crypto doesn't have it, and a WASM build would be the first dependency.
- **One PBKDF2 output, two uses.** It is the AES-GCM key and the input to HKDF, which derives an independent key for the pixel order. Deriving both through HKDF would be cleaner, but would break existing files.
- **LSB matching instead of replacement.** Overwriting the bit is one line of code, and chi-square and RS analysis catch it.
- **One error for "wrong password" and "nothing here".** Anything more specific would confirm that a PNG holds a message.
- **A strict CSP.** No inline scripts and no `eval`. Inline `style` attributes are allowed because the ASCII renderer colours characters one by one.

A version 3 format would also authenticate the envelope's metadata, set a minimum iteration count and normalise Unicode passwords, so that "é" typed on two systems gives the same key. Each of these changes the format, so they are left for one bump.

## Run, test, deploy

Clone the repository and open `index.html`. No server is needed.

```bash
git clone https://github.com/atahan99/Stegatrix.git
```

The tests need Node 20 or newer and no install:

```bash
node --test
```

They cover `core.js`: every cipher and carrier, the saved samples, wrong passwords, damaged files and size limits. The interface in `app.js` has no automated tests yet. CI also type-checks `core.js`.

A push to `main` deploys to Cloudflare Workers static assets once CI passes, if the repository has its Cloudflare secrets. To deploy by hand:

```bash
npx wrangler deploy
```

`.assetsignore` is an allowlist, so only the site's own files are uploaded.

## Browser support

Chrome 111, Safari 16.2 or Firefox 113, and newer. Brave, and Firefox with `resistFingerprinting`, add noise when a page reads pixels, which breaks hiding in and recovering from PNGs.

Images over 40 megapixels are refused because reading their pixels can crash the tab. Transparent images are flattened onto white, since browsers round the colours of transparent pixels and would lose the hidden bits.

## Privacy and hosting

Your images, messages and passwords never leave the browser. The code makes no network requests.

The hosted demo runs on Cloudflare, and its CSP allows one outside script: Cloudflare Web Analytics, which counts visits without cookies. Cloudflare's bot protection also injects an inline script, which the CSP blocks, so the browser console shows one refusal. A copy opened from disk has neither, and no CSP.

## Project layout

```
index.html        markup
styles.css        styles; every colour is a token at the top
app.js            interface: wizard, viewers, files, home demo
core.js           ciphers, envelopes and carriers, shared with the tests
tests/            node --test suite and saved samples
_headers          security headers
wrangler.jsonc    Cloudflare deploy; .assetsignore lists what ships
```

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE). The typeface is Geist, under the [SIL Open Font License](fonts/OFL-Geist.txt).
