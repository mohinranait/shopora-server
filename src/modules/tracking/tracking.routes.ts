import { Router } from "express";
import { optionalAuth } from "../../middlewares/auth.ts";
import { validateRequest } from "../../middlewares/validate.ts";
import { TrackingController } from "./tracking.controller.ts";
import { relayCapiEventSchema } from "./tracking.validation.ts";

const router = Router();

/**
 * Storefront Server-Side CAPI Relay
 * Optional auth attaches logged-in userId for higher Meta Event Match Quality.
 */
router.post(
  "/capi",
  optionalAuth(),
  validateRequest(relayCapiEventSchema),
  TrackingController.relayCapiEvent
);

export const TrackingRoutes = router;
