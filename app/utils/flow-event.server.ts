import prisma from "../db.server";
import { isLiveShop } from "./shops.server";
import type { Prisma } from "@prisma/client";

const NAMES = new Set([
  "page_view",
  "page_leave",
  "flow_open",
  "upload_success",
  "style_continue",
  "generate_start",
  "generate_success",
  "details_open",
  "add_to_cart",
  "checkout_click",
  "order_completed",
  "order_paid",
]);

export type FlowEventInput = {
  shop: string;
  visitorKey: string;
  name: string;
  path?: string;
  screen?: string;
  occurredAt?: string | Date | null;
  properties?: Record<string, unknown> | null;
};

function cleanVisitorKey(value: string): string {
  const key = value.trim().slice(0, 160);
  if (key.startsWith("guest:") || key.startsWith("customer:")) return key;
  return "";
}

function allowedName(name: string): boolean {
  if (NAMES.has(name)) return true;
  const match = /^generate_click_([1-9]\d*)$/.exec(name);
  if (!match) return false;
  const attempt = Number(match[1]);
  return attempt >= 1 && attempt <= 30 && String(attempt) === match[1];
}

function occurredAtFrom(value: FlowEventInput["occurredAt"]): Date {
  const parsed = value instanceof Date ? value : new Date(String(value || ""));
  if (Number.isNaN(parsed.getTime())) return new Date();
  return parsed;
}

/** Insert one live-store funnel event. Failures stay inside this function. */
export async function recordFlowEvent(input: FlowEventInput): Promise<void> {
  try {
    if (!isLiveShop(input.shop)) return;
    const visitorKey = cleanVisitorKey(input.visitorKey);
    if (!visitorKey || !allowedName(input.name)) return;
    const properties = input.properties && typeof input.properties === "object" ? input.properties : undefined;
    await prisma.flowEvent.create({
      data: {
        shop: input.shop,
        visitorKey,
        name: input.name,
        path: String(input.path || "").slice(0, 300),
        screen: String(input.screen || "").slice(0, 40),
        occurredAt: occurredAtFrom(input.occurredAt),
        properties: properties as Prisma.InputJsonValue | undefined,
      },
    });
  } catch (error) {
    console.error("[flow-event] insert failed:", error);
  }
}

type OrderAttribute = { name?: string; value?: string };

export function visitorKeyFromOrder(order: {
  note_attributes?: OrderAttribute[];
  line_items?: Array<{ properties?: OrderAttribute[] }>;
}): string {
  for (const item of order.line_items || []) {
    for (const prop of item.properties || []) {
      if ((prop.name === "_visitor_key" || prop.name === "visitor_key") && prop.value) {
        return prop.value;
      }
    }
  }
  const note = (order.note_attributes || []).find(
    (entry) => entry.name === "_visitor_key" || entry.name === "visitor_key",
  );
  return note?.value || "";
}

/** Record an order step after the webhook's own work. Never throws or changes the webhook result. */
export async function recordOrderFunnelEvent(input: {
  shop: string;
  orderId: string;
  email?: string | null;
  checkoutToken?: string | null;
  occurredAt?: string | null;
  generationJobId?: string | null;
  name: "order_completed" | "order_paid";
  order: Parameters<typeof visitorKeyFromOrder>[0];
}): Promise<void> {
  const write = (async () => {
    try {
      const visitorKey = visitorKeyFromOrder(input.order);
      if (!visitorKey) {
        console.error(`[flow-event] ${input.name} skipped, order ${input.orderId} has no visitor key`);
        return;
      }
      await recordFlowEvent({
        shop: input.shop,
        visitorKey,
        name: input.name,
        path: "/checkout",
        occurredAt: input.occurredAt,
        properties: {
          orderId: input.orderId,
          email: input.email || "",
          checkoutToken: input.checkoutToken || "",
          ...(input.name === "order_completed" ? { generationJobId: input.generationJobId || "" } : {}),
        },
      });
    } catch (error) {
      console.error(`[flow-event] ${input.name} failed:`, error);
    }
  })();
  await Promise.race([write, new Promise((resolve) => setTimeout(resolve, 1500))]);
}
