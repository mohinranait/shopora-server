import { db } from "../../config/db.ts";
import { toPaisa, toTaka, paisaToTaka, percentOfPaisa, toDb, toDbOrNull, MAX_MONEY } from "../../utils/money.ts";

/** Keep user-supplied price filters inside what a numeric(12,2) column can compare against */
const clampMoney = (v: number) => Math.max(-MAX_MONEY, Math.min(MAX_MONEY, v));
import { AppError } from "../../errors/AppError.ts";
import { slugify, generateSKU } from "../../utils/slugify.ts";
import { getPublicSettings } from "../settings/settings.service.ts";
import {
  PRODUCT_APPROVAL_STATUS,
  PRODUCT_STATUS,
  PRODUCT_TYPE,
  USER_ROLES,
  SELLER_STATUS,
} from "../../constants/index.ts";

import type {
  IProductFilterOptions,
  IResolvedFilters,
  FacetKey,
  IProductAuthUser,
  IProductCreateInput,
  IProductUpdateInput,
  IProductVariantInput,
  IProductDetail,
} from "./product.interface.ts";

export type { IProductFilterOptions };

const splitList = (value?: string) =>
  (value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

/**
 * Resolve slug/id based filters (category, brand, seller) into numeric ids in parallel
 */
const resolveFilters = async (filters: IProductFilterOptions): Promise<IResolvedFilters> => {
  const resolved: IResolvedFilters = { unresolved: false };

  const categoryTask = (async () => {
    if (!filters.category) return;
    const categories = await db.orm.public.Category.select("id", "slug", "parentId").all();
    const root = categories.find((c) => c.slug === filters.category || c.id === filters.category);
    if (!root) {
      resolved.unresolved = true;
      return;
    }
    const childrenOf = new Map<string, string[]>();
    for (const c of categories) {
      if (c.parentId == null) continue;
      childrenOf.set(c.parentId, [...(childrenOf.get(c.parentId) ?? []), c.id]);
    }
    const ids: string[] = [];
    const stack = [root.id];
    while (stack.length) {
      const id = stack.pop()!;
      ids.push(id);
      stack.push(...(childrenOf.get(id) ?? []));
    }
    resolved.categoryIds = ids;
  })();

  const brandTask = (async () => {
    const values = splitList(filters.brand);
    if (values.length === 0) return;
    const brands = await db.orm.public.Brand.where((b, { fns }) => fns.or(b.slug.in(values), b.id.in(values))).select("id").all();
    const ids = brands.map((b) => b.id);
    if (ids.length === 0) resolved.unresolved = true;
    else resolved.brandIds = ids;
  })();

  const sellerTask = (async () => {
    if (!filters.sellerUserId) return;
    const seller = await db.orm.public.SellerProfile.where({ userId: filters.sellerUserId }).first();
    if (seller) {
      resolved.sellerProfileId = seller.id;
    } else {
      resolved.unresolved = true;
    }
  })();

  await Promise.all([categoryTask, brandTask, sellerTask]);
  return resolved;
};

/**
 * Build the filtered product query. `omit` skips one filter group, which is
 * used for facet counts (e.g. brand counts ignore the currently selected brand).
 */
const buildProductQuery = (
  filters: IProductFilterOptions,
  resolved: IResolvedFilters,
  omit?: FacetKey
) => {
  let query = db.orm.public.Product;

  // Role based filtering: By default public users only see APPROVED & PUBLISHED products
  if (!filters.isAdmin && !filters.sellerUserId) {
    query = query
      .where({ approvalStatus: PRODUCT_APPROVAL_STATUS.APPROVED })
      .where({ status: PRODUCT_STATUS.PUBLISHED });
  } else if (filters.sellerUserId) {
    if (resolved.sellerProfileId) {
      query = query.where({ sellerId: resolved.sellerProfileId });
    } else {
      query = query.where({ sellerId: "__NON_EXISTENT__" });
    }
    if (filters.approvalStatus) {
      query = query.where({ approvalStatus: filters.approvalStatus });
    }
    if (filters.status) {
      query = query.where({ status: filters.status });
    }
  } else if (filters.isAdmin) {
    if (filters.approvalStatus) {
      query = query.where({ approvalStatus: filters.approvalStatus });
    }
    if (filters.status) {
      query = query.where({ status: filters.status });
    }
  }

  if (omit !== "category" && resolved.categoryIds) {
    const ids = resolved.categoryIds;
    query = query.where((p) => p.categoryId.in(ids));
  }
  if (omit !== "brand" && resolved.brandIds) {
    const ids = resolved.brandIds;
    query = query.where((p) => p.brandId.in(ids));
  }
  if (filters.sellerId !== undefined) {
    query = query.where({ sellerId: filters.sellerId });
  }
  if (filters.isPlatformOwned !== undefined) {
    query = query.where({ isPlatformOwned: filters.isPlatformOwned });
  }
  if (filters.isLowStock) {
    query = query.where((p) => p.stock.lte(p.lowStockThreshold));
  }
  if (filters.isFeatured !== undefined) {
    query = query.where({ isFeatured: filters.isFeatured });
  }
  if (filters.isTrending !== undefined) {
    query = query.where({ isTrending: filters.isTrending });
  }
  if (filters.isFreeShipping) {
    query = query.where({ isFreeShipping: true });
  }
  if (filters.inStock) {
    query = query.where((p) => p.stock.gt(0));
  }
  if (filters.minRating !== undefined) {
    query = query.where((p) => p.ratingAverage.gte(filters.minRating!));
  }
  if (omit !== "price" && filters.minPrice !== undefined) {
    query = query.where((p) => p.basePrice.gte(toDb(clampMoney(filters.minPrice!))));
  }
  if (omit !== "price" && filters.maxPrice !== undefined) {
    query = query.where((p) => p.basePrice.lte(toDb(clampMoney(filters.maxPrice!))));
  }
  if (filters.search?.trim()) {
    const pattern = `%${filters.search.trim()}%`;
    query = query.where((p, { fns }) =>
      fns.or(p.name.ilike(pattern), p.sku.ilike(pattern), p.shortDescription.ilike(pattern))
    );
  }

  return query;
};

const sanitizePublicSeller = (seller: any, vendorPixelsEnabled: boolean) => {
  if (!seller) return null;
  return {
    id: seller.id,
    storeName: seller.storeName,
    storeSlug: seller.storeSlug,
    logo: seller.logo ?? null,
    storeLogo: seller.logo?.media?.url ?? seller.storeLogo ?? null,
    isVerified: Boolean(seller.isVerified),
    metaPixelId: vendorPixelsEnabled ? seller.metaPixelId ?? null : null,
    gaMeasurementId: vendorPixelsEnabled ? seller.gaMeasurementId ?? null : null,
  };
};

/**
 * Get Paginated and Filtered Products List
 */
export const getAllProducts = async (filters: IProductFilterOptions) => {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 12));
  const offset = (page - 1) * limit;
  const isPublic = !filters.isAdmin && !filters.sellerUserId;

  const resolved = await resolveFilters(filters);

  if (resolved.unresolved) {
    return { products: [], meta: { page, limit, total: 0, totalPages: 0 } };
  }

  const query = buildProductQuery(filters, resolved);

  let sorted;
  if (filters.sortBy === "price_asc") {
    sorted = query.orderBy([(p) => p.basePrice.asc(), (p) => p.id.desc()]);
  } else if (filters.sortBy === "price_desc") {
    sorted = query.orderBy([(p) => p.basePrice.desc(), (p) => p.id.desc()]);
  } else if (filters.sortBy === "popular") {
    sorted = query.orderBy([(p) => p.totalSold.desc(), (p) => p.id.desc()]);
  } else if (filters.sortBy === "top_rated") {
    sorted = query.orderBy([(p) => p.ratingAverage.desc(), (p) => p.ratingCount.desc(), (p) => p.id.desc()]);
  } else {
    sorted = query.orderBy([(p) => p.createdAt.desc(), (p) => p.id.desc()]);
  }

  // Count and page fetch run in parallel using Prisma 8 native relational include
  const [countResult, products] = await Promise.all([
    query.aggregate((a) => ({ total: a.count() })),
    sorted
      .limit(limit)
      .offset(offset)
      .include("mainImage", (u) => u.include("media"))
      .include("category")
      .include("brand", (b) => b.include("logo", (u) => u.include("media")))
      .include("seller", (s) => s.include("logo", (u) => u.include("media")))
      .all(),
  ]);
  const total = Number(countResult.total) || 0;
  const publicSettings = isPublic
    ? await getPublicSettings().catch(() => ({} as Record<string, any>))
    : ({} as Record<string, any>);
  const vendorPixelsEnabled = publicSettings.enable_vendor_pixels !== false;

  const populatedProducts = (products as any[]).map((prod: any) => {
    // Public listings don't need the long description, internal cost price, or private seller fields
    const { description, costPrice, seller, ...rest } = prod;
    return isPublic
      ? { ...rest, seller: sanitizePublicSeller(seller, vendorPixelsEnabled) }
      : prod;
  });

  return {
    products: populatedProducts,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
};

