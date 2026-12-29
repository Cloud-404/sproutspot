import type { SupabaseClient } from "@supabase/supabase-js";
import type { OrderStatus, PaymentMethod, PaymentStatus } from "./types";

const SAFE_ORDER_IDENTIFIER = /^[a-zA-Z0-9_-]{3,80}$/;

export const ALLOWED_PAYMENT_METHODS: readonly PaymentMethod[] = ["COD", "UPI", "ONLINE"];
export const ALLOWED_PAYMENT_STATUSES: readonly PaymentStatus[] = ["PENDING", "PAID", "REFUNDED"];
export const ALLOWED_ORDER_STATUSES: readonly OrderStatus[] = [
  "PLACED",
  "CONFIRMED",
  "PREPARING",
  "READY_FOR_PICKUP",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
];

/**
 * Valid status transitions permitted for a delivery partner via PATCH /api/orders/[id].
 */
export const DELIVERY_ALLOWED_STATUS_TRANSITIONS: Partial<Record<OrderStatus, readonly OrderStatus[]>> = {
  CONFIRMED: ["OUT_FOR_DELIVERY"],
  PREPARING: ["OUT_FOR_DELIVERY"],
  READY_FOR_PICKUP: ["OUT_FOR_DELIVERY"],
  OUT_FOR_DELIVERY: ["DELIVERED"],
};

/**
 * Valid status transitions permitted for an admin via PATCH /api/orders/[id].
 * Prevents reversing terminal orders (DELIVERED, CANCELLED) or invalid jumps.
 */
export const ADMIN_ALLOWED_STATUS_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ["CONFIRMED", "PREPARING", "CANCELLED"],
  CONFIRMED: ["PREPARING", "READY_FOR_PICKUP", "CANCELLED"],
  PREPARING: ["READY_FOR_PICKUP", "OUT_FOR_DELIVERY", "CANCELLED"],
  READY_FOR_PICKUP: ["OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"],
  OUT_FOR_DELIVERY: ["DELIVERED", "CANCELLED"],
  DELIVERED: [],
  CANCELLED: [],
};

/**
 * Converts a rupee amount to integer paise to prevent floating-point rounding errors.
 */
export function toPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) return 0;
  return Math.round(rupees * 100);
}

/**
 * Converts integer paise back to rupees (rounded to 2 decimals).
 */
export function fromPaise(paise: number): number {
  return Math.round(paise) / 100;
}

/**
 * Validates that a redirect query parameter is a safe internal relative path.
 * Blocks open redirects such as "//evil.com", "https://evil.com", or "/\\evil.com".
 */
export function sanitizeRedirectPath(rawTarget: string | null | undefined, fallback = "/"): string {
  if (!rawTarget || typeof rawTarget !== "string") return fallback;
  const trimmed = rawTarget.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return fallback;
  }
  return trimmed;
}

/**
 * Safely looks up an order by its ID or order_number using parameterized `.eq()` queries
 * instead of string-interpolated PostgREST `.or()` filters.
 */
export async function findOrderByIdOrNumber(
  client: SupabaseClient,
  rawIdentifier: string
): Promise<{ data: Record<string, any> | null; error: { message: string } | null }> {
  const identifier = (rawIdentifier || "").trim();
  if (!identifier || !SAFE_ORDER_IDENTIFIER.test(identifier)) {
    return { data: null, error: null };
  }

  const byId = await client
    .from("orders")
    .select("*")
    .eq("id", identifier)
    .maybeSingle();

  if (byId.error) {
    return { data: null, error: byId.error };
  }
  if (byId.data) {
    return { data: byId.data, error: null };
  }

  const byNumber = await client
    .from("orders")
    .select("*")
    .eq("order_number", identifier.toUpperCase())
    .maybeSingle();

  return { data: byNumber.data, error: byNumber.error };
}

/**
 * Maps a database `orders` row to the camelCase API response shape.
 * When `forDeliveryPartner` is true, strips non-essential customer/admin fields
 * (`customerEmail`, `internalNotes`).
 */
export function mapOrderRow(
  o: Record<string, any>,
  options?: { forDeliveryPartner?: boolean }
) {
  const forDeliveryPartner = Boolean(options?.forDeliveryPartner);

  return {
    id: o.id,
    orderNumber: o.order_number,
    customerId: o.customer_id || "",
    customerName: o.customer_name,
    customerPhone: o.customer_phone,
    ...(forDeliveryPartner ? {} : { customerEmail: o.customer_email || undefined }),
    deliveryAddress: o.delivery_address,
    items: Array.isArray(o.items) ? o.items : [],
    subtotal: Number(o.subtotal || 0),
    deliveryFee: Number(o.delivery_fee || 0),
    discount: Number(o.discount || 0),
    couponCode: o.coupon_code || undefined,
    total: Number(o.total || 0),
    paymentMethod: o.payment_method,
    paymentStatus: o.payment_status,
    orderStatus: o.order_status,
    assignedDeliveryPartnerId: o.assigned_delivery_partner_id || undefined,
    assignedDeliveryPartnerName: o.assigned_delivery_partner_name || undefined,
    assignedDeliveryPartnerPhone: o.assigned_delivery_partner_phone || undefined,
    cancellationReason: o.cancellation_reason || undefined,
    ...(forDeliveryPartner ? {} : { internalNotes: o.internal_notes || undefined }),
    estimatedDeliveryTime: o.estimated_delivery_time || undefined,
    createdAt: o.created_at,
    updatedAt: o.updated_at,
  };
}
