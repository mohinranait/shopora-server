import { Router } from "express";
import { SettingsController } from "./settings.controller.ts";
import { authGuard } from "../../middlewares/auth.ts";
import { USER_ROLES } from "../../constants/index.ts";

const router = Router();

// Public: Get public-safe website settings (excludes CAPI/MP secrets)
router.get("/", SettingsController.getAllSettings);

// Admin: Get full settings including server-side tracking secrets
router.get("/admin", authGuard(USER_ROLES.ADMIN), SettingsController.getAdminSettings);

// Admin: Update website settings
router.patch(
  "/",
  authGuard(USER_ROLES.ADMIN),
  SettingsController.updateSettings
);

export const SettingsRoutes = router;