/**
 * Filter facets for the storefront products page: categories and brands with
 * live product counts, plus the price range for the current filter set.
 */
export const getProductFilters = async (filters: IProductFilterOptions) => {
  const publicFilters = { ...filters, isAdmin: false, sellerUserId: undefined };
  const resolved = await resolveFilters(publicFilters);

  const [categoryGroups, brandGroups, priceRange, allCategories, allBrands] = await Promise.all([
    buildProductQuery(publicFilters, resolved, "category")
      .groupBy("categoryId")
      .aggregate((a) => ({ count: a.count() })),
    buildProductQuery(publicFilters, resolved, "brand")
      .groupBy("brandId")
      .aggregate((a) => ({ count: a.count() })),
    buildProductQuery(publicFilters, resolved, "price").aggregate((a) => ({
      min: a.min("basePrice"),
      max: a.max("basePrice"),
    })),
    db.orm.public.Category.where({ isActive: true })
      .orderBy((c) => c.displayOrder.asc())
      .select("id", "name", "slug", "parentId")
      .all(),
    db.orm.public.Brand.where({ isActive: true }).select("id", "name", "slug", "logoId").all(),
  ]);

  // Category tree with counts rolled up into parents
  const directCount = new Map(categoryGroups.map((g) => [g.categoryId, Number(g.count) || 0]));
  type CategoryNode = { id: string; name: string; slug: string; parentId: string | null; count: number; children: CategoryNode[] };
  const nodes = new Map<string, CategoryNode>(
    allCategories.map((c) => [
      c.id,
      { id: c.id, name: c.name, slug: c.slug, parentId: c.parentId ?? null, count: 0, children: [] },
    ])
  );
  const roots: CategoryNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId != null ? nodes.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const rollUp = (node: CategoryNode): number => {
    node.count = (directCount.get(node.id) ?? 0) + node.children.reduce((sum, c) => sum + rollUp(c), 0);
    return node.count;
  };
  roots.forEach(rollUp);

  const brandCount = new Map(brandGroups.map((g) => [g.brandId, Number(g.count) || 0]));
  const brands = allBrands
    .map((b) => ({ ...b, count: brandCount.get(b.id) ?? 0 }))
    .filter((b) => b.count > 0 || resolved.brandIds?.includes(b.id))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return {
    categories: roots,
    brands,
    price: {
      min: priceRange.min == null ? 0 : Math.floor(Number(priceRange.min)),
      max: priceRange.max == null ? 0 : Math.ceil(Number(priceRange.max)),
    },
  };
};

