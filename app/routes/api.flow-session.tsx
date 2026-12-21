import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Prisma } from "@prisma/client";
import prisma from "../db.server";
import { withCors, handleCorsPreflight } from "../utils/cors.server";
import {
  verifyAppProxySignature,
  getShopFromProxy,
  getCustomerIdFromProxy,
} from "../utils/app-proxy-verify";

const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const STATUS_ACTIVE = "active";
const STATUS_DELETED = "deleted";
const CLEAR_REASONS = new Set(["add_to_cart", "checkout"]);
const ROTATE_REASONS = new Set(["back_upload", "edit_photo"]);

type SessionPayload = {
  photoUrl?: string | null;
  style?: string | null;
  keywords?: string | null;
  currentKeywords?: string | null;
  versions?: unknown;
  versionIndex?: number | null;
  jobId?: string | null;
  resultUrl?: string | null;
  screen?: string | null;
  previewPaused?: boolean | null;
  firstName?: string | null;
  email?: string | null;
  phone?: string | null;
  visitor_key?: string | null;
  migrate_from?: string | null;
  clear?: boolean | null;
  rotate?: boolean | null;
  deletedReason?: string | null;
};

function normalizeClearReason(value: unknown): string | null {
  const reason = String(value || "").trim();
  return CLEAR_REASONS.has(reason) ? reason : null;
}

