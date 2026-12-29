import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  validateUsername,
  validateEmail,
  validateIndianMobile,
  validatePassword,
} from "@/lib/validation";
import { checkRateLimit } from "@/lib/rate-limit";

export async function POST(req: Request) {
  try {
    // 1. IP rate limiting: max 5 registrations per minute per IP
    const ip = req.headers.get("x-forwarded-for") || "unknown-ip";
    const rateCheck = checkRateLimit(`reg_${ip}`, 5, 60 * 1000);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: `Too many registration attempts. Please try again in ${rateCheck.resetInSeconds} seconds.` },
        { status: 429 }
      );
    }

    const body = await req.json();
    const { name, username, email, phone, password, termsAccepted, privacyAccepted } = body;

    // 2. Validate mandatory fields
    if (!name || !name.trim()) {
      return NextResponse.json({ error: "Full Name is required.", field: "name" }, { status: 400 });
    }

    const uVal = validateUsername(username);
    if (!uVal.valid) {
      return NextResponse.json({ error: uVal.error, field: "username" }, { status: 400 });
    }

    const rawEmail = typeof email === "string" ? email.trim() : "";
    let normalizedEmail: string | null = null;
    if (rawEmail) {
      const eVal = validateEmail(rawEmail);
      if (!eVal.valid) {
        return NextResponse.json({ error: eVal.error, field: "email" }, { status: 400 });
      }
      normalizedEmail = rawEmail.toLowerCase();
    }

    const pVal = validateIndianMobile(phone);
    if (!pVal.valid) {
      return NextResponse.json({ error: pVal.error, field: "phone" }, { status: 400 });
    }

    const passVal = validatePassword(password);
    if (!passVal.valid) {
      return NextResponse.json({ error: passVal.error, field: "password" }, { status: 400 });
    }

    if (!termsAccepted) {
      return NextResponse.json(
        { error: "You must accept the Terms & Conditions to register.", field: "terms" },
        { status: 400 }
      );
    }

    if (!privacyAccepted) {
      return NextResponse.json(
        { error: "You must accept the Privacy Policy to register.", field: "privacy" },
        { status: 400 }
      );
    }

    const normalizedUsername = username.trim().toLowerCase();
    const normalizedPhone = pVal.normalized!;
    const authPhoneE164 = normalizedPhone.replace(/\s+/g, ""); // e.g. +919823456789

    const supabaseAdmin = createAdminClient();

    // 3. Check for existing username in profiles
    const { data: existingUser } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("username", normalizedUsername)
      .maybeSingle();

    if (existingUser) {
      return NextResponse.json(
        { error: "This username is already taken. Please choose another.", field: "username" },
        { status: 409 }
      );
    }

    // 4. Check for existing email ONLY if email was provided
    if (normalizedEmail) {
      const { data: existingEmail } = await supabaseAdmin
        .from("profiles")
        .select("id")
        .eq("email", normalizedEmail)
        .maybeSingle();

      if (existingEmail) {
        return NextResponse.json(
          { error: "An account with this email address already exists.", field: "email" },
          { status: 409 }
        );
      }
    } else {
      // Without email, ensure mobile number is unique for Auth identity
      const { data: existingPhone } = await supabaseAdmin
        .from("profiles")
        .select("id")
        .eq("phone", normalizedPhone)
        .maybeSingle();

      if (existingPhone) {
        return NextResponse.json(
          { error: "An account with this mobile number already exists.", field: "phone" },
          { status: 409 }
        );
      }
    }

    // 5. Create Supabase Auth User without OTP and without inventing fake email identities.
    //    - If email is provided: use email identity.
    //    - If email is omitted: use validated Indian mobile number (E.164) as phone identity.
    const createUserPayload = normalizedEmail
      ? {
          email: normalizedEmail,
          password,
          email_confirm: true,
          user_metadata: {
            name: name.trim(),
            username: normalizedUsername,
            phone: normalizedPhone,
            email_ownership_verified: false,
            phone_ownership_verified: false,
          },
          app_metadata: {
            role: "customer",
          },
        }
      : {
          phone: authPhoneE164,
          password,
          phone_confirm: true,
          user_metadata: {
            name: name.trim(),
            username: normalizedUsername,
            phone: normalizedPhone,
            email_ownership_verified: false,
            phone_ownership_verified: false,
          },
          app_metadata: {
            role: "customer",
          },
        };

    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser(createUserPayload);

    if (authError || !authData.user) {
      console.error("Auth creation error:", authError?.message);
      if (!normalizedEmail && /phone/i.test(authError?.message || "")) {
        return NextResponse.json(
          {
            error:
              "Phone-based signup without an email requires the Phone auth provider to be enabled in Supabase Authentication settings.",
            field: "email",
          },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { error: authError?.message || "Failed to create authentication user." },
        { status: 400 }
      );
    }

    const userId = authData.user.id;

    // 6. Create associated profile in profiles table (email stored as NULL when omitted)
    const { error: profileError } = await supabaseAdmin.from("profiles").insert({
      id: userId,
      username: normalizedUsername,
      name: name.trim(),
      email: normalizedEmail,
      phone: normalizedPhone,
      role: "customer",
      is_active: true,
    });

    if (profileError) {
      console.error("Profile insertion error:", profileError.message);
      // Clean up orphaned auth user on profile creation failure
      await supabaseAdmin.auth.admin.deleteUser(userId);
      if (profileError.code === "23505") {
        return NextResponse.json(
          { error: "An account with this username, email, or mobile number already exists." },
          { status: 409 }
        );
      }
      if (profileError.code === "23502" && !normalizedEmail) {
        return NextResponse.json(
          {
            error:
              "Database migration required to allow optional email. Please run supabase-email-optional-migration.sql in Supabase SQL Editor.",
            field: "email",
          },
          { status: 500 }
        );
      }
      return NextResponse.json(
        { error: "Failed to create customer profile. Please try again." },
        { status: 500 }
      );
    }

    // 7. Log user in immediately on server to set session cookies
    const supabase = await createClient();
    const { data: loginData, error: loginError } = normalizedEmail
      ? await supabase.auth.signInWithPassword({ email: normalizedEmail, password })
      : await supabase.auth.signInWithPassword({ phone: authPhoneE164, password });

    if (loginError || !loginData?.session) {
      console.error("Post-registration login error:", loginError?.message);
      return NextResponse.json(
        {
          success: true,
          sessionCreated: false,
          message: "Account created successfully. Please sign in to continue.",
          user: {
            id: userId,
            username: normalizedUsername,
            name: name.trim(),
            email: normalizedEmail,
            phone: normalizedPhone,
            role: "customer",
          },
        },
        { status: 201 }
      );
    }

    return NextResponse.json({
      success: true,
      sessionCreated: true,
      user: {
        id: userId,
        username: normalizedUsername,
        name: name.trim(),
        email: normalizedEmail,
        phone: normalizedPhone,
        role: "customer",
      },
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : "Internal server error";
    console.error("Registration endpoint exception:", err);
    return NextResponse.json({ error: errorMsg }, { status: 500 });
  }
}
