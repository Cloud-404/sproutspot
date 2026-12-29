import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { findOrderByIdOrNumber, mapOrderRow } from "@/lib/order-security";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(
  req: Request,
  props: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session || session.role !== "admin") {
    return NextResponse.json({ error: "Unauthorized. Admin role required." }, { status: 403 });
  }

  try {
    const { id } = await props.params;
    const { partnerId } = await req.json();

    if (!partnerId || typeof partnerId !== "string" || !UUID_REGEX.test(partnerId)) {
      return NextResponse.json({ error: "Valid Partner ID is required." }, { status: 400 });
    }

    const adminClient = createAdminClient();

    // 1. Fetch partner info and verify active delivery partner role
    const { data: partnerUser, error: pErr } = await adminClient
      .from("profiles")
      .select("id, name, phone, role, is_active")
      .eq("id", partnerId)
      .eq("role", "delivery")
      .eq("is_active", true)
      .maybeSingle();

    if (pErr || !partnerUser) {
      return NextResponse.json({ error: "Active delivery partner not found." }, { status: 404 });
    }

    // 2. Safe order lookup
    const { data: order, error: oErr } = await findOrderByIdOrNumber(adminClient, id);

    if (oErr || !order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    if (order.order_status === "DELIVERED" || order.order_status === "CANCELLED") {
      return NextResponse.json(
        { error: `Cannot assign partner to an order in status ${order.order_status}.` },
        { status: 400 }
      );
    }

    const partnerName = partnerUser.name || "Delivery Partner";
    const partnerPhone = partnerUser.phone || "";

    // 3. Update order
    const { data: updatedOrder, error: uErr } = await adminClient
      .from("orders")
      .update({
        assigned_delivery_partner_id: partnerUser.id,
        assigned_delivery_partner_name: partnerName,
        assigned_delivery_partner_phone: partnerPhone,
        updated_at: new Date().toISOString(),
      })
      .eq("id", order.id)
      .select()
      .single();

    if (uErr) {
      return NextResponse.json({ error: uErr.message }, { status: 500 });
    }

    // 4. Create delivery assignment
    await adminClient.from("delivery_assignments").insert({
      order_id: order.id,
      partner_id: partnerUser.id,
      status: "ASSIGNED",
      assigned_at: new Date().toISOString(),
    });

    // 5. Add status history
    const validAdminId = UUID_REGEX.test(session.userId) ? session.userId : null;
    await adminClient.from("order_status_history").insert({
      order_id: order.id,
      status: order.order_status,
      changed_by_user_id: validAdminId,
      changed_by_name: session.name,
      note: `Delivery partner ${partnerName} assigned by ${session.name}`,
      created_at: new Date().toISOString(),
    });

    return NextResponse.json({
      success: true,
      order: mapOrderRow(updatedOrder),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error assigning delivery partner";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
