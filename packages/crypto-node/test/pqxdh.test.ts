import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEV_PAIR_DEFAULTS } from '@app/shared';
import {
  Aes256GcmStorageCipher,
  EncryptedVaultDb,
  SignalPqEngine,
  decryptAttachmentFile,
  decryptPortableBackup,
  decryptVaultSyncHistory,
  deriveVaultSyncKey,
  encryptAttachmentFile,
  encryptPortableBackup,
  encryptVaultSyncHistory,
  readDecryptedAttachmentRange,
} from '../src/index.js';

test('PQXDH handshake, bidirectional encrypted turns, persistence reload, and matching 60-digit Safety Number', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'signal-pq-test-'));
  const aliceStorePath = join(dir, 'alice.json');
  const bobStorePath = join(dir, 'bob.json');

  try {
    const alice = new SignalPqEngine(aliceStorePath);
    const bob = new SignalPqEngine(bobStorePath);

    await alice.init({ selfId: DEV_PAIR_DEFAULTS.aliceId, deviceId: 1 });
    await bob.init({ selfId: DEV_PAIR_DEFAULTS.bobId, deviceId: 1 });

    const bobBundle = await bob.createPreKeyBundle();
    assert.ok(bobBundle.kyberPreKey.length > 0, 'Kyber PQ prekey must be present');

    await alice.establishSession(DEV_PAIR_DEFAULTS.bobId, 1, bobBundle);
    assert.equal(await alice.hasSession(DEV_PAIR_DEFAULTS.bobId, 1), true);

    // Turn 1: Alice -> Bob (PreKeySignalMessage / PQXDH)
    const enc1 = await alice.encryptMessage(
      DEV_PAIR_DEFAULTS.bobId,
      1,
      'Ciao! Messaggio iniziale protetto PQXDH.'
    );
    assert.equal(enc1.messageType, 3);

    const dec1 = await bob.decryptMessage(
      DEV_PAIR_DEFAULTS.aliceId,
      1,
      enc1.messageType,
      enc1.bodyBase64
    );
    assert.equal(dec1.plaintext, 'Ciao! Messaggio iniziale protetto PQXDH.');

    // Turn 2: Bob -> Alice (Whisper)
    const enc2 = await bob.encryptMessage(
      DEV_PAIR_DEFAULTS.aliceId,
      1,
      'Ricevuto forte e chiaro!'
    );
    assert.equal(enc2.messageType, 2);

    const dec2 = await alice.decryptMessage(
      DEV_PAIR_DEFAULTS.bobId,
      1,
      enc2.messageType,
      enc2.bodyBase64
    );
    assert.equal(dec2.plaintext, 'Ricevuto forte e chiaro!');

    // Turn 3 & 4: Ongoing bidirectional ratchet messages
    const enc3 = await alice.encryptMessage(DEV_PAIR_DEFAULTS.bobId, 1, 'Turno 3');
    const dec3 = await bob.decryptMessage(
      DEV_PAIR_DEFAULTS.aliceId,
      1,
      enc3.messageType,
      enc3.bodyBase64
    );
    assert.equal(dec3.plaintext, 'Turno 3');

    // Reload both engines from JSON disk persistence and verify session survives
    const aliceReloaded = new SignalPqEngine(aliceStorePath);
    const bobReloaded = new SignalPqEngine(bobStorePath);
    await aliceReloaded.init({ selfId: DEV_PAIR_DEFAULTS.aliceId, deviceId: 1 });
    await bobReloaded.init({ selfId: DEV_PAIR_DEFAULTS.bobId, deviceId: 1 });

    const enc4 = await bobReloaded.encryptMessage(
      DEV_PAIR_DEFAULTS.aliceId,
      1,
      'Messaggio dopo riavvio'
    );
    const dec4 = await aliceReloaded.decryptMessage(
      DEV_PAIR_DEFAULTS.bobId,
      1,
      enc4.messageType,
      enc4.bodyBase64
    );
    assert.equal(dec4.plaintext, 'Messaggio dopo riavvio');

    // Matching 60-digit Safety Numbers
    const aliceSafety = await aliceReloaded.getSafetyNumber(DEV_PAIR_DEFAULTS.bobId, 1);
    const bobSafety = await bobReloaded.getSafetyNumber(DEV_PAIR_DEFAULTS.aliceId, 1);
    assert.ok(aliceSafety && aliceSafety.length === 60, `Expected 60-digit fingerprint, got ${aliceSafety}`);
    assert.equal(aliceSafety, bobSafety);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Rejects tampered ciphertext', async () => {
  const alice = new SignalPqEngine();
  const bob = new SignalPqEngine();

  await alice.init({ selfId: DEV_PAIR_DEFAULTS.aliceId, deviceId: 1 });
  await bob.init({ selfId: DEV_PAIR_DEFAULTS.bobId, deviceId: 1 });

  const bobBundle = await bob.createPreKeyBundle();
  await alice.establishSession(DEV_PAIR_DEFAULTS.bobId, 1, bobBundle);

  const enc = await alice.encryptMessage(DEV_PAIR_DEFAULTS.bobId, 1, 'Segreto');
  const buf = Buffer.from(enc.bodyBase64, 'base64');
  buf[buf.length - 3] ^= 0xff;
  const tamperedBase64 = buf.toString('base64');

  await assert.rejects(
    bob.decryptMessage(DEV_PAIR_DEFAULTS.aliceId, 1, enc.messageType, tamperedBase64)
  );
});

