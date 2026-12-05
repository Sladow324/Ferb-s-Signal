import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { X509Certificate, randomBytes } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import {
  DEV_PAIR_DEFAULTS,
  decodeInviteCode,
  encodeInviteCode,
  type DevicesListResponse,
  type EncryptedEnvelope,
  type LoginResponse,
  type PreKeyBundleDTO,
  type VaultSyncDTO,
  type WsServerEvent,
} from '@app/shared';
import {
  SignalPqEngine,
  decryptAttachmentFile,
  decryptVaultSyncHistory,
  deriveVaultSyncKey,
  encryptAttachmentFile,
  encryptVaultSyncHistory,
} from '@app/crypto-node';
import {
  hashAccountPassword,
  loadRelayConfig,
  normalizeFingerprint,
} from '../src/lib.js';
import { createRelayServer } from '../src/server.js';

interface BufferedWs {
  ws: WebSocket;
  nextEvent: <T extends WsServerEvent = WsServerEvent>(
    predicate: (evt: WsServerEvent) => evt is T,
    timeoutMs?: number
  ) => Promise<T>;
  waitForClose: (timeoutMs?: number) => Promise<number>;
  terminate: () => void;
}

function connectBufferedWs(
  url: string,
  token?: string,
  wsOptions?: ConstructorParameters<typeof WebSocket>[2]
): Promise<BufferedWs> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, wsOptions);
    const queue: WsServerEvent[] = [];
    const waiters: Array<{
      predicate: (evt: WsServerEvent) => boolean;
      resolve: (evt: WsServerEvent) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }> = [];
    let closedCode: number | null = null;
    const closeWaiters: Array<(code: number) => void> = [];

    ws.on('message', (raw) => {
      const evt = JSON.parse(raw.toString()) as WsServerEvent;
      const idx = waiters.findIndex((w) => w.predicate(evt));
      if (idx !== -1) {
        const [waiter] = waiters.splice(idx, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(evt);
      } else {
        queue.push(evt);
      }
    });

    ws.on('close', (code) => {
      closedCode = code;
      for (const cw of closeWaiters.splice(0)) {
        cw(code);
      }
    });

    const client: BufferedWs = {
      ws,
      nextEvent<T extends WsServerEvent = WsServerEvent>(
        predicate: (evt: WsServerEvent) => evt is T,
        timeoutMs = 5000
      ): Promise<T> {
        const queuedIdx = queue.findIndex(predicate);
        if (queuedIdx !== -1) {
          const [hit] = queue.splice(queuedIdx, 1);
          return Promise.resolve(hit as T);
        }
        return new Promise<T>((res, rej) => {
          const timer = setTimeout(() => {
            const wIdx = waiters.findIndex((w) => w.timer === timer);
            if (wIdx !== -1) {
              waiters.splice(wIdx, 1);
            }
            rej(new Error(`Timeout (${timeoutMs}ms) in attesa evento WebSocket`));
          }, timeoutMs);
          waiters.push({
            predicate,
            resolve: res as (evt: WsServerEvent) => void,
            reject: rej,
            timer,
          });
        });
      },
      waitForClose(timeoutMs = 5000): Promise<number> {
        if (closedCode !== null) {
          return Promise.resolve(closedCode);
        }
        return new Promise((res, rej) => {
          const timer = setTimeout(
            () => rej(new Error('Timeout in attesa chiusura WS')),
            timeoutMs
          );
          closeWaiters.push((code) => {
            clearTimeout(timer);
            res(code);
          });
        });
      },
      terminate() {
        for (const w of waiters.splice(0)) {
          clearTimeout(w.timer);
          w.reject(new Error('WebSocket terminato'));
        }
        ws.terminate();
      },
    };

    let settled = false;
    ws.once('open', async () => {
      if (token !== undefined) {
        ws.send(JSON.stringify({ type: 'auth', token }));
        try {
          await client.nextEvent(
            (evt): evt is Extract<WsServerEvent, { type: 'authenticated' }> =>
              evt.type === 'authenticated'
          );
        } catch (err) {
          settled = true;
          reject(err);
          return;
        }
      }
      settled = true;
      resolve(client);
    });

    ws.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

test('Closed 2-peer relay rejects unauthorized callers and relays E2EE PQXDH + Whisper messages including offline queue', async () => {
  const config = loadRelayConfig({
    ...process.env,
    NODE_ENV: 'development',
    PORT: '0',
    HOST: '127.0.0.1',
  });
  const relay = await createRelayServer(config);
  const baseUrl = `http://127.0.0.1:${relay.port}`;

  let aliceClient: BufferedWs | undefined;
  let bobClient: BufferedWs | undefined;

  try {
    // 1. Unauthorized HTTP & WS rejection
    const unauthRes = await fetch(
      `${baseUrl}/api/bundle/${DEV_PAIR_DEFAULTS.bobId}`,
      { headers: { Authorization: 'Bearer wrong-token' } }
    );
    assert.equal(unauthRes.status, 401);

    const badWs = await connectBufferedWs(`ws://127.0.0.1:${relay.port}/ws`);
    badWs.ws.send(JSON.stringify({ type: 'auth', token: 'wrong-token' }));
    assert.equal(await badWs.waitForClose(), 4001);

    // 2. Initialize real PQXDH engines for Alice & Bob
    const alice = new SignalPqEngine();
    const bob = new SignalPqEngine();
    await alice.init({ selfId: DEV_PAIR_DEFAULTS.aliceId, deviceId: 1 });
    await bob.init({ selfId: DEV_PAIR_DEFAULTS.bobId, deviceId: 1 });

    const aliceBundle = await alice.createPreKeyBundle();
    const bobBundle = await bob.createPreKeyBundle();

    const putAlice = await fetch(`${baseUrl}/api/bundle`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${DEV_PAIR_DEFAULTS.aliceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(aliceBundle),
    });
    assert.equal(putAlice.status, 200);

    const putBob = await fetch(`${baseUrl}/api/bundle`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${DEV_PAIR_DEFAULTS.bobToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bobBundle),
    });
    assert.equal(putBob.status, 200);

    // Alice cannot fetch her own bundle; only Bob's
    const forbiddenFetch = await fetch(
      `${baseUrl}/api/bundle/${DEV_PAIR_DEFAULTS.aliceId}`,
      { headers: { Authorization: `Bearer ${DEV_PAIR_DEFAULTS.aliceToken}` } }
    );
    assert.equal(forbiddenFetch.status, 403);

    const bobBundleRes = await fetch(
      `${baseUrl}/api/bundle/${DEV_PAIR_DEFAULTS.bobId}`,
      { headers: { Authorization: `Bearer ${DEV_PAIR_DEFAULTS.aliceToken}` } }
    );
    assert.equal(bobBundleRes.status, 200);
    const fetchedBobBundle = (await bobBundleRes.json()) as PreKeyBundleDTO;

    await alice.establishSession(DEV_PAIR_DEFAULTS.bobId, 1, fetchedBobBundle);

    // 3. Connect Alice ONLY (Bob is offline -> tests offline queueing!)
    aliceClient = await connectBufferedWs(
      `ws://127.0.0.1:${relay.port}/ws`,
      DEV_PAIR_DEFAULTS.aliceToken
    );

    const enc1 = await alice.encryptMessage(
      DEV_PAIR_DEFAULTS.bobId,
      1,
      'Messaggio mentre sei offline'
    );
    assert.ok(!enc1.bodyBase64.includes('Messaggio'));

    const env1: EncryptedEnvelope = {
      id: 'msg-1',
      from: DEV_PAIR_DEFAULTS.aliceId,
      fromDeviceId: 1,
      to: DEV_PAIR_DEFAULTS.bobId,
      toDeviceId: 1,
      messageType: enc1.messageType,
      bodyBase64: enc1.bodyBase64,
      timestamp: Date.now(),
    };
    aliceClient.ws.send(JSON.stringify({ type: 'send', envelope: env1 }));

    const ack1 = await aliceClient.nextEvent(
      (evt): evt is Extract<WsServerEvent, { type: 'ack' }> =>
        evt.type === 'ack' && evt.id === 'msg-1'
    );
    assert.equal(ack1.id, 'msg-1');

    // Connect Bob now and verify he receives the queued PQXDH message
    bobClient = await connectBufferedWs(
      `ws://127.0.0.1:${relay.port}/ws`,
      DEV_PAIR_DEFAULTS.bobToken
    );
    const received1Evt = await bobClient.nextEvent(
      (evt): evt is Extract<WsServerEvent, { type: 'envelope' }> =>
        evt.type === 'envelope' && evt.envelope.id === 'msg-1'
    );
    const received1 = received1Evt.envelope;
    bobClient.ws.send(JSON.stringify({ type: 'ack', id: received1.id }));

    const dec1 = await bob.decryptMessage(
      received1.from,
      received1.fromDeviceId,
      received1.messageType,
      received1.bodyBase64
    );
    assert.equal(dec1.plaintext, 'Messaggio mentre sei offline');

    // 4. Bob replies live (Whisper message)
    const enc2 = await bob.encryptMessage(
      DEV_PAIR_DEFAULTS.aliceId,
      1,
      'Eccoci online insieme!'
    );
    bobClient.ws.send(
      JSON.stringify({
        type: 'send',
        envelope: {
          id: 'msg-2',
          from: DEV_PAIR_DEFAULTS.bobId,
          fromDeviceId: 1,
          to: DEV_PAIR_DEFAULTS.aliceId,
          toDeviceId: 1,
          messageType: enc2.messageType,
          bodyBase64: enc2.bodyBase64,
          timestamp: Date.now(),
        },
      })
    );
    const received2Evt = await aliceClient.nextEvent(
      (evt): evt is Extract<WsServerEvent, { type: 'envelope' }> =>
        evt.type === 'envelope' && evt.envelope.id === 'msg-2'
    );
    const dec2 = await alice.decryptMessage(
      received2Evt.envelope.from,
      received2Evt.envelope.fromDeviceId,
      received2Evt.envelope.messageType,
      received2Evt.envelope.bodyBase64
    );
    assert.equal(dec2.plaintext, 'Eccoci online insieme!');
  } finally {
    aliceClient?.terminate();
    bobClient?.terminate();
    await relay.close();
  }
});

