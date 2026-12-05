# Ferb's Signal — Private 2-Person Post-Quantum Relay Server

Official multi-architecture Docker image (`linux/amd64` & `linux/arm64`) for the **Ferb's Signal** zero-knowledge relay server — designed for **Linux servers, VPS, NAS, and Raspberry Pi (64-bit)**.

- **GitHub Repository & Desktop Clients (Windows, macOS, Linux)**: https://github.com/Sladow324/Ferb-s-Signal
- **Complete Technical Documentation**: https://github.com/Sladow324/Ferb-s-Signal/blob/main/docs/DOCUMENTATION.md
- **Security Model**: https://github.com/Sladow324/Ferb-s-Signal/blob/main/SECURITY.md

---

## What Is This Image?

**Ferb's Signal** is an open-source, 100% self-hosted private messenger strictly closed to **2 users**, built on Signal's official post-quantum cryptography (**PQXDH with Kyber-1024 / ML-KEM + SPQR / Triple Ratchet**).

This container runs the **relay server** that connects the two users:
- **Zero-Knowledge Intermediary**: routes end-to-end encrypted Signal envelopes (`PQXDH + SPQR`) without ever holding private keys or reading any plaintext.
- **Persistent Encrypted Storage / Database Ready**: mounts `/data` to persist your auto-generated HTTPS/TLS certificate, offline encrypted message queues (asynchronous delivery), encrypted streaming attachments (up to **1 GB**), and zero-knowledge `vault-sync` history blobs across restarts — and can be backed by your own persistent storage or database.

---

## Quick Start (`docker run`)

Replace the example names, usernames, and passwords with your own (passwords must be **at least 8 characters**):

```bash
docker run -d \
  --name ferbs-signal-relay \
  --restart unless-stopped \
  -p 8787:8787 \
  -v ferbs-signal-data:/data \
  -e PORT=8787 \
  -e TLS_ENABLED=true \
  -e PEER_A_NAME="Alice" \
  -e PEER_A_USERNAME="alice" \
  -e PEER_A_PASSWORD="StrongPasswordUser1!" \
  -e PEER_B_NAME="Bob" \
  -e PEER_B_USERNAME="bob" \
  -e PEER_B_PASSWORD="StrongPasswordUser2!" \
  sladow324/ferbs-signal-relay:latest
```

### Get Your Server's SHA-256 TLS Fingerprint

```bash
docker logs ferbs-signal-relay
```

Copy the printed **`Impronta TLS SHA-256`** (`AA:BB:CC:...`), then open the **Ferb's Signal** desktop client (from [GitHub](https://github.com/Sladow324/Ferb-s-Signal)) and sign in with:
- **Server URL**: `https://<your-server-IP-or-domain>:8787`
- **Username & Password** configured above
- **SHA-256 TLS Fingerprint**

---

## Docker Compose

```yaml
services:
  ferbs-signal-relay:
    image: sladow324/ferbs-signal-relay:latest
    container_name: ferbs-signal-relay
    restart: unless-stopped
    env_file:
      - .env
    ports:
      - "${PORT:-8787}:${PORT:-8787}"
    volumes:
      - ferbs-signal-data:/data

volumes:
  ferbs-signal-data:
```

See the full `.env.example` template on GitHub: https://github.com/Sladow324/Ferb-s-Signal/blob/main/apps/relay-server/.env.example

---

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `8787` | Listening TCP port (HTTPS/WSS) |
| `TLS_ENABLED` | `true` | Enables built-in HTTPS/WSS with auto-generated X.509 cert |
| `TLS_EXTRA_HOSTS` | *(empty)* | Optional comma-separated DDNS domains or public IPs for cert SAN |
| `PEER_A_NAME` / `PEER_B_NAME` | `Alice` / `Bob` | Display names for the 2 allowed users |
| `PEER_A_USERNAME` / `PEER_B_USERNAME` | — | Login usernames for the 2 allowed users |
| `PEER_A_PASSWORD` / `PEER_B_PASSWORD` | — | Strong passwords (min 8 chars; hashed with `scrypt` in memory) |
| `RATE_LIMIT_MAX_PER_MIN` | `120` | Anti-spam HTTP rate limit per IP per minute |

---

## Supported Architectures & Security Highlights

- **Multi-Arch**: `linux/amd64` (PC / VPS) and `linux/arm64` (Raspberry Pi 64-bit / ARM servers / Apple Silicon Docker).
- **Hardened Image**: multi-stage **Node 22 Alpine**, runs as non-root `node` user, built-in `HEALTHCHECK`, persistent `/data` volume.
- **Security**: `scrypt` password hashing, constant-time auth & anti-enumeration timing protection, zero tokens in URLs, strict rate limiting, HTTP security headers (`CSP`, `HSTS`, `CORP`, `nosniff`, `DENY`), and SHA-256 TLS Certificate Pinning.

---

## License

GNU AGPL-3.0-only — aligned with Signal's `libsignal`. Source code and desktop clients available on GitHub: **https://github.com/Sladow324/Ferb-s-Signal**
