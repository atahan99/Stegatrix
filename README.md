# Stegatrix

Hide an encrypted message in an ordinary-looking picture, entirely in your browser.

[![test](https://github.com/atahan99/Stegatrix/actions/workflows/test.yml/badge.svg)](https://github.com/atahan99/Stegatrix/actions/workflows/test.yml)

**[Try it at stegatrix.cybrsmr.xyz](https://stegatrix.cybrsmr.xyz)**

[![Stegatrix home page: a picture of mountains at dusk next to the message that was hidden in it](docs/screenshots/home.jpg)](https://stegatrix.cybrsmr.xyz)

The home page hides a real message in this picture every time it loads. The picture looks the same. Comparing it with the original shows what changed:

![The same picture in three views. Image looks normal, LSB plane looks like noise, and Changes marks the altered values in magenta](docs/screenshots/views.jpg)

You can do the same with your own image.

| Encrypt | Recover |
|---|---|
| ![Encrypt step: a message, a password and the encrypted payload](docs/screenshots/encrypt.jpg) | ![Recover step: the password and the recovered message](docs/screenshots/recover.jpg) |

## How it works

![Hide: message and password, encrypt with AES-256-GCM, payload, hide in a carrier. Recover runs the same steps backwards](docs/diagrams/overview.svg)

| Carrier | Where the payload goes | Survives |
|---|---|---|
| PNG | The lowest bits of the red, green and blue values | Lossless copies. Resizing, screenshots and most chat apps destroy it. |
| ASCII text | A base64 block under ASCII art of your image | Anything that keeps plain text intact |
| HTML page | A script tag in a standalone page | Anything that keeps the file intact |
| Zero-width text | Invisible characters after the first word of a sentence | Experimental. Many editors, websites and messengers strip them. |

[How Stegatrix works](docs/how-it-works.md) covers the encryption, the byte layouts and why it's built this way. Stegatrix also has a few breakable ciphers for CTF-style puzzles, clearly marked as not secure.

## What it protects

- What an AES message says, as long as the password is strong.
- In a PNG, the fact that there is a message, but only from casual and classic checks. Modern statistical analysis can still find one.
- The text and web page carriers hide nothing. They just hold an encrypted message.

The [threat model](docs/threat-model.md) has the full list of limits. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Run it yourself

Clone the repository and open `index.html`. It's plain HTML, CSS and JavaScript, with no server, build step or dependencies.

```bash
git clone https://github.com/atahan99/Stegatrix.git
```

The tests need Node 20 or newer and nothing installed:

```bash
node --test
```

They cover `core.js`, which holds the ciphers and carriers. The interface in `app.js` has no automated tests yet.

A push to `main` deploys to Cloudflare once CI passes, if the repository has its Cloudflare secrets. To deploy by hand, run `npx wrangler deploy`.

## Browsers and privacy

Stegatrix needs Chrome 111, Safari 16.2 or Firefox 113, or newer. Brave, and Firefox with `resistFingerprinting`, add noise when a page reads pixels, which breaks PNGs. Images over 40 megapixels are refused, and transparent ones are flattened onto white.

Your images, messages and passwords never leave the browser, and the code makes no network requests. The hosted site also loads Cloudflare Web Analytics, which counts visits without cookies. A copy opened from disk doesn't.

## Licence

[MIT](LICENSE). The typeface is Geist, under the [SIL Open Font License](fonts/OFL-Geist.txt).
