import { createHash } from 'node:crypto';
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';

/** Bucket-scoped S3 adapter; credentials are supplied only to the publishing process. */
export function createPreviewStore(environment = process.env) {
  const account = environment.R2_ACCOUNT_ID;
  const bucket = environment.R2_BUCKET_NAME;
  const accessKeyId = environment.R2_ACCESS_KEY_ID;
  const secretAccessKey = environment.R2_SECRET_ACCESS_KEY;
  if (!/^[a-f0-9]{32}$/i.test(account ?? '') || !bucket || !accessKeyId || !secretAccessKey)
    throw new Error('Configure R2_ACCOUNT_ID, R2_BUCKET_NAME, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY');
  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${account}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
    maxAttempts: 3,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    requestHandler: { connectionTimeout: 10000, requestTimeout: 120000 },
  });
  const send = async (command, allowMissing = false) => {
    try {
      return await client.send(command);
    } catch (error) {
      const status = error.$metadata?.httpStatusCode;
      if (status === 404 && allowMissing) return null;
      if (status === 409 || status === 412) {
        const conflict = new Error('Preview publication changed concurrently');
        conflict.code = 'CONFLICT';
        throw conflict;
      }
      throw error;
    }
  };
  return {
    async get(key) {
      const result = await send(new GetObjectCommand({ Bucket: bucket, Key: key }), true);
      if (!result) return null;
      return { body: Buffer.from(await result.Body.transformToByteArray()), etag: result.ETag };
    },
    async head(key) {
      const result = await send(new HeadObjectCommand({ Bucket: bucket, Key: key }), true);
      return result && { size: result.ContentLength, sha256: result.Metadata?.sha256, etag: result.ETag };
    },
    async put(key, body, { type, cacheControl, etag, create = false, sha256 } = {}) {
      return send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: type,
          CacheControl: cacheControl,
          ContentMD5: createHash('md5').update(body).digest('base64'),
          ...(sha256 ? { Metadata: { sha256 } } : {}),
          ...(etag ? { IfMatch: etag } : {}),
          ...(create ? { IfNoneMatch: '*' } : {}),
        }),
      );
    },
    async list(prefix) {
      const entries = [];
      let token;
      do {
        const page = await send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
        for (const entry of page.Contents ?? [])
          entries.push({
            key: entry.Key,
            size: entry.Size,
            modified: entry.LastModified.toISOString(),
            etag: entry.ETag,
          });
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return entries;
    },
    async delete(key) {
      return send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
    close() {
      client.destroy();
    },
  };
}
