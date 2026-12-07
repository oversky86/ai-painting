import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { recordOrderPlaced } from "../utils/supplier-store.server";
import {
  ensureBusinessStatusRepeatable,
  ensureReviewLinkDefinition,
  isUniqueMetafieldValueError,
  readOrderBusinessStatusValue,
} from "../utils/shopify-order.server";
import { orderReviewLinkValue } from "../utils/order-link.server";
import {
  normalizeBusinessStatus,
  type BusinessStatus,
} from "../utils/business-status.server";
import { canonicalShop } from "../utils/shops.server";
import { recordFlowEvent } from "../utils/flow-event.server";
import prisma from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { topic, shop: rawShop, payload, admin } = await authenticate.webhook(request);
  const shop = canonicalShop(rawShop);

  if (topic !== "ORDERS_CREATE") {
    throw new Response("Unhandled webhook topic", { status: 404 });
  }

  const orderPayload = payload as {
    id: number;
    name?: string;
    email?: string;
    created_at?: string;
    total_price?: string;
    line_items?: Array<{
      id: number;
      properties?: Array<{ name: string; value: string }>;
    }>;
  };

  console.log(`[Webhook] Order ${orderPayload.id} received from ${shop}`);

  try {
    for (const item of orderPayload.line_items || []) {
      console.log(
        `[Webhook] Line item ${item.id} properties:`,
        JSON.stringify(item.properties || []),
      );
    }

    const customAttrs: Record<string, string> = {};
    const attrKeys = ["original_photo_url", "painting_url", "style", "generation_job_id"] as const;
    const normalizePropName = (name: string) =>
      name.startsWith("_") ? name.slice(1) : name;

    for (const item of orderPayload.line_items || []) {
      for (const prop of item.properties || []) {
        const key = normalizePropName(prop.name);
        if (
          (attrKeys as readonly string[]).includes(key) &&
          prop.value &&
          !customAttrs[key]
        ) {
          customAttrs[key] = prop.value;
        }
      }
      if (Object.keys(customAttrs).length === attrKeys.length) break;
    }

    const shopifyOrderId = String(orderPayload.id);
    const ownerId = `gid://shopify/Order/${shopifyOrderId}`;
    let businessStatus: BusinessStatus = "order_placed";
    let existingStatus: string | null = null;

    if (customAttrs.generation_job_id) {
      await prisma.generationJob.updateMany({
        where: { id: customAttrs.generation_job_id, shop },
        data: { shopifyOrderId },
      });
    }

    if (admin) {
      // Shopify can redeliver orders/create; never push an advanced order back to order_placed.
      existingStatus = await readOrderBusinessStatusValue(admin, ownerId);
      if (existingStatus) businessStatus = normalizeBusinessStatus(existingStatus);

      let reviewLink: string | null = null;
      if (!existingStatus) {
        try {
          reviewLink = await orderReviewLinkValue(admin, shop, ownerId, "order_placed");
        } catch (err) {
          console.error("[Webhook] review link skipped", ownerId, err);
        }
      }
      if (reviewLink) await ensureReviewLinkDefinition(admin, shop);

      const metafields = [
        !existingStatus && {
          ownerId,
          namespace: "custom",
          key: "business_status",
          value: "order_placed",
          type: "single_line_text_field",
        },
        reviewLink && {
          ownerId,
          namespace: "custom",
          key: "review_link",
          value: reviewLink,
          type: "single_line_text_field",
        },
        customAttrs.original_photo_url && {
          ownerId,
          namespace: "custom",
          key: "original_photo_url",
          value: customAttrs.original_photo_url,
          type: "single_line_text_field",
        },
        customAttrs.painting_url && {
          ownerId,
          namespace: "custom",
          key: "painting_url",
          value: customAttrs.painting_url,
          type: "single_line_text_field",
        },
        customAttrs.style && {
          ownerId,
          namespace: "custom",
          key: "painting_style",
          value: customAttrs.style,
          type: "single_line_text_field",
        },
      ].filter(Boolean);

      const writeMetafields = () =>
        admin.graphql(
          `mutation SetOrderMetafields($metafields: [MetafieldsSetInput!]!) {
            metafieldsSet(metafields: $metafields) {
              metafields { id key namespace }
              userErrors { message field }
            }
          }`,
          { variables: { metafields } },
        );
      let response = await writeMetafields();
      let json = await response.json();
      let errors = json.data?.metafieldsSet?.userErrors;
      if (
        errors?.some((error: { message?: string }) =>
          isUniqueMetafieldValueError(error.message || ""),
        )
      ) {
        const relaxed = await ensureBusinessStatusRepeatable(admin);
        if (relaxed.ok) {
          response = await writeMetafields();
          json = await response.json();
          errors = json.data?.metafieldsSet?.userErrors;
        }
      }
      if (errors?.length) {
        // A 5xx makes Shopify redeliver; the handler is safe to rerun (see existingStatus above).
        console.error(`[Webhook] metafieldsSet errors:`, errors);
        return new Response("metafieldsSet failed", { status: 500 });
      }
      console.log(
        `[Webhook] Order ${orderPayload.id} business_status=${businessStatus}`,
      );
    } else {
      console.error(
        "[Webhook] No admin session — cannot set metafields; still indexing",
      );
    }

    try {
      await recordOrderPlaced({
        shop,
        shopifyOrderId,
        orderName: orderPayload.name || `#${shopifyOrderId}`,
        customerEmail: orderPayload.email || null,
        businessStatus,
        placedAt: orderPayload.created_at,
        skipEvent: Boolean(existingStatus),
        detail: { style: customAttrs.style || null },
      });
    } catch (indexError) {
      console.error("[Webhook] supplier_orders upsert failed:", indexError);
    }

    const noteAttributes = (orderPayload as { note_attributes?: Array<{ name?: string; value?: string }> }).note_attributes || [];
    const visitorAttribute = noteAttributes.find((note) => note.name === "_visitor_key" || note.name === "visitor_key");
    await recordFlowEvent({
      shop,
      visitorKey: String(visitorAttribute?.value || ""),
      name: "order_completed",
      path: "/checkout",
      occurredAt: orderPayload.created_at,
      properties: {
        orderId: shopifyOrderId,
        email: orderPayload.email || "",
        generationJobId: customAttrs.generation_job_id || "",
      },
    });
  } catch (error) {
    console.error("[Webhook] Order processing error:", error);
    return new Response("Order processing failed", { status: 500 });
  }

  return new Response();
};
