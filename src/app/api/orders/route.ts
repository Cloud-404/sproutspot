import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { OrderItem, PaymentMethod } from "@/lib/types";
import {
  ALLOWED_PAYMENT_METHODS,
  fromPaise,
  mapOrderRow,
  toPaise,
} from "@/lib/order-security";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_ORDER_NUMBER = /^[A-Z0-9-]{3,40}$/;
const SAFE_IDEMPOTENCY_KEY = /^[a-zA-Z0-9_-]{8,128}$/;

export async function GET(req: Request) {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json(
        { error: "Authentication required. Please sign in to view orders." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const statusFilter = searchParams.get("status");
    const orderNumber = searchParams.get("orderNumber");

    const adminClient = createAdminClient();
    let query = adminClient
      .from("orders")
      .select("*")
      .order("created_at", { ascending: false });

    // Strict server-side ownership filtering by verified session role
    if (session.role === "customer") {
      query = query.eq("customer_id", session.userId);
    } else if (session.role === "delivery") {
      query = query.eq("assigned_delivery_partner_id", session.userId);
    } else if (session.role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (orderNumber) {
      const cleaned = orderNumber.trim().toUpperCase();
      if (!SAFE_ORDER_NUMBER.test(cleaned)) {
        return NextResponse.json([]);
      }
      query = query.eq("order_number", cleaned);
    }

    if (statusFilter && statusFilter !== "ALL") {
      query = query.eq("order_status", statusFilter);
    }

    const { data, error } = await query;
    if (error) {
      console.error("Error fetching orders:", error.message);
      return NextResponse.json({ error: "Failed to retrieve orders." }, { status: 500 });
    }

    const forDeliveryPartner = session.role === "delivery";
    return NextResponse.json((data || []).map((o) => mapOrderRow(o, { forDeliveryPartner })));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error fetching orders";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    // 1. STRICT AUTHENTICATION CHECK — Guests cannot create orders
    const session = await getSession();
    if (!session || !session.userId || !UUID_REGEX.test(session.userId)) {
      return NextResponse.json(
        { error: "Please log in or create an account to place an order." },
        { status: 401 }
      );
    }

    const body = await req.json();

    // Never trust client-supplied customerId, prices, totals, or paymentStatus
    const {
      customerName,
      customerPhone,
      customerEmail,
      addressId,
      deliveryAddress,
      cartItems,
      couponCode,
      paymentMethod = "COD",
      idempotencyKey: bodyIdempotencyKey,
    } = body;

    // 2. Duplicate Order Prevention (Idempotency Key)
    const rawKey = req.headers.get("x-idempotency-key") || bodyIdempotencyKey || "";
    const idempotencyKey =
      typeof rawKey === "string" && SAFE_IDEMPOTENCY_KEY.test(rawKey.trim())
        ? rawKey.trim()
        : null;

    const adminClient = createAdminClient();

    if (idempotencyKey) {
      const { data: existingOrder, error: idemErr } = await adminClient
        .from("orders")
        .select("*")
        .eq("idempotency_key", idempotencyKey)
        .eq("customer_id", session.userId)
        .maybeSingle();

      // If idempotency_key column doesn't exist yet (42703), continue safely without failing
      if (!idemErr && existingOrder) {
        return NextResponse.json({
          success: true,
          duplicate: true,
          order: mapOrderRow(existingOrder),
        });
      }
    }

    // 3. Validate paymentMethod against allowlist
    if (!ALLOWED_PAYMENT_METHODS.includes(paymentMethod as PaymentMethod)) {
      return NextResponse.json(
        { error: "Invalid payment method selected." },
        { status: 400 }
      );
    }

    // 4. Verify saved address ownership if addressId is provided
    let resolvedAddress: {
      houseFlat: string;
      landmark: string;
      areaLocality: string;
      city: string;
      instructions: string;
    } | null = null;

    if (addressId && typeof addressId === "string" && addressId !== "custom") {
      if (!UUID_REGEX.test(addressId)) {
        return NextResponse.json({ error: "Invalid saved address ID." }, { status: 400 });
      }
      const { data: savedAddr, error: addrErr } = await adminClient
        .from("customer_addresses")
        .select("house_flat, landmark, area_locality, city, instructions, user_id")
        .eq("id", addressId)
        .eq("user_id", session.userId)
        .maybeSingle();

      if (addrErr || !savedAddr) {
        return NextResponse.json(
          { error: "Selected delivery address was not found for your account." },
          { status: 403 }
        );
      }

      resolvedAddress = {
        houseFlat: savedAddr.house_flat,
        landmark: savedAddr.landmark || "",
        areaLocality: savedAddr.area_locality,
        city: savedAddr.city || "Nimbahera",
        instructions:
          typeof deliveryAddress?.instructions === "string"
            ? deliveryAddress.instructions.trim()
            : savedAddr.instructions || "",
      };
    } else {
      if (
        !deliveryAddress ||
        typeof deliveryAddress !== "object" ||
        typeof deliveryAddress.houseFlat !== "string" ||
        !deliveryAddress.houseFlat.trim() ||
        typeof deliveryAddress.areaLocality !== "string" ||
        !deliveryAddress.areaLocality.trim()
      ) {
        return NextResponse.json(
          { error: "Complete house/flat number and area/locality are required." },
          { status: 400 }
        );
      }

      resolvedAddress = {
        houseFlat: deliveryAddress.houseFlat.trim(),
        landmark:
          typeof deliveryAddress.landmark === "string" ? deliveryAddress.landmark.trim() : "",
        areaLocality: deliveryAddress.areaLocality.trim(),
        city:
          typeof deliveryAddress.city === "string" && deliveryAddress.city.trim()
            ? deliveryAddress.city.trim()
            : "Nimbahera",
        instructions:
          typeof deliveryAddress.instructions === "string"
            ? deliveryAddress.instructions.trim()
            : "",
      };
    }

    // 5. Validate contact fields
    if (
      typeof customerName !== "string" ||
      !customerName.trim() ||
      typeof customerPhone !== "string" ||
      !customerPhone.trim()
    ) {
      return NextResponse.json(
        { error: "Customer name and phone number are required." },
        { status: 400 }
      );
    }

    if (!cartItems || !Array.isArray(cartItems) || cartItems.length === 0) {
      return NextResponse.json(
        { error: "Cannot place order with an empty cart." },
        { status: 400 }
      );
    }

    // 6. Fetch store settings
    const { data: storeSettings, error: sErr } = await adminClient
      .from("store_settings")
      .select("*")
      .eq("id", "store-main")
      .maybeSingle();

    if (sErr) {
      console.error("Store settings error:", sErr.message);
    }

    const parseSettingNum = (val: unknown, fallback: number) => {
      if (val === null || val === undefined || val === "") return fallback;
      const num = Number(val);
      return Number.isFinite(num) && num >= 0 ? num : fallback;
    };

    const settings = {
      isOpen: storeSettings?.is_open ?? true,
      minOrderValuePaise: toPaise(parseSettingNum(storeSettings?.min_order_value, 99)),
      deliveryFeePaise: toPaise(parseSettingNum(storeSettings?.delivery_fee, 30)),
      freeDeliveryThresholdPaise: toPaise(parseSettingNum(storeSettings?.free_delivery_threshold, 299)),
      estimatedPrepMinutes: parseSettingNum(storeSettings?.estimated_prep_minutes, 20),
    };

    if (!settings.isOpen) {
      return NextResponse.json(
        {
          error:
            "The Sprouts Spot kitchen is currently closed for new orders. Please check back during operating hours.",
        },
        { status: 400 }
      );
    }

    // 7. Fetch products from Supabase to validate availability & calculate in integer paise
    const productIds = cartItems.map((ci: any) => String(ci?.productId || "")).filter(Boolean);
    if (productIds.length === 0) {
      return NextResponse.json({ error: "Invalid cart items." }, { status: 400 });
    }

    const { data: dbProducts, error: pErr } = await adminClient
      .from("products")
      .select("*")
      .in("id", productIds);

    if (pErr) {
      return NextResponse.json({ error: "Error verifying menu items." }, { status: 500 });
    }

    const productsMap = new Map((dbProducts || []).map((p) => [p.id, p]));

    let subtotalPaise = 0;
    const validatedItems: OrderItem[] = [];

    for (const item of cartItems) {
      const dbProduct = productsMap.get(item?.productId);
      if (!dbProduct) {
        return NextResponse.json(
          { error: `Item "${item?.name || item?.productId}" is no longer available.` },
          { status: 400 }
        );
      }

      if (!dbProduct.is_available) {
        return NextResponse.json(
          { error: `"${dbProduct.name}" is currently sold out.` },
          { status: 400 }
        );
      }

      let unitPricePaise = toPaise(Number(dbProduct.price));

      // Handle variant pricing in paise
      if (item.customization?.variant?.id) {
        const productVariants = Array.isArray(dbProduct.variants) ? dbProduct.variants : [];
        const variant = productVariants.find(
          (v: any) => v.id === item.customization.variant.id
        );
        if (!variant || variant.price === undefined) {
          return NextResponse.json(
            { error: `Selected option for "${dbProduct.name}" is invalid.` },
            { status: 400 }
          );
        }
        unitPricePaise = toPaise(Number(variant.price));
      }

      // Handle addons pricing in paise
      let addonsCostPaise = 0;
      if (item.customization?.addons && Array.isArray(item.customization.addons)) {
        const productAddons = Array.isArray(dbProduct.addons) ? dbProduct.addons : [];
        for (const addon of item.customization.addons) {
          const dbAddon = productAddons.find((a: any) => a.id === addon?.id);
          if (!dbAddon || dbAddon.price === undefined) {
            return NextResponse.json(
              { error: `Selected add-on for "${dbProduct.name}" is invalid.` },
              { status: 400 }
            );
          }
          addonsCostPaise += toPaise(Number(dbAddon.price));
        }
      }

      const parsedQty = Number(item.quantity);
      if (!Number.isFinite(parsedQty) || parsedQty < 1 || parsedQty > 50) {
        return NextResponse.json(
          { error: `Invalid quantity for "${dbProduct.name}".` },
          { status: 400 }
        );
      }
      const quantity = Math.floor(parsedQty);
      const totalItemUnitPaise = unitPricePaise + addonsCostPaise;
      const lineTotalPaise = totalItemUnitPaise * quantity;

      subtotalPaise += lineTotalPaise;

      validatedItems.push({
        id: `item-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
        productId: dbProduct.id,
        name: dbProduct.name,
        unitPrice: fromPaise(totalItemUnitPaise),
        quantity,
        totalPrice: fromPaise(lineTotalPaise),
        imageUrl: dbProduct.image_url,
        customization: item.customization,
      });
    }

    // 8. Check minimum order value
    if (subtotalPaise < settings.minOrderValuePaise) {
      return NextResponse.json(
        {
          error: `Minimum order value for delivery is ₹${fromPaise(settings.minOrderValuePaise)}. Your subtotal is ₹${fromPaise(subtotalPaise)}.`,
        },
        { status: 400 }
      );
    }

    // 9. Delivery fee calculation (server-side integer paise; 0 is a valid configured fee)
    const deliveryFeePaise =
      settings.deliveryFeePaise === 0 ||
      (settings.freeDeliveryThresholdPaise > 0 && subtotalPaise >= settings.freeDeliveryThresholdPaise)
        ? 0
        : settings.deliveryFeePaise;

    // 10. Strict coupon validation (server-side integer paise)
    let discountPaise = 0;
    let appliedCoupon = "";
    let couponIdToIncrement: string | null = null;
    let couponPrevUsage = 0;

    if (couponCode !== undefined && couponCode !== null && String(couponCode).trim() !== "") {
      const cleanCoupon = String(couponCode).trim().toUpperCase();
      const { data: coupon, error: cErr } = await adminClient
        .from("coupons")
        .select("*")
        .eq("code", cleanCoupon)
        .eq("is_active", true)
        .maybeSingle();

      if (cErr || !coupon) {
        return NextResponse.json(
          { error: `Coupon "${cleanCoupon}" is invalid or no longer active.` },
          { status: 400 }
        );
      }

      if (new Date(coupon.valid_until) < new Date()) {
        return NextResponse.json(
          { error: `Coupon "${cleanCoupon}" has expired.` },
          { status: 400 }
        );
      }

      const minOrderPaise = toPaise(Number(coupon.min_order_value || 0));
      if (subtotalPaise < minOrderPaise) {
        return NextResponse.json(
          {
            error: `Coupon "${cleanCoupon}" requires a minimum order of ₹${fromPaise(minOrderPaise)}.`,
          },
          { status: 400 }
        );
      }

      if (coupon.discount_type === "PERCENTAGE") {
        let discPaise = Math.round((subtotalPaise * Number(coupon.discount_value)) / 100);
        if (coupon.max_discount !== null && coupon.max_discount !== undefined) {
          const maxDiscPaise = toPaise(Number(coupon.max_discount));
          if (discPaise > maxDiscPaise) discPaise = maxDiscPaise;
        }
        discountPaise = Math.round(discPaise / 100) * 100; // round to nearest ₹1
      } else {
        discountPaise = toPaise(Number(coupon.discount_value));
      }

      discountPaise = Math.min(discountPaise, subtotalPaise);
      appliedCoupon = cleanCoupon;
      couponIdToIncrement = coupon.id;
      couponPrevUsage = coupon.usage_count || 0;
    }

    const totalPaise = Math.max(0, subtotalPaise + deliveryFeePaise - discountPaise);

    // No online payment gateway is integrated yet: all new orders start PENDING.
    const paymentStatus = "PENDING";

    const orderNumber = `TSS-${Math.floor(100000 + Math.random() * 900000)}`;
    const orderId = `order-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const now = new Date().toISOString();

    const orderRow: Record<string, unknown> = {
      id: orderId,
      order_number: orderNumber,
      customer_id: session.userId,
      customer_name: customerName.trim(),
      customer_phone: customerPhone.trim(),
      customer_email:
        typeof customerEmail === "string" && customerEmail.trim()
          ? customerEmail.trim()
          : session.email || "",
      delivery_address: resolvedAddress,
      items: validatedItems,
      subtotal: fromPaise(subtotalPaise),
      delivery_fee: fromPaise(deliveryFeePaise),
      discount: fromPaise(discountPaise),
      coupon_code: appliedCoupon || null,
      total: fromPaise(totalPaise),
      payment_method: paymentMethod,
      payment_status: paymentStatus,
      order_status: "PLACED",
      estimated_delivery_time: `~${settings.estimatedPrepMinutes + 15} mins`,
      created_at: now,
      updated_at: now,
    };

    if (idempotencyKey) {
      orderRow.idempotency_key = idempotencyKey;
    }

    // 11. Try insert (gracefully omit idempotency_key if DB migration hasn't been run yet)
    let savedOrder: Record<string, any> | null = null;
    let insertErr: { code?: string; message: string } | null = null;

    const firstAttempt = await adminClient
      .from("orders")
      .insert(orderRow)
      .select()
      .single();

    if (firstAttempt.error && idempotencyKey && firstAttempt.error.code === "42703") {
      delete orderRow.idempotency_key;
      const retryAttempt = await adminClient
        .from("orders")
        .insert(orderRow)
        .select()
        .single();
      savedOrder = retryAttempt.data;
      insertErr = retryAttempt.error;
    } else if (firstAttempt.error && idempotencyKey && firstAttempt.error.code === "23505") {
      // Unique constraint race on idempotency_key -> return the existing order
      const { data: dup } = await adminClient
        .from("orders")
        .select("*")
        .eq("idempotency_key", idempotencyKey)
        .eq("customer_id", session.userId)
        .maybeSingle();
      if (dup) {
        return NextResponse.json({
          success: true,
          duplicate: true,
          order: mapOrderRow(dup),
        });
      }
      insertErr = firstAttempt.error;
    } else {
      savedOrder = firstAttempt.data;
      insertErr = firstAttempt.error;
    }

    if (insertErr || !savedOrder) {
      console.error("Error inserting order into Supabase:", insertErr?.message);
      return NextResponse.json({ error: "Failed to create order." }, { status: 500 });
    }

    // 12. Increment coupon usage atomically via conditional update (best-effort)
    if (couponIdToIncrement) {
      await adminClient
        .from("coupons")
        .update({ usage_count: couponPrevUsage + 1 })
        .eq("id", couponIdToIncrement)
        .eq("usage_count", couponPrevUsage);
    }

    // 13. Insert normalized order_items snapshots
    const orderItemsRows = validatedItems.map((item) => ({
      order_id: orderId,
      product_id: item.productId,
      product_name: item.name,
      unit_price: item.unitPrice,
      quantity: item.quantity,
      total_price: item.totalPrice,
      customization: item.customization || {},
      image_url: item.imageUrl || null,
    }));

    const { error: itemsErr } = await adminClient.from("order_items").insert(orderItemsRows);
    if (itemsErr) {
      console.error("Error inserting order_items:", itemsErr.message);
    }

    // 14. Insert initial status history
    const { error: histErr } = await adminClient.from("order_status_history").insert({
      order_id: orderId,
      status: "PLACED",
      changed_by_user_id: session.userId,
      changed_by_name: session.name,
      note: "Order placed successfully by customer",
      created_at: now,
    });
    if (histErr) {
      console.error("Error inserting order_status_history:", histErr.message);
    }

    return NextResponse.json({
      success: true,
      order: mapOrderRow(savedOrder),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error creating order";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
