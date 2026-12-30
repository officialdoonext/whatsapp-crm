import crypto from "node:crypto";
import { getAdminStorage, getAdminStorageBucketName } from "./admin";

export interface StorageUploadOptions {
  cacheControl?: string;
  contentType?: string;
  upsert?: boolean;
}

function resolveObjectKey(bucket: string, objectPath: string): string {
  const cleanBucket = bucket.replace(/^\/+|\/+$/g, "");
  const cleanPath = objectPath.replace(/^\/+/, "");
  return `${cleanBucket}/${cleanPath}`;
}

export function buildFirebasePublicUrl(
  bucketName: string,
  objectKey: string,
  token?: string,
): string {
  const base = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(
    bucketName,
  )}/o/${encodeURIComponent(objectKey)}?alt=media`;
  return token ? `${base}&token=${encodeURIComponent(token)}` : base;
}

export async function uploadToFirebaseStorage(
  bucket: string,
  objectPath: string,
  bytes: Buffer | Uint8Array,
  options: StorageUploadOptions = {},
): Promise<{
  data: { path: string; fullPath: string; publicUrl: string } | null;
  error: { message: string } | null;
}> {
  try {
    const storageBucket = getAdminStorage().bucket(getAdminStorageBucketName());
    const key = resolveObjectKey(bucket, objectPath);
    const file = storageBucket.file(key);

    if (options.upsert === false) {
      const [exists] = await file.exists();
      if (exists) {
        return {
          data: null,
          error: { message: "The resource already exists" },
        };
      }
    }

    const token = crypto.randomUUID();
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);

    await file.save(buf, {
      resumable: false,
      metadata: {
        contentType: options.contentType || "application/octet-stream",
        cacheControl: options.cacheControl
          ? `public, max-age=${options.cacheControl}`
          : "public, max-age=3600",
        metadata: {
          firebaseStorageDownloadTokens: token,
        },
      },
    });

    const publicUrl = buildFirebasePublicUrl(
      storageBucket.name,
      key,
      token,
    );

    return {
      data: {
        path: objectPath,
        fullPath: key,
        publicUrl,
      },
      error: null,
    };
  } catch (err) {
    return {
      data: null,
      error: {
        message: err instanceof Error ? err.message : "Storage upload failed",
      },
    };
  }
}

export async function removeFromFirebaseStorage(
  bucket: string,
  paths: string[],
): Promise<{ data: Array<{ name: string }> | null; error: { message: string } | null }> {
  try {
    const storageBucket = getAdminStorage().bucket(getAdminStorageBucketName());
    const removed: Array<{ name: string }> = [];

    await Promise.all(
      paths.map(async (p) => {
        const key = resolveObjectKey(bucket, p);
        try {
          await storageBucket.file(key).delete({ ignoreNotFound: true });
          removed.push({ name: p });
        } catch {
          // ignore single missing item
        }
      }),
    );

    return { data: removed, error: null };
  } catch (err) {
    return {
      data: null,
      error: {
        message: err instanceof Error ? err.message : "Storage remove failed",
      },
    };
  }
}

export async function getFirebaseObjectPublicUrl(
  bucket: string,
  objectPath: string,
): Promise<string> {
  try {
    const storageBucket = getAdminStorage().bucket(getAdminStorageBucketName());
    const key = resolveObjectKey(bucket, objectPath);
    const file = storageBucket.file(key);
    const [metadata] = await file.getMetadata();
    const rawTokens = metadata?.metadata?.firebaseStorageDownloadTokens;
    const token =
      typeof rawTokens === "string" && rawTokens.length > 0
        ? rawTokens.split(",")[0].trim()
        : undefined;
    return buildFirebasePublicUrl(storageBucket.name, key, token);
  } catch {
    return buildFirebasePublicUrl(
      getAdminStorageBucketName(),
      resolveObjectKey(bucket, objectPath),
    );
  }
}
