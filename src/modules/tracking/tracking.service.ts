import crypto from "crypto";
import { db } from "../../config/db.ts";
import { getAllSettings } from "../settings/settings.service.ts";
import { toTaka } from "../../utils/money.ts";

const META_GRAPH_VERSION = "v21.0";
const REQUEST_TIMEOUT_MS = 5000;

export interface ITrackingClientContext {
  eventId?: string;
  fbp?: string;
  fbc?: string;
  gaClientId?: string;
  sourceUrl?: string;
  clientIp?: string;
  clientUserAgent?: string;
}

export interface ITrackingLineItem {
  id: string;
  name: string;
  variant?: string | null;
  category?: string | null;
  price: number;
  quantity: number;
}

export interface IOrderPurchaseTrackingPayload {
  orderId: string;
  orderNumber: string;
  userId?: string | null;
  customerName?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  couponCode?: string | null;
  subtotal: number;
  shippingFee: number;
  tax: number;
  totalAmount: number;
  items: ITrackingLineItem[];
  subOrders: Array<{
    subOrderNumber: string;
    sellerId: string | null;
    isPlatformOwned: boolean;
    subtotal: number;
    shippingFee: number;
    totalAmount: number;
    items: ITrackingLineItem[];
  }>;
  context?: ITrackingClientContext;
}

export interface IRelayCapiInput {
  eventName: "PageView" | "ViewContent" | "AddToCart" | "InitiateCheckout" | "Search";
  eventId: string;
  sourceUrl?: string;
  fbp?: string;
  fbc?: string;
  currency?: string;
  value?: number;
  searchString?: string;
  items?: Array<{
    id: string;
    name?: string;
    category?: string;
    variant?: string;
    quantity: number;
    price: number;
  }>;
  sellerIds?: string[];
  userId?: string | null;
  clientIp?: string;
  clientUserAgent?: string;
}

function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function normalizePhoneForMeta(rawPhone?: string | null): string | null {
  if (!rawPhone) return null;
  const digits = rawPhone.replace(/\D/g, "");
  if (!digits) return null;
  // Normalize Bangladeshi local numbers (01XXXXXXXXX) to 8801XXXXXXXXX
  if (digits.length === 11 && digits.startsWith("01")) {
    return sha256Hex(`88${digits}`);
  }
  return sha256Hex(digits);
}

function normalizeLowerTrimHash(raw?: string | null): string | null {
  const cleaned = raw?.trim().toLowerCase();
  return cleaned ? sha256Hex(cleaned) : null;
}

function splitName(fullName?: string | null): { first: string | null; last: string | null } {
  const parts = (fullName || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: null, last: null };
  if (parts.length === 1) return { first: parts[0], last: null };
  return { first: parts[0], last: parts[parts.length - 1] };
}

function buildMetaUserData(params: {
  email?: string | null;
  phone?: string | null;
  fullName?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  externalId?: string | null;
  clientIp?: string | null;
  clientUserAgent?: string | null;
  fbp?: string | null;
  fbc?: string | null;
}) {
  const { first, last } = splitName(params.fullName);
  const em = normalizeLowerTrimHash(params.email);
  const ph = normalizePhoneForMeta(params.phone);
  const fn = normalizeLowerTrimHash(first);
  const ln = normalizeLowerTrimHash(last);
  const ct = normalizeLowerTrimHash(params.city?.replace(/[^a-zA-Z0-9]/g, ""));
  const st = normalizeLowerTrimHash(params.state?.replace(/[^a-zA-Z0-9]/g, ""));
  const country = normalizeLowerTrimHash(params.country === "Bangladesh" || !params.country ? "bd" : params.country.slice(0, 2));
  const ext = params.externalId ? sha256Hex(params.externalId) : null;

  const userData: Record<string, unknown> = {};
  if (em) userData.em = [em];
  if (ph) userData.ph = [ph];
  if (fn) userData.fn = [fn];
  if (ln) userData.ln = [ln];
  if (ct) userData.ct = [ct];
  if (st) userData.st = [st];
  if (country) userData.country = [country];
  if (ext) userData.external_id = [ext];
  if (params.clientIp) userData.client_ip_address = params.clientIp;
  if (params.clientUserAgent) userData.client_user_agent = params.clientUserAgent;
  if (params.fbp) userData.fbp = params.fbp;
  if (params.fbc) userData.fbc = params.fbc;

  return userData;
}

