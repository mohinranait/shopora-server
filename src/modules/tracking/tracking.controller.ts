import type { Request, Response } from "express";
import { TrackingService } from "./tracking.service.ts";

export function extractRequestTrackingMeta(req: Request) {
  const forwarded = req.headers["x-forwarded-for"];
  const firstForwarded = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === "string"
    ? forwarded.split(",")[0]?.trim()
    : undefined;
  const clientIp = firstForwarded || req.ip || req.socket?.remoteAddress || undefined;
  const uaHeader = req.headers["user-agent"];
  const clientUserAgent = typeof uaHeader === "string" ? uaHeader : undefined;
  return { clientIp, clientUserAgent };
}

export const relayCapiEvent = (req: Request, res: Response) => {
  const { clientIp, clientUserAgent } = extractRequestTrackingMeta(req);
  const body = req.body;

  // Dispatch completely non-blocking so storefront interaction stays instant
  void TrackingService.relayClientEventToCapi({
    ...body,
    userId: req.user?.id ?? null,
    clientIp,
    clientUserAgent,
  }).catch((err) => {
    console.warn("[Tracking/Controller] Non-blocking relay error:", err);
  });

  res.status(202).json({
    success: true,
    message: "Tracking event accepted",
  });
};

export const TrackingController = {
  relayCapiEvent,
};
