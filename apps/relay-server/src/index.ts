import { loadRelayConfig } from './config.js';
import { createRelayServer } from './server.js';

const config = loadRelayConfig();
const relay = await createRelayServer(config);

console.log('=======================================================');
console.log("  Ferb's Signal — Private 2-Person Post-Quantum Relay");
console.log('=======================================================');
console.log(
  `[relay-server] In ascolto su ${relay.protocol}://${config.host}:${relay.port}`
);
console.log(
  `[relay-server] Canale chiuso a 2 utenti: ${config.peerA.name} <-> ${config.peerB.name}`
);
if (config.peerA.username && config.peerB.username) {
  console.log(
    `[relay-server] Login account attivo: "${config.peerA.username}" & "${config.peerB.username}"`
  );
}
if (relay.tlsFingerprint) {
  console.log(`[relay-server] Impronta TLS SHA-256: ${relay.tlsFingerprint}`);
}
console.log('=======================================================');

const shutdown = async () => {
  await relay.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