/**
 * Helper: Populate full product relations (category, brand, seller, media, images, attributes, variants, reviews)
 */
export const populateProductDetails = async (rawProduct: any, requestingUser?: any) => {
  // If product is not approved or not published, allow only its seller or admin to view
  const isOwner =
    requestingUser &&
    requestingUser.role === USER_ROLES.SELLER &&
    requestingUser.sellerId &&
    requestingUser.sellerId === rawProduct.sellerId;
  const isAdmin = requestingUser && requestingUser.role === USER_ROLES.ADMIN;

  if (
    !isAdmin &&
    !isOwner &&
    (rawProduct.approvalStatus !== PRODUCT_APPROVAL_STATUS.APPROVED ||
      rawProduct.status !== PRODUCT_STATUS.PUBLISHED)
  ) {
    throw new AppError("This product is currently unavailable", 404);
  }

  // 1. Fetch Product with category, brand, seller, and mainImage in ONE native include query
  const product: any = await db.orm.public.Product
    .where({ id: rawProduct.id })
    .include("category")
    .include("brand", (b) => b.include("logo", (u) => u.include("media")))
    .include("seller", (s) => s.include("logo", (u) => u.include("media")))
    .include("mainImage", (u) => u.include("media"))
    .first();

  // 2. Fetch gallery images with their media in ONE native include query
  const images: any[] = await db.orm.public.ProductImage
    .where({ productId: product.id })
    .orderBy((img) => img.displayOrder.asc())
    .include("image", (u) => u.include("media"))
    .all();

  // 3. Fetch selectedAttributes with attribute, attributeValue (including default image), and product swatchImage
  const rawProductAttributes: any[] = await db.orm.public.ProductAttribute
    .where({ productId: product.id })
    .include("attribute")
    .include("values", (v) =>
      v
        .include("swatchImage", (u) => u.include("media"))
        .include("attributeValue", (av) => av.include("image", (u) => u.include("media")))
    )
    .all();

  const selectedAttributes: any[] = rawProductAttributes.map((pa) => ({
    id: pa.id,
    attributeId: pa.attributeId,
    name: pa.attribute?.name || "",
    slug: pa.attribute?.slug || "",
    type: pa.attribute?.type || "SELECT",
    description: pa.attribute?.description || null,
    isVariation: pa.isVariation,
    values: (pa.values || []).map((pav: any) => ({
      id: pav.id,
      attributeValueId: pav.attributeValue?.id || pav.attributeValueId || null,
      value: pav.attributeValue?.value || pav.customValue || "",
      customValue: pav.customValue ?? null,
      colorCode: pav.attributeValue?.colorCode || null,
      swatchImageId: pav.swatchImageId ?? pav.swatchImage?.id ?? null,
      swatchImage: pav.swatchImage ?? null,
      image: pav.attributeValue?.image ?? null,
      displayOrder: pav.attributeValue?.displayOrder || 0,
    })),
  }));

  // 4. Fetch variants with image, media and all attribute values in ONE native include query
  const rawVariants: any[] = await db.orm.public.ProductVariant
    .where({ productId: product.id })
    .include("image", (u) => u.include("media"))
    .include("attributeValues", (av) => av.include("attribute").include("attributeValue"))
    .all();

  const variants: any[] = rawVariants.map((v) => {
    const derivedAttributes: Record<string, string> =
      v.attributes && typeof v.attributes === "object" && !Array.isArray(v.attributes)
        ? { ...(v.attributes as Record<string, string>) }
        : {};
    for (const vav of v.attributeValues || []) {
      const attrKey = vav.attribute?.name;
      const attrVal = vav.attributeValue?.value;
      if (attrKey && attrVal && !derivedAttributes[attrKey]) {
        derivedAttributes[attrKey] = attrVal;
      }
    }

    return {
      id: v.id,
      productId: v.productId,
      sku: v.sku,
      title: v.title,
      price: v.price,
      comparePrice: v.comparePrice,
      costPrice: isOwner || isAdmin ? v.costPrice : undefined,
      stock: v.stock,
      lowStockThreshold: v.lowStockThreshold,
      imageId: v.imageId,
      barcode: v.barcode,
      weightKg: v.weightKg,
      dimensions: v.dimensions,
      attributes: derivedAttributes,
      isDefault: v.isDefault,
      isActive: v.isActive,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
      image: v.image ?? null,
      useMedia: v.image ?? null,
      attributeValues: (v.attributeValues || []).map((vav: any) => ({
        id: vav.id,
        attributeId: vav.attributeId,
        attributeName: vav.attribute?.name || "",
        attributeSlug: vav.attribute?.slug || "",
        attributeValueId: vav.attributeValueId,
        value: vav.attributeValue?.value || "",
        colorCode: vav.attributeValue?.colorCode || null,
      })),
      attributeValueIds: (v.attributeValues || []).map((x: any) => x.attributeValueId),
    };
  });

  const [reviews, publicSettings] = await Promise.all([
    db.orm.public.ProductReview
      .where({ productId: product.id })
      .where({ isApproved: true })
      .orderBy((r) => r.createdAt.desc())
      .limit(10)
      .all(),
    getPublicSettings().catch(() => ({} as Record<string, any>)),
  ]);

  const vendorPixelsEnabled = publicSettings.enable_vendor_pixels !== false;
  const sanitizedSeller = sanitizePublicSeller(product.seller, vendorPixelsEnabled);

  const sanitizedProduct = isOwner || isAdmin ? product : { ...product, costPrice: undefined };

  return {
    ...sanitizedProduct,
    seller: sanitizedSeller,
    images,
    selectedAttributes,
    variants,
    reviews,
  };
};

