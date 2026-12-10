let bootstrapPromise: Promise<void> | null = null

/**
 * Startup hook every worker calls once before it starts consuming.
 *
 * It used to assert the enterprise license; licensing is gone, so the hook is
 * kept as a resolved no-op to preserve the boot contract (idempotent, awaited)
 * for every worker and its tests.
 */
export async function ensureBootstrapped(): Promise<void> {
  bootstrapPromise ??= Promise.resolve()
  await bootstrapPromise
}
