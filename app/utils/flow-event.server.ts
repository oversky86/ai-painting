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
  "order_completed",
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
