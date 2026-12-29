import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const ACTIVE_ORDER_STATUSES = [
  "PLACED",
  "CONFIRMED",
  "PREPARING",
  "READY_FOR_PICKUP",
  "OUT_FOR_DELIVERY",
];

export async function DELETE() {
  try {
    // 1. Verify authenticated session strictly on the server
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json(
        { error: "Authentication required. Please sign in to delete your account." },
        { status: 401 }
      );
    }

    // Never accept a userId from the client — derive strictly from verified session
    const userId = session.userId;

    // 2. Restrict self-service deletion strictly to customer accounts
    if (session.role !== "customer") {
      return NextResponse.json(
        {
          error:
            "Admin and delivery partner accounts cannot be self-deleted. Please contact the store owner.",
        },
        { status: 403 }
      );
    }

    const adminClient = createAdminClient();

    // 3. Block deletion if the customer has active orders in progress
    const { data: activeOrders, error: activeErr } = await adminClient
      .from("orders")
      .select("id, order_number, order_status")
      .eq("customer_id", userId)
      .in("order_status", ACTIVE_ORDER_STATUSES)
      .limit(1);

    if (activeErr) {
      console.error("Active order check error during account deletion:", activeErr.message);
      return NextResponse.json(
        { error: "Unable to verify active orders right now. Please try again." },
        { status: 500 }
      );
    }

    if (activeOrders && activeOrders.length > 0) {
      return NextResponse.json(
        {
          error: `You have an active order (#${activeOrders[0].order_number}) currently in progress. Please wait until it is delivered or cancelled before deleting your account.`,
        },
        { status: 409 }
      );
    }

    // 4. Anonymize historical orders (preserve orders, items, totals, and financial history)
    const { error: ordersAnonErr } = await adminClient
      .from("orders")
      .update({
        customer_id: null,
        customer_name: "Deleted Customer",
        customer_phone: "Deleted",
        customer_email: null,
        updated_at: new Date().toISOString(),
      })
      .eq("customer_id", userId);

    if (ordersAnonErr) {
      console.error("Order anonymization error:", ordersAnonErr.message);
      return NextResponse.json(
        { error: "Failed to prepare historical records for account deletion. Please try again." },
        { status: 500 }
      );
    }

    // 5. Detach payment records if payments table exists (preserve financial records)
    const { error: paymentsErr } = await adminClient
      .from("payments")
      .update({ customer_id: null })
      .eq("customer_id", userId);

    if (paymentsErr && paymentsErr.code !== "42P01") {
      console.warn("Non-fatal payments detach warning:", paymentsErr.message);
    }

    // 6. Delete saved personal addresses & notifications
    await adminClient.from("customer_addresses").delete().eq("user_id", userId);
    await adminClient.from("notifications").delete().eq("user_id", userId);

    // 7. Delete profile row
    const { error: profileDelErr } = await adminClient
      .from("profiles")
      .delete()
      .eq("id", userId);

    if (profileDelErr) {
      console.error("Profile deletion error:", profileDelErr.message);
      return NextResponse.json(
        { error: "Failed to remove customer profile. Please try again." },
        { status: 500 }
      );
    }

    // 8. Permanently remove Supabase Auth identity (invalidates existing refresh/access sessions)
    const { error: authDelErr } = await adminClient.auth.admin.deleteUser(userId);
    if (authDelErr) {
      console.error("Auth user deletion error:", authDelErr.message);
      return NextResponse.json(
        { error: "Profile removed, but authentication identity could not be deleted. Please contact support." },
        { status: 500 }
      );
    }

    // 9. Sign out current session cookies
    try {
      const supabase = await createClient();
      await supabase.auth.signOut();
    } catch {
      // Ignore cookie signout error after auth user is already deleted
    }

    return NextResponse.json({
      success: true,
      message: "Your account has been permanently deleted.",
    });
  } catch (err: unknown) {
    console.error("Delete account exception:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json(
      { error: "An unexpected error occurred while deleting your account." },
      { status: 500 }
    );
  }
}
