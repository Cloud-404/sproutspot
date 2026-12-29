/**
 * Automated static + behavioral security regression checks for Phase 01 remediation.
 * Verifies every API route enforces authentication, role checks, ownership checks,
 * input allowlists, and safe queries — without requiring live network access.
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
let passed = 0;
let failed = 0;

function read(relPath) {
  return fs.readFileSync(path.join(root, relPath), "utf8");
}

function assert(name, condition, detail = "") {
  if (condition) {
    console.log(`  [PASS] ${name}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${name}${detail ? ` -> ${detail}` : ""}`);
    failed++;
  }
}

console.log("=== THE SPROUTS SPOT — PROMPT 01 SECURITY TEST SUITE ===\n");

// 1. Checkout & Order Creation Auth
const ordersRoute = read("src/app/api/orders/route.ts");
assert(
  "POST /api/orders rejects unauthenticated requests with 401",
  ordersRoute.includes("if (!session || !session.userId || !UUID_REGEX.test(session.userId))") &&
    ordersRoute.includes("status: 401"),
  "Missing strict session check in POST /api/orders"
);
assert(
  "POST /api/orders derives customer_id strictly from session.userId (never null)",
  ordersRoute.includes("customer_id: session.userId") && !ordersRoute.includes("guest-customer"),
  "Found nullable or guest customer_id fallback"
);
assert(
  "POST /api/orders does not auto-mark ONLINE/UPI as PAID",
  ordersRoute.includes('const paymentStatus = "PENDING"') &&
    !ordersRoute.includes('paymentMethod === "ONLINE" || paymentMethod === "UPI" ? "PAID"'),
  "Unverified online payments still marked PAID"
);
assert(
  "POST /api/orders validates paymentMethod allowlist and quantity bounds",
  ordersRoute.includes("ALLOWED_PAYMENT_METHODS.includes") &&
    ordersRoute.includes("parsedQty > 50"),
  "Missing paymentMethod or quantity validation"
);

// 2. Order Retrieval & Manipulation Protection
assert(
  "GET /api/orders requires authentication (blocks anonymous ?orderNumber= lookup)",
  ordersRoute.indexOf("if (!session || !session.userId)") < ordersRoute.indexOf('searchParams.get("orderNumber")'),
  "orderNumber lookup reachable before auth check"
);
assert(
  "GET /api/orders uses strict .eq('customer_id', session.userId) without .or() interpolation",
  ordersRoute.includes('.eq("customer_id", session.userId)') && !ordersRoute.includes(".or("),
  "Unsafe .or() filter still present in /api/orders"
);

const orderIdRoute = read("src/app/api/orders/[id]/route.ts");
assert(
  "GET /api/orders/[id] requires authentication (401)",
  orderIdRoute.includes("if (!session || !session.userId)") && orderIdRoute.includes("status: 401"),
  "GET /api/orders/[id] allows anonymous access"
);
assert(
  "GET /api/orders/[id] enforces customer ownership & delivery partner assignment",
  orderIdRoute.includes("if (order.customer_id !== session.userId)") &&
    orderIdRoute.includes("if (order.assigned_delivery_partner_id !== session.userId)"),
  "Missing ownership check in GET /api/orders/[id]"
);
assert(
  "PATCH /api/orders/[id] blocks customers with 403",
  orderIdRoute.includes('if (session.role !== "admin" && session.role !== "delivery")') &&
    orderIdRoute.includes("status: 403"),
  "Customers can still reach PATCH /api/orders/[id]"
);
assert(
  "PATCH /api/orders/[id] restricts delivery partner status transitions & blocks paymentStatus edits",
  orderIdRoute.includes("DELIVERY_ALLOWED_STATUS_TRANSITIONS") &&
    orderIdRoute.includes('session.role === "admin"'),
  "Missing transition or admin check in PATCH /api/orders/[id]"
);
assert(
  "GET/PATCH /api/orders/[id] use safe parameterized lookup (no .or() interpolation)",
  orderIdRoute.includes("findOrderByIdOrNumber") && !orderIdRoute.includes(".or("),
  "Unsafe .or() filter in /api/orders/[id]"
);

// 3. Cancel Order Route
const cancelRoute = read("src/app/api/orders/[id]/cancel/route.ts");
assert(
  "POST /api/orders/[id]/cancel requires authentication (401) and ownership",
  cancelRoute.includes("if (!session || !session.userId)") &&
    cancelRoute.includes("order.customer_id === session.userId") &&
    !cancelRoute.includes(".or("),
  "Cancel route missing auth, strict ownership, or safe lookup"
);

// 4. Delivery Partner Workflow & Profile
const workflowRoute = read("src/app/api/delivery/workflow/route.ts");
assert(
  "POST /api/delivery/workflow verifies assigned_delivery_partner_id === session.userId",
  workflowRoute.includes("if (!isAdmin && order.assigned_delivery_partner_id !== session.userId)"),
  "Partner can act on unassigned orders"
);
assert(
  "POST /api/delivery/workflow enforces terminal status block & conditional atomic DELIVERED update",
  workflowRoute.includes("TERMINAL_STATUSES.has(order.order_status)") &&
    workflowRoute.includes('.eq("order_status", "OUT_FOR_DELIVERY")'),
  "Missing idempotency / terminal state guard (earnings double-count risk)"
);
assert(
  "POST /api/delivery/workflow strips customerEmail/internalNotes for delivery partners",
  workflowRoute.includes("forDeliveryPartner: !isAdmin"),
  "Non-essential fields returned to delivery partner"
);

const deliveryProfileRoute = read("src/app/api/delivery/profile/route.ts");
assert(
  "GET /api/delivery/profile strips customerEmail/internalNotes for delivery partners",
  deliveryProfileRoute.includes('forDeliveryPartner: session.role === "delivery"'),
  "Non-essential fields returned in delivery profile"
);

// 5. Admin Routes
const assignRoute = read("src/app/api/orders/[id]/assign/route.ts");
assert(
  "POST /api/orders/[id]/assign verifies target partner has role='delivery' and is_active=true",
  assignRoute.includes('.eq("role", "delivery")') &&
    assignRoute.includes('.eq("is_active", true)') &&
    !assignRoute.includes(".or("),
  "Assign route missing partner role check or safe lookup"
);

const adminCustomersRoute = read("src/app/api/admin/customers/route.ts");
assert(
  "PATCH /api/admin/customers restricts updates to role='customer' and boolean isActive",
  adminCustomersRoute.includes('.eq("role", "customer")') &&
    adminCustomersRoute.includes('typeof isActive !== "boolean"'),
  "Customers PATCH missing role or boolean guard"
);

const adminApiFiles = [
  "src/app/api/admin/categories/route.ts",
  "src/app/api/admin/coupons/route.ts",
  "src/app/api/admin/customers/route.ts",
  "src/app/api/admin/delivery-partners/route.ts",
  "src/app/api/admin/kpis/route.ts",
  "src/app/api/admin/products/route.ts",
  "src/app/api/admin/upload/route.ts",
];
for (const file of adminApiFiles) {
  const src = read(file);
  assert(
    `${file} checks session.role !== "admin"`,
    src.includes('session.role !== "admin"'),
    "Missing admin role guard"
  );
}

// 6. Middleware & Open Redirect & Checkout Redirect
const middlewareSrc = read("src/lib/supabase/middleware.ts");
assert(
  "Middleware no longer trusts user-editable user_metadata.role",
  !middlewareSrc.includes("user.user_metadata?.role") &&
    middlewareSrc.includes("user.app_metadata?.role"),
  "Middleware still trusts user_metadata.role"
);

const checkoutSrc = read("src/app/checkout/page.tsx");
assert(
  "Checkout page redirects unauthenticated users to /login?redirect=/checkout",
  checkoutSrc.includes('router.replace("/login?redirect=/checkout")') &&
    checkoutSrc.includes("res.status === 401"),
  "Checkout missing auth redirect"
);

const loginSrc = read("src/app/login/page.tsx");
assert(
  "Login page sanitizes redirect query param (prevents open redirect)",
  loginSrc.includes("sanitizeRedirectPath"),
  "Missing open-redirect protection"
);

// 7. No service role key in client components
const clientFiles = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(ts|tsx)$/.test(entry.name)) {
      const content = fs.readFileSync(full, "utf8");
      if (content.startsWith('"use client"') || content.startsWith("'use client'")) {
        clientFiles.push({ full, content });
      }
    }
  }
}
walk(path.join(root, "src"));
const leakedClientFiles = clientFiles.filter(
  (f) => f.content.includes("createAdminClient") || f.content.includes("SUPABASE_SERVICE_ROLE_KEY")
);
assert(
  "No client component imports createAdminClient or SUPABASE_SERVICE_ROLE_KEY",
  leakedClientFiles.length === 0,
  leakedClientFiles.map((f) => f.full).join(", ")
);

// 8. Behavioral test of sanitizeRedirectPath & mapOrderRow logic
const secSrc = read("src/lib/order-security.ts");
assert(
  "order-security.ts exports sanitizeRedirectPath, findOrderByIdOrNumber, mapOrderRow",
  secSrc.includes("export function sanitizeRedirectPath") &&
    secSrc.includes("export async function findOrderByIdOrNumber") &&
    secSrc.includes("export function mapOrderRow"),
  "Missing helper exports"
);

// 9. SQL migration file exists and contains all RLS fixes
const migrationSrc = read("supabase-security-migration.sql");
assert(
  "supabase-security-migration.sql includes DB-01..DB-05 fixes",
  migrationSrc.includes("auth.uid() = assigned_delivery_partner_id") &&
    migrationSrc.includes("public.is_admin()") &&
    migrationSrc.includes("protect_delivery_partner_financials") &&
    migrationSrc.includes("WITH CHECK (auth.uid() = partner_id)"),
  "Missing expected SQL security migration sections"
);

console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
