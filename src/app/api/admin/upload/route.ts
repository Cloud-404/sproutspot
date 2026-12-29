import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";

const BUCKET_NAME = "product-images";
const MAX_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/jpg"]);
const SAFE_STORAGE_PATH = /^products\/[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/;

function detectImageFormat(buffer: Buffer): { extension: "jpg" | "png" | "webp"; contentType: string } | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { extension: "jpg", contentType: "image/jpeg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { extension: "png", contentType: "image/png" };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { extension: "webp", contentType: "image/webp" };
  }

  return null;
}

export async function POST(req: Request) {
  try {
    // 1. Strict server-side admin verification (getSession also verifies profile.is_active)
    const session = await getSession();
    if (!session || !session.userId || session.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized. Admin role required." }, { status: 403 });
    }

    const formData = await req.formData();
    const file = formData.get("file") as File | null;

    if (!file || typeof file.arrayBuffer !== "function") {
      return NextResponse.json({ error: "No image file provided." }, { status: 400 });
    }

    // 2. Reject empty or oversized files (Max 5 MB)
    if (file.size === 0) {
      return NextResponse.json({ error: "Uploaded file is empty." }, { status: 400 });
    }

    if (file.size > MAX_SIZE_BYTES) {
      return NextResponse.json(
        {
          error: `Image file is too large (${(file.size / (1024 * 1024)).toFixed(1)}MB). Maximum allowed size is 5MB.`,
        },
        { status: 400 }
      );
    }

    // 3. Reject clearly disallowed declared MIME types (e.g. SVG, HTML, executables)
    if (file.type && !ALLOWED_MIME_TYPES.has(file.type.toLowerCase())) {
      return NextResponse.json(
        { error: "Invalid image format. Only JPG, PNG, and WebP images are allowed." },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());

    // 4. Authoritative magic-byte content validation (never trust filename or browser MIME type alone)
    const detected = detectImageFormat(buffer);
    if (!detected) {
      return NextResponse.json(
        { error: "File content is not a valid JPG, PNG, or WebP image." },
        { status: 400 }
      );
    }

    // 5. Generate safe, unique storage path (never incorporates user-supplied filename)
    const fileName = `products/${Date.now()}-${crypto.randomUUID()}.${detected.extension}`;

    const supabaseAdmin = createAdminClient();
    const { data, error } = await supabaseAdmin.storage
      .from(BUCKET_NAME)
      .upload(fileName, buffer, {
        contentType: detected.contentType,
        cacheControl: "3600",
        upsert: false,
      });

    if (error || !data) {
      console.error("Supabase storage upload error:", error?.message);
      return NextResponse.json(
        { error: error?.message || "Failed to upload image to Supabase Storage." },
        { status: 500 }
      );
    }

    const {
      data: { publicUrl },
    } = supabaseAdmin.storage.from(BUCKET_NAME).getPublicUrl(fileName);

    return NextResponse.json({
      success: true,
      url: publicUrl,
      path: fileName,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error uploading image";
    console.error("Upload route exception:", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    // 1. Strict server-side admin verification
    const session = await getSession();
    if (!session || !session.userId || session.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized. Admin role required." }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const objectPath = (searchParams.get("path") || "").trim();

    // 2. Strict path allowlist (prevents path traversal or deleting outside products/)
    if (!SAFE_STORAGE_PATH.test(objectPath)) {
      return NextResponse.json({ error: "Invalid storage image path." }, { status: 400 });
    }

    const supabaseAdmin = createAdminClient();

    // 3. Preserve images still referenced by any product
    const { data: refs, error: refErr } = await supabaseAdmin
      .from("products")
      .select("id")
      .ilike("image_url", `%${objectPath}%`)
      .limit(1);

    if (refErr) {
      return NextResponse.json({ error: "Unable to verify image references." }, { status: 500 });
    }

    if (refs && refs.length > 0) {
      return NextResponse.json(
        { error: "Cannot delete image while it is still referenced by a menu item." },
        { status: 409 }
      );
    }

    const { error } = await supabaseAdmin.storage.from(BUCKET_NAME).remove([objectPath]);
    if (error) {
      console.error("Supabase storage delete error:", error.message);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, deletedPath: objectPath });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error deleting image";
    console.error("Storage delete exception:", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
