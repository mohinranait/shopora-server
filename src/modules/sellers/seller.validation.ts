import { z } from "zod";
import { zPercent } from "../../utils/moneySchema.ts";
import { SELLER_STATUS } from "../../constants/index.ts";

const numericPixelIdSchema = z
  .union([
    z.literal(""),
    z.string().trim().regex(/^\d{10,20}$/, "Meta Pixel ID must be 10–20 digits"),
  ])
  .nullable()
  .optional();

const ga4MeasurementIdSchema = z
  .union([
    z.literal(""),
    z.string().trim().regex(/^G-[A-Z0-9]{6,16}$/i, "GA4 Measurement ID must look like G-XXXXXXXXXX"),
  ])
  .nullable()
  .optional();

export const updateSellerProfileSchema = z.object({
  body: z.object({
    storeName: z.string().min(3).optional(),
    storeSlug: z.string().optional(),
    logoId: z.string().nullable().optional(),
    logoUseMediaId: z.string().nullable().optional(),
    bannerId: z.string().nullable().optional(),
    bannerUseMediaId: z.string().nullable().optional(),
    storeLogo: z.string().nullable().optional(),
    storeBanner: z.string().nullable().optional(),
    storeDescription: z.string().optional(),
    phone: z.string().optional(),
    businessAddress: z.string().optional(),
    bankName: z.string().optional(),
    bankAccountNumber: z.string().optional(),
    bankRouting: z.string().optional(),
    bkashOrNagad: z.string().optional(),
    bankAccountDetails: z.string().optional(),
    isHolidayMode: z.boolean().optional(),
    holidayMessage: z.string().nullable().optional(),
    metaPixelId: numericPixelIdSchema,
    metaCapiToken: z.string().trim().max(500).nullable().optional(),
    metaTestEventCode: z.string().trim().max(64).nullable().optional(),
    gaMeasurementId: ga4MeasurementIdSchema,
    gaApiSecret: z.string().trim().max(200).nullable().optional(),
  }),
});

export const reviewSellerApplicationSchema = z.object({
  body: z.object({
    status: z.enum([
      SELLER_STATUS.APPROVED,
      SELLER_STATUS.REJECTED,
      SELLER_STATUS.SUSPENDED,
      SELLER_STATUS.PENDING,
    ]),
    rejectionReason: z.string().optional(),
    commissionRate: zPercent().optional(), // Custom commission % (e.g. 8.5%)
    isVerified: z.boolean().optional(),
  }),
});

export const sendSellerNoticeSchema = z.object({
  body: z.object({
    title: z.string().min(2, "Title is required"),
    message: z.string().min(5, "Message must be at least 5 characters"),
  }),
});
