import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { generate } from 'selfsigned';

export interface TlsMaterial {
  cert: string;
  key: string;
  fingerprint256: string;
}

export function normalizeFingerprint(fp: string): string {
  return fp.trim().toUpperCase().replace(/[^0-9A-F]/g, '');
}

export async function loadOrCreateTlsMaterial(options: {
  certDir?: string;
  certPath?: string;
  keyPath?: string;
  extraHosts?: string[];
}): Promise<TlsMaterial> {
  if (
    options.certPath &&
    options.keyPath &&
    existsSync(options.certPath) &&
    existsSync(options.keyPath)
  ) {
    const cert = readFileSync(options.certPath, 'utf8');
    const key = readFileSync(options.keyPath, 'utf8');
    const fingerprint256 = new X509Certificate(cert).fingerprint256;
    return { cert, key, fingerprint256 };
  }

  const certDir = options.certDir;
  const diskCert = certDir ? join(certDir, 'cert.pem') : null;
  const diskKey = certDir ? join(certDir, 'key.pem') : null;

  if (diskCert && diskKey && existsSync(diskCert) && existsSync(diskKey)) {
    const cert = readFileSync(diskCert, 'utf8');
    const key = readFileSync(diskKey, 'utf8');
    const fingerprint256 = new X509Certificate(cert).fingerprint256;
    return { cert, key, fingerprint256 };
  }

  const altNames: Array<
    { type: 2; value: string } | { type: 7; ip: string }
  > = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    { type: 7, ip: '::1' },
  ];

  const seenHosts = new Set(['localhost', '127.0.0.1', '::1']);
  for (const raw of options.extraHosts ?? []) {
    const host = raw.trim();
    if (!host || seenHosts.has(host)) continue;
    seenHosts.add(host);
    if (isIP(host) !== 0) {
      altNames.push({ type: 7, ip: host });
    } else {
      altNames.push({ type: 2, value: host });
    }
  }

  const now = new Date();
  const tenYearsLater = new Date(
    now.getTime() + 10 * 365 * 24 * 60 * 60 * 1000
  );

  const pems = await generate(
    [{ name: 'commonName', value: 'ApplicativoSignal Relay' }],
    {
      keyType: 'rsa',
      keySize: 2048,
      algorithm: 'sha256',
      notBeforeDate: now,
      notAfterDate: tenYearsLater,
      extensions: [
        { name: 'basicConstraints', cA: false },
        {
          name: 'keyUsage',
          digitalSignature: true,
          keyEncipherment: true,
        },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames },
      ],
    }
  );

  if (certDir && diskCert && diskKey) {
    if (!existsSync(certDir)) {
      mkdirSync(certDir, { recursive: true, mode: 0o700 });
    }
    writeFileSync(diskCert, pems.cert, { encoding: 'utf8', mode: 0o600 });
    writeFileSync(diskKey, pems.private, { encoding: 'utf8', mode: 0o600 });
  }

  const fingerprint256 = new X509Certificate(pems.cert).fingerprint256;
  return {
    cert: pems.cert,
    key: pems.private,
    fingerprint256,
  };
}
