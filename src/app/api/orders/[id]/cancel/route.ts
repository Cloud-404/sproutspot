import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { findOrderByIdOrNumber, mapOrderRow } from "@/lib/order-security";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(
  req: Request,
  props: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await props.params;
    const body = await req.json().catch(() => ({}));
    const reason =
      typeof body?.reason === "string" && body.reason.trim()
        ? body.reason.trim().slice(0, 300)
        : "Customer requested cancellation";

    const adminClient = createAdminClient();
    const { data: order, error } = await findOrderByIdOrNumber(adminClient, id);

    if (error || !order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    // Check if already completed or cancelled
    if (order.order_status === "DELIVERED" || order.order_status === "CANCELLED") {
      return NextResponse.json(
        { error: `Order cannot be cancelled in status ${order.order_status}.` },
        { status: 400 }
      );
    }

    const isAdmin = session.role === "admin";
    const isOwnerCustomer =
      session.role === "customer" && order.customer_id === session.userId;

    if (!isAdmin && isOwnerCustomer) {
      if (order.order_status !== "PLACED" && order.order_status !== "CONFIRMED") {
        return NextResponse.json(
          {
            error:
              "Food preparation has already started. Please contact our kitchen via WhatsApp to request cancellation.",
          },
          { status: 400 }
        );
      }
    } else if (!isAdmin && !isOwnerCustomer) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const newPaymentStatus = order.payment_status === "PAID" ? "REFUNDED" : "PENDING";

    const { data: updatedOrder, error: uErr } = await adminClient
      .from("orders")
      .update({
        order_status: "CANCELLED",
        cancellation_reason: reason,
        payment_status: newPaymentStatus,
        updated_at: new Date().toISOString(),
      })
      .eq("id", order.id)
      .select()
      .single();

    if (uErr || !updatedOrder) {
      return NextResponse.json({ error: uErr?.message || "Cancellation failed" }, { status: 500 });
    }

    const validUserId = UUID_REGEX.test(session.userId) ? session.userId : null;
    await adminClient.from("order_status_history").insert({
      order_id: order.id,
      status: "CANCELLED",
      changed_by_user_id: validUserId,
      changed_by_name: session.name,
      note: `Cancelled: ${reason}`,
      created_at: new Date().toISOString(),
    });

    return NextResponse.json({
      success: true,
      message: "Order cancelled successfully.",
      order: mapOrderRow(updatedOrder),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error cancelling order";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
