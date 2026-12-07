import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getCustomerIdFromProxy, getShopFromProxy, verifyAppProxySignature } from "../utils/app-proxy-verify";
import { withCors, handleCorsPreflight } from "../utils/cors.server";
import { recordFlowEvent } from "../utils/flow-event.server";
import { isLiveShop } from "../utils/shops.server";

function ok(request: Request) {
  return withCors(new Response(null, { status: 204 }), request);
}

export function loader({ request }: LoaderFunctionArgs) {
  const preflight = handleCorsPreflight(request);
  if (preflight) return preflight;
  return ok(request);
}

export async function action({ request }: ActionFunctionArgs) {
  const preflight = handleCorsPreflight(request);
  if (preflight) return preflight;
  if (request.method !== "POST") return ok(request);
  if (!verifyAppProxySignature(request)) return ok(request);

  const shop = getShopFromProxy(request);
  if (!isLiveShop(shop)) return ok(request);

  try {
    const body = await request.json() as {
      name?: string;
      path?: string;
      screen?: string;
      occurredAt?: string;
      properties?: Record<string, unknown> | null;
      visitor_key?: string;
    };
    const customerId = getCustomerIdFromProxy(request);
    const visitorKey = customerId ? `customer:${customerId}` : String(body.visitor_key || "");
    await recordFlowEvent({
      shop,
      visitorKey,
      name: String(body.name || ""),
      path: body.path,
      screen: body.screen,
      occurredAt: body.occurredAt,
      properties: body.properties,
    });
  } catch (error) {
    console.error("[flow-event] request failed:", error);
  }

  return ok(request);
}
