import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { StorageClient, StorageError, type StorageFile } from '@ictas/storage-sdk';
import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { config } from '../config.js';

export type DocumentStorageProvider = 'LOCAL' | 'DTOS';
export type StoredFileMetadata = Pick<StorageFile, 'id' | 'name' | 'mimeType' | 'size' | 'sha256' | 'createdAt' | 'folder'>;
export type StoredUploadedFile = StoredFileMetadata & { storageProvider: DocumentStorageProvider };

@Injectable()
export class DocumentStorageService {
  readonly root = resolve(config.uploadDir);
  private sdk?: StorageClient;

  get configured() { return Boolean(config.dtosClientId && config.dtosClientSecret); }

  private client(): StorageClient {
    if (!this.configured) throw new ServiceUnavailableException('DTOS_STORAGE_NOT_CONFIGURED');
    return this.sdk ??= new StorageClient({
      ...(config.dtosBaseUrl ? { baseUrl: config.dtosBaseUrl } : {}),
      clientId: config.dtosClientId!,
      clientSecret: config.dtosClientSecret!,
    });
  }

  private safeFailure(error: unknown) {
    if (error instanceof StorageError && error.status >= 400 && error.status < 500 && error.status !== 429)
      return new Error('DTOS_STORAGE_REQUEST_REJECTED', { cause: error });
    return Object.assign(new Error('DTOS_STORAGE_UNAVAILABLE', { cause: error }), { status: 503, retryable: true });
  }

  async healthCheck() {
    if (!this.configured) return { configured: false, healthy: false, checkedAt: new Date().toISOString() };
    const started = Date.now();
    try {
      await this.client().list(1);
      return { configured: true, healthy: true, latencyMs: Date.now() - started, checkedAt: new Date().toISOString() };
    } catch (error) {
      return {
        configured: true,
        healthy: false,
        latencyMs: Date.now() - started,
        statusCode: error instanceof StorageError ? error.status : undefined,
        checkedAt: new Date().toISOString(),
      };
    }
  }

  async uploadFile(path: string, name: string, mimeType: string, tenantId: string, userId?: string, signal?: AbortSignal): Promise<StoredUploadedFile> {
    const content = await readFile(path);
    const expectedSha256 = createHash('sha256').update(content).digest('hex');
    if (!this.configured) {
      const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '') : 'bin';
      const id = this.newStorageKey(`.${extension || 'bin'}`);
      await this.store(content, id);
      return {
        id, name, mimeType, size: content.byteLength, sha256: expectedSha256,
        createdAt: new Date().toISOString(), folder: 'legacy-local', storageProvider: 'LOCAL',
      };
    }
    const tenantFolder = createHash('sha256').update(tenantId).digest('hex').slice(0, 20);
    const userFolder = createHash('sha256').update(userId ?? 'unknown').digest('hex').slice(0, 20);
    const folder = `${config.dtosFolder.replace(/^\/+|\/+$/g, '')}/${tenantFolder}/${userFolder}`;
    let uploaded: StorageFile;
    const bytes = new Uint8Array(content.byteLength);
    bytes.set(content);
    try { uploaded = await this.client().upload(new File([bytes], name, { type: mimeType }), { folder, signal }); }
    catch (error) { throw this.safeFailure(error); }
    if (uploaded.size !== content.byteLength || uploaded.sha256.toLowerCase() !== expectedSha256) {
      await this.client().delete(uploaded.id).catch(() => undefined);
      throw new Error('DTOS_UPLOAD_INTEGRITY_MISMATCH');
    }
    return { ...uploaded, storageProvider: 'DTOS' };
  }

  async downloadFile(provider: DocumentStorageProvider | string | null | undefined, key: string): Promise<{ content: Buffer; mimeType: string; metadata?: StoredFileMetadata }> {
    if (!key) throw new Error('DOCUMENT_CONTENT_UNAVAILABLE');
    if (provider !== 'DTOS') {
      const content = await readFile(this.pathFor(key));
      return { content, mimeType: 'application/octet-stream' };
    }
    const client = this.client();
    try {
      const metadata = await client.get(key);
      const blob = await client.download(key);
      return { content: Buffer.from(await blob.arrayBuffer()), mimeType: metadata.mimeType, metadata };
    } catch (error) { throw this.safeFailure(error); }
  }

  async metadata(provider: DocumentStorageProvider | string | null | undefined, key: string): Promise<StoredFileMetadata | null> {
    if (!key) return null;
    if (provider !== 'DTOS') {
      const info = await stat(this.pathFor(key));
      return { id: key, name: key, mimeType: 'application/octet-stream', size: info.size, sha256: '', createdAt: info.birthtime.toISOString(), folder: 'legacy-local' };
    }
    return this.client().get(key);
  }

  async remove(provider: DocumentStorageProvider | string | null | undefined, key?: string | null) {
    if (!key) return;
    if (provider === 'DTOS') {
      try { await this.client().delete(key); }
      catch (error) { if (!(error instanceof StorageError) || error.status !== 404) throw error; }
      return;
    }
    await this.cleanup(key);
  }

  async ensureRoot() { await mkdir(this.root, { recursive: true, mode: 0o700 }); }
  newStorageKey(extension: string) { return `${randomUUID()}${extension}`; }
  pathFor(key: string) {
    if (!/^[0-9a-f-]{36}\.[a-z0-9]+$/i.test(key)) throw new Error('INVALID_STORAGE_KEY');
    const path = resolve(this.root, key);
    if (!path.startsWith(`${this.root}${process.platform === 'win32' ? '\\' : '/'}`)) throw new Error('INVALID_STORAGE_KEY');
    return path;
  }
  async store(buffer: Buffer, key: string) {
    await this.ensureRoot();
    const handle = await open(this.pathFor(key), 'wx', 0o600);
    try { await handle.writeFile(buffer); } finally { await handle.close(); }
  }
  async cleanup(key?: string | null) {
    if (!key) return;
    try { await unlink(this.pathFor(key)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
