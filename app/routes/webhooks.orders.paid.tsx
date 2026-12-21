import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { canonicalShop } from "../utils/shops.server";
import { recordOrderFunnelEvent } from "../utils/flow-event.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { topic, shop: rawShop, payload } = await authenticate.webhook(request);
  if (topic !== "ORDERS_PAID") {
    throw new Response("Unhandled webhook topic", { status: 404 });
  }

  const shop = canonicalShop(rawShop);
  const order = payload as {
    id: number;
    email?: string;
    created_at?: string;
    checkout_token?: string;
    note_attributes?: Array<{ name?: string; value?: string }>;
    line_items?: Array<{ properties?: Array<{ name: string; value: string }> }>;
  };

  await recordOrderFunnelEvent({
    shop,
    orderId: String(order.id),
    email: order.email,
    checkoutToken: order.checkout_token,
    occurredAt: order.created_at,
    name: "order_paid",
    order,
  });

  return new Response();
};