/**
 * Get Product Details by Slug (including full images, variants, category, brand, seller)
 */
export const getProductBySlug = async (slug: string, requestingUser?: any) => {
  const product = await db.orm.public.Product.where({ slug }).first();
  if (!product) {
    throw new AppError("Product not found", 404);
  }
  return await populateProductDetails(product, requestingUser);
};

/**
 * Get Product Details by ID (for admin/seller editing and detail viewing)
 */
export const getProductById = async (id: string, requestingUser?: any) => {
  const product = await db.orm.public.Product.where({ id }).first();
  if (!product) {
    throw new AppError("Product not found", 404);
  }
  return await populateProductDetails(product, requestingUser);
};

/**
 * Persist ProductAttribute and ProductAttributeValue rows (including per-value swatchImageId)
 * and return an attributeValueId -> swatchImageId lookup for variant fallback inheritance.
 */
async function persistSelectedAttributes(
  tx: any,
  productId: string,
  selectedAttributes: NonNullable<IProductCreateInput["selectedAttributes"]>
): Promise<Map<string, string>> {
  const swatchImageByValueId = new Map<string, string>();

  for (const attrItem of selectedAttributes) {
    const prodAttr = await tx.orm.public.ProductAttribute.create({
      productId,
      attributeId: attrItem.attributeId,
      isVariation: attrItem.isVariation || false,
    });

    if (Array.isArray(attrItem.values)) {
      for (const val of attrItem.values) {
        const strVal = String(val).trim();
        const swatchImageId = attrItem.swatchImages?.[strVal] ?? null;
        const attrVal = await tx.orm.public.AttributeValue.where({ id: strVal }).first();
        if (attrVal) {
          if (swatchImageId) {
            swatchImageByValueId.set(attrVal.id, swatchImageId);
          }
          await tx.orm.public.ProductAttributeValue.create({
            productAttributeId: prodAttr.id,
            attributeValueId: attrVal.id,
            swatchImageId,
            customValue: null,
          });
        } else {
          await tx.orm.public.ProductAttributeValue.create({
            productAttributeId: prodAttr.id,
            attributeValueId: null,
            swatchImageId,
            customValue: strVal,
          });
        }
      }
    }
  }

  return swatchImageByValueId;
}

function resolveInheritedVariantImageId(
  v: IProductVariantInput,
  swatchImageByValueId: Map<string, string>
): string | null {
  const explicit = v.imageId ?? v.useMediaId ?? null;
  if (explicit) return explicit;
  if (Array.isArray(v.attributeValueIds)) {
    for (const valId of v.attributeValueIds) {
      const swatchId = swatchImageByValueId.get(valId);
      if (swatchId) return swatchId;
    }
  }
  return null;
}

/**
 * Create a new product (Platform-owned if Admin, or Vendor-owned if Seller)
 */