test('Strict TOFU rejects MITM identity key replacement', async () => {
  const alice = new SignalPqEngine();
  const bob = new SignalPqEngine();
  const mallory = new SignalPqEngine();

  await alice.init({ selfId: DEV_PAIR_DEFAULTS.aliceId, deviceId: 1 });
  await bob.init({ selfId: DEV_PAIR_DEFAULTS.bobId, deviceId: 1 });
  await mallory.init({ selfId: DEV_PAIR_DEFAULTS.bobId, deviceId: 1 });

  const bobBundle = await bob.createPreKeyBundle();
  await alice.establishSession(DEV_PAIR_DEFAULTS.bobId, 1, bobBundle);

  // Mallory tries to establish a session claiming to be Bob with a different identity key
  const malloryBundle = await mallory.createPreKeyBundle();
  await assert.rejects(
    alice.establishSession(DEV_PAIR_DEFAULTS.bobId, 1, malloryBundle)
  );
});

test('AES-256-GCM encryption at rest protects SignalPqEngine keystore on disk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'signal-enc-store-'));
  const storePath = join(dir, 'alice-enc.json');
  const keyA = randomBytes(32);
  const keyB = randomBytes(32);

  try {
    const cipherA = new Aes256GcmStorageCipher(keyA);
    const encBlob = cipherA.encrypt('segreto-locale');
    assert.equal(cipherA.isEncrypted(encBlob), true);
    assert.equal(cipherA.decrypt(encBlob), 'segreto-locale');

    const cipherB = new Aes256GcmStorageCipher(keyB);
    assert.throws(() => cipherB.decrypt(encBlob));

    const alice = new SignalPqEngine(storePath, cipherA);
    const initRes = await alice.init({
      selfId: DEV_PAIR_DEFAULTS.aliceId,
      deviceId: 1,
    });

    const rawOnDisk = readFileSync(storePath, 'utf8');
    assert.ok(rawOnDisk.includes('"ASIG_ENC_V1"'));
    assert.ok(!rawOnDisk.includes('identityKeyPairBase64'));

    // Reload with the right key works
    const reloaded = new SignalPqEngine(storePath, cipherA);
    const reloadInit = await reloaded.init({
      selfId: DEV_PAIR_DEFAULTS.aliceId,
      deviceId: 1,
    });
    assert.equal(reloadInit.identityKeyBase64, initRes.identityKeyBase64);

    // Reload with wrong key or without cipher fails
    assert.throws(() => new SignalPqEngine(storePath, cipherB));
    assert.throws(() => new SignalPqEngine(storePath));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Chunked streaming attachment encryption/decryption, random-access range, and tamper detection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'signal-att-cipher-'));
  const srcPath = join(dir, 'video-campione.mp4');
  const encPath = join(dir, 'video-campione.enc');
  const outPath = join(dir, 'video-dec.mp4');

  try {
    // 2.35 MiB payload spanning 3 separate 1 MiB AES-256-GCM chunks
    const original = randomBytes(2 * 1024 * 1024 + 350_000);
    writeFileSync(srcPath, original);

    const pointer = await encryptAttachmentFile(srcPath, encPath);
    assert.equal(pointer.kind, 'video');
    assert.equal(pointer.mimeType, 'video/mp4');
    assert.equal(pointer.sizeBytes, original.length);
    assert.ok(pointer.encryptedSizeBytes > original.length);

    await decryptAttachmentFile(encPath, outPath, pointer);
    const decrypted = readFileSync(outPath);
    assert.equal(Buffer.compare(original, decrypted), 0);

    // Random-access range crossing chunk 0 -> chunk 1 boundary
    const sliceStart = 1024 * 1024 - 128;
    const sliceEnd = 1024 * 1024 + 512;
    const rangeBuf = await readDecryptedAttachmentRange(
      encPath,
      pointer,
      sliceStart,
      sliceEnd
    );
    assert.equal(
      Buffer.compare(rangeBuf, original.subarray(sliceStart, sliceEnd + 1)),
      0
    );

    // Tampering 1 byte in encrypted file must fail GCM authentication
    const tamperedPath = join(dir, 'tampered.enc');
    const encBytes = readFileSync(encPath);
    encBytes[500] ^= 0xff;
    writeFileSync(tamperedPath, encBytes);
    await assert.rejects(
      decryptAttachmentFile(tamperedPath, join(dir, 'bad.mp4'), pointer)
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('EncryptedVaultDb persists config, messages, and attachments encrypted in SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'signal-vault-db-'));
  const dbPath = join(dir, 'vault.sqlite');
  const cipher = new Aes256GcmStorageCipher(randomBytes(32));

  try {
    const db = new EncryptedVaultDb(dbPath, cipher);
    db.saveState({
      config: {
        relayUrl: 'https://relay.example.com',
        selfId: DEV_PAIR_DEFAULTS.aliceId,
        selfName: 'Alice',
        selfDeviceId: 1,
        authToken: 'super-secret-auth-token',
        peerId: DEV_PAIR_DEFAULTS.bobId,
        peerName: 'Amico',
        peerDeviceId: 1,
      },
      messages: [
        {
          id: 'm1',
          sender: DEV_PAIR_DEFAULTS.aliceId,
          text: 'Testo segreto dentro SQLite',
          timestamp: 1700000000000,
          direction: 'out',
          pqProtected: true,
          status: 'read',
          attachment: {
            id: '33333333-3333-4333-8333-333333333333',
            fileName: 'foto-privata.png',
            mimeType: 'image/png',
            kind: 'image',
            sizeBytes: 1234,
            encryptedSizeBytes: 1250,
            keyBase64: randomBytes(32).toString('base64'),
            nonceBase64: randomBytes(12).toString('base64'),
            ciphertextSha256: 'abc123',
            transferState: 'remote',
            progress: 100,
          },
        },
      ],
      verifiedSafetyNumber: '12345'.repeat(12),
    });

    const stats = db.getStats();
    assert.equal(stats.messageCount, 1);
    assert.equal(stats.attachmentCount, 1);
    db.close();

    // Raw SQLite file must NEVER contain plaintext secrets or message text
    const rawDb = readFileSync(dbPath);
    assert.equal(rawDb.includes('Testo segreto dentro SQLite'), false);
    assert.equal(rawDb.includes('super-secret-auth-token'), false);
    assert.equal(rawDb.includes('foto-privata.png'), false);

    // Reload from disk and verify exact recovery
    const db2 = new EncryptedVaultDb(dbPath, cipher);
    const loaded = db2.loadState();
    assert.ok(loaded);
    assert.equal(loaded.config.authToken, 'super-secret-auth-token');
    assert.equal(loaded.messages.length, 1);
    assert.equal(loaded.messages[0].text, 'Testo segreto dentro SQLite');
    assert.equal(loaded.messages[0].status, 'read');
    assert.equal(loaded.messages[0].attachment?.fileName, 'foto-privata.png');
    db2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Portable passphrase-encrypted backup (.asigbackup) migrates active Signal session across devices', async () => {
  const alice = new SignalPqEngine();
  const bob = new SignalPqEngine();
  await alice.init({ selfId: DEV_PAIR_DEFAULTS.aliceId, deviceId: 1 });
  await bob.init({ selfId: DEV_PAIR_DEFAULTS.bobId, deviceId: 1 });

  await alice.establishSession(
    DEV_PAIR_DEFAULTS.bobId,
    1,
    await bob.createPreKeyBundle()
  );

  const enc1 = await alice.encryptMessage(
    DEV_PAIR_DEFAULTS.bobId,
    1,
    'Prima della migrazione'
  );
  const dec1 = await bob.decryptMessage(
    DEV_PAIR_DEFAULTS.aliceId,
    1,
    enc1.messageType,
    enc1.bodyBase64
  );
  assert.equal(dec1.plaintext, 'Prima della migrazione');

  const appState = {
    config: {
      relayUrl: 'https://relay.example.com',
      selfId: DEV_PAIR_DEFAULTS.aliceId,
      selfName: 'Alice',
      selfDeviceId: 1,
      authToken: 'token-segreto-migrazione',
      peerId: DEV_PAIR_DEFAULTS.bobId,
      peerName: 'Amico',
      peerDeviceId: 1,
    },
    messages: [
      {
        id: 'm-bak-1',
        sender: DEV_PAIR_DEFAULTS.aliceId,
        text: 'Prima della migrazione',
        timestamp: 1700000000000,
        direction: 'out' as const,
        pqProtected: true,
        status: 'read' as const,
      },
    ],
    verifiedSafetyNumber: null,
  };

  const backupStr = encryptPortableBackup(
    {
      v: 1,
      exportedAt: Date.now(),
      appState,
      signalStoreJson: alice.exportStoreJson(),
    },
    'PasswordSuperSicura123!'
  );

  assert.ok(backupStr.includes('"ASIG_BACKUP_V1"'));
  assert.equal(backupStr.includes('token-segreto-migrazione'), false);
  assert.equal(backupStr.includes('Prima della migrazione'), false);

  assert.throws(() => decryptPortableBackup(backupStr, 'PasswordSbagliata'));

  const restoredPayload = decryptPortableBackup(
    backupStr,
    'PasswordSuperSicura123!'
  );

  // Restore into a brand-new engine simulating a new PC / phone
  const aliceNewDevice = new SignalPqEngine();
  aliceNewDevice.importStoreJson(restoredPayload.signalStoreJson);
  await aliceNewDevice.init({
    selfId: restoredPayload.appState.config.selfId,
    deviceId: restoredPayload.appState.config.selfDeviceId,
  });

  // Bob sends a new message using the existing Ratchet; restored device must decrypt it
  const encFromBob = await bob.encryptMessage(
    DEV_PAIR_DEFAULTS.aliceId,
    1,
    'Benvenuto sul nuovo dispositivo!'
  );
  const decOnNewDevice = await aliceNewDevice.decryptMessage(
    DEV_PAIR_DEFAULTS.bobId,
    1,
    encFromBob.messageType,
    encFromBob.bodyBase64
  );
  assert.equal(decOnNewDevice.plaintext, 'Benvenuto sul nuovo dispositivo!');
});

test('Zero-knowledge account vault sync cipher protects history per account password', () => {
  const saltB64 = randomBytes(16).toString('base64');
  const key = deriveVaultSyncKey('MiaPasswordAccount!', saltB64);
  const wrongKey = deriveVaultSyncKey('PasswordDiversa!', saltB64);

  const history = [
    {
      id: 'sync-1',
      sender: DEV_PAIR_DEFAULTS.aliceId,
      text: 'Cronologia sincronizzata tra PC e Telefono',
      timestamp: 1700000005000,
      direction: 'out' as const,
      pqProtected: true,
      status: 'read' as const,
    },
  ];

  const blob = encryptVaultSyncHistory(history, key);
  assert.equal(blob.includes('Cronologia sincronizzata'), false);
  assert.throws(() => decryptVaultSyncHistory(blob, wrongKey));

  const restored = decryptVaultSyncHistory(blob, key);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].text, 'Cronologia sincronizzata tra PC e Telefono');
});
