import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { basename, dirname, extname } from 'node:path';
import {
  MAX_ATTACHMENT_BYTES,
  type AttachmentKind,
  type AttachmentPointer,
} from '@app/shared';

export const ATTACHMENT_CHUNK_SIZE = 1024 * 1024; // 1 MiB
export const GCM_TAG_BYTES = 16;
export const ENCRYPTED_CHUNK_STRIDE = ATTACHMENT_CHUNK_SIZE + GCM_TAG_BYTES;

const MIME_MAP: Record<string, { mimeType: string; kind: AttachmentKind }> = {
  // Images
  '.jpg': { mimeType: 'image/jpeg', kind: 'image' },
  '.jpeg': { mimeType: 'image/jpeg', kind: 'image' },
  '.png': { mimeType: 'image/png', kind: 'image' },
  '.gif': { mimeType: 'image/gif', kind: 'image' },
  '.webp': { mimeType: 'image/webp', kind: 'image' },
  '.avif': { mimeType: 'image/avif', kind: 'image' },
  '.bmp': { mimeType: 'image/bmp', kind: 'image' },
  '.svg': { mimeType: 'image/svg+xml', kind: 'image' },
  '.ico': { mimeType: 'image/x-icon', kind: 'image' },
  '.heic': { mimeType: 'image/heic', kind: 'image' },
  '.heif': { mimeType: 'image/heif', kind: 'image' },
  '.tiff': { mimeType: 'image/tiff', kind: 'image' },
  '.tif': { mimeType: 'image/tiff', kind: 'image' },
  // Videos
  '.mp4': { mimeType: 'video/mp4', kind: 'video' },
  '.m4v': { mimeType: 'video/x-m4v', kind: 'video' },
  '.webm': { mimeType: 'video/webm', kind: 'video' },
  '.mov': { mimeType: 'video/quicktime', kind: 'video' },
  '.mkv': { mimeType: 'video/x-matroska', kind: 'video' },
  '.avi': { mimeType: 'video/x-msvideo', kind: 'video' },
  '.wmv': { mimeType: 'video/x-ms-wmv', kind: 'video' },
  '.flv': { mimeType: 'video/x-flv', kind: 'video' },
  '.ogv': { mimeType: 'video/ogg', kind: 'video' },
  '.3gp': { mimeType: 'video/3gpp', kind: 'video' },
  '.ts': { mimeType: 'video/mp2t', kind: 'video' },
  // Common files
  '.pdf': { mimeType: 'application/pdf', kind: 'file' },
  '.zip': { mimeType: 'application/zip', kind: 'file' },
  '.7z': { mimeType: 'application/x-7z-compressed', kind: 'file' },
  '.rar': { mimeType: 'application/vnd.rar', kind: 'file' },
  '.tar': { mimeType: 'application/x-tar', kind: 'file' },
  '.gz': { mimeType: 'application/gzip', kind: 'file' },
  '.mp3': { mimeType: 'audio/mpeg', kind: 'file' },
  '.wav': { mimeType: 'audio/wav', kind: 'file' },
  '.ogg': { mimeType: 'audio/ogg', kind: 'file' },
  '.flac': { mimeType: 'audio/flac', kind: 'file' },
  '.m4a': { mimeType: 'audio/mp4', kind: 'file' },
  '.txt': { mimeType: 'text/plain; charset=utf-8', kind: 'file' },
  '.json': { mimeType: 'application/json', kind: 'file' },
  '.doc': { mimeType: 'application/msword', kind: 'file' },
  '.docx': {
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    kind: 'file',
  },
  '.xls': { mimeType: 'application/vnd.ms-excel', kind: 'file' },
  '.xlsx': {
    mimeType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    kind: 'file',
  },
};

export function detectMimeAndKind(fileName: string): {
  mimeType: string;
  kind: AttachmentKind;
} {
  const ext = extname(fileName).toLowerCase();
  return MIME_MAP[ext] ?? { mimeType: 'application/octet-stream', kind: 'file' };
}

function deriveChunkNonce(baseNonce: Buffer, chunkIndex: number): Buffer {
  const nonce = Buffer.from(baseNonce);
  let idx = BigInt(chunkIndex);
  for (let i = 11; i >= 4; i--) {
    nonce[i] ^= Number(idx & 0xffn);
    idx >>= 8n;
  }
  return nonce;
}

