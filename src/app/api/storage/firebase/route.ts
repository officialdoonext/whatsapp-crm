import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  getFirebaseObjectPublicUrl,
  removeFromFirebaseStorage,
  uploadToFirebaseStorage,
} from "@/lib/firebase/storage";
import { getAdminStorage, getAdminStorageBucketName } from "@/lib/firebase/admin";

export const dynamic = "force-dynamic";

const ALLOWED_BUCKETS = new Set(["avatars", "chat-media", "flow-media", "media"]);

function isAllowedObjectPath(
  bucket: string,
  objectPath: string,
  userId: string,
  accountId: string,
): boolean {
  const clean = objectPath.replace(/^\/+/, "");
  if (clean.includes("..")) return false;
  if (bucket === "avatars") {
    return clean.startsWith(`${userId}/`) || clean.startsWith(`account-${accountId}/`);
  }
  return clean.startsWith(`account-${accountId}/`);
}

/**
 * GET /api/storage/firebase?bucket=...&path=... — streams or redirects to a
 * Firebase Storage object.
 */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const bucket = searchParams.get("bucket") || "";
    const objectPath = searchParams.get("path") || "";

    if (!ALLOWED_BUCKETS.has(bucket) || !objectPath || objectPath.includes("..")) {
      return NextResponse.json({ error: "Invalid storage location" }, { status: 400 });
    }

    const storageBucket = getAdminStorage().bucket(getAdminStorageBucketName());
    const key = `${bucket.replace(/^\/+|\/+$/g, "")}/${objectPath.replace(/^\/+/, "")}`;
    const file = storageBucket.file(key);

    const [exists] = await file.exists();
    if (!exists) {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }

    const url = await getFirebaseObjectPublicUrl(bucket, objectPath);
    if (url.includes("token=")) {
      return NextResponse.redirect(url, 302);
    }

    const [bytes] = await file.download();
    const [meta] = await file.getMetadata();
    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": meta.contentType || "application/octet-stream",
        "Cache-Control": "public, max-age=3600",
      },
    });
  } catch (err) {
    console.error("[GET /api/storage/firebase] Error:", err);
    return NextResponse.json({ error: "Failed to read file" }, { status: 500 });
  }
}

/**
 * POST /api/storage/firebase — authenticated upload to Firebase Storage.
 */
export async function POST(req: Request) {
  try {
    const fd = await req.formData();

    const bucket = String(fd.get("bucket") || "");
    const { userId, accountId } = await requireRole(
      bucket === "avatars" ? "viewer" : "agent",
    );
    const objectPath = String(fd.get("path") || "");
    const upsert = fd.get("upsert") !== "false";
    const cacheControl = fd.get("cacheControl")
      ? String(fd.get("cacheControl"))
      : undefined;
    const contentType = fd.get("contentType")
      ? String(fd.get("contentType"))
      : undefined;
    const file = fd.get("file") as Blob | null;

    if (!ALLOWED_BUCKETS.has(bucket) || !objectPath || !file) {
      return NextResponse.json(
        { error: "bucket, path, and file are required" },
        { status: 400 },
      );
    }

    if (!isAllowedObjectPath(bucket, objectPath, userId, accountId)) {
      return NextResponse.json(
        { error: "Forbidden storage path for this account" },
        { status: 403 },
      );
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const { data, error } = await uploadToFirebaseStorage(bucket, objectPath, bytes, {
      upsert,
      cacheControl,
      contentType: contentType || file.type || "application/octet-stream",
    });

    if (error || !data) {
      return NextResponse.json(
        { error: error?.message || "Upload failed" },
        { status: 500 },
      );
    }

    return NextResponse.json({
      path: data.path,
      publicUrl: data.publicUrl,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * DELETE /api/storage/firebase — authenticated removal from Firebase Storage.
 */
export async function DELETE(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      bucket?: string;
      paths?: string[];
    };

    const bucket = body.bucket || "";
    const { userId, accountId } = await requireRole(
      bucket === "avatars" ? "viewer" : "agent",
    );
    const paths = Array.isArray(body.paths) ? body.paths : [];

    if (!ALLOWED_BUCKETS.has(bucket) || paths.length === 0) {
      return NextResponse.json(
        { error: "Valid bucket and paths array required" },
        { status: 400 },
      );
    }

    for (const p of paths) {
      if (!isAllowedObjectPath(bucket, p, userId, accountId)) {
        return NextResponse.json(
          { error: "Forbidden storage path for this account" },
          { status: 403 },
        );
      }
    }

    const { data, error } = await removeFromFirebaseStorage(bucket, paths);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
