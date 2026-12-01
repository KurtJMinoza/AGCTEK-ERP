import { resourceGuardLayout } from '@/server/actions/permissions/getMyPermissions'

/** Compat redirect path; prefer granting sd.discounts on the new screen. */
export default resourceGuardLayout('sd.pricing-conditions')