export const createProduct = async (
  user: IProductAuthUser,
  payload: IProductCreateInput
) => {
  // Validate category
  const category = await db.orm.public.Category.where({ id: payload.categoryId }).first();
  if (!category) {
    throw new AppError("Category not found", 404);
  }

  // Validate brand if provided
  if (payload.brandId) {
    const brand = await db.orm.public.Brand.where({ id: payload.brandId }).first();
    if (!brand) {
      throw new AppError("Brand not found", 404);
    }
  }

  let isPlatformOwned = false;
  let sellerId: string | null = null;
  let approvalStatus: string = PRODUCT_APPROVAL_STATUS.PENDING;

  if (user.role === USER_ROLES.ADMIN) {
    isPlatformOwned = true;
    sellerId = null;
    approvalStatus = PRODUCT_APPROVAL_STATUS.APPROVED; // Admin products are auto-approved
  } else if (user.role === USER_ROLES.SELLER) {
    if (!user.sellerId) {
      throw new AppError("Seller profile not found. Please complete seller registration.", 403);
    }
    const seller = await db.orm.public.SellerProfile.where({ id: user.sellerId }).first();
    if (!seller || seller.status !== SELLER_STATUS.APPROVED) {
      throw new AppError("Your seller account is pending approval or suspended. You cannot upload products yet.", 403);
    }
    isPlatformOwned = false;
    sellerId = user.sellerId;
    approvalStatus = PRODUCT_APPROVAL_STATUS.PENDING; // Needs admin approval
  } else {
    throw new AppError("Unauthorized to create products", 403);
  }

  // Generate unique slug
  let slug = slugify(payload.name);
  const existing = await db.orm.public.Product.where({ slug }).first();
  if (existing) {
    slug = `${slug}-${Math.floor(1000 + Math.random() * 9000)}`;
  }

  // Generate master SKU
  const productSKU = payload.sku || generateSKU(isPlatformOwned ? "SHO-ADM" : "SHO-VND");

  // Calculate total stock if variable product
  let calculatedStock = payload.stock || 0;
  if (payload.productType === PRODUCT_TYPE.VARIABLE && Array.isArray(payload.variants) && payload.variants.length > 0) {
    calculatedStock = payload.variants.reduce((acc: number, v: IProductVariantInput) => acc + (v.stock || 0), 0);
  }

  // Transaction to create product, gallery images and variants
  return await db.transaction(async (tx) => {
    // 1. Create main product record
    const newProduct = await tx.orm.public.Product.create({
      name: payload.name,
      slug,
      sku: productSKU,
      shortDescription: payload.shortDescription ?? null,
      description: payload.description,
      categoryId: payload.categoryId,
      brandId: payload.brandId ?? null,
      sellerId,
      isPlatformOwned,
      approvalStatus,
      status: PRODUCT_STATUS.PUBLISHED,
      productType: payload.productType || PRODUCT_TYPE.SIMPLE,
      basePrice: toDb(payload.basePrice),
      comparePrice: toDbOrNull(payload.comparePrice),
      costPrice: toDbOrNull(payload.costPrice),
      stock: calculatedStock,
      lowStockThreshold: payload.lowStockThreshold || 5,
      mainImageId: payload.mainImageId ?? payload.mainImageUseMediaId ?? null,
      tags: payload.tags || [],
      bundleProductIds: payload.bundleProductIds || [],
      warranty: payload.warranty ?? null,
      weightKg: payload.weightKg ?? null,
      dimensions: payload.dimensions ?? null,
      videoUrl: payload.videoUrl ?? null,
      trackStock: payload.trackStock !== undefined ? payload.trackStock : true,
      isFreeShipping: payload.isFreeShipping ?? false,
      metaTitle: payload.metaTitle ?? payload.name,
      metaDescription: payload.metaDescription ?? payload.shortDescription ?? null,
      metaKeywords: payload.metaKeywords ?? null,
      isFeatured: payload.isFeatured || false,
      isTrending: payload.isTrending || false,
    });

    // 2. Insert gallery images if provided
    if (Array.isArray(payload.images) && payload.images.length > 0) {
      for (const img of payload.images) {
        const targetImgId = img.imageId ?? img.useMediaId;
        if (!targetImgId) continue;
        await tx.orm.public.ProductImage.create({
          productId: newProduct.id,
          altText: img.altText ?? null,
          displayOrder: img.displayOrder || 0,
          isPrimary: img.isPrimary || false,
          imageId: targetImgId,
        });
      }
    }

    // 3. Insert Selected Product Attributes & Attribute Values (with optional per-product swatch images)
    let swatchImageByValueId = new Map<string, string>();
    if (Array.isArray(payload.selectedAttributes) && payload.selectedAttributes.length > 0) {
      swatchImageByValueId = await persistSelectedAttributes(
        tx,
        newProduct.id,
        payload.selectedAttributes
      );
    }

    // 4. Insert product variants if variable product
    if (payload.productType === PRODUCT_TYPE.VARIABLE && Array.isArray(payload.variants)) {
      for (let i = 0; i < payload.variants.length; i++) {
        const v = payload.variants[i];
        const vSku = v.sku || `${newProduct.sku}-VAR${i + 1}`;
        const targetVarImgId = resolveInheritedVariantImageId(v, swatchImageByValueId);

        const variant = await tx.orm.public.ProductVariant.create({
          productId: newProduct.id,
          sku: vSku,
          title: v.title,
          price: toDb(v.price),
          comparePrice: toDbOrNull(v.comparePrice),
          costPrice: toDbOrNull(v.costPrice),
          stock: v.stock || 0,
          lowStockThreshold: v.lowStockThreshold || 5,
          imageId: targetVarImgId,
          attributes: v.attributes || {},
          barcode: v.barcode ?? null,
          weightKg: v.weightKg ?? null,
          dimensions: v.dimensions ?? null,
          isDefault: v.isDefault || false,
          isActive: v.isActive !== false,
        });

        // Insert variant attribute values in ProductVariantAttributeValue
        if (Array.isArray(v.attributeValueIds) && v.attributeValueIds.length > 0) {
          for (const attrValId of v.attributeValueIds) {
            const av = await tx.orm.public.AttributeValue.where({ id: attrValId }).first();
            if (av) {
              await tx.orm.public.ProductVariantAttributeValue.create({
                variantId: variant.id,
                attributeId: av.attributeId,
                attributeValueId: av.id,
              });
            }
          }
        }
      }
    }

    return newProduct;
  });
};

