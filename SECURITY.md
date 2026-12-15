# Security

Stegatrix is a personal project and has not been independently audited. Don't rely on it where being wrong would put someone at risk. The [threat model](README.md#threat-model) lists what it does and doesn't protect.

## Reporting a vulnerability

Open a [GitHub issue](https://github.com/atahan99/Stegatrix/issues) that says you have a security report, without the details, and I'll arrange a private way to send them.

Useful reports include:

- recovering an AES message without its password
- script running in the page from a crafted carrier file or pasted text
- a carrier that makes Recover show text as authenticated when it isn't
- telling an AES PNG from a clean one with a method the threat model doesn't mention

The puzzle ciphers are breakable by design.

Only the latest version on `main` gets fixes.
