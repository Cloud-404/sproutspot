import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { OrderStatus, PaymentStatus } from "@/lib/types";
import {
  ADMIN_ALLOWED_STATUS_TRANSITIONS,
  ALLOWED_ORDER_STATUSES,
  ALLOWED_PAYMENT_STATUSES,
  DELIVERY_ALLOWED_STATUS_TRANSITIONS,
  findOrderByIdOrNumber,
  mapOrderRow,
} from "@/lib/order-security";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(
  req: Request,
  props: { params: Promise<{ id: string }> }
) {
  try {
    // Require authenticated session — block anonymous PII exposure
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await props.params;
    const adminClient = createAdminClient();

    const { data: order, error } = await findOrderByIdOrNumber(adminClient, id);
    if (error || !order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    // Strict server-side authorization by role and ownership
    if (session.role === "customer") {
      if (order.customer_id !== session.userId) {
        return NextResponse.json({ error: "Access denied to this order" }, { status: 403 });
      }
    } else if (session.role === "delivery") {
      if (order.assigned_delivery_partner_id !== session.userId) {
        return NextResponse.json(
          { error: "Access denied. This order is not assigned to you." },
          { status: 403 }
        );
      }
    } else if (session.role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Fetch status history
    const { data: historyRows } = await adminClient
      .from("order_status_history")
      .select("*")
      .eq("order_id", order.id)
      .order("created_at", { ascending: true });

    const history = (historyRows || []).map((h) => ({
      id: h.id,
      orderId: h.order_id,
      status: h.status,
      changedByUserId: h.changed_by_user_id,
      changedByName: h.changed_by_name,
      note: h.note,
      timestamp: h.created_at,
    }));

    return NextResponse.json({
      order: mapOrderRow(order, { forDeliveryPartner: session.role === "delivery" }),
      history,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error fetching order";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function PATCH(
  req: Request,
  props: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session || !session.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Customers (or any non-admin/non-delivery role) cannot manipulate orders via PATCH
  if (session.role !== "admin" && session.role !== "delivery") {
    return NextResponse.json(
      { error: "Forbidden. You do not have permission to update this order." },
      { status: 403 }
    );
  }

  try {
    const { id } = await props.params;
    const body = await req.json();

    // Explicit allowlist — ignore any arbitrary fields (price, total, customer_id, etc.)
    const { status, note, paymentStatus, internalNotes } = body;

    const adminClient = createAdminClient();
    const { data: order, error } = await findOrderByIdOrNumber(adminClient, id);

    if (error || !order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const updates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (session.role === "delivery") {
      // Verify assignment ownership strictly from database
      if (order.assigned_delivery_partner_id !== session.userId) {
        return NextResponse.json(
          { error: "You can only update orders assigned to you." },
          { status: 403 }
        );
      }

      if (status !== undefined) {
        const currentStatus = order.order_status as OrderStatus;
        const allowedNext = DELIVERY_ALLOWED_STATUS_TRANSITIONS[currentStatus] || [];
        if (!allowedNext.includes(status as OrderStatus)) {
          return NextResponse.json(
            {
              error: `Invalid status transition from ${currentStatus} to ${status} for delivery partner.`,
            },
            { status: 400 }
          );
        }
        updates.order_status = status;
      }
      // Delivery partners cannot modify paymentStatus or internalNotes via PATCH
    } else if (session.role === "admin") {
      if (status !== undefined) {
        if (!ALLOWED_ORDER_STATUSES.includes(status as OrderStatus)) {
          return NextResponse.json({ error: "Invalid order status." }, { status: 400 });
        }
        const currentStatus = order.order_status as OrderStatus;
        if (status !== currentStatus) {
          const allowedNext = ADMIN_ALLOWED_STATUS_TRANSITIONS[currentStatus] || [];
          if (!allowedNext.includes(status as OrderStatus)) {
            return NextResponse.json(
              {
                error: `Invalid order status transition from ${currentStatus} to ${status}.`,
              },
              { status: 400 }
            );
          }
        }
        updates.order_status = status;
      }

      if (paymentStatus !== undefined) {
        if (!ALLOWED_PAYMENT_STATUSES.includes(paymentStatus as PaymentStatus)) {
          return NextResponse.json({ error: "Invalid payment status." }, { status: 400 });
        }
        updates.payment_status = paymentStatus;
      }

      if (typeof internalNotes === "string") {
        updates.internal_notes = internalNotes.trim();
      }
    }

    const { data: updatedOrder, error: uErr } = await adminClient
      .from("orders")
      .update(updates)
      .eq("id", order.id)
      .select()
      .single();

    if (uErr || !updatedOrder) {
      return NextResponse.json({ error: uErr?.message || "Update failed" }, { status: 500 });
    }

    // Record history entry if status changed
    if (updates.order_status) {
      const validUserId = session.userId && UUID_REGEX.test(session.userId) ? session.userId : null;
      await adminClient.from("order_status_history").insert({
        order_id: order.id,
        status: updates.order_status,
        changed_by_user_id: validUserId,
        changed_by_name: session.name,
        note:
          typeof note === "string" && note.trim()
            ? note.trim()
            : `Status updated to ${updates.order_status} by ${session.name}`,
        created_at: new Date().toISOString(),
      });
    }

    const { data: historyRows } = await adminClient
      .from("order_status_history")
      .select("*")
      .eq("order_id", order.id)
      .order("created_at", { ascending: true });

    const history = (historyRows || []).map((h) => ({
      id: h.id,
      orderId: h.order_id,
      status: h.status,
      changedByUserId: h.changed_by_user_id,
      changedByName: h.changed_by_name,
      note: h.note,
      timestamp: h.created_at,
    }));

    return NextResponse.json({
      success: true,
      order: mapOrderRow(updatedOrder, { forDeliveryPartner: session.role === "delivery" }),
      history,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error updating order";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
