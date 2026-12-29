import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { findOrderByIdOrNumber, mapOrderRow } from "@/lib/order-security";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TERMINAL_STATUSES = new Set(["DELIVERED", "CANCELLED"]);

export async function POST(req: Request) {
  const session = await getSession();
  if (!session || !session.userId || (session.role !== "delivery" && session.role !== "admin")) {
    return NextResponse.json(
      { error: "Unauthorized. Delivery partner session required." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const { action, orderId, reason, note, codCollected } = body;

    if (!orderId || typeof orderId !== "string" || !action || typeof action !== "string") {
      return NextResponse.json({ error: "orderId and action are required" }, { status: 400 });
    }

    const adminClient = createAdminClient();

    // 1. Safe order lookup (no PostgREST .or() string interpolation)
    const { data: order, error: oErr } = await findOrderByIdOrNumber(adminClient, orderId);

    if (oErr || !order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    // 2. STRICT OWNERSHIP CHECK: Delivery partner can ONLY act on orders assigned to THEM
    const isAdmin = session.role === "admin";
    if (!isAdmin && order.assigned_delivery_partner_id !== session.userId) {
      return NextResponse.json(
        { error: "Forbidden. This order is not assigned to you." },
        { status: 403 }
      );
    }

    // 3. Block mutations on terminal orders
    if (TERMINAL_STATUSES.has(order.order_status)) {
      return NextResponse.json(
        { error: `Order cannot be modified because it is already ${order.order_status}.` },
        { status: 400 }
      );
    }

    // 4. Fetch existing assignment for partner and order
    const assignmentPartnerId = isAdmin
      ? order.assigned_delivery_partner_id || session.userId
      : session.userId;

    const { data: existingAssignment } = await adminClient
      .from("delivery_assignments")
      .select("*")
      .eq("order_id", order.id)
      .eq("partner_id", assignmentPartnerId)
      .order("assigned_at", { ascending: false })
      .maybeSingle();

    const now = new Date().toISOString();
    const validUserId = UUID_REGEX.test(session.userId) ? session.userId : null;

    switch (action) {
      case "accept": {
        if (existingAssignment) {
          if (existingAssignment.status !== "ASSIGNED") {
            return NextResponse.json(
              { error: `Assignment cannot be accepted in status ${existingAssignment.status}.` },
              { status: 400 }
            );
          }
          await adminClient
            .from("delivery_assignments")
            .update({ status: "ACCEPTED", accepted_at: now })
            .eq("id", existingAssignment.id);
        }
        await adminClient.from("order_status_history").insert({
          order_id: order.id,
          status: order.order_status,
          note: `${session.name} accepted delivery request`,
          changed_by_name: session.name,
          changed_by_user_id: validUserId,
          created_at: now,
        });
        break;
      }

      case "decline": {
        if (order.order_status === "OUT_FOR_DELIVERY") {
          return NextResponse.json(
            { error: "Cannot decline an order that is already out for delivery." },
            { status: 400 }
          );
        }
        if (existingAssignment) {
          await adminClient
            .from("delivery_assignments")
            .update({
              status: "DECLINED",
              decline_reason:
                typeof reason === "string" && reason.trim()
                  ? reason.trim().slice(0, 300)
                  : "Partner unavailable",
            })
            .eq("id", existingAssignment.id);
        }
        await adminClient
          .from("orders")
          .update({
            assigned_delivery_partner_id: null,
            assigned_delivery_partner_name: null,
            assigned_delivery_partner_phone: null,
            updated_at: now,
          })
          .eq("id", order.id);

        await adminClient.from("order_status_history").insert({
          order_id: order.id,
          status: order.order_status,
          note: `Delivery declined by ${session.name}: ${
            typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 200) : "Declined"
          }`,
          changed_by_name: session.name,
          changed_by_user_id: validUserId,
          created_at: now,
        });
        break;
      }

      case "arrived_kitchen": {
        if (existingAssignment) {
          await adminClient
            .from("delivery_assignments")
            .update({ status: "ARRIVED_KITCHEN" })
            .eq("id", existingAssignment.id);
        }
        await adminClient.from("order_status_history").insert({
          order_id: order.id,
          status: order.order_status,
          note: `Delivery partner arrived at kitchen`,
          changed_by_name: session.name,
          changed_by_user_id: validUserId,
          created_at: now,
        });
        break;
      }

      case "confirm_pickup": {
        if (
          order.order_status !== "CONFIRMED" &&
          order.order_status !== "PREPARING" &&
          order.order_status !== "READY_FOR_PICKUP"
        ) {
          return NextResponse.json(
            { error: `Order cannot be picked up from status ${order.order_status}.` },
            { status: 400 }
          );
        }
        if (existingAssignment) {
          await adminClient
            .from("delivery_assignments")
            .update({ status: "PICKED_UP", picked_up_at: now })
            .eq("id", existingAssignment.id);
        }
        await adminClient
          .from("orders")
          .update({
            order_status: "OUT_FOR_DELIVERY",
            updated_at: now,
          })
          .eq("id", order.id);

        await adminClient.from("order_status_history").insert({
          order_id: order.id,
          status: "OUT_FOR_DELIVERY",
          note: `Food picked up from kitchen and on the way to customer`,
          changed_by_name: session.name,
          changed_by_user_id: validUserId,
          created_at: now,
        });
        break;
      }

      case "mark_delivered": {
        if (order.order_status !== "OUT_FOR_DELIVERY") {
          return NextResponse.json(
            { error: "Order must be OUT_FOR_DELIVERY before marking as delivered." },
            { status: 400 }
          );
        }

        const isCod = order.payment_method === "COD";
        const wasCollected = Boolean(codCollected ?? isCod);

        // Conditional atomic transition ensures double-clicks cannot double-count deliveries
        const orderUpdates: Record<string, unknown> = {
          order_status: "DELIVERED",
          updated_at: now,
        };
        if (isCod && wasCollected) {
          orderUpdates.payment_status = "PAID";
        }

        const { data: transitioned } = await adminClient
          .from("orders")
          .update(orderUpdates)
          .eq("id", order.id)
          .eq("order_status", "OUT_FOR_DELIVERY")
          .select("id")
          .maybeSingle();

        if (!transitioned) {
          return NextResponse.json(
            { error: "Order has already been marked as delivered." },
            { status: 409 }
          );
        }

        if (existingAssignment) {
          await adminClient
            .from("delivery_assignments")
            .update({
              status: "DELIVERED",
              delivered_at: now,
              cod_collected: wasCollected,
            })
            .eq("id", existingAssignment.id);
        }

        await adminClient.from("order_status_history").insert({
          order_id: order.id,
          status: "DELIVERED",
          note: `Order safely delivered to customer doorstep`,
          changed_by_name: session.name,
          changed_by_user_id: validUserId,
          created_at: now,
        });

        // Increment completed delivery count only (no commission/earnings calculations)
        const deliveryPartnerId = order.assigned_delivery_partner_id;
        if (deliveryPartnerId) {
          const { data: dp } = await adminClient
            .from("delivery_partner_profiles")
            .select("id, total_deliveries")
            .eq("user_id", deliveryPartnerId)
            .maybeSingle();

          if (dp) {
            await adminClient
              .from("delivery_partner_profiles")
              .update({
                total_deliveries: (dp.total_deliveries || 0) + 1,
              })
              .eq("id", dp.id);
          }
        }
        break;
      }

      case "report_problem": {
        const safeNote =
          typeof note === "string" && note.trim()
            ? note.trim().slice(0, 400)
            : "Delivery problem reported";
        if (existingAssignment) {
          await adminClient
            .from("delivery_assignments")
            .update({ problem_report: safeNote })
            .eq("id", existingAssignment.id);
        }
        await adminClient.from("order_status_history").insert({
          order_id: order.id,
          status: order.order_status,
          note: `Delivery issue reported: ${safeNote}`,
          changed_by_name: session.name,
          changed_by_user_id: validUserId,
          created_at: now,
        });
        break;
      }

      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }

    // Fetch updated order and history
    const { data: updatedOrder } = await adminClient
      .from("orders")
      .select("*")
      .eq("id", order.id)
      .single();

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
      order: mapOrderRow(updatedOrder, { forDeliveryPartner: !isAdmin }),
      history,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error executing delivery action";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
