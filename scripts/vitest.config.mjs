import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

/**
 * Cấu hình Vitest cho các script công cụ nằm trong `scripts/`.
 *
 * `scripts/` không phải một workspace của pnpm, nên `vitest.config.ts` ở gốc
 * (chỉ gom `apps/*`, `packages/*`, `integrations/*`) không thấy các file này và
 * `pnpm test` không bao giờ chạy chúng. Cấu hình riêng này giữ chúng chạy được:
 * `pnpm test:scripts`, do job `release-tools` trong `ci.yml` gọi.
 *
 * Nó phủ hai thứ: bộ giải quyết version cho release — công cụ duy nhất được
 * phép ghi version vào mọi manifest và cắt tag — và bộ kiểm tra quy ước bình
 * luận, thứ chặn mọi pull request.
 *
 * `root` được ghim vào thư mục này để bộ test chạy giống nhau dù gọi từ đâu, và
 * để `include` ngắn gọn.
 */
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: {
    environment: "node",
    include: ["__tests__/**/*.test.mjs", "release/__tests__/**/*.test.mjs"],
  },
})