async function postMetaCapiEvent(params: {
  pixelId: string;
  accessToken: string;
  testEventCode?: string | null;
  eventName: string;
  eventId: string;
  sourceUrl?: string;
  userData: Record<string, unknown>;
  customData: Record<string, unknown>;
}) {
  const pixelId = params.pixelId.trim();
  const accessToken = params.accessToken.trim();
  if (!pixelId || !accessToken) return;

  const endpoint = `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(accessToken)}`;

  const payload: Record<string, unknown> = {
    data: [
      {
        event_name: params.eventName,
        event_time: Math.floor(Date.now() / 1000),
        event_id: params.eventId,
        action_source: "website",
        ...(params.sourceUrl ? { event_source_url: params.sourceUrl } : {}),
        user_data: params.userData,
        custom_data: params.customData,
      },
    ],
  };

  if (params.testEventCode?.trim()) {
    payload.test_event_code = params.testEventCode.trim();
  }

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.warn(`[Tracking/MetaCAPI] Pixel ${pixelId} (${params.eventName}) HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }
  } catch (err) {
    console.warn(`[Tracking/MetaCAPI] Pixel ${pixelId} (${params.eventName}) failed:`, err instanceof Error ? err.message : err);
  }
}

async function postGa4MeasurementEvent(params: {
  measurementId: string;
  apiSecret: string;
  clientId: string;
  userId?: string | null;
  eventName: string;
  eventParams: Record<string, unknown>;
}) {
  const measurementId = params.measurementId.trim();
  const apiSecret = params.apiSecret.trim();
  if (!measurementId || !apiSecret) return;

  const endpoint = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: params.clientId,
        ...(params.userId ? { user_id: params.userId } : {}),
        events: [
          {
            name: params.eventName,
            params: params.eventParams,
          },
        ],
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      console.warn(`[Tracking/GA4MP] ${measurementId} (${params.eventName}) HTTP ${res.status}`);
    }
  } catch (err) {
    console.warn(`[Tracking/GA4MP] ${measurementId} (${params.eventName}) failed:`, err instanceof Error ? err.message : err);
  }
}

function buildCustomDataFromItems(
  items: ITrackingLineItem[],
  extras: { currency?: string; value?: number; orderId?: string; searchString?: string }
) {
  const totalQty = items.reduce((sum, it) => sum + Math.max(1, it.quantity), 0);
  const data: Record<string, unknown> = {
    currency: extras.currency || "BDT",
    content_type: "product",
  };
  if (typeof extras.value === "number") {
    data.value = Math.round(extras.value * 100) / 100;
  }
  if (extras.orderId) data.order_id = extras.orderId;
  if (extras.searchString) data.search_string = extras.searchString;
  if (items.length > 0) {
    data.content_ids = items.map((it) => it.id);
    data.contents = items.map((it) => ({
      id: it.id,
      quantity: it.quantity,
      item_price: it.price,
    }));
    data.num_items = totalQty;
    if (items.length === 1) {
      data.content_name = items[0].name;
      if (items[0].category) data.content_category = items[0].category;
    }
  }
  return data;
}

/**
 * Dispatch authoritative Server-Side Purchase tracking to Platform & Vendor CAPI / GA4 MP.
 * Always runs outside the DB transaction so checkout never slows down or fails.
 */
export async function dispatchOrderPurchaseTracking(payload: IOrderPurchaseTrackingPayload): Promise<void> {
  const settings: Record<string, any> = await getAllSettings().catch(() => ({} as Record<string, any>));
  const ctx = payload.context || {};
  const baseEventId = ctx.eventId?.trim() || `purchase-${payload.orderNumber}`;
  const gaClientId = ctx.gaClientId?.trim() || ctx.fbp?.trim() || `srv.${payload.userId || payload.orderId}`;

  const userData = buildMetaUserData({
    email: payload.customerEmail,
    phone: payload.customerPhone,
    fullName: payload.customerName,
    city: payload.city,
    state: payload.state,
    country: payload.country,
    externalId: payload.userId || payload.customerPhone || payload.orderId,
    clientIp: ctx.clientIp,
    clientUserAgent: ctx.clientUserAgent,
    fbp: ctx.fbp,
    fbc: ctx.fbc,
  });

  const tasks: Promise<void>[] = [];

  // 1. Platform Meta CAPI Purchase
  const platformPixelId = typeof settings.facebook_pixel_id === "string" ? settings.facebook_pixel_id.trim() : "";
  const platformCapiToken = typeof settings.facebook_capi_token === "string" ? settings.facebook_capi_token.trim() : "";
  const platformTestCode = typeof settings.facebook_test_event_code === "string" ? settings.facebook_test_event_code.trim() : "";

  if (platformPixelId && platformCapiToken) {
    tasks.push(
      postMetaCapiEvent({
        pixelId: platformPixelId,
        accessToken: platformCapiToken,
        testEventCode: platformTestCode,
        eventName: "Purchase",
        eventId: baseEventId,
        sourceUrl: ctx.sourceUrl,
        userData,
        customData: buildCustomDataFromItems(payload.items, {
          currency: "BDT",
          value: toTaka(payload.totalAmount),
          orderId: payload.orderNumber,
        }),
      })
    );
  }

  // 2. Platform GA4 Measurement Protocol Purchase
  const platformGaId = typeof settings.google_analytics_id === "string" ? settings.google_analytics_id.trim() : "";
  const platformGaSecret = typeof settings.ga_api_secret === "string" ? settings.ga_api_secret.trim() : "";

  if (platformGaId && platformGaSecret) {
    tasks.push(
      postGa4MeasurementEvent({
        measurementId: platformGaId,
        apiSecret: platformGaSecret,
        clientId: gaClientId,
        userId: payload.userId,
        eventName: "purchase",
        eventParams: {
          transaction_id: payload.orderNumber,
          currency: "BDT",
          value: toTaka(payload.totalAmount),
          shipping: toTaka(payload.shippingFee),
          tax: toTaka(payload.tax),
          ...(payload.couponCode ? { coupon: payload.couponCode } : {}),
          items: payload.items.map((it) => ({
            item_id: it.id,
            item_name: it.name,
            ...(it.variant ? { item_variant: it.variant } : {}),
            ...(it.category ? { item_category: it.category } : {}),
            price: it.price,
            quantity: it.quantity,
          })),
        },
      })
    );
  }

  // 3. Per-Seller Scoped SubOrder Tracking (only if enabled globally by Admin)
  const vendorPixelsEnabled = settings.enable_vendor_pixels !== false;
  const vendorSellerIds = [
    ...new Set(
      payload.subOrders
        .filter((so) => !so.isPlatformOwned && Boolean(so.sellerId))
        .map((so) => so.sellerId as string)
    ),
  ];

  if (vendorPixelsEnabled && vendorSellerIds.length > 0) {
    const sellers = await db.orm.public.SellerProfile
      .where((sp) => sp.id.in(vendorSellerIds))
      .select("id", "metaPixelId", "metaCapiToken", "metaTestEventCode", "gaMeasurementId", "gaApiSecret")
      .all();

    const sellerMap = new Map(sellers.map((s) => [s.id, s]));

    for (const subOrder of payload.subOrders) {
      if (subOrder.isPlatformOwned || !subOrder.sellerId) continue;
      const seller = sellerMap.get(subOrder.sellerId);
      if (!seller) continue;

      const sellerEventId = `${baseEventId}-${subOrder.sellerId}`;

      if (seller.metaPixelId && seller.metaCapiToken) {
        tasks.push(
          postMetaCapiEvent({
            pixelId: seller.metaPixelId,
            accessToken: seller.metaCapiToken,
            testEventCode: seller.metaTestEventCode,
            eventName: "Purchase",
            eventId: sellerEventId,
            sourceUrl: ctx.sourceUrl,
            userData,
            customData: buildCustomDataFromItems(subOrder.items, {
              currency: "BDT",
              value: toTaka(subOrder.totalAmount),
              orderId: subOrder.subOrderNumber,
            }),
          })
        );
      }

      if (seller.gaMeasurementId && seller.gaApiSecret) {
        tasks.push(
          postGa4MeasurementEvent({
            measurementId: seller.gaMeasurementId,
            apiSecret: seller.gaApiSecret,
            clientId: gaClientId,
            userId: payload.userId,
            eventName: "purchase",
            eventParams: {
              transaction_id: subOrder.subOrderNumber,
              currency: "BDT",
              value: toTaka(subOrder.totalAmount),
              shipping: toTaka(subOrder.shippingFee),
              items: subOrder.items.map((it) => ({
                item_id: it.id,
                item_name: it.name,
                ...(it.variant ? { item_variant: it.variant } : {}),
                ...(it.category ? { item_category: it.category } : {}),
                price: it.price,
                quantity: it.quantity,
              })),
            },
          })
        );
      }
    }
  }

  await Promise.allSettled(tasks);
}

/**
 * Relay storefront behavioral events (ViewContent, AddToCart, InitiateCheckout, Search)
 * asynchronously to Meta CAPI using exact client `eventId` for deduplication.
 */
export async function relayClientEventToCapi(input: IRelayCapiInput): Promise<void> {
  const settings: Record<string, any> = await getAllSettings().catch(() => ({} as Record<string, any>));

  let userRow: { email?: string | null; phone?: string | null; name?: string | null } | null = null;
  if (input.userId) {
    userRow = await db.orm.public.User
      .where({ id: input.userId })
      .select("email", "phone", "name")
      .first()
      .catch(() => null);
  }

  const userData = buildMetaUserData({
    email: userRow?.email,
    phone: userRow?.phone,
    fullName: userRow?.name,
    externalId: input.userId,
    clientIp: input.clientIp,
    clientUserAgent: input.clientUserAgent,
    fbp: input.fbp,
    fbc: input.fbc,
  });

  const lineItems: ITrackingLineItem[] = (input.items || []).map((it) => ({
    id: it.id,
    name: it.name || it.id,
    category: it.category,
    variant: it.variant,
    price: it.price,
    quantity: it.quantity,
  }));

  const customData = buildCustomDataFromItems(lineItems, {
    currency: input.currency || "BDT",
    value: input.value,
    searchString: input.searchString,
  });

  const tasks: Promise<void>[] = [];

  const platformPixelId = typeof settings.facebook_pixel_id === "string" ? settings.facebook_pixel_id.trim() : "";
  const platformCapiToken = typeof settings.facebook_capi_token === "string" ? settings.facebook_capi_token.trim() : "";
  const platformTestCode = typeof settings.facebook_test_event_code === "string" ? settings.facebook_test_event_code.trim() : "";

  if (platformPixelId && platformCapiToken) {
    tasks.push(
      postMetaCapiEvent({
        pixelId: platformPixelId,
        accessToken: platformCapiToken,
        testEventCode: platformTestCode,
        eventName: input.eventName,
        eventId: input.eventId,
        sourceUrl: input.sourceUrl,
        userData,
        customData,
      })
    );
  }

  const vendorPixelsEnabled = settings.enable_vendor_pixels !== false;
  const uniqueSellerIds = [...new Set((input.sellerIds || []).filter(Boolean))];

  if (vendorPixelsEnabled && uniqueSellerIds.length > 0) {
    const sellers = await db.orm.public.SellerProfile
      .where((sp) => sp.id.in(uniqueSellerIds))
      .select("id", "metaPixelId", "metaCapiToken", "metaTestEventCode")
      .all();

    for (const seller of sellers) {
      if (!seller.metaPixelId || !seller.metaCapiToken) continue;
      tasks.push(
        postMetaCapiEvent({
          pixelId: seller.metaPixelId,
          accessToken: seller.metaCapiToken,
          testEventCode: seller.metaTestEventCode,
          eventName: input.eventName,
          eventId: `${input.eventId}-${seller.id}`,
          sourceUrl: input.sourceUrl,
          userData,
          customData,
        })
      );
    }
  }

  await Promise.allSettled(tasks);
}

export const TrackingService = {
  dispatchOrderPurchaseTracking,
  relayClientEventToCapi,
};
