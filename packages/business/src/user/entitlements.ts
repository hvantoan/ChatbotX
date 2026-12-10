import { InboxOSException } from "../errors"
import { isCloud, isEnterprise } from "../keys"

/**
 * Whether the current edition unlocks branding, email templates, and platform
 * help links. The edition (`NEXT_PUBLIC_EDITION`) is the only signal: there is
 * no license key to verify, so `cloud` and `enterprise` unlock the enterprise
 * feature set and `community` never does.
 *
 * Kept `async` on purpose — every caller awaits it, and the edition gate is
 * evaluated the same way a remote check would be.
 */
export const hasEnterpriseFeatures = async (): Promise<boolean> =>
  isCloud() || isEnterprise()

export const enterpriseFeatureRequiredException = () =>
  new InboxOSException(
    "This feature requires an enterprise license",
    "enterpriseFeatureRequired",
    403,
  )

/**
 * Server-side guard for enterprise-only mutations and queries. Throws a 403
 * InboxOSException when the deployment is on the community edition, so it works
 * in server actions, oRPC handlers, and plain queries alike.
 */
export const assertEnterpriseFeatures = async (): Promise<void> => {
  if (!(await hasEnterpriseFeatures())) {
    throw enterpriseFeatureRequiredException()
  }
}
