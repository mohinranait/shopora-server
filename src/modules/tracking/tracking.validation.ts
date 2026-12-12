import { z } from "zod";

const capiItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  category: z.string().optional(),
  variant: z.string().optional(),
  quantity: z.number().int().positive().default(1),
  price: z.number().nonnegative(),
});

export const relayCapiEventSchema = z.object({
  body: z.object({
    eventName: z.enum(["PageView", "ViewContent", "AddToCart", "InitiateCheckout", "Search"]),
    eventId: z.string().min(4).max(120),
    sourceUrl: z.string().max(1000).optional(),
    fbp: z.string().max(200).optional(),
    fbc: z.string().max(200).optional(),
    currency: z.string().max(10).default("BDT").optional(),
    value: z.number().nonnegative().optional(),
    searchString: z.string().max(300).optional(),
    items: z.array(capiItemSchema).max(100).optional(),
    /** Optional scoped seller IDs (for ViewContent / AddToCart / InitiateCheckout) */
    sellerIds: z.array(z.string().min(1)).max(25).optional(),
  }),
});