function buildChunkAad(
  chunkIndex: number,
  isFinal: boolean,
  totalPlaintextSize: number
): Buffer {
  return Buffer.from(
    `asig-att-v1:${chunkIndex}:${isFinal ? 1 : 0}:${totalPlaintextSize}`,
    'utf8'
  );
}

/**
 * Streams a file up to 1 GB in 1 MiB AES-256-GCM chunks into `outputPath`
 * without buffering the whole file in RAM, returning its AttachmentPointer.
 */
export async function encryptAttachmentFile(
  inputPath: string,
  outputPath: string,
  onProgress?: (bytesDone: number, totalBytes: number) => void,
  attachmentId: string = randomUUID()
): Promise<AttachmentPointer> {
  const st = await stat(inputPath);
  if (!st.isFile()) {
    throw new Error('Il percorso selezionato non è un file');
  }
  if (st.size > MAX_ATTACHMENT_BYTES) {
    throw new Error('File troppo grande: il limite massimo è 1 GB');
  }

  const outDir = dirname(outputPath);
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
  }

  const fileName = basename(inputPath);
  const { mimeType, kind } = detectMimeAndKind(fileName);
  const key = randomBytes(32);
  const baseNonce = randomBytes(12);
  const totalSize = st.size;
  const totalChunks =
    totalSize === 0 ? 1 : Math.ceil(totalSize / ATTACHMENT_CHUNK_SIZE);

  const hash = createHash('sha256');
  const inHandle = await open(inputPath, 'r');
  const outHandle = await open(outputPath, 'w', 0o600);

  let encryptedSizeBytes = 0;
  const buf = Buffer.allocUnsafe(Math.min(ATTACHMENT_CHUNK_SIZE, Math.max(1, totalSize)));

  try {
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const offset = chunkIndex * ATTACHMENT_CHUNK_SIZE;
      const toRead =
        totalSize === 0
          ? 0
          : Math.min(ATTACHMENT_CHUNK_SIZE, totalSize - offset);

      let bytesRead = 0;
      while (bytesRead < toRead) {
        const res = await inHandle.read(
          buf,
          bytesRead,
          toRead - bytesRead,
          offset + bytesRead
        );
        if (res.bytesRead === 0) break;
        bytesRead += res.bytesRead;
      }

      const plainSlice = buf.subarray(0, bytesRead);
      const isFinal = chunkIndex === totalChunks - 1;
      const nonce = deriveChunkNonce(baseNonce, chunkIndex);
      const aad = buildChunkAad(chunkIndex, isFinal, totalSize);

      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad);
      const ct = Buffer.concat([cipher.update(plainSlice), cipher.final()]);
      const tag = cipher.getAuthTag();
      const record = Buffer.concat([ct, tag]);

      hash.update(record);
      await outHandle.write(record, 0, record.length, encryptedSizeBytes);
      encryptedSizeBytes += record.length;

      onProgress?.(offset + bytesRead, totalSize);
    }
  } finally {
    await inHandle.close();
    await outHandle.close();
  }

  return {
    id: attachmentId,
    fileName,
    mimeType,
    kind,
    sizeBytes: totalSize,
    encryptedSizeBytes,
    keyBase64: key.toString('base64'),
    nonceBase64: baseNonce.toString('base64'),
    ciphertextSha256: hash.digest('hex'),
  };
}

/**
 * Streams decryption of an encrypted attachment file to `outputPath`,
 * authenticating every 1 MiB chunk tag + AAD.
 */
