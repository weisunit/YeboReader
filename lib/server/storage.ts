import {
  HeadBucketCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  ListPartsCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { Agent } from "node:https";
import { publicAddresses } from "./storage-profile";
import { type StorageConfig, PRESIGN_GET_TTL_S, PRESIGN_PUT_TTL_S } from "@/lib/server/env";

export function bookKey(bookId: string, filename: string): string {
  const ext = filename.includes(".") ? filename.slice(filename.lastIndexOf(".")).toLowerCase() : ".bin";
  return `books/${bookId}/book${ext}`;
}

export function coverKey(bookId: string, ext = "webp"): string {
  return `covers/${bookId}.${ext}`;
}

const publicAgent = new Agent({
  keepAlive: true,
  lookup(host, options, callback) {
    publicAddresses(host).then(
      (rows) => {
        if (options.all) callback(null, rows);
        else callback(null, rows[0].address, rows[0].family);
      },
      () => callback(new Error("存储地址不可用"), "", 4),
    );
  },
});
export function createStorage(cfg: StorageConfig & { pathStyle?: boolean }, custom = false) {
  const client = new S3Client({
    region: cfg.region,
    endpoint: cfg.endpoint,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    forcePathStyle: cfg.pathStyle ?? true,
    requestHandler: custom
      ? { httpsAgent: publicAgent, connectionTimeout: 8000, requestTimeout: 20000 }
      : undefined,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  async function check() {
    await client.send(new HeadBucketCommand({ Bucket: cfg.bucket }), {
      abortSignal: AbortSignal.timeout(10000),
    });
  }
  async function presignPut(key: string): Promise<string> {
    const cmd = new PutObjectCommand({ Bucket: cfg.bucket, Key: key });
    return getSignedUrl(client, cmd, { expiresIn: PRESIGN_PUT_TTL_S });
  }

  async function presignGet(key: string): Promise<string> {
    const cmd = new GetObjectCommand({ Bucket: cfg.bucket, Key: key });
    return getSignedUrl(client, cmd, { expiresIn: PRESIGN_GET_TTL_S });
  }

  async function putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    await client.send(
      new PutObjectCommand({ Bucket: cfg.bucket, Key: key, Body: body, ContentType: contentType }),
    );
  }

  async function objectExists(key: string): Promise<boolean> {
    try {
      await client.send(new HeadObjectCommand({ Bucket: cfg.bucket, Key: key }));
      return true;
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name === "NotFound" || name === "404") return false;
      throw err;
    }
  }

  async function deleteObjects(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const result = await client.send(
      new DeleteObjectsCommand({
        Bucket: cfg.bucket,
        Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
      }),
    );
    if (result.Errors?.length) throw new Error("object deletion failed");
  }

  function multipart(Key: string, UploadId: string) {
    return { Bucket: cfg.bucket, Key, UploadId };
  }

  async function beginUpload(Key: string) {
    const result = await client.send(new CreateMultipartUploadCommand({ Bucket: cfg.bucket, Key }));
    if (!result.UploadId) throw new Error("分片上传初始化失败");
    return result.UploadId;
  }

  async function abortUpload(key: string, id: string) {
    try {
      await client.send(new AbortMultipartUploadCommand(multipart(key, id)));
    } catch (err) {
      if (!(err instanceof Error && err.name === "NoSuchUpload")) throw err;
    }
  }

  async function uploadPartUrl(key: string, id: string, PartNumber: number) {
    const command = new UploadPartCommand({ ...multipart(key, id), PartNumber });
    return getSignedUrl(client, command, { expiresIn: PRESIGN_PUT_TTL_S });
  }

  async function uploadedParts(key: string, id: string) {
    // 2 GiB maximum, 256 parts at most. Some providers return shorter pages.
    const result = [];
    let marker: string | undefined;
    do {
      const page = await client.send(
        new ListPartsCommand({ ...multipart(key, id), PartNumberMarker: marker }),
      );
      result.push(...(page.Parts ?? []));
      marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
    } while (marker);
    return result;
  }

  async function finishUpload(key: string, id: string, Parts: { ETag: string; PartNumber: number }[]) {
    await client.send(
      new CompleteMultipartUploadCommand({ ...multipart(key, id), MultipartUpload: { Parts } }),
    );
  }

  return {
    check,
    presignGet,
    presignPut,
    putObject,
    objectExists,
    deleteObjects,
    beginUpload,
    abortUpload,
    uploadPartUrl,
    uploadedParts,
    finishUpload,
  };
}