test('Invite code roundtrip and relay disk persistence across restart', async () => {
  const sampleInvite = {
    v: 1 as const,
    relayUrl: 'http://100.64.10.2:8787',
    selfId: DEV_PAIR_DEFAULTS.bobId,
    selfName: 'Amico',
    selfDeviceId: 1,
    authToken: 'secret-token-b',
    peerId: DEV_PAIR_DEFAULTS.aliceId,
    peerName: 'Alice',
    peerDeviceId: 1,
  };
  const encoded = encodeInviteCode(sampleInvite);
  assert.ok(encoded.startsWith('ASIG1:'));
  assert.deepEqual(decodeInviteCode(encoded), sampleInvite);
  assert.throws(() => decodeInviteCode('INVALID:abc'));

  const dir = mkdtempSync(join(tmpdir(), 'signal-relay-persist-'));
  const stateFilePath = join(dir, 'relay-state.json');

  try {
    const alice = new SignalPqEngine();
    const bob = new SignalPqEngine();
    await alice.init({ selfId: DEV_PAIR_DEFAULTS.aliceId, deviceId: 1 });
    await bob.init({ selfId: DEV_PAIR_DEFAULTS.bobId, deviceId: 1 });

    const bobBundle = await bob.createPreKeyBundle();
    await alice.establishSession(DEV_PAIR_DEFAULTS.bobId, 1, bobBundle);

    const cfg = loadRelayConfig({
      ...process.env,
      NODE_ENV: 'development',
      PORT: '0',
      HOST: '127.0.0.1',
      RELAY_STATE_FILE: stateFilePath,
    });

    let relay1 = await createRelayServer(cfg);
    let aliceWs1: BufferedWs | undefined;
    try {
      const base1 = `http://127.0.0.1:${relay1.port}`;
      await fetch(`${base1}/api/bundle`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${DEV_PAIR_DEFAULTS.bobToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(bobBundle),
      });

      aliceWs1 = await connectBufferedWs(
        `ws://127.0.0.1:${relay1.port}/ws`,
        DEV_PAIR_DEFAULTS.aliceToken
      );
      const enc = await alice.encryptMessage(
        DEV_PAIR_DEFAULTS.bobId,
        1,
        'Messaggio sopravvissuto al riavvio'
      );
      aliceWs1.ws.send(
        JSON.stringify({
          type: 'send',
          envelope: {
            id: 'persist-1',
            from: DEV_PAIR_DEFAULTS.aliceId,
            fromDeviceId: 1,
            to: DEV_PAIR_DEFAULTS.bobId,
            toDeviceId: 1,
            messageType: enc.messageType,
            bodyBase64: enc.bodyBase64,
            timestamp: Date.now(),
          },
        })
      );
      await aliceWs1.nextEvent(
        (evt): evt is Extract<WsServerEvent, { type: 'ack' }> =>
          evt.type === 'ack' && evt.id === 'persist-1'
      );
    } finally {
      aliceWs1?.terminate();
      await relay1.close();
    }

    const relay2 = await createRelayServer(cfg);
    let bobWs2: BufferedWs | undefined;
    try {
      const bundleRes = await fetch(
        `http://127.0.0.1:${relay2.port}/api/bundle/${DEV_PAIR_DEFAULTS.bobId}`,
        { headers: { Authorization: `Bearer ${DEV_PAIR_DEFAULTS.aliceToken}` } }
      );
      assert.equal(bundleRes.status, 200);

      bobWs2 = await connectBufferedWs(
        `ws://127.0.0.1:${relay2.port}/ws`,
        DEV_PAIR_DEFAULTS.bobToken
      );
      const envEvt = await bobWs2.nextEvent(
        (evt): evt is Extract<WsServerEvent, { type: 'envelope' }> =>
          evt.type === 'envelope' && evt.envelope.id === 'persist-1'
      );
      const dec = await bob.decryptMessage(
        envEvt.envelope.from,
        envEvt.envelope.fromDeviceId,
        envEvt.envelope.messageType,
        envEvt.envelope.bodyBase64
      );
      assert.equal(dec.plaintext, 'Messaggio sopravvissuto al riavvio');
    } finally {
      bobWs2?.terminate();
      await relay2.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Security hardening: headers, no query-string HTTP tokens, WS unauthenticated frame drop, and rate limiting', async () => {
  const config = loadRelayConfig({
    ...process.env,
    NODE_ENV: 'development',
    PORT: '0',
    HOST: '127.0.0.1',
    RATE_LIMIT_MAX_PER_MIN: '4',
  });
  const relay = await createRelayServer(config);
  const baseUrl = `http://127.0.0.1:${relay.port}`;

  try {
    // 1. Security headers + query-string token rejection on HTTP
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.equal(health.headers.get('cache-control'), 'no-store');

    const queryAuthAttempt = await fetch(
      `${baseUrl}/api/bundle/${DEV_PAIR_DEFAULTS.bobId}?token=${DEV_PAIR_DEFAULTS.aliceToken}`
    );
    assert.equal(queryAuthAttempt.status, 401);

    // 2. Unauthenticated WS client sending non-auth frame gets closed with 4001
    const unauthWs = await connectBufferedWs(`ws://127.0.0.1:${relay.port}/ws`);
    unauthWs.ws.send(JSON.stringify({ type: 'ack', id: 'sneaky' }));
    assert.equal(await unauthWs.waitForClose(), 4001);

    // 3. HTTP rate limit returns 429 after max hits (already made 2 HTTP requests above -> 2 more allowed, 5th hits 429)
    const r3 = await fetch(`${baseUrl}/health`);
    assert.equal(r3.status, 200);
    const r4 = await fetch(`${baseUrl}/health`);
    assert.equal(r4.status, 200);
    const r5 = await fetch(`${baseUrl}/health`);
    assert.equal(r5.status, 429);
  } finally {
    await relay.close();
  }
});

test('Streaming encrypted attachment upload/download and delivered/read WebSocket receipts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'signal-relay-att-test-'));
  const attDir = join(dir, 'relay-att');
  const srcFile = join(dir, 'immagine.png');
  const encFile = join(dir, 'immagine.enc');
  const dlEncFile = join(dir, 'immagine-dl.enc');
  const decFile = join(dir, 'immagine-dec.png');

  const config = loadRelayConfig({
    ...process.env,
    NODE_ENV: 'development',
    PORT: '0',
    HOST: '127.0.0.1',
    RELAY_ATTACHMENTS_DIR: attDir,
  });
  const relay = await createRelayServer(config);
  const baseUrl = `http://127.0.0.1:${relay.port}`;

  let aliceWs: BufferedWs | undefined;
  let bobWs: BufferedWs | undefined;

  try {
    // 1. Encrypt a 1.5 MiB binary attachment locally
    const payload = randomBytes(1536 * 1024);
    writeFileSync(srcFile, payload);
    const pointer = await encryptAttachmentFile(srcFile, encFile);

    // 2. Unauthorized upload must be rejected (401)
    const unauthUpload = await fetch(`${baseUrl}/api/attachments/${pointer.id}`, {
      method: 'PUT',
      body: readFileSync(encFile),
    });
    assert.equal(unauthUpload.status, 401);

    // 3. Alice uploads encrypted blob to relay
    const putRes = await fetch(`${baseUrl}/api/attachments/${pointer.id}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${DEV_PAIR_DEFAULTS.aliceToken}` },
      body: readFileSync(encFile),
    });
    assert.equal(putRes.status, 200);

    // 4. Signal PQXDH handshake & wire message carrying AttachmentPointer
    const alice = new SignalPqEngine();
    const bob = new SignalPqEngine();
    await alice.init({ selfId: DEV_PAIR_DEFAULTS.aliceId, deviceId: 1 });
    await bob.init({ selfId: DEV_PAIR_DEFAULTS.bobId, deviceId: 1 });
    await alice.establishSession(
      DEV_PAIR_DEFAULTS.bobId,
      1,
      await bob.createPreKeyBundle()
    );

    aliceWs = await connectBufferedWs(
      `ws://127.0.0.1:${relay.port}/ws`,
      DEV_PAIR_DEFAULTS.aliceToken
    );
    bobWs = await connectBufferedWs(
      `ws://127.0.0.1:${relay.port}/ws`,
      DEV_PAIR_DEFAULTS.bobToken
    );

    const wireText = JSON.stringify({
      v: 2,
      text: 'Guarda questa immagine',
      attachment: pointer,
    });
    const encMsg = await alice.encryptMessage(DEV_PAIR_DEFAULTS.bobId, 1, wireText);
    aliceWs.ws.send(
      JSON.stringify({
        type: 'send',
        envelope: {
          id: 'att-msg-1',
          from: DEV_PAIR_DEFAULTS.aliceId,
          fromDeviceId: 1,
          to: DEV_PAIR_DEFAULTS.bobId,
          toDeviceId: 1,
          messageType: encMsg.messageType,
          bodyBase64: encMsg.bodyBase64,
          timestamp: Date.now(),
        },
      })
    );

    // Bob receives envelope, sends ack (delivered) and read receipt
    const bobEvt = await bobWs.nextEvent(
      (evt): evt is Extract<WsServerEvent, { type: 'envelope' }> =>
        evt.type === 'envelope' && evt.envelope.id === 'att-msg-1'
    );
    bobWs.ws.send(JSON.stringify({ type: 'ack', id: bobEvt.envelope.id }));

    const deliveredEvt = await aliceWs.nextEvent(
      (evt): evt is Extract<WsServerEvent, { type: 'receipt' }> =>
        evt.type === 'receipt' &&
        evt.id === 'att-msg-1' &&
        evt.status === 'delivered'
    );
    assert.equal(deliveredEvt.status, 'delivered');

    bobWs.ws.send(JSON.stringify({ type: 'read', ids: [bobEvt.envelope.id] }));
    const readEvt = await aliceWs.nextEvent(
      (evt): evt is Extract<WsServerEvent, { type: 'receipt' }> =>
        evt.type === 'receipt' &&
        evt.id === 'att-msg-1' &&
        evt.status === 'read'
    );
    assert.equal(readEvt.status, 'read');

    // Bob decrypts pointer, downloads encrypted blob from relay, and decrypts original bytes
    const decMsg = await bob.decryptMessage(
      bobEvt.envelope.from,
      bobEvt.envelope.fromDeviceId,
      bobEvt.envelope.messageType,
      bobEvt.envelope.bodyBase64
    );
    const parsedWire = JSON.parse(decMsg.plaintext);
    assert.equal(parsedWire.text, 'Guarda questa immagine');

    const getRes = await fetch(
      `${baseUrl}/api/attachments/${parsedWire.attachment.id}`,
      { headers: { Authorization: `Bearer ${DEV_PAIR_DEFAULTS.bobToken}` } }
    );
    assert.equal(getRes.status, 200);
    const dlBuf = Buffer.from(await getRes.arrayBuffer());
    writeFileSync(dlEncFile, dlBuf);
    await decryptAttachmentFile(dlEncFile, decFile, parsedWire.attachment);
    assert.equal(Buffer.compare(payload, readFileSync(decFile)), 0);
  } finally {
    aliceWs?.terminate();
    bobWs?.terminate();
    await relay.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Closed 2-account login, simultaneous multi-device fan-out + self-sync, and zero-knowledge vault sync', async () => {
  const credsA = hashAccountPassword('PassAlice2026!');
  const credsB = hashAccountPassword('PassAmico2026!');
  const relay = await createRelayServer({
    port: 0,
    host: '127.0.0.1',
    peerA: {
      peerId: DEV_PAIR_DEFAULTS.aliceId,
      name: 'Alice',
      token: 'fallback-a',
      username: 'alice',
      passwordHash: credsA.hashHex,
      passwordSalt: credsA.saltHex,
    },
    peerB: {
      peerId: DEV_PAIR_DEFAULTS.bobId,
      name: 'Amico',
      token: 'fallback-b',
      username: 'amico',
      passwordHash: credsB.hashHex,
      passwordSalt: credsB.saltHex,
    },
  });
  const baseUrl = `http://127.0.0.1:${relay.port}`;

  let alicePcWs: BufferedWs | undefined;
  let alicePhoneWs: BufferedWs | undefined;
  let amicoPcWs: BufferedWs | undefined;

  try {
    // Reject wrong password
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'alice',
        password: 'wrong',
        deviceName: 'PC',
      }),
    });
    assert.equal(badLogin.status, 401);

    // Login Alice PC (dev 1), Alice Phone (dev 2), Amico PC (dev 1)
    const loginAlicePc = (await (
      await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'alice',
          password: 'PassAlice2026!',
          deviceName: 'PC Windows',
        }),
      })
    ).json()) as LoginResponse;

    const loginAlicePhone = (await (
      await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'alice',
          password: 'PassAlice2026!',
          deviceName: 'Telefono Android',
        }),
      })
    ).json()) as LoginResponse;

    const loginAmicoPc = (await (
      await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'amico',
          password: 'PassAmico2026!',
          deviceName: 'Mac Amico',
        }),
      })
    ).json()) as LoginResponse;

    assert.equal(loginAlicePc.deviceId, 1);
    assert.equal(loginAlicePhone.deviceId, 2);
    assert.equal(loginAmicoPc.deviceId, 1);

    // Each device creates & uploads its own Signal PQXDH bundle
    const engAlicePc = new SignalPqEngine();
    const engAlicePhone = new SignalPqEngine();
    const engAmicoPc = new SignalPqEngine();
    await engAlicePc.init({ selfId: loginAlicePc.peerId, deviceId: loginAlicePc.deviceId });
    await engAlicePhone.init({ selfId: loginAlicePhone.peerId, deviceId: loginAlicePhone.deviceId });
    await engAmicoPc.init({ selfId: loginAmicoPc.peerId, deviceId: loginAmicoPc.deviceId });

    for (const [login, eng] of [
      [loginAlicePc, engAlicePc],
      [loginAlicePhone, engAlicePhone],
      [loginAmicoPc, engAmicoPc],
    ] as const) {
      const r = await fetch(`${baseUrl}/api/bundle`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${login.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(await eng.createPreKeyBundle()),
      });
      assert.equal(r.status, 200);
    }

    // Connect all 3 devices via WS simultaneously
    alicePcWs = await connectBufferedWs(`ws://127.0.0.1:${relay.port}/ws`, loginAlicePc.sessionToken);
    alicePhoneWs = await connectBufferedWs(`ws://127.0.0.1:${relay.port}/ws`, loginAlicePhone.sessionToken);
    amicoPcWs = await connectBufferedWs(`ws://127.0.0.1:${relay.port}/ws`, loginAmicoPc.sessionToken);

    // Alice PC fetches /api/devices, builds Signal sessions for Amico PC AND Alice Phone (self-sync)
    const devList = (await (
      await fetch(`${baseUrl}/api/devices`, {
        headers: { Authorization: `Bearer ${loginAlicePc.sessionToken}` },
      })
    ).json()) as DevicesListResponse;
    assert.equal(devList.selfDevices.length, 2);
    assert.equal(devList.peerDevices.length, 1);

    const amicoBundle = devList.peerDevices[0].bundle!;
    const phoneBundle = devList.selfDevices.find((d) => d.deviceId === 2)!.bundle!;
    await engAlicePc.establishSession(loginAmicoPc.peerId, 1, amicoBundle);
    await engAlicePc.establishSession(loginAlicePhone.peerId, 2, phoneBundle);

    // Fan-out: 1 encrypted envelope to Amico PC + 1 self-sync envelope to Alice Phone
    const encToAmico = await engAlicePc.encryptMessage(
      loginAmicoPc.peerId,
      1,
      JSON.stringify({ v: 2, text: 'Messaggio multi-dispositivo!' })
    );
    const encToPhone = await engAlicePc.encryptMessage(
      loginAlicePhone.peerId,
      2,
      JSON.stringify({
        v: 2,
        text: 'Messaggio multi-dispositivo!',
        syncDirection: 'out',
        originalMessageId: 'multi-1',
      })
    );

    alicePcWs.ws.send(
      JSON.stringify({
        type: 'send',
        envelope: {
          id: 'multi-1',
          from: loginAlicePc.peerId,
          fromDeviceId: 1,
          to: loginAmicoPc.peerId,
          toDeviceId: 1,
          messageType: encToAmico.messageType,
          bodyBase64: encToAmico.bodyBase64,
          timestamp: Date.now(),
        },
      })
    );
    alicePcWs.ws.send(
      JSON.stringify({
        type: 'send',
        envelope: {
          id: 'multi-1:sync:2',
          from: loginAlicePc.peerId,
          fromDeviceId: 1,
          to: loginAlicePhone.peerId,
          toDeviceId: 2,
          messageType: encToPhone.messageType,
          bodyBase64: encToPhone.bodyBase64,
          timestamp: Date.now(),
        },
      })
    );

    const amicoEnv = (
      await amicoPcWs.nextEvent(
        (e): e is Extract<WsServerEvent, { type: 'envelope' }> =>
          e.type === 'envelope' && e.envelope.id === 'multi-1'
      )
    ).envelope;
    const phoneEnv = (
      await alicePhoneWs.nextEvent(
        (e): e is Extract<WsServerEvent, { type: 'envelope' }> =>
          e.type === 'envelope' && e.envelope.id === 'multi-1:sync:2'
      )
    ).envelope;

    const decAmico = JSON.parse(
      (
        await engAmicoPc.decryptMessage(
          amicoEnv.from,
          amicoEnv.fromDeviceId,
          amicoEnv.messageType,
          amicoEnv.bodyBase64
        )
      ).plaintext
    );
    const decPhone = JSON.parse(
      (
        await engAlicePhone.decryptMessage(
          phoneEnv.from,
          phoneEnv.fromDeviceId,
          phoneEnv.messageType,
          phoneEnv.bodyBase64
        )
      ).plaintext
    );
    assert.equal(decAmico.text, 'Messaggio multi-dispositivo!');
    assert.equal(decPhone.text, 'Messaggio multi-dispositivo!');
    assert.equal(decPhone.syncDirection, 'out');

    // Zero-knowledge encrypted vault-sync: Alice PC uploads encrypted history, new device pulls it
    const syncKey = deriveVaultSyncKey('PassAlice2026!', loginAlicePc.syncSaltBase64);
    const encHistory = encryptVaultSyncHistory(
      [
        {
          id: 'multi-1',
          sender: loginAlicePc.peerId,
          text: 'Messaggio multi-dispositivo!',
          timestamp: Date.now(),
          direction: 'out',
          pqProtected: true,
          status: 'sent',
        },
      ],
      syncKey
    );
    const putSync = await fetch(`${baseUrl}/api/vault-sync`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${loginAlicePc.sessionToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ciphertextJson: encHistory }),
    });
    assert.equal(putSync.status, 200);

    // Brand new device (3rd login) pulls & decrypts history with account password
    const loginAliceMac = (await (
      await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'alice',
          password: 'PassAlice2026!',
          deviceName: 'MacBook',
        }),
      })
    ).json()) as LoginResponse;
    const syncDto = (await (
      await fetch(`${baseUrl}/api/vault-sync`, {
        headers: { Authorization: `Bearer ${loginAliceMac.sessionToken}` },
      })
    ).json()) as VaultSyncDTO;
    const macSyncKey = deriveVaultSyncKey(
      'PassAlice2026!',
      loginAliceMac.syncSaltBase64
    );
    const restored = decryptVaultSyncHistory(syncDto.ciphertextJson, macSyncKey);
    assert.equal(restored[0].text, 'Messaggio multi-dispositivo!');
  } finally {
    alicePcWs?.terminate();
    alicePhoneWs?.terminate();
    amicoPcWs?.terminate();
    await relay.close();
  }
});

