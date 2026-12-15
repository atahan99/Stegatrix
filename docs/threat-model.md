# Threat model

Stegatrix protects the content of an AES message. Someone who has the file but not the password can't read it, if the password is strong.

It does not protect against:

- **Detection by modern analysis.** Moving values by 1 avoids the pair patterns that chi-square, RS and sample-pairs analysis look for. Histogram and machine-learning methods can still detect it, more easily the more you hide, so keep messages small next to the image. I haven't run these tools against Stegatrix output.
- **Smooth images.** In a noisy photo the lowest bits already look random. In a flat graphic, a gradient or a screenshot they form clean patterns, and the changes stand out. The app measures this, and checks the top-left corner separately because the salt always goes there.
- **Images that were JPEGs.** Most photos are. Compression leaves a block pattern in the pixels, and changes that don't fit it can be detected even when there are few of them. The app warns about JPEG and WebP sources. An image that was never compressed, or one you scaled down first, is a better cover.
- **Someone who has the original image.** Comparing the two shows every change.
- **Message length in text carriers.** The payload's size gives it away. Keyed PNGs mask it.
- **Weak passwords.** There is no strength check, and PBKDF2 only slows guessing down.
- **A compromised browser or device.** The message and password are in the page's memory while you use it.