/**
 * Update an existing product
 */
export const updateProduct = async (
  id: string,
  user: IProductAuthUser,
  payload: IProductUpdateInput
) => {
  const product = await db.orm.public.Product.where({ id }).first();
  if (!product) {
    throw new AppError("Product not found", 404);
  }

  // Authorization check
  if (user.role === USER_ROLES.SELLER) {
    if (product.sellerId !== user.sellerId) {
      throw new AppError("You can only edit your own products", 403);
    }
  }

  return await db.transaction(async (tx) => {
    const updateData: any = {};
    if (payload.name) {
      updateData.name = payload.name;
      updateData.slug = slugify(payload.name);
    }
    if (payload.shortDescription !== undefined) updateData.shortDescription = payload.shortDescription;
    if (payload.description !== undefined) updateData.description = payload.description;
    if (payload.categoryId !== undefined) updateData.categoryId = payload.categoryId;
    if (payload.brandId !== undefined) updateData.brandId = payload.brandId;
    if (payload.basePrice !== undefined) updateData.basePrice = toDb(payload.basePrice);
    if (payload.comparePrice !== undefined) updateData.comparePrice = toDbOrNull(payload.comparePrice);
    if (payload.costPrice !== undefined) updateData.costPrice = toDbOrNull(payload.costPrice);
    if (payload.lowStockThreshold !== undefined) updateData.lowStockThreshold = payload.lowStockThreshold;
    if (payload.mainImageId !== undefined || payload.mainImageUseMediaId !== undefined) {
      updateData.mainImageId = payload.mainImageId !== undefined ? payload.mainImageId : payload.mainImageUseMediaId;
    }
    if (payload.status !== undefined) updateData.status = payload.status;
    if (payload.productType !== undefined) updateData.productType = payload.productType;
    if (payload.tags !== undefined) updateData.tags = payload.tags;
    if (payload.bundleProductIds !== undefined) updateData.bundleProductIds = payload.bundleProductIds;
    if (payload.warranty !== undefined) updateData.warranty = payload.warranty;
    if (payload.weightKg !== undefined) updateData.weightKg = payload.weightKg;
    if (payload.dimensions !== undefined) updateData.dimensions = payload.dimensions;
    if (payload.videoUrl !== undefined) updateData.videoUrl = payload.videoUrl;
    if (payload.trackStock !== undefined) updateData.trackStock = payload.trackStock;
    if (payload.isFreeShipping !== undefined) updateData.isFreeShipping = payload.isFreeShipping;
    if (payload.metaTitle !== undefined) updateData.metaTitle = payload.metaTitle;
    if (payload.metaDescription !== undefined) updateData.metaDescription = payload.metaDescription;
    if (payload.metaKeywords !== undefined) updateData.metaKeywords = payload.metaKeywords;
    if (payload.isFeatured !== undefined) updateData.isFeatured = payload.isFeatured;
    if (payload.isTrending !== undefined) updateData.isTrending = payload.isTrending;

    // Handle gallery images update if provided
    if (Array.isArray(payload.images)) {
      await tx.orm.public.ProductImage.where({ productId: id }).delete();
      for (const img of payload.images) {
        const targetImgId = img.imageId ?? img.useMediaId;
        if (!targetImgId) continue;
        await tx.orm.public.ProductImage.create({
          productId: id,
          altText: img.altText ?? null,
          displayOrder: img.displayOrder || 0,
          isPrimary: img.isPrimary || false,
          imageId: targetImgId,
        });
      }
    }

    // Handle selectedAttributes update if provided
    let swatchImageByValueId = new Map<string, string>();
    if (Array.isArray(payload.selectedAttributes)) {
      await tx.orm.public.ProductAttribute.where({ productId: id }).delete();
      swatchImageByValueId = await persistSelectedAttributes(tx, id, payload.selectedAttributes);
    }

    // Handle variants update if product is VARIABLE
    const isVariableProduct = payload.productType === PRODUCT_TYPE.VARIABLE || 
      (payload.productType === undefined && product.productType === PRODUCT_TYPE.VARIABLE);

    if (isVariableProduct && Array.isArray(payload.variants) && payload.variants.length > 0) {
      // Recalculate total stock from variants
      updateData.stock = payload.variants.reduce((acc: number, v: any) => acc + (v.stock || 0), 0);
      
      // Cleanup variants removed in UI
      const retainedVariantIds = payload.variants
        .map((v: any) => (v.id ? String(v.id) : null))
        .filter((id: string | null): id is string => id !== null && id.trim() !== "");

      const existingVariants = await tx.orm.public.ProductVariant.where({ productId: id }).all();
      for (const exVar of existingVariants) {
        if (!retainedVariantIds.includes(exVar.id)) {
          await tx.orm.public.ProductVariantAttributeValue.where({ variantId: exVar.id }).delete();
          await tx.orm.public.ProductVariant.where({ id: exVar.id }).delete();
        }
      }

      // Upsert/create variants
      for (const v of payload.variants) {
        const imageId = resolveInheritedVariantImageId(v, swatchImageByValueId);

        let variantId = v.id;
        if (variantId) {
          await tx.orm.public.ProductVariant.where({ id: variantId }).update({
            title: v.title,
            price: toDb(v.price),
            comparePrice: toDbOrNull(v.comparePrice),
            costPrice: toDbOrNull(v.costPrice),
            stock: v.stock || 0,
            lowStockThreshold: v.lowStockThreshold !== undefined ? v.lowStockThreshold : 5,
            imageId,
            attributes: v.attributes || {},
            barcode: v.barcode ?? null,
            weightKg: v.weightKg ?? null,
            dimensions: v.dimensions ?? null,
            isDefault: v.isDefault || false,
            isActive: v.isActive !== false,
          });
        } else {
          const vSku = v.sku || `${product.sku}-VAR${Math.floor(100 + Math.random() * 900)}`;
          const createdVariant = await tx.orm.public.ProductVariant.create({
            productId: product.id,
            sku: vSku,
            title: v.title,
            price: toDb(v.price),
            comparePrice: toDbOrNull(v.comparePrice),
            costPrice: toDbOrNull(v.costPrice),
            stock: v.stock || 0,
            lowStockThreshold: v.lowStockThreshold || 5,
            imageId,
            attributes: v.attributes || {},
            barcode: v.barcode ?? null,
            weightKg: v.weightKg ?? null,
            dimensions: v.dimensions ?? null,
            isDefault: v.isDefault || false,
            isActive: v.isActive !== false,
          });
          variantId = createdVariant.id;
        }

        // Synchronize ProductVariantAttributeValue
        if (Array.isArray(v.attributeValueIds) && variantId) {
          await tx.orm.public.ProductVariantAttributeValue.where({ variantId }).delete();
          for (const attrValId of v.attributeValueIds) {
            const av = await tx.orm.public.AttributeValue.where({ id: attrValId }).first();
            if (av) {
              await tx.orm.public.ProductVariantAttributeValue.create({
                variantId,
                attributeId: av.attributeId,
                attributeValueId: av.id,
              });
            }
          }
        }
      }
    } else {
      // For simple products, assign the stock directly from payload
      if (payload.stock !== undefined) {
        updateData.stock = payload.stock;
      }

      // If switching from variable to simple, remove obsolete variants
      if (payload.productType === PRODUCT_TYPE.SIMPLE) {
        const existingVariants = await tx.orm.public.ProductVariant.where({ productId: id }).all();
        for (const exVar of existingVariants) {
          await tx.orm.public.ProductVariantAttributeValue.where({ variantId: exVar.id }).delete();
          await tx.orm.public.ProductVariant.where({ id: exVar.id }).delete();
        }
      }
    }

    return await tx.orm.public.Product.where({ id }).update(updateData);
  });
};

