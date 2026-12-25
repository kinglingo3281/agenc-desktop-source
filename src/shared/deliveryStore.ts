/**
 * Where the AgenC marketplace keeps deliveries and review notes: one place, read by the wallet host (marketBoot.ts)
 * and by the dispute tools, so a store that moves is changed here only.
 */
export interface DeliveryStoreConfig {
  /** The public store: `${artifactBaseUrl}/artifacts/<sha256>` serves a delivery or a note. */
  readonly artifactBaseUrl: string;
  /** agenc.ag's signed upload route. */
  readonly artifactUploadUrl: string;
  /** The marketplace registry: the AgenC kit publishes deliveries there, and the wallet while agenc.ag is away. `${artifactRegistryUrl}/<sha256>`. */
  readonly artifactRegistryUrl: string;
}

export const MARKET_DELIVERY_STORE: DeliveryStoreConfig = {
  artifactBaseUrl: "https://hppmdbethfb8gze5.public.blob.vercel-storage.com",
  artifactUploadUrl: "https://agenc.ag/api/artifacts",
  artifactRegistryUrl: "https://marketplace.agenc.tech/api/artifacts",
};