export async function decryptAttachmentFile(
  encryptedPath: string,
  outputPath: string,
  meta: Pick<AttachmentPointer, 'sizeBytes' | 'keyBase64' | 'nonceBase64'>,
  onProgress?: (bytesDone: number, totalBytes: number) => void
): Promise<void> {
  const key = Buffer.from(meta.keyBase64, 'base64');
  const baseNonce = Buffer.from(meta.nonceBase64, 'base64');
  if (key.length !== 32 || baseNonce.length !== 12) {
    throw new Error('Chiave o nonce allegato non validi');
  }

  const outDir = dirname(outputPath);
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
  }

  const totalSize = meta.sizeBytes;
  const totalChunks =
    totalSize === 0 ? 1 : Math.ceil(totalSize / ATTACHMENT_CHUNK_SIZE);

  const inHandle = await open(encryptedPath, 'r');
  const outHandle = await open(outputPath, 'w', 0o600);
  const encBuf = Buffer.allocUnsafe(ENCRYPTED_CHUNK_STRIDE);

  let outOffset = 0;
  try {
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const plainLen =
        totalSize === 0
          ? 0
          : Math.min(ATTACHMENT_CHUNK_SIZE, totalSize - chunkIndex * ATTACHMENT_CHUNK_SIZE);
      const encLen = plainLen + GCM_TAG_BYTES;
      const encOffset = chunkIndex * ENCRYPTED_CHUNK_STRIDE;

      let readSoFar = 0;
      while (readSoFar < encLen) {
        const res = await inHandle.read(
          encBuf,
          readSoFar,
          encLen - readSoFar,
          encOffset + readSoFar
        );
        if (res.bytesRead === 0) {
          throw new Error('File allegato cifrato troncato');
        }
        readSoFar += res.bytesRead;
      }

      const ct = encBuf.subarray(0, plainLen);
      const tag = encBuf.subarray(plainLen, encLen);
      const isFinal = chunkIndex === totalChunks - 1;
      const nonce = deriveChunkNonce(baseNonce, chunkIndex);
      const aad = buildChunkAad(chunkIndex, isFinal, totalSize);

      const decipher = createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ct), decipher.final()]);

      if (plain.length > 0) {
        await outHandle.write(plain, 0, plain.length, outOffset);
        outOffset += plain.length;
      }
      onProgress?.(outOffset, totalSize);
    }
  } finally {
    await inHandle.close();
    await outHandle.close();
  }
}

/**
 * Decrypts only the chunks covering inclusive plaintext range `[start, end]`
 * so Electron can serve inline images and seekable 1 GB videos with minimal RAM.
 */
export async function readDecryptedAttachmentRange(
  encryptedPath: string,
  meta: Pick<AttachmentPointer, 'sizeBytes' | 'keyBase64' | 'nonceBase64'>,
  start: number,
  end: number
): Promise<Buffer> {
  if (meta.sizeBytes === 0) {
    return Buffer.alloc(0);
  }
  if (start < 0 || end < start || end >= meta.sizeBytes) {
    throw new Error('Intervallo byte richiesto fuori dai limiti');
  }

  const key = Buffer.from(meta.keyBase64, 'base64');
  const baseNonce = Buffer.from(meta.nonceBase64, 'base64');
  const totalSize = meta.sizeBytes;
  const totalChunks = Math.ceil(totalSize / ATTACHMENT_CHUNK_SIZE);

  const firstChunk = Math.floor(start / ATTACHMENT_CHUNK_SIZE);
  const lastChunk = Math.floor(end / ATTACHMENT_CHUNK_SIZE);

  const fh = await open(encryptedPath, 'r');
  const encBuf = Buffer.allocUnsafe(ENCRYPTED_CHUNK_STRIDE);
  const slices: Buffer[] = [];

  try {
    for (let chunkIndex = firstChunk; chunkIndex <= lastChunk; chunkIndex++) {
      const chunkStart = chunkIndex * ATTACHMENT_CHUNK_SIZE;
      const plainLen = Math.min(ATTACHMENT_CHUNK_SIZE, totalSize - chunkStart);
      const encLen = plainLen + GCM_TAG_BYTES;
      const encOffset = chunkIndex * ENCRYPTED_CHUNK_STRIDE;

      let readSoFar = 0;
      while (readSoFar < encLen) {
        const res = await fh.read(
          encBuf,
          readSoFar,
          encLen - readSoFar,
          encOffset + readSoFar
        );
        if (res.bytesRead === 0) {
          throw new Error('Chunk allegato cifrato mancante');
        }
        readSoFar += res.bytesRead;
      }

      const ct = encBuf.subarray(0, plainLen);
      const tag = encBuf.subarray(plainLen, encLen);
      const isFinal = chunkIndex === totalChunks - 1;

      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        deriveChunkNonce(baseNonce, chunkIndex)
      );
      decipher.setAAD(buildChunkAad(chunkIndex, isFinal, totalSize));
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ct), decipher.final()]);

      const sliceFrom = Math.max(0, start - chunkStart);
      const sliceTo = Math.min(plainLen, end - chunkStart + 1);
      slices.push(plain.subarray(sliceFrom, sliceTo));
    }
  } finally {
    await fh.close();
  }

  return Buffer.concat(slices);
}