/**
 * Admin Product Approval / Rejection
 */
export const reviewProductApproval = async (
  id: string,
  payload: { status: string; rejectionReason?: string }
) => {
  const product = await db.orm.public.Product.where({ id }).first();
  if (!product) {
    throw new AppError("Product not found", 404);
  }

  const updated = await db.orm.public.Product.where({ id }).update({
    approvalStatus: payload.status,
    rejectionReason: payload.status === PRODUCT_APPROVAL_STATUS.REJECTED ? payload.rejectionReason ?? "Does not meet platform quality standards" : null,
  });

  // Create notification for seller if vendor product
  if (product.sellerId) {
    const seller = await db.orm.public.SellerProfile.where({ id: product.sellerId }).first();
    if (seller) {
      await db.orm.public.Notification.create({
        userId: seller.userId,
        title: `Product ${payload.status === PRODUCT_APPROVAL_STATUS.APPROVED ? "Approved" : "Rejected"}`,
        message:
          payload.status === PRODUCT_APPROVAL_STATUS.APPROVED
            ? `Your product "${product.name}" has been approved and is now live on Shopora!`
            : `Your product "${product.name}" was rejected. Reason: ${payload.rejectionReason || "Quality check failed"}`,
        type: "PRODUCT_APPROVAL",
        link: `/seller/products`,
      });
    }
  }

  return updated;
};

/**
 * Delete Product
 */
export const deleteProduct = async (
  id: string,
  user: IProductAuthUser
) => {
  const product = await db.orm.public.Product.where({ id }).first();
  if (!product) {
    throw new AppError("Product not found", 404);
  }

  if (user.role === USER_ROLES.SELLER && product.sellerId !== user.sellerId) {
    throw new AppError("You can only delete your own products", 403);
  }

  // Check if product was purchased in orders
  const orderItemCount = await db.orm.public.OrderItem
    .where({ productId: id })
    .aggregate((a) => ({ count: a.count() }));

  if (orderItemCount.count > 0) {
    // Soft archive rather than hard delete to preserve financial & order history
    await db.orm.public.Product.where({ id }).update({
      status: PRODUCT_STATUS.ARCHIVED,
    });
    return { message: "Product has associated orders; it has been archived rather than permanently deleted." };
  }

  await db.orm.public.Product.where({ id }).delete();
  return { message: "Product deleted permanently" };
};

/**
 * Instant Autocomplete Suggestions for live search
 */
