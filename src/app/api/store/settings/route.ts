import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
};

function toNonNegativeNumber(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function mapStoreSettings(data: Record<string, any>) {
  return {
    id: data.id,
    storeName: data.store_name,
    tagline: data.tagline,
    isOpen: Boolean(data.is_open),
    openingTime: data.opening_time,
    closingTime: data.closing_time,
    estimatedPrepMinutes: toNonNegativeNumber(data.estimated_prep_minutes, 20),
    deliveryFee: toNonNegativeNumber(data.delivery_fee, 0),
    freeDeliveryThreshold: toNonNegativeNumber(data.free_delivery_threshold, 0),
    minOrderValue: toNonNegativeNumber(data.min_order_value, 0),
    serviceableAreas: Array.isArray(data.serviceable_areas) ? data.serviceable_areas : [],
    businessPhone: data.business_phone,
    whatsappNumber: data.whatsapp_number,
    kitchenAddress: data.kitchen_address,
    enableCod: Boolean(data.enable_cod),
    enableUpi: Boolean(data.enable_upi),
    upiId: data.upi_id,
    enableOnlinePayment: Boolean(data.enable_online_payment),
    announcement: data.announcement || "",
    updatedAt: data.updated_at,
  };
}

export async function GET() {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("store_settings")
      .select("*")
      .eq("id", "store-main")
      .maybeSingle();

    if (error || !data) {
      console.error("Store settings GET error:", error?.message);
      return NextResponse.json(
        {
          id: "store-main",
          storeName: "The Sprouts Spot",
          tagline: "Eat Healthy, Live Happy",
          isOpen: true,
          openingTime: "08:30",
          closingTime: "22:00",
          estimatedPrepMinutes: 20,
          deliveryFee: 30,
          freeDeliveryThreshold: 299,
          minOrderValue: 99,
          serviceableAreas: [
            "Maheshwari Mohalla",
            "Near Lakhara Gali",
            "Station Road",
            "Mandi Road",
            "Jawahar Nagar",
            "Adarsh Nagar",
            "Kailash Nagar",
            "Bus Stand Area",
          ],
          businessPhone: "+91 7878794401",
          whatsappNumber: "917878794401",
          kitchenAddress: "Maheshwari Mohalla, Near Lakhara Gali, Nimbahera, Rajasthan, India.",
          enableCod: true,
          enableUpi: true,
          upiId: "sproutsspot@okaxis",
          enableOnlinePayment: true,
          announcement: "",
          updatedAt: new Date().toISOString(),
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(mapStoreSettings(data), { headers: NO_STORE_HEADERS });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error fetching store settings";
    return NextResponse.json({ error: msg }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function PUT(req: Request) {
  const session = await getSession();
  if (!session || session.role !== "admin") {
    return NextResponse.json({ error: "Unauthorized. Admin role required." }, { status: 403 });
  }

  try {
    const body = await req.json();
    const supabase = await createClient();

    const updatePayload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (body.storeName !== undefined) updatePayload.store_name = String(body.storeName).trim();
    if (body.tagline !== undefined) updatePayload.tagline = String(body.tagline).trim();
    if (body.isOpen !== undefined) updatePayload.is_open = Boolean(body.isOpen);
    if (body.openingTime !== undefined) updatePayload.opening_time = String(body.openingTime).trim();
    if (body.closingTime !== undefined) updatePayload.closing_time = String(body.closingTime).trim();

    if (body.estimatedPrepMinutes !== undefined) {
      const val = Number(body.estimatedPrepMinutes);
      if (!Number.isFinite(val) || val < 1) {
        return NextResponse.json({ error: "Estimated prep time must be at least 1 minute." }, { status: 400 });
      }
      updatePayload.estimated_prep_minutes = Math.round(val);
    }

    if (body.deliveryFee !== undefined) {
      const val = Number(body.deliveryFee);
      if (!Number.isFinite(val) || val < 0) {
        return NextResponse.json({ error: "Delivery fee must be 0 or greater." }, { status: 400 });
      }
      updatePayload.delivery_fee = val;
    }

    if (body.freeDeliveryThreshold !== undefined) {
      const val = Number(body.freeDeliveryThreshold);
      if (!Number.isFinite(val) || val < 0) {
        return NextResponse.json({ error: "Free delivery threshold must be 0 or greater." }, { status: 400 });
      }
      updatePayload.free_delivery_threshold = val;
    }

    if (body.minOrderValue !== undefined) {
      const val = Number(body.minOrderValue);
      if (!Number.isFinite(val) || val < 0) {
        return NextResponse.json({ error: "Minimum order value must be 0 or greater." }, { status: 400 });
      }
      updatePayload.min_order_value = val;
    }

    if (body.serviceableAreas !== undefined) {
      updatePayload.serviceable_areas = Array.isArray(body.serviceableAreas)
        ? body.serviceableAreas
        : [];
    }
    if (body.businessPhone !== undefined) updatePayload.business_phone = String(body.businessPhone).trim();
    if (body.whatsappNumber !== undefined) updatePayload.whatsapp_number = String(body.whatsappNumber).trim();
    if (body.kitchenAddress !== undefined) updatePayload.kitchen_address = String(body.kitchenAddress).trim();
    if (body.enableCod !== undefined) updatePayload.enable_cod = Boolean(body.enableCod);
    if (body.enableUpi !== undefined) updatePayload.enable_upi = Boolean(body.enableUpi);
    if (body.upiId !== undefined) updatePayload.upi_id = String(body.upiId).trim();
    if (body.enableOnlinePayment !== undefined) updatePayload.enable_online_payment = Boolean(body.enableOnlinePayment);
    if (body.announcement !== undefined) updatePayload.announcement = String(body.announcement).trim();

    const { data, error } = await supabase
      .from("store_settings")
      .update(updatePayload)
      .eq("id", "store-main")
      .select()
      .single();

    if (error || !data) {
      console.error("Store settings update error:", error?.message);
      return NextResponse.json(
        { error: error?.message || "Failed to update settings" },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        settings: mapStoreSettings(data),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error updating settings";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