function normalizeRotateReason(value: unknown): string {
  const reason = String(value || "").trim();
  return ROTATE_REASONS.has(reason) ? reason : "edit_photo";
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function visitorKeyFromRequest(request: Request, body?: SessionPayload): string {
  const customerId = getCustomerIdFromProxy(request);
  if (customerId) return `customer:${customerId}`;
  const guest = String(body?.visitor_key || new URL(request.url).searchParams.get("visitor_key") || "").trim();
  if (!guest) return "";
  return guest.startsWith("guest:") ? guest : `guest:${guest}`;
}

function serializeSession(row: {
  photoUrl: string | null;
  style: string | null;
  keywords: string | null;
  currentKeywords: string | null;
  versions: unknown;
  versionIndex: number;
  jobId: string | null;
  resultUrl: string | null;
  screen: string | null;
  previewPaused: boolean;
  firstName: string | null;
  email: string | null;
  phone: string | null;
  updatedAt: Date;
}) {
  if (Date.now() - row.updatedAt.getTime() > TTL_MS) return {};
  return {
    photoUrl: row.photoUrl || "",
    style: row.style || "",
    keywords: row.keywords || "",
    currentKeywords: row.currentKeywords || "",
    versions: Array.isArray(row.versions) ? row.versions : [],
    versionIndex: row.versionIndex ?? -1,
    jobId: row.jobId || "",
    resultUrl: row.resultUrl || "",
    screen: row.screen || "",
    previewPaused: !!row.previewPaused,
    firstName: row.firstName || "",
    email: row.email || "",
    phone: row.phone || "",
  };
}

export async function loader({ request }: LoaderFunctionArgs) {
  const preflight = handleCorsPreflight(request);
  if (preflight) return preflight;

  if (!verifyAppProxySignature(request)) {
    return withCors(Response.json({ error: "Unauthorized" }, { status: 401 }), request);
  }

  const shop = getShopFromProxy(request);
  const visitorKey = visitorKeyFromRequest(request);
  if (!visitorKey) {
    return withCors(Response.json({}), request);
  }

  try {
    const row = await prisma.flowSession.findFirst({
      where: { shop, visitorKey, status: STATUS_ACTIVE },
    });
    if (!row) return withCors(Response.json({}), request);
    return withCors(Response.json(serializeSession(row)), request);
  } catch (error) {
    console.error("[flow-session] GET failed:", error);
    return withCors(Response.json({}), request);
  }
}

export async function action({ request }: ActionFunctionArgs) {
  const preflight = handleCorsPreflight(request);
  if (preflight) return preflight;

  if (request.method !== "POST") {
    return withCors(Response.json({ error: "Method not allowed" }, { status: 405 }), request);
  }

  if (!verifyAppProxySignature(request)) {
    return withCors(Response.json({ error: "Unauthorized" }, { status: 401 }), request);
  }

  let body: SessionPayload = {};
  try {
    body = (await request.json()) as SessionPayload;
  } catch {
    return withCors(Response.json({ error: "Invalid JSON" }, { status: 400 }), request);
  }

  const shop = getShopFromProxy(request);
  const visitorKey = visitorKeyFromRequest(request, body);
  if (!visitorKey) {
    return withCors(Response.json({ error: "visitor_key required" }, { status: 400 }), request);
  }

  if (body.clear === true) {
    const keys = [visitorKey];
    const migrateFrom = String(body.migrate_from || "").trim();
    if (migrateFrom) {
      keys.push(migrateFrom.startsWith("guest:") ? migrateFrom : `guest:${migrateFrom}`);
    }
    const deletedReason = normalizeClearReason(body.deletedReason);
    try {
      await prisma.flowSession.updateMany({
        where: { shop, visitorKey: { in: keys }, status: STATUS_ACTIVE },
        data: { status: STATUS_DELETED, deletedReason },
      });
      return withCors(Response.json({ ok: true }), request);
    } catch (error) {
      console.error("[flow-session] clear failed:", error);
      return withCors(Response.json({ error: "Failed to clear session" }, { status: 503 }), request);
    }
  }

  const data = {
    photoUrl: body.photoUrl || null,
    style: body.style || null,
    keywords: body.keywords || null,
    currentKeywords: body.currentKeywords || null,
    versions: Array.isArray(body.versions) ? body.versions : [],
    versionIndex: typeof body.versionIndex === "number" ? body.versionIndex : -1,
    jobId: body.jobId || null,
    resultUrl: body.resultUrl || null,
    screen: body.screen || null,
    previewPaused: !!body.previewPaused,
    firstName: body.firstName || null,
    email: body.email || null,
    phone: body.phone || null,
  };

  const isRotate = body.rotate === true;
  const rotateReason = normalizeRotateReason(body.deletedReason);
  const migrateFrom = String(body.migrate_from || "").trim();

  try {
    const row = await prisma.$transaction(async (tx) => {
      if (visitorKey.startsWith("customer:") && migrateFrom) {
        const guestKey = migrateFrom.startsWith("guest:") ? migrateFrom : `guest:${migrateFrom}`;
        const guestRow = await tx.flowSession.findFirst({
          where: { shop, visitorKey: guestKey, status: STATUS_ACTIVE },
        });
        if (guestRow) {
          await tx.flowSession.updateMany({
            where: { id: guestRow.id, status: STATUS_ACTIVE },
            data: { status: STATUS_DELETED, deletedReason: "guest_merge" },
          });
          if (!isRotate && !data.photoUrl && guestRow.photoUrl) {
            Object.assign(data, {
              photoUrl: guestRow.photoUrl,
              style: guestRow.style,
              keywords: guestRow.keywords,
              currentKeywords: guestRow.currentKeywords,
              versions: guestRow.versions,
              versionIndex: guestRow.versionIndex,
              jobId: guestRow.jobId,
              resultUrl: guestRow.resultUrl,
              screen: guestRow.screen,
              previewPaused: guestRow.previewPaused,
              firstName: data.firstName || guestRow.firstName,
              email: data.email || guestRow.email,
              phone: data.phone || guestRow.phone,
            });
          }
        }
      }

      if (isRotate) {
        await tx.flowSession.updateMany({
          where: { shop, visitorKey, status: STATUS_ACTIVE },
          data: { status: STATUS_DELETED, deletedReason: rotateReason },
        });
        return tx.flowSession.create({
          data: { shop, visitorKey, status: STATUS_ACTIVE, deletedReason: null, ...data },
        });
      }

      const existing = await tx.flowSession.findFirst({
        where: { shop, visitorKey, status: STATUS_ACTIVE },
      });

      if (existing) {
        if (existing.photoUrl && data.photoUrl && existing.photoUrl !== data.photoUrl) {
          await tx.flowSession.updateMany({
            where: { shop, visitorKey, status: STATUS_ACTIVE },
            data: { status: STATUS_DELETED, deletedReason: "edit_photo" },
          });
          return tx.flowSession.create({
            data: { shop, visitorKey, status: STATUS_ACTIVE, deletedReason: null, ...data },
          });
        }
        return tx.flowSession.update({
          where: { id: existing.id },
          data: { ...data, status: STATUS_ACTIVE, deletedReason: null },
        });
      }

      await tx.flowSession.updateMany({
        where: { shop, visitorKey, status: STATUS_ACTIVE },
        data: { status: STATUS_DELETED },
      });
      return tx.flowSession.create({
        data: { shop, visitorKey, status: STATUS_ACTIVE, deletedReason: null, ...data },
      });
    });

    return withCors(Response.json(serializeSession(row)), request);
  } catch (error) {
    if (!isRotate && isUniqueViolation(error)) {
      try {
        const existing = await prisma.flowSession.findFirst({
          where: { shop, visitorKey, status: STATUS_ACTIVE },
        });
        if (existing) {
          const updated = await prisma.flowSession.update({
            where: { id: existing.id },
            data: { ...data, status: STATUS_ACTIVE, deletedReason: null },
          });
          return withCors(Response.json(serializeSession(updated)), request);
        }
      } catch (retryError) {
        console.error("[flow-session] PUT retry failed:", retryError);
      }
    }
    console.error("[flow-session] PUT failed:", error);
    return withCors(
      Response.json({ error: "Failed to save session" }, { status: 503 }),
      request
    );
  }
}
