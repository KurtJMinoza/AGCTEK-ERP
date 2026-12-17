import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import CrmHome from '@/modules/crm/pages/CrmHome'
import { ACCESS_DENIED_PATH } from '@/constants/route.constant'
import { USER_ROLES } from '@/constants/roles.constant'
import { hasPermission } from '@/services/PermissionService'
import getServerSession from '@/server/actions/auth/getServerSession'
import getMyPermissions from '@/server/actions/permissions/getMyPermissions'

export default async function Page() {
    const permissions = await getMyPermissions()
    const canOverview = hasPermission(permissions, 'crm.dashboard', 'read')
    const canCalendar = hasPermission(permissions, 'crm.activities', 'read')
    if (!canOverview && !canCalendar) {
        redirect(ACCESS_DENIED_PATH)
    }

    const session = await getServerSession()
    const authority = session?.user?.authority ?? []
    const manager =
        authority.includes(USER_ROLES.ADMIN) ||
        authority.includes(USER_ROLES.SUPER_ADMIN)
    const roleDefault = manager ? 'overview' : 'calendar'
    const defaultTab =
        canOverview && canCalendar
            ? roleDefault
            : canCalendar
              ? 'calendar'
              : 'overview'

    return (
        <Suspense fallback={null}>
            <CrmHome
                canOverview={canOverview}
                canCalendar={canCalendar}
                defaultTab={defaultTab}
            />
        </Suspense>
    )
}
