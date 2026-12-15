# How Stegatrix works

## Encryption

AES-256-GCM is the only mode that protects a message. PBKDF2-HMAC-SHA256 with 600,000 iterations, the count OWASP recommends, turns the password into a 256-bit key. Each message gets a random 16-byte salt and a random 12-byte IV. GCM authenticates the message, so a wrong password or a tampered payload fails instead of returning garbage. It all runs on the browser's Web Crypto API.

Base64, Caesar, Atbash, Vigenère and XOR are for CTF-style puzzles and sit behind a checkbox. Recover asks before showing one of these messages and labels it as not encrypted, because anyone who can edit the file could have written it.

## Formats

Integers are big-endian, and bytes are written most significant bit first. [Saved samples](../tests/fixtures) of every format must keep decoding to the same text, so a change that would break existing files fails the tests.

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

![How an AES message is stored in a PNG: the password and salt become a key, the key encrypts the message and sets the order of the slots, and the salt fills the first 128 slots](diagrams/png-format.svg)

The salt takes slots 0 to 127, in order. The other slots hold, in an order only the password reproduces:

```
[length XOR mask (4)] [IV (12)] [ciphertext + tag]
```

1. `PBKDF2(password, salt)` gives the 256-bit AES-GCM key.
2. HKDF-SHA-256 over that key, with the same salt and the label `stegatrix png order v2`, gives an AES-128-CTR key.
3. The CTR keystream, from a zero counter, supplies 4 bytes that mask the length, then 4 bytes per bit that drive a sparse Fisher-Yates shuffle of the remaining slots.
4. When a slot holds the wrong bit, its value moves up or down by 1 at random.

The iteration count is fixed at 600,000 because there is nowhere to store it. The encrypted message can fill at most 10% of the slots and 256 KiB, which keeps the changes sparse and the memory use reasonable.

### Other carriers

- PNG with a puzzle mode: `STGTRX1`, a 4-byte length, then the envelope, in slots from the first pixel on. Anyone with Stegatrix can read it.
- ASCII text: the base64 of the envelope between `---BEGIN STEGATRIX PAYLOAD---` and `---END STEGATRIX PAYLOAD---`.
- HTML page: the envelope as a JSON string in `<script type="application/json" id="stegatrix-payload">`, with every `<` written as `\u003c`.
- Zero-width text: U+2063 twice, then one character per bit, U+200B for 0 and U+200C for 1.

## Limits

A strong password protects what an AES message says. There is no strength check, and PBKDF2 only slows guessing down. Stegatrix does not protect against:

- **Detection by modern analysis.** Moving values by 1 avoids the pair patterns that chi-square, RS and sample-pairs analysis look for. Histogram and machine-learning methods can still detect it, more easily the more you hide, so keep messages small next to the image. I haven't run these tools against Stegatrix output.
- **Smooth images.** In a noisy photo the lowest bits already look random. In a flat graphic, a gradient or a screenshot they form clean patterns, and the changes stand out. The app measures this, and checks the top-left corner separately because the salt always goes there.
- **Images that were JPEGs.** Most photos are. Compression leaves a block pattern in the pixels, and changes that don't fit it can be detected even when there are few of them. The app warns about JPEG and WebP sources. An image that was never compressed, or one you scaled down first, is a better cover.
- **Someone who has the original image.** Comparing the two shows every change.
- **Message length in text carriers.** The payload's size gives it away. Keyed PNGs mask it.

## Design decisions

- **No build step, no dependencies.** Two classic scripts and a stylesheet. ES modules don't load from `file://`, and the app has to work offline from a folder.
- **Crypto and steganography live in `core.js`, without the DOM,** so Node's test runner covers them without a browser.
- **PBKDF2 instead of Argon2.** Argon2 resists guessing better, but Web Crypto doesn't have it, and a WASM build would be the first dependency.
- **One PBKDF2 output, two uses.** It is the AES-GCM key and the input to HKDF, which derives an independent key for the pixel order. Deriving both through HKDF would be cleaner, but would break existing files.
- **LSB matching instead of replacement.** Overwriting the bit is one line of code, and chi-square and RS analysis catch it.
- **One error for "wrong password" and "nothing here".** Anything more specific would confirm that a PNG holds a message.
- **A strict CSP.** No inline scripts and no `eval`. Inline `style` attributes are allowed because the ASCII renderer colours characters one by one.

A version 3 format would also authenticate the envelope's metadata, set a minimum iteration count and normalise Unicode passwords, so that "é" typed on two systems gives the same key. Each of these changes the format, so they are left for one bump.

## Image limits

Images over 40 megapixels are refused because reading their pixels can crash the tab. Transparent images are flattened onto white, since browsers round the colours of transparent pixels and would lose the hidden bits.

## Hosting

The site runs on Cloudflare Workers static assets. `.assetsignore` is an allowlist, so only the site's own files are uploaded, and `_headers` sets the security headers.

The CSP allows one outside script, Cloudflare Web Analytics. Cloudflare's bot protection also injects an inline script, which the CSP blocks, so the browser console shows one refusal. A copy opened from disk has neither script, and no CSP.
