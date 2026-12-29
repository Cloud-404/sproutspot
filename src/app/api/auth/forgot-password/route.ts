import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { validateEmail } from "@/lib/validation";
import { checkRateLimit } from "@/lib/rate-limit";

const GENERIC_SUCCESS_MESSAGE =
  "If an account exists with that email address, a password reset link has been sent.";

export async function POST(req: Request) {
  try {
    const ip = req.headers.get("x-forwarded-for") || "unknown-ip";
    const body = await req.json().catch(() => ({}));
    const rawEmail = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";

    const emailCheck = validateEmail(rawEmail);
    if (!emailCheck.valid) {
      return NextResponse.json({ error: emailCheck.error }, { status: 400 });
    }

    // Rate limit reset requests: max 3 per 5 minutes per IP + email
    const rateCheck = checkRateLimit(`reset_${ip}_${rawEmail}`, 3, 5 * 60 * 1000);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        {
          error: `Too many reset requests. Please wait ${rateCheck.resetInSeconds} seconds before trying again.`,
        },
        { status: 429 }
      );
    }

    const baseUrl =
      process.env.NEXT_PUBLIC_APP_URL || "https://thesproutspotv1.vercel.app";
    const redirectTo = `${baseUrl.replace(/\/$/, "")}/login`;

    const supabase = await createClient();
    const { error } = await supabase.auth.resetPasswordForEmail(rawEmail, {
      redirectTo,
    });

    if (error) {
      // Log internally without exposing whether the account exists to the caller
      console.error("Password reset request error:", error.message);
    }

    return NextResponse.json({
      success: true,
      message: GENERIC_SUCCESS_MESSAGE,
    });
  } catch (err: unknown) {
    console.error("Forgot password exception:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({
      success: true,
      message: GENERIC_SUCCESS_MESSAGE,
    });
  }
}