test('Built-in HTTPS + WSS (TLS) relay with SHA-256 certificate fingerprint pinning', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'signal-relay-tls-'));
  const relay = await createRelayServer({
    port: 0,
    host: '127.0.0.1',
    peerA: {
      peerId: DEV_PAIR_DEFAULTS.aliceId,
      name: 'Alice',
      token: DEV_PAIR_DEFAULTS.aliceToken,
    },
    peerB: {
      peerId: DEV_PAIR_DEFAULTS.bobId,
      name: 'Amico',
      token: DEV_PAIR_DEFAULTS.bobToken,
    },
    tls: {
      enabled: true,
      certDir: dir,
    },
  });

  try {
    assert.equal(relay.protocol, 'https');
    assert.ok(relay.tlsFingerprint && relay.tlsFingerprint.length > 20);

    // HTTPS request verifying peer certificate SHA-256 fingerprint matches relay.tlsFingerprint
    const healthStatus = await new Promise<{ status: number; fp: string }>(
      (resolve, reject) => {
        const req = httpsRequest(
          `https://127.0.0.1:${relay.port}/health`,
          { rejectUnauthorized: false },
          (res) => {
            const peerCert = (res.socket as unknown as {
              getPeerCertificate: (detailed?: boolean) => { raw: Buffer };
            }).getPeerCertificate(true);
            const fp = new X509Certificate(peerCert.raw).fingerprint256;
            res.resume();
            resolve({ status: res.statusCode ?? 0, fp });
          }
        );
        req.on('error', reject);
        req.end();
      }
    );
    assert.equal(healthStatus.status, 200);
    assert.equal(
      normalizeFingerprint(healthStatus.fp),
      normalizeFingerprint(relay.tlsFingerprint!)
    );

    // WSS connection over TLS works cleanly
    const ws = await connectBufferedWs(
      `wss://127.0.0.1:${relay.port}/ws`,
      DEV_PAIR_DEFAULTS.aliceToken,
      { rejectUnauthorized: false }
    );
    ws.terminate();
  } finally {
    await relay.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