export const getAutocompleteSuggestions = async (searchTerm: string) => {
  const q = searchTerm.trim();
  if (!q || q.length < 2) return { products: [], categories: [], brands: [] };

  const pattern = `%${q}%`;
  const [matchedProducts, matchedCategories, matchedBrands] = await Promise.all([
    db.orm.public.Product
      .where({
        status: PRODUCT_STATUS.PUBLISHED,
        approvalStatus: PRODUCT_APPROVAL_STATUS.APPROVED,
      })
      .where((p, { fns }) => fns.or(p.name.ilike(pattern), p.sku.ilike(pattern)))
      .limit(6)
      .all(),
    db.orm.public.Category
      .where((c) => c.name.ilike(pattern))
      .limit(3)
      .all(),
    db.orm.public.Brand
      .where((b) => b.name.ilike(pattern))
      .limit(3)
      .all(),
  ]);

  const useMediaIds = [...new Set(matchedProducts.map((p: any) => p.mainImageId ?? p.mainImageUseMediaId).filter((id): id is string => typeof id === "string" && Boolean(id)))];
  const useMedias = useMediaIds.length ? await db.orm.public.UseMedia.where((um) => um.id.in(useMediaIds)).all() : [];
  const mediaIds = useMedias.map((um) => um.mediaId);
  const medias = mediaIds.length ? await db.orm.public.Media.where((m) => m.id.in(mediaIds)).all() : [];
  const mediaMap = new Map(medias.map((m) => [m.id, m.url]));
  const useMediaMap = new Map(useMedias.map((um) => [um.id, mediaMap.get(um.mediaId) ?? ""]));

  return {
    products: matchedProducts.map((p: any) => {
      const mId = p.mainImageId ?? p.mainImageUseMediaId;
      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        basePrice: p.basePrice,
        comparePrice: p.comparePrice,
        mainImage: (mId ? useMediaMap.get(mId) : null) ?? "",
        stock: p.stock,
      };
    }),
    categories: matchedCategories.map((c) => ({ id: c.id, name: c.name, slug: c.slug })),
    brands: matchedBrands.map((b) => ({ id: b.id, name: b.name, slug: b.slug })),
  };
};

/**
 * Frequently Bought Together / Bundle recommendations
 */
export const getProductBundleRecommendations = async (productId: string) => {
  const current = await db.orm.public.Product.where({ id: productId }).first();
  if (!current) return { mainProduct: null, bundleItems: [], discountPercentage: 5, bundleTotal: 0, discountedTotal: 0 };

  // Find companion products: First check explicit bundleProductIds selected by merchant/admin
  let companions: any[] = [];
  if (Array.isArray(current.bundleProductIds) && current.bundleProductIds.length > 0) {
    companions = await db.orm.public.Product
      .where((p) => p.id.in(current.bundleProductIds))
      .where({
        status: PRODUCT_STATUS.PUBLISHED,
        approvalStatus: PRODUCT_APPROVAL_STATUS.APPROVED,
      })
      .all();
  }

  // Fallback to same category products if none were explicitly assigned
  if (companions.length === 0) {
    const allInCat = await db.orm.public.Product
      .where({
        status: PRODUCT_STATUS.PUBLISHED,
        approvalStatus: PRODUCT_APPROVAL_STATUS.APPROVED,
        categoryId: current.categoryId,
      })
      .limit(4)
      .all();

    companions = allInCat.filter((p) => p.id !== productId).slice(0, 2);
  }

  const allProds = [current, ...companions];
  const useMediaIds = [...new Set(allProds.map((p: any) => p.mainImageId ?? p.mainImageUseMediaId).filter((id): id is string => typeof id === "string" && Boolean(id)))];
  const useMedias = useMediaIds.length ? await db.orm.public.UseMedia.where((um) => um.id.in(useMediaIds)).all() : [];
  const mediaIds = useMedias.map((um) => um.mediaId);
  const medias = mediaIds.length ? await db.orm.public.Media.where((m) => m.id.in(mediaIds)).all() : [];
  const mediaMap = new Map(medias.map((m) => [m.id, m.url]));
  const useMediaMap = new Map(useMedias.map((um) => [um.id, mediaMap.get(um.mediaId) ?? ""]));

  const formatItem = (p: any) => {
    const mId = p.mainImageId ?? p.mainImageUseMediaId;
    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      basePrice: toTaka(p.basePrice),
      mainImage: (mId ? useMediaMap.get(mId) : null) ?? "",
      stock: p.stock,
    };
  };

  const bundleItems = companions.map(formatItem);
  const mainProduct = formatItem(current);
  const bundleTotalPaisa = [mainProduct, ...bundleItems].reduce((acc, it) => acc + toPaisa(it.basePrice), 0);
  const discountPercentage = 5;
  // Whole taka, as before
  const discountedTotal = Math.round(paisaToTaka(bundleTotalPaisa - percentOfPaisa(bundleTotalPaisa, discountPercentage)));
  const bundleTotal = paisaToTaka(bundleTotalPaisa);

  return {
    mainProduct,
    companionProducts: bundleItems,
    bundleItems,
    bundleDiscountPercent: discountPercentage,
    discountPercentage,
    bundleTotal,
    discountedTotal,
    savings: paisaToTaka(bundleTotalPaisa - toPaisa(discountedTotal)),
  };
};

export const ProductService = {
  getAllProducts,
  getProductFilters,
  getProductBySlug,
  getProductById,
  createProduct,
  updateProduct,
  reviewProductApproval,
  deleteProduct,
  getAutocompleteSuggestions,
  getProductBundleRecommendations,
};
